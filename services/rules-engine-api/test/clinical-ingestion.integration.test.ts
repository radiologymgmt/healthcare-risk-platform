import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { Pool } from "pg";
import { createPool, runMigrations } from "@healthcare/database";
import { createApp } from "../src/app.js";
import {
  parseClinicalDocumentText,
  splitMultiDocumentText,
} from "../src/clinical-ingestion-engine.js";

describe("Clinical, Radiology, Lab & HL7 v2.x Ingestion Engine", () => {
  let pool: Pool;
  let app: ReturnType<typeof createApp>;
  const createdPatientIds: string[] = [];
  const createdHl7Ids: string[] = [];

  beforeAll(async () => {
    pool = createPool();
    await runMigrations(pool);
    app = createApp(pool);
  });

  afterAll(async () => {
    if (createdHl7Ids.length > 0) {
      await pool.query("DELETE FROM hl7_message_log WHERE message_control_id = ANY($1::text[])", [
        createdHl7Ids,
      ]);
    }
    if (createdPatientIds.length > 0) {
      await pool.query("DELETE FROM patients WHERE id = ANY($1::uuid[])", [createdPatientIds]);
    }
    await pool.end();
  });

  it("normalizes BI-RADS O->0, splits multi-doc bundles, and coalesces multi-page Natera lab headers", () => {
    const multiDoc = [
      "--- PAGE 1 ---",
      "Patient Name: VANCE, CLAIRE",
      "DOB: 04/12/1976",
      "Gender: Female",
      "MRN: SYN-TEST-9910",
      "Study Date: 10/14/2025",
      "Exam Description: Bilateral Screening Digital Breast Tomosynthesis Mammogram",
      "Height: 5 ft 6 in  Weight: 148 lbs  BP: 138/84  HR: 74",
      "FAMILY HISTORY: Mother: breast cancer at age 44; Sister: ovarian cancer at age 48",
      "FINDINGS: The breasts are heterogeneously dense, which may obscure small masses.",
      "IMPRESSION: BI-RADS Category O - Incomplete: Need Additional Imaging Evaluation.",
      "--- PAGE 2 ---",
      "CARRIER SCREENING REPORT",
      "Case File ID: NATERA-2025-8821",
      "Patient Name: CLAIRE VANCE",
      "Sample Collected: 10/16/2025",
      "CONDITIONS SCREENED",
      "Autosomal Recessive",
      "Alpha-Thalassemia (HBA1/HBA2) negative",
      "Cystic Fibrosis (CFTR) carrier detected",
      "--- PAGE 3 ---",
      "Patient Name: CLAIRE VANCE",
      "Case File ID: NATERA-2025-8821",
      "Page 2 of 2",
      "X-Linked",
      "Fragile X Syndrome (FMR1)",
      "negative (29, 31 CGG repeats)",
    ].join("\n");

    const blocks = splitMultiDocumentText(multiDoc);
    expect(blocks.length).toBe(2); // Mammogram + coalesced 2-page Natera report

    const rad = parseClinicalDocumentText(blocks[0]!.text, "packet.pdf");
    expect(rad.demographics.patientName).toBe("Claire Vance");
    expect(rad.demographics.mrn).toBe("SYN-TEST-9910");
    expect(rad.demographics.bmiNumeric).toBeCloseTo(23.9, 1);
    expect(rad.birads).toMatch(/^BI-RADS 0/i);
    expect(rad.breastDensity).toBe("Heterogeneously dense");
    expect(rad.clinicalHistory.familyHistoryEntries.length).toBe(2);

    const lab = parseClinicalDocumentText(blocks[1]!.text, "packet.pdf");
    expect(lab.category).toBe("Laboratory");
    expect(lab.labData?.analytes.length).toBe(3);
    expect(lab.labData?.isAbnormal).toBe(true);
  });

  it("ingests a multi-doc packet to create a patient, pre-populate answers, trigger risk rules, and then attaches a lab report", async () => {
    const uniqueMrn = `SYN-ING-${Date.now().toString().slice(-6)}`;
    const packetText = [
      "--- PAGE 1 ---",
      "Patient Name: HARPER, ELENA",
      `MRN: ${uniqueMrn}`,
      "Date of Birth: 06/18/1974",
      "Sex: Female",
      "Phone: (516) 555-0192",
      "Email: elena.harper.demo@example.org",
      "Height: 5 ft 5 in",
      "Weight: 150 lbs",
      "BP: 142/88  HR: 78",
      "Study Date: 11/02/2025",
      "Exam Description: Bilateral Screening Mammogram with Stereotactic Biopsy",
      "Facility: RadManagement Synthetic Imaging Center",
      "Interpreting Radiologist: Dr. Sarah Chen, MD",
      "FAMILY HISTORY: Mother: breast cancer at age 43; Sister: breast cancer at age 46",
      "PAST MEDICAL HISTORY: Hypertension, Type 2 Diabetes",
      "FINDINGS: Extremely dense breast tissue. Stereotactic core needle biopsy performed.",
      "IMPRESSION: BI-RADS 4A - Low suspicion for malignancy. Correlate with pathology.",
      "--- PAGE 2 ---",
      "SURGICAL PATHOLOGY REPORT",
      "Patient Name: ELENA HARPER",
      `MRN: ${uniqueMrn}`,
      "Date of Service: 11/05/2025",
      "FINAL PATHOLOGIC DIAGNOSIS: Atypical ductal hyperplasia (ADH) and focal LCIS.",
    ].join("\n");

    const createRes = await request(app)
      .post("/api/v1/workqueue/ingest/document")
      .set("x-actor-id", "dr-ingester-01")
      .set("x-actor-role", "PROVIDER")
      .send({
        mode: "create_or_match",
        file_name: "Harper_Elena_Packet.txt",
        mime_type: "text/plain",
        raw_text: packetText,
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.ok).toBe(true);
    expect(createRes.body.patient.created_new).toBe(true);
    expect(createRes.body.patient.mrn).toBe(uniqueMrn);
    expect(createRes.body.documents.length).toBe(2);
    expect(createRes.body.documents[0].biopsy_pathology_correlation).toBeTruthy();
    expect(createRes.body.populated_fields.length).toBeGreaterThanOrEqual(6);
    expect(createRes.body.triggered_pathways.length).toBeGreaterThanOrEqual(1);

    const patientId = createRes.body.patient.id as string;
    createdPatientIds.push(patientId);

    // Now attach a Lab Panel directly to this existing patient
    const labText = [
      "LABORATORY REPORT",
      "Panel Name: Comprehensive Metabolic & Lipid Panel",
      "Performing Lab: Quest Diagnostics",
      "Specimen Collection Date/Time: 11/10/2025 08:15 AM",
      `Accession No: ACC-${uniqueMrn}`,
      "Hemoglobin A1c | 7.4 | % | 4.0 - 5.6 | H",
      "LDL Cholesterol | 196 | mg/dL | < 100 | H",
      "HDL Cholesterol | 42 | mg/dL | > 50 | L",
      "Total Cholesterol | 274 | mg/dL | < 200 | H",
      "eGFR | 54 | mL/min | >= 60 | L",
      "UACR | 48 | mg/g | < 30 | H",
    ].join("\n");

    const attachRes = await request(app)
      .post("/api/v1/workqueue/ingest/document")
      .set("x-actor-id", "dr-ingester-01")
      .set("x-actor-role", "PROVIDER")
      .send({
        mode: "attach_to_patient",
        patient_id: patientId,
        file_name: "Quest_Metabolic_Lipids.txt",
        mime_type: "text/plain",
        raw_text: labText,
      });

    expect(attachRes.status).toBe(201);
    expect(attachRes.body.patient.id).toBe(patientId);
    expect(attachRes.body.patient.created_new).toBe(false);
    expect(attachRes.body.labs.length).toBe(1);
    expect(attachRes.body.labs[0].analyte_count).toBe(6);
    expect(attachRes.body.labs[0].abnormal_count).toBe(6);

    // Verify ingestion-summary endpoint returns persisted docs & lab analytes
    const summaryRes = await request(app)
      .get(`/api/v1/workqueue/patients/${patientId}/ingestion-summary`)
      .set("x-actor-id", "dr-ingester-01")
      .set("x-actor-role", "PROVIDER");

    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.documents.length).toBe(3);
    expect(summaryRes.body.lab_results.length).toBe(1);
    expect(summaryRes.body.lab_results[0].analytes.length).toBe(6);
  });

  it("processes HL7 v2.x ORU^R01 + SIU^S12 payloads with MSH-10 deduplication and returns valid HL7 ACK", async () => {
    const suffix = Date.now().toString().slice(-6);
    const mrn = `SYN-HL7-${suffix}`;
    const ctrlOru = `MSG-ORU-${suffix}`;
    const ctrlSiu = `MSG-SIU-${suffix}`;
    createdHl7Ids.push(ctrlOru, ctrlSiu);

    const hl7Batch = [
      `MSH|^~\\&|QUEST_LAB|NY_LAB|RADMGMT|CLINIC|20251115090000||ORU^R01|${ctrlOru}|P|2.5.1`,
      `PID|1||${mrn}^^^MRN||MERCER^MARCUS||19620514|M|||100 Main St^^New York^NY^10001||(212)555-0144`,
      `OBR|1|ORD-${suffix}|FIL-${suffix}|LIPID^Lipid & Prostate Panel|||20251114083000|||||||||1234^PATEL^ANITA`,
      `OBX|1|NM|PSA^Total PSA||6.4|ng/mL|0.0-4.0|H|||F`,
      `OBX|2|NM|LDL^LDL Cholesterol||194|mg/dL|<100|H|||F`,
      `OBX|3|NM|A1C^Hemoglobin A1c||6.7|%|4.0-5.6|H|||F`,
      `MSH|^~\\&|EPIC_SCHED|NY_IMAGING|RADMGMT|CLINIC|20251115090500||SIU^S12|${ctrlSiu}|P|2.5.1`,
      `SCH|APPT-${suffix}|APPT-${suffix}|||||PROSTATE_MRI^Prostate MRI Consult||||^^^20251201143000||||||||||||||BOOKED`,
      `PID|1||${mrn}^^^MRN||MERCER^MARCUS||19620514|M`,
      `AIS|1||72197^MRI Pelvis / Prostate Multiparametric`,
    ].join("\r");

    const res1 = await request(app)
      .post("/api/v1/workqueue/ingest/hl7")
      .set("x-actor-id", "dr-hl7-01")
      .set("x-actor-role", "PROVIDER")
      .send({ raw_hl7: hl7Batch, source_label: "VITEST_HL7" });

    expect(res1.status).toBe(201);
    expect(res1.body.ok).toBe(true);
    expect(res1.body.processed_count).toBe(2);
    expect(res1.body.ack_message).toContain("MSA|AA|");

    const patId = res1.body.receipts[0]?.patient_id as string | undefined;
    if (patId) createdPatientIds.push(patId);

    // Re-send same MSH-10 batch -> must deduplicate both messages
    const res2 = await request(app)
      .post("/api/v1/workqueue/ingest/hl7")
      .set("x-actor-id", "dr-hl7-01")
      .set("x-actor-role", "PROVIDER")
      .send({ raw_hl7: hl7Batch, source_label: "VITEST_HL7" });

    expect(res2.status).toBe(201);
    expect(res2.body.processed_count).toBe(0);
    expect(res2.body.duplicate_count).toBe(2);
  });
});
