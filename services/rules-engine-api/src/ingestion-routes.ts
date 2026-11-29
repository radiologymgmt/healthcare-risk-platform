import crypto from "node:crypto";
import type { NextFunction, Response, Router } from "express";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  normalizeWorkqueuePriority,
  type ActorRole,
  type AcuityLevel,
  type HipaaLogger,
} from "@healthcare/shared-contracts";
import { writeAuditLog } from "./audit.js";
import { evaluateClinicalRules, type ClinicalRuleRecord } from "./evaluator.js";
import type { AuthenticatedRequest } from "./rbac.js";
import {
  buildHl7Ack,
  convertHl7OruToLabData,
  correlateBiopsyAndPathologyDocs,
  extractReadableTextFromUpload,
  formatDateMmDdYyyy,
  isHl7Payload,
  mapParsedDocumentToResponses,
  parseClinicalDocumentText,
  parseFilenameMetadataHints,
  parseHl7Segments,
  splitHl7Messages,
  splitMultiDocumentText,
  type ExtractedDemographics,
  type ExtractedLabData,
  type ParsedClinicalDocument,
  type PrepopulatedResponseField,
} from "./clinical-ingestion-engine.js";

const IngestDocumentRequestSchema = z.object({
  mode: z.enum(["create_or_match", "attach_to_patient"]).default("create_or_match"),
  patient_id: z.string().uuid().optional().nullable(),
  file_name: z.string().min(1).max(255).default("Clinical_Document.txt"),
  mime_type: z.string().max(120).default("text/plain"),
  base64_data: z.string().max(18_000_000).optional(),
  raw_text: z.string().max(5_000_000).optional(),
  overwrite_existing_answers: z.boolean().default(false),
  auto_evaluate: z.boolean().default(true),
});

const IngestHl7RequestSchema = z.object({
  raw_hl7: z.string().min(10).max(5_000_000),
  source_label: z.string().max(120).default("UI_UPLOAD"),
  patient_id: z.string().uuid().optional().nullable(),
});

function extractIp(req: AuthenticatedRequest): string | null {
  const raw = req.ip ?? req.socket?.remoteAddress ?? null;
  if (!raw) return null;
  return raw.startsWith("::ffff:") ? raw.slice(7) : raw;
}

interface ResolvedPatientRecord {
  id: string;
  mrn: string;
  first_name: string;
  last_name: string;
  dob: string;
  sex_at_birth: string;
  created_new: boolean;
  session_id: string;
  workqueue_item_id: string;
}

async function resolveOrCreatePatientAndSession(
  client: PoolClient,
  params: {
    mode: "create_or_match" | "attach_to_patient";
    targetPatientId?: string | null;
    demographics: ExtractedDemographics;
    clinicalHistory?: ParsedClinicalDocument["clinicalHistory"];
    channel: string;
  },
): Promise<ResolvedPatientRecord> {
  const { demographics: d, clinicalHistory: h } = params;
  let existingRow:
    | {
        id: string;
        mrn: string | null;
        first_name: string;
        last_name: string;
        dob: string;
        sex_at_birth: string | null;
        vitals_latest_json: Record<string, unknown> | null;
        risk_scores_json: Record<string, unknown> | null;
      }
    | undefined;

  if (params.mode === "attach_to_patient" && params.targetPatientId) {
    const res = await client.query(
      `SELECT id, mrn, first_name, last_name, dob::text AS dob, sex_at_birth,
              vitals_latest_json, risk_scores_json
       FROM patients WHERE id = $1 LIMIT 1`,
      [params.targetPatientId],
    );
    existingRow = res.rows[0];
    if (!existingRow) {
      throw new Error("Target patient not found.");
    }
  }

  if (!existingRow && d.mrn) {
    const res = await client.query(
      `SELECT id, mrn, first_name, last_name, dob::text AS dob, sex_at_birth,
              vitals_latest_json, risk_scores_json
       FROM patients WHERE UPPER(mrn) = UPPER($1) LIMIT 1`,
      [d.mrn],
    );
    existingRow = res.rows[0];
  }

  if (!existingRow && d.patientName && d.firstName !== "Unknown") {
    if (d.dobIso) {
      const res = await client.query(
        `SELECT id, mrn, first_name, last_name, dob::text AS dob, sex_at_birth,
                vitals_latest_json, risk_scores_json
         FROM patients
         WHERE LOWER(first_name) = LOWER($1) AND LOWER(last_name) = LOWER($2) AND dob = $3::date
         LIMIT 1`,
        [d.firstName, d.lastName, d.dobIso],
      );
      existingRow = res.rows[0];
    } else {
      const res = await client.query(
        `SELECT id, mrn, first_name, last_name, dob::text AS dob, sex_at_birth,
                vitals_latest_json, risk_scores_json
         FROM patients
         WHERE LOWER(first_name) = LOWER($1) AND LOWER(last_name) = LOWER($2)
         LIMIT 1`,
        [d.firstName, d.lastName],
      );
      existingRow = res.rows[0];
    }
  }

  let createdNew = false;
  let patientId: string;
  let mrn: string;
  let firstName: string;
  let lastName: string;
  let dobIso: string;
  let sexAtBirth: string;

  if (existingRow) {
    patientId = existingRow.id;
    mrn = existingRow.mrn ?? d.mrn ?? `PAT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    firstName = existingRow.first_name;
    lastName = existingRow.last_name;
    dobIso = existingRow.dob;
    sexAtBirth = existingRow.sex_at_birth ?? (d.sex !== "Unknown" ? d.sex : "Unknown");

    const mergedVitals = {
      ...(existingRow.vitals_latest_json ?? {}),
      ...(d.vitals ?? {}),
    };
    const mergedRiskScores = {
      ...(existingRow.risk_scores_json ?? {}),
      ...(h?.riskScores ?? {}),
    };

    await client.query(
      `UPDATE patients
       SET phone = COALESCE(NULLIF($2, ''), phone),
           email = COALESCE(NULLIF($3, ''), email),
           address = COALESCE(NULLIF($4, ''), address),
           height_display = COALESCE(NULLIF($5, ''), height_display),
           weight_display = COALESCE(NULLIF($6, ''), weight_display),
           bmi = COALESCE($7, bmi),
           family_history_summary = COALESCE(NULLIF($8, ''), family_history_summary),
           family_history_json = CASE
             WHEN jsonb_array_length($9::jsonb) > 0 THEN $9::jsonb
             ELSE family_history_json
           END,
           surgical_history = COALESCE(NULLIF($10, ''), surgical_history),
           medical_history = COALESCE(NULLIF($11, ''), medical_history),
           medications = COALESCE(NULLIF($12, ''), medications),
           allergies = COALESCE(NULLIF($13, ''), allergies),
           genetics_summary = COALESCE(NULLIF($14, ''), genetics_summary),
           vitals_latest_json = $15::jsonb,
           risk_scores_json = $16::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [
        patientId,
        d.phone || null,
        d.email || null,
        d.address || null,
        d.heightDisplay || null,
        d.weightDisplay || null,
        d.bmiNumeric,
        h?.familyHistorySummary || null,
        JSON.stringify(h?.familyHistoryEntries ?? []),
        h?.surgicalHistory || null,
        h?.medicalHistory || null,
        h?.medications || null,
        h?.allergies || null,
        h?.geneticsSummary || null,
        JSON.stringify(mergedVitals),
        JSON.stringify(mergedRiskScores),
      ],
    );
  } else {
    createdNew = true;
    mrn = d.mrn || `PAT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    firstName = d.firstName || "Ingested";
    lastName = d.lastName || "Patient";
    dobIso = d.dobIso || "1975-01-01";
    sexAtBirth = d.sex || "Unknown";

    const ins = await client.query(
      `INSERT INTO patients (
         mrn, first_name, last_name, dob, sex_at_birth, email, phone, address,
         height_display, weight_display, bmi,
         family_history_summary, family_history_json,
         surgical_history, medical_history, medications, allergies, genetics_summary,
         vitals_latest_json, risk_scores_json, insurance_status
       )
       VALUES (
         $1, $2, $3, $4::date, $5, $6, $7, $8,
         $9, $10, $11,
         $12, $13::jsonb,
         $14, $15, $16, $17, $18,
         $19::jsonb, $20::jsonb, $21::jsonb
       )
       RETURNING id, mrn, first_name, last_name, dob::text AS dob, sex_at_birth`,
      [
        mrn,
        firstName,
        lastName,
        dobIso,
        sexAtBirth,
        d.email || null,
        d.phone || null,
        d.address || null,
        d.heightDisplay || null,
        d.weightDisplay || null,
        d.bmiNumeric,
        h?.familyHistorySummary || null,
        JSON.stringify(h?.familyHistoryEntries ?? []),
        h?.surgicalHistory || null,
        h?.medicalHistory || null,
        h?.medications || null,
        h?.allergies || null,
        h?.geneticsSummary || null,
        JSON.stringify(d.vitals ?? {}),
        JSON.stringify(h?.riskScores ?? {}),
        JSON.stringify({
          coverage_status: "PENDING_VERIFICATION",
          organization_acceptance: "PENDING_INSURANCE_ENTRY",
          source: "DOCUMENT_INGESTION",
        }),
      ],
    );
    patientId = ins.rows[0]!.id;
  }

  // Ensure an active assessment session exists for this patient
  const sessRes = await client.query(
    `SELECT id FROM assessment_sessions
     WHERE patient_id = $1
     ORDER BY completed_at DESC NULLS LAST, started_at DESC
     LIMIT 1`,
    [patientId],
  );

  let sessionId: string;
  if (sessRes.rows[0]) {
    sessionId = sessRes.rows[0].id;
  } else {
    const newSess = await client.query(
      `INSERT INTO assessment_sessions (patient_id, channel, selected_modules, status, completed_at)
       VALUES ($1, $2, ARRAY['all'], 'PREPOPULATED', NOW())
       RETURNING id`,
      [patientId, params.channel],
    );
    sessionId = newSess.rows[0]!.id;
  }

  // Ensure a workqueue item exists for this session
  const wqRes = await client.query(
    `SELECT id FROM workqueue_items WHERE session_id = $1 LIMIT 1`,
    [sessionId],
  );
  let workqueueItemId: string;
  if (wqRes.rows[0]) {
    workqueueItemId = wqRes.rows[0].id;
  } else {
    const newWq = await client.query(
      `INSERT INTO workqueue_items (patient_id, session_id, priority, status, notes)
       VALUES ($1, $2, 'STANDARD', 'CONTACT_PENDING', 'Created via Clinical Document / HL7 Ingestion Engine.')
       RETURNING id`,
      [patientId, sessionId],
    );
    workqueueItemId = newWq.rows[0]!.id;
  }

  return {
    id: patientId,
    mrn,
    first_name: firstName,
    last_name: lastName,
    dob: dobIso,
    sex_at_birth: sexAtBirth,
    created_new: createdNew,
    session_id: sessionId,
    workqueue_item_id: workqueueItemId,
  };
}

async function persistClinicalDocument(
  client: PoolClient,
  patientId: string,
  doc: ParsedClinicalDocument,
  sourceType: string,
  fileName: string,
): Promise<{ documentId: string; deduplicated: boolean }> {
  // Check idempotent duplicate by accession_number OR same patient + date + modality + title
  if (doc.accessionNumber) {
    const dup = await client.query(
      `SELECT id FROM clinical_documents
       WHERE patient_id = $1 AND UPPER(accession_number) = UPPER($2)
       LIMIT 1`,
      [patientId, doc.accessionNumber],
    );
    if (dup.rows[0]) {
      return { documentId: dup.rows[0].id, deduplicated: true };
    }
  } else if (doc.dosISO && doc.title) {
    const dup = await client.query(
      `SELECT id FROM clinical_documents
       WHERE patient_id = $1 AND document_date::date = $2::date AND modality = $3 AND title = $4
       LIMIT 1`,
      [patientId, doc.dosISO, doc.modality, doc.title],
    );
    if (dup.rows[0]) {
      return { documentId: dup.rows[0].id, deduplicated: true };
    }
  }

  const categoryCodeMap: Record<string, string> = {
    Laboratory: "LAB",
    Radiology: "RADIOLOGY",
    Pathology: "PATHOLOGY",
    "Risk Assessment": "RISK_ASSESSMENT",
    "Clinical Note": "VISIT_NOTE",
    Order: "HL7_ORDER",
  };
  const dbCategory = categoryCodeMap[doc.category] ?? "VISIT_NOTE";
  const gcsUri = `upload://ingestion/${patientId}/${Date.now()}_${fileName.replace(/[^A-Za-z0-9._-]/g, "_")}`;

  const ins = await client.query(
    `INSERT INTO clinical_documents (
       patient_id, source_type, document_category, gcs_uri, extracted_text,
       parsed_status, document_date, file_name, modality, title, laterality,
       facility, clinician, accession_number, birads, breast_density,
       is_abnormal, indication, findings, recommendation, structured_data_json
     )
     VALUES (
       $1, $2, $3, $4, $5,
       'PARSED', $6::timestamptz, $7, $8, $9, $10,
       $11, $12, $13, $14, $15,
       $16, $17, $18, $19, $20::jsonb
     )
     RETURNING id`,
    [
      patientId,
      sourceType,
      dbCategory,
      gcsUri,
      doc.rawText.slice(0, 12000),
      doc.dosISO ? `${doc.dosISO}T12:00:00Z` : null,
      fileName,
      doc.modality,
      doc.title.slice(0, 250),
      doc.laterality || null,
      doc.facility || null,
      doc.clinician || null,
      doc.accessionNumber || null,
      doc.birads || null,
      doc.breastDensity || null,
      doc.isAbnormal,
      doc.indication || null,
      doc.findings || null,
      doc.recommendation || null,
      JSON.stringify({
        ...doc.structuredExtras,
        pages: { start: doc.startPage, end: doc.endPage },
        displayDate: doc.displayDate,
      }),
    ],
  );

  return { documentId: ins.rows[0]!.id, deduplicated: false };
}

async function persistLabResultAndAnalytes(
  client: PoolClient,
  patientId: string,
  clinicalDocumentId: string | null,
  lab: ExtractedLabData,
): Promise<{ labResultId: string; analyteCount: number; deduplicated: boolean }> {
  if (lab.accessionOrCaseId) {
    const dup = await client.query(
      `SELECT id FROM lab_results
       WHERE patient_id = $1 AND UPPER(accession_or_case_id) = UPPER($2) AND panel_name = $3
       LIMIT 1`,
      [patientId, lab.accessionOrCaseId, lab.panelName],
    );
    if (dup.rows[0]) {
      return { labResultId: dup.rows[0].id, analyteCount: lab.analytes.length, deduplicated: true };
    }
  }

  const ins = await client.query(
    `INSERT INTO lab_results (
       patient_id, clinical_document_id, collection_date, collection_display,
       report_date, report_display, panel_name, specimen_source,
       accession_or_case_id, reference_id, ordering_provider, ordering_clinic,
       performing_lab, lab_director, overall_status, is_abnormal,
       summary_text, recommendations
     )
     VALUES (
       $1, $2, $3::date, $4,
       $5::date, $6, $7, $8,
       $9, $10, $11, $12,
       $13, $14, $15, $16,
       $17, $18
     )
     RETURNING id`,
    [
      patientId,
      clinicalDocumentId,
      lab.collectionDateIso || null,
      lab.collectionDateDisplay || null,
      lab.reportDateIso || null,
      lab.reportDateDisplay || null,
      lab.panelName,
      lab.specimenSource || null,
      lab.accessionOrCaseId || null,
      lab.referenceId || null,
      lab.orderingProvider || null,
      lab.orderingClinic || null,
      lab.performingLab || null,
      lab.labDirector || null,
      lab.overallStatus,
      lab.isAbnormal,
      lab.summaryText || null,
      lab.recommendations || null,
    ],
  );

  const labResultId: string = ins.rows[0]!.id;

  for (const a of lab.analytes) {
    await client.query(
      `INSERT INTO lab_analytes (
         lab_result_id, patient_id, collection_date, panel_name,
         category_or_gene, analyte_name, result_value, units,
         reference_range, abnormal_flag, is_abnormal, notes
       )
       VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        labResultId,
        patientId,
        lab.collectionDateIso || null,
        lab.panelName,
        a.categoryOrGene || null,
        a.analyteName,
        a.resultValue,
        a.units || null,
        a.referenceRange || null,
        a.abnormalFlag || (a.isAbnormal ? "ABNORMAL" : "NORMAL"),
        a.isAbnormal,
        a.notes || null,
      ],
    );
  }

  return { labResultId, analyteCount: lab.analytes.length, deduplicated: false };
}

async function prepopulateAndEvaluateSession(
  client: PoolClient,
  params: {
    patient: ResolvedPatientRecord;
    fields: PrepopulatedResponseField[];
    sourceDocumentId: string | null;
    overwriteExisting: boolean;
    autoEvaluate: boolean;
  },
): Promise<{
  populatedFields: Array<{
    question_key: string;
    answer_value: unknown;
    provenance: string;
    confidence_score: number;
    source_excerpt: string;
    applied: boolean;
  }>;
  triggeredPathways: Array<{
    rule_code: string;
    display_name: string;
    specialty: string;
    acuity_level: AcuityLevel;
    calculated_score: number | null;
    recommended_intervention: string;
    cpt_codes: string[];
    icd10_codes: string[];
  }>;
}> {
  const validKeysRes = await client.query<{ question_key: string }>(
    `SELECT question_key FROM questions WHERE is_active = TRUE`,
  );
  const validKeys = new Set(validKeysRes.rows.map((r) => r.question_key));

  const populatedFields: Array<{
    question_key: string;
    answer_value: unknown;
    provenance: string;
    confidence_score: number;
    source_excerpt: string;
    applied: boolean;
  }> = [];

  for (const field of params.fields) {
    if (!validKeys.has(field.questionKey)) continue;

    if (!params.overwriteExisting) {
      const existing = await client.query(
        `SELECT provenance FROM assessment_responses
         WHERE session_id = $1 AND question_key = $2 LIMIT 1`,
        [params.patient.session_id, field.questionKey],
      );
      const exProv = existing.rows[0]?.provenance;
      if (exProv === "PATIENT_ENTERED" || exProv === "CLINICIAN_CORRECTED") {
        populatedFields.push({
          question_key: field.questionKey,
          answer_value: field.answerValue,
          provenance: field.provenance,
          confidence_score: field.confidenceScore,
          source_excerpt: field.sourceExcerpt,
          applied: false,
        });
        continue;
      }
    }

    await client.query(
      `INSERT INTO assessment_responses (
         session_id, patient_id, question_key, answer_value,
         provenance, confidence_score, source_document_id, source_excerpt, updated_at
       )
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, NOW())
       ON CONFLICT (session_id, question_key)
       DO UPDATE SET
         answer_value = EXCLUDED.answer_value,
         provenance = EXCLUDED.provenance,
         confidence_score = EXCLUDED.confidence_score,
         source_document_id = COALESCE(EXCLUDED.source_document_id, assessment_responses.source_document_id),
         source_excerpt = EXCLUDED.source_excerpt,
         updated_at = NOW()`,
      [
        params.patient.session_id,
        params.patient.id,
        field.questionKey,
        JSON.stringify(field.answerValue),
        field.provenance,
        field.confidenceScore,
        params.sourceDocumentId,
        field.sourceExcerpt,
      ],
    );

    populatedFields.push({
      question_key: field.questionKey,
      answer_value: field.answerValue,
      provenance: field.provenance,
      confidence_score: field.confidenceScore,
      source_excerpt: field.sourceExcerpt,
      applied: true,
    });
  }

  if (!params.autoEvaluate) {
    return { populatedFields, triggeredPathways: [] };
  }

  // Load all responses for session and evaluate all active clinical rules
  const respRows = await client.query<{ question_key: string; answer_value: unknown }>(
    `SELECT question_key, answer_value FROM assessment_responses WHERE session_id = $1`,
    [params.patient.session_id],
  );
  const rulesRows = await client.query<ClinicalRuleRecord>(
    `SELECT rule_code, display_name, specialty, rule_type, acuity_level,
            logic_expression, recommended_intervention, cpt_codes, icd10_codes, version
     FROM clinical_rules WHERE is_active = TRUE`,
  );
  const existingDispRows = await client.query<{ rule_code: string; clinician_disposition: string }>(
    `SELECT rule_code, clinician_disposition FROM triggered_pathways WHERE session_id = $1`,
    [params.patient.session_id],
  );

  const answerMap: Record<string, unknown> = {};
  for (const r of respRows.rows) {
    answerMap[r.question_key] = r.answer_value;
  }
  const dispMap = new Map<string, string>();
  for (const d of existingDispRows.rows) {
    dispMap.set(d.rule_code, d.clinician_disposition);
  }

  const outcome = evaluateClinicalRules(
    {
      dob: params.patient.dob,
      sex_at_birth: params.patient.sex_at_birth,
    },
    answerMap,
    rulesRows.rows,
  );

  await client.query(`DELETE FROM triggered_pathways WHERE session_id = $1`, [
    params.patient.session_id,
  ]);

  for (const pw of outcome.triggered_pathways) {
    const prevDisp = dispMap.get(pw.rule_code) ?? "PENDING";
    await client.query(
      `INSERT INTO triggered_pathways (
         session_id, patient_id, rule_code, calculated_score, acuity_level,
         recommended_intervention, cpt_codes, icd10_codes, clinician_disposition
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        params.patient.session_id,
        params.patient.id,
        pw.rule_code,
        pw.calculated_score,
        pw.acuity_level,
        pw.recommended_intervention,
        pw.cpt_codes,
        pw.icd10_codes,
        prevDisp,
      ],
    );
  }

  const nextPriority = normalizeWorkqueuePriority(outcome.workqueue_priority ?? "STANDARD");
  await client.query(
    `UPDATE workqueue_items
     SET priority = CASE WHEN priority = 'HIGH' OR $2 = 'HIGH' THEN 'HIGH' ELSE 'STANDARD' END,
         updated_at = NOW()
     WHERE id = $1`,
    [params.patient.workqueue_item_id, nextPriority],
  );

  return {
    populatedFields,
    triggeredPathways: outcome.triggered_pathways.map((p) => ({
      rule_code: p.rule_code,
      display_name: p.display_name,
      specialty: p.specialty,
      acuity_level: p.acuity_level,
      calculated_score: p.calculated_score,
      recommended_intervention: p.recommended_intervention,
      cpt_codes: p.cpt_codes,
      icd10_codes: p.icd10_codes,
    })),
  };
}

/**
 * Core HL7 v2.x processor supporting SIU (Appointments), ORM (Orders), and ORU^R01 (Labs).
 * Enforces MSH-10 idempotency via hl7_message_log and returns standard HL7 v2.5.1 ACK.
 */
export async function executeHl7Ingestion(
  pool: Pool,
  params: {
    rawHl7: string;
    sourceLabel: string;
    targetPatientId?: string | null;
    actorId: string;
    actorRole: ActorRole;
    ipAddress: string | null;
  },
) {
  const messages = splitHl7Messages(params.rawHl7);
  if (messages.length === 0) {
    return {
      ok: false,
      processed_count: 0,
      duplicate_count: 0,
      ack_message: buildHl7Ack("", "AE", "No MSH segment found in HL7 payload"),
      receipts: [],
    };
  }

  let processedCount = 0;
  let duplicateCount = 0;
  let lastCtrlId = "";
  let lastAckText = "Accepted";
  const receipts: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    const parsed = parseHl7Segments(msg);
    const ctrlId =
      parsed.msh.messageControlId ||
      `HL7-${Date.now()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    lastCtrlId = ctrlId;
    const fullType = `${parsed.msh.messageType}${parsed.msh.triggerEvent ? `^${parsed.msh.triggerEvent}` : ""}`;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Idempotency check on MSH-10
      const dupCheck = await client.query(
        `SELECT id, parsed_summary, ack_message FROM hl7_message_log WHERE message_control_id = $1 LIMIT 1`,
        [ctrlId],
      );
      if (dupCheck.rows[0]) {
        await client.query("ROLLBACK");
        duplicateCount += 1;
        receipts.push({
          message_control_id: ctrlId,
          message_type: fullType,
          status: "DUPLICATE_SKIPPED",
          summary: dupCheck.rows[0].parsed_summary,
        });
        continue;
      }

      const patient = await resolveOrCreatePatientAndSession(client, {
        mode: params.targetPatientId ? "attach_to_patient" : "create_or_match",
        targetPatientId: params.targetPatientId,
        demographics: parsed.pid,
        channel: "AUTO_EHR_EVAL",
      });

      let summary = "";
      let populatedCount = 0;
      let triggeredCount = 0;
      let labAnalytes: unknown[] = [];

      if (parsed.msh.messageType === "ORU") {
        const labData = convertHl7OruToLabData(parsed);
        const syntheticDoc: ParsedClinicalDocument = {
          category: "Laboratory",
          modality: "Laboratory",
          dosISO: labData.collectionDateIso,
          displayDate: labData.collectionDateDisplay,
          title: labData.panelName,
          laterality: "",
          facility: labData.performingLab,
          clinician: labData.orderingProvider,
          accessionNumber: labData.accessionOrCaseId,
          birads: "",
          breastDensity: "",
          isAbnormal: labData.isAbnormal,
          indication: "",
          findings: labData.summaryText,
          recommendation: labData.recommendations,
          structuredExtras: { hl7_msh_10: ctrlId },
          demographics: parsed.pid,
          clinicalHistory: {
            familyHistorySummary: "",
            familyHistoryEntries: [],
            surgicalHistory: "",
            medicalHistory: "",
            medications: "",
            allergies: "",
            socialHistory: "",
            reproductiveHistory: "",
            geneticsSummary: "",
            riskScores: {},
          },
          labData,
          startPage: 1,
          endPage: 1,
          rawText: msg,
        };

        const { documentId } = await persistClinicalDocument(
          client,
          patient.id,
          syntheticDoc,
          "HL7_ORU",
          `HL7_ORU_${ctrlId}.hl7`,
        );
        const labRes = await persistLabResultAndAnalytes(client, patient.id, documentId, labData);
        const mappedFields = mapParsedDocumentToResponses(syntheticDoc);
        const evalRes = await prepopulateAndEvaluateSession(client, {
          patient,
          fields: mappedFields,
          sourceDocumentId: documentId,
          overwriteExisting: false,
          autoEvaluate: true,
        });

        populatedCount = evalRes.populatedFields.filter((f) => f.applied).length;
        triggeredCount = evalRes.triggeredPathways.length;
        labAnalytes = labData.analytes;
        summary = `ORU^R01 "${labData.panelName}" (${labRes.analyteCount} analytes, ${populatedCount} auto-populated fields, ${triggeredCount} triggered pathways)`;
      } else if (parsed.msh.messageType === "SIU") {
        const sch = parsed.sch;
        const ais = parsed.aisList[0];
        const apptId = sch.apptId || `SIU-${patient.mrn}-${Date.now()}`;
        const examDesc = ais?.examDescription || sch.reason || "IMAGING_RISK_CONSULT";
        const dateIso = sch.apptDateIso || new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        const timeStr = sch.apptTime || "09:30";
        const startIso = `${dateIso}T${timeStr}:00Z`;
        const endIso = new Date(new Date(startIso).getTime() + 30 * 60_000).toISOString();

        const exAppt = await client.query(
          `SELECT id FROM appointments WHERE ehr_appointment_id = $1 LIMIT 1`,
          [apptId],
        );
        if (exAppt.rows[0]) {
          await client.query(
            `UPDATE appointments
             SET scheduled_start = $2::timestamptz, scheduled_end = $3::timestamptz,
                 visit_type = $4, status = 'BOOKED'
             WHERE id = $1`,
            [exAppt.rows[0].id, startIso, endIso, examDesc.slice(0, 50)],
          );
        } else {
          await client.query(
            `INSERT INTO appointments (patient_id, workqueue_item_id, ehr_appointment_id, scheduled_start, scheduled_end, visit_type, status)
             VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, 'BOOKED')`,
            [patient.id, patient.workqueue_item_id, apptId, startIso, endIso, examDesc.slice(0, 50)],
          );
        }
        await client.query(
          `UPDATE workqueue_items SET status = 'APPOINTMENT_SCHEDULED', updated_at = NOW() WHERE id = $1`,
          [patient.workqueue_item_id],
        );
        summary = `SIU Appointment ${apptId} (${examDesc} on ${formatDateMmDdYyyy(dateIso)} @ ${timeStr})`;
      } else if (parsed.msh.messageType === "ORM") {
        const ordSummary =
          parsed.obrList.map((o) => o.examDescription || o.examCode).filter(Boolean).join("; ") ||
          "Clinical Imaging Order";
        const dosIso = parsed.obrList[0]?.requestedDateIso || new Date().toISOString().slice(0, 10);
        const ormDoc: ParsedClinicalDocument = {
          category: "Order",
          modality: "HL7 ORM",
          dosISO: dosIso,
          displayDate: formatDateMmDdYyyy(dosIso) || "Undated",
          title: `HL7 Order: ${ordSummary}`,
          laterality: "",
          facility: parsed.msh.sendingFacility || "",
          clinician: parsed.obrList[0]?.orderingProvider || "",
          accessionNumber: parsed.obrList[0]?.fillerOrderNumber || ctrlId,
          birads: "",
          breastDensity: "",
          isAbnormal: false,
          indication: ordSummary,
          findings: ordSummary,
          recommendation: parsed.nteList.join(" | "),
          structuredExtras: { hl7_msh_10: ctrlId, obrList: parsed.obrList },
          demographics: parsed.pid,
          clinicalHistory: {
            familyHistorySummary: "",
            familyHistoryEntries: [],
            surgicalHistory: "",
            medicalHistory: "",
            medications: "",
            allergies: "",
            socialHistory: "",
            reproductiveHistory: "",
            geneticsSummary: "",
            riskScores: {},
          },
          labData: null,
          startPage: 1,
          endPage: 1,
          rawText: msg,
        };
        await persistClinicalDocument(
          client,
          patient.id,
          ormDoc,
          "HL7_ORM",
          `HL7_ORM_${ctrlId}.hl7`,
        );
        summary = `ORM Order ingested: ${ordSummary}`;
      } else {
        throw new Error(`Unsupported HL7 message type: ${fullType || "UNKNOWN"}`);
      }

      const ackMsg = buildHl7Ack(ctrlId, "AA", summary);
      await client.query(
        `INSERT INTO hl7_message_log (
           message_control_id, message_type, trigger_event, patient_id, mrn,
           patient_name, source_label, parsed_summary, processing_status, ack_message
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PROCESSED', $9)`,
        [
          ctrlId,
          fullType,
          parsed.msh.triggerEvent || null,
          patient.id,
          patient.mrn,
          `${patient.first_name} ${patient.last_name}`.trim(),
          params.sourceLabel,
          summary,
          ackMsg,
        ],
      );

      await client.query("COMMIT");

      await writeAuditLog(pool, {
        actor_id: params.actorId,
        actor_role: params.actorRole,
        action: "INGEST_HL7",
        resource_type: "patient",
        resource_id: patient.id,
        ip_address: params.ipAddress,
        metadata: {
          message_control_id: ctrlId,
          message_type: fullType,
          created_new_patient: patient.created_new,
          populated_fields: populatedCount,
          triggered_pathways: triggeredCount,
        },
      });

      processedCount += 1;
      lastAckText = summary;
      receipts.push({
        message_control_id: ctrlId,
        message_type: fullType,
        status: "PROCESSED",
        patient_id: patient.id,
        workqueue_item_id: patient.workqueue_item_id,
        mrn: patient.mrn,
        patient_name: `${patient.first_name} ${patient.last_name}`.trim(),
        created_new_patient: patient.created_new,
        summary,
        populated_count: populatedCount,
        triggered_count: triggeredCount,
        analytes: labAnalytes,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      const errMsg = err instanceof Error ? err.message : "HL7 parsing error";
      const ackErr = buildHl7Ack(ctrlId, "AE", errMsg);
      return {
        ok: false,
        processed_count: processedCount,
        duplicate_count: duplicateCount,
        ack_message: ackErr,
        error: errMsg,
        receipts,
      };
    } finally {
      client.release();
    }
  }

  return {
    ok: true,
    processed_count: processedCount,
    duplicate_count: duplicateCount,
    ack_message: buildHl7Ack(lastCtrlId, "AA", lastAckText),
    receipts,
  };
}

/**
 * Registers all Document & HL7 Ingestion routes on the Provider Workqueue Router.
 */
export function registerWorkqueueIngestionRoutes(
  router: Router,
  pool: Pool,
  logger: HipaaLogger,
): void {
  /**
   * POST /api/v1/workqueue/ingest/document
   * Uploads a PDF, plain text, clinical/radiology/lab report, or HL7 payload to either:
   *   - Create a new patient (or auto-match existing by MRN / Name+DOB)
   *   - Attach directly to a chosen existing patient
   * Pre-populates demographics, biometrics, history, lab analytes, and assessment_responses,
   * and immediately evaluates all 69 clinical risk models.
   */
  router.post(
    "/ingest/document",
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const parsedReq = IngestDocumentRequestSchema.safeParse(req.body);
        if (!parsedReq.success) {
          res.status(400).json({
            error: "Invalid document ingestion payload",
            details: parsedReq.error.flatten().fieldErrors,
          });
          return;
        }

        const {
          mode,
          patient_id: targetPatientId,
          file_name: fileName,
          mime_type: mimeType,
          base64_data: base64Data,
          raw_text: rawTextInput,
          overwrite_existing_answers: overwriteExisting,
          auto_evaluate: autoEvaluate,
        } = parsedReq.data;

        if (mode === "attach_to_patient" && !targetPatientId) {
          res.status(400).json({ error: "patient_id is required when mode is attach_to_patient." });
          return;
        }

        const extractedText = await extractReadableTextFromUpload({
          fileName,
          mimeType,
          base64Data,
          rawText: rawTextInput,
        });

        if (!extractedText || extractedText.replace(/[^a-zA-Z0-9]/g, "").length < 15) {
          res.status(422).json({
            error:
              "Could not extract readable text from this file. Upload a searchable PDF, TXT, CSV, or HL7 file, or paste the clinical report text directly.",
          });
          return;
        }

        // Auto-route HL7 v2.x files/messages directly to the HL7 interface engine
        if (/\.hl7$/i.test(fileName) || isHl7Payload(extractedText)) {
          const hl7Result = await executeHl7Ingestion(pool, {
            rawHl7: extractedText,
            sourceLabel: `UI_UPLOAD:${fileName}`,
            targetPatientId: mode === "attach_to_patient" ? targetPatientId : null,
            actorId: req.actor!.actor_id,
            actorRole: req.actor!.actor_role,
            ipAddress: extractIp(req),
          });
          res.status(hl7Result.ok ? 201 : 422).json({
            ingestion_type: "HL7_V2",
            ...hl7Result,
          });
          return;
        }

        // Split multi-report bundles while keeping multi-page running-header labs intact
        const blocks = splitMultiDocumentText(extractedText);
        const filenameHints = parseFilenameMetadataHints(fileName);
        const parsedDocs: ParsedClinicalDocument[] = [];

        for (const blk of blocks) {
          if (blk.text.replace(/[^a-zA-Z0-9]/g, "").length < 20) continue;
          const doc = parseClinicalDocumentText(blk.text, fileName, {
            startPage: blk.startPage,
            endPage: blk.endPage,
          });

          // Apply structured filename fallback hints if headers omitted demographics
          if (!doc.demographics.patientName && filenameHints.patientName) {
            doc.demographics.patientName = filenameHints.patientName;
            const [fn, ...rest] = filenameHints.patientName.split(" ");
            doc.demographics.firstName = fn || "Unknown";
            doc.demographics.lastName = rest.join(" ") || "Patient";
          }
          if (!doc.demographics.mrn && filenameHints.mrn) {
            doc.demographics.mrn = filenameHints.mrn;
          }
          if ((!doc.dosISO || doc.displayDate === "Undated") && filenameHints.dosISO) {
            doc.dosISO = filenameHints.dosISO;
            doc.displayDate = filenameHints.displayDate || "Undated";
          }

          parsedDocs.push(doc);
        }

        if (parsedDocs.length === 0) {
          res.status(422).json({ error: "No clinical document content detected after parsing." });
          return;
        }

        // Correlate date-matched Biopsy radiology reports with Surgical Pathology reports
        correlateBiopsyAndPathologyDocs(parsedDocs);

        // Merge demographics across all blocks in the uploaded packet (block 1 often has header demographics)
        const primaryDemo: ExtractedDemographics = { ...parsedDocs[0]!.demographics };
        const mergedHistory = { ...parsedDocs[0]!.clinicalHistory };
        for (const doc of parsedDocs.slice(1)) {
          if (!primaryDemo.patientName && doc.demographics.patientName) {
            primaryDemo.patientName = doc.demographics.patientName;
            primaryDemo.firstName = doc.demographics.firstName;
            primaryDemo.lastName = doc.demographics.lastName;
          }
          if (!primaryDemo.mrn && doc.demographics.mrn) primaryDemo.mrn = doc.demographics.mrn;
          if (!primaryDemo.dobIso && doc.demographics.dobIso) {
            primaryDemo.dobIso = doc.demographics.dobIso;
            primaryDemo.dob = doc.demographics.dob;
          }
          if (primaryDemo.sex === "Unknown" && doc.demographics.sex !== "Unknown") {
            primaryDemo.sex = doc.demographics.sex;
          }
          if (!primaryDemo.heightCm && doc.demographics.heightCm) {
            primaryDemo.heightCm = doc.demographics.heightCm;
            primaryDemo.heightDisplay = doc.demographics.heightDisplay;
          }
          if (!primaryDemo.weightKg && doc.demographics.weightKg) {
            primaryDemo.weightKg = doc.demographics.weightKg;
            primaryDemo.weightDisplay = doc.demographics.weightDisplay;
          }
          if (!primaryDemo.bmiNumeric && doc.demographics.bmiNumeric) {
            primaryDemo.bmiNumeric = doc.demographics.bmiNumeric;
            primaryDemo.bmi = doc.demographics.bmi;
          }
          primaryDemo.vitals = { ...primaryDemo.vitals, ...doc.demographics.vitals };
          if (!mergedHistory.familyHistorySummary && doc.clinicalHistory.familyHistorySummary) {
            mergedHistory.familyHistorySummary = doc.clinicalHistory.familyHistorySummary;
            mergedHistory.familyHistoryEntries = doc.clinicalHistory.familyHistoryEntries;
          }
          if (!mergedHistory.medicalHistory && doc.clinicalHistory.medicalHistory) {
            mergedHistory.medicalHistory = doc.clinicalHistory.medicalHistory;
          }
          if (!mergedHistory.surgicalHistory && doc.clinicalHistory.surgicalHistory) {
            mergedHistory.surgicalHistory = doc.clinicalHistory.surgicalHistory;
          }
          if (!mergedHistory.medications && doc.clinicalHistory.medications) {
            mergedHistory.medications = doc.clinicalHistory.medications;
          }
          if (!mergedHistory.allergies && doc.clinicalHistory.allergies) {
            mergedHistory.allergies = doc.clinicalHistory.allergies;
          }
          if (!mergedHistory.geneticsSummary && doc.clinicalHistory.geneticsSummary) {
            mergedHistory.geneticsSummary = doc.clinicalHistory.geneticsSummary;
          }
          mergedHistory.riskScores = {
            ...mergedHistory.riskScores,
            ...doc.clinicalHistory.riskScores,
          };
        }

        const client = await pool.connect();
        try {
          await client.query("BEGIN");

          const patient = await resolveOrCreatePatientAndSession(client, {
            mode,
            targetPatientId,
            demographics: primaryDemo,
            clinicalHistory: mergedHistory,
            channel: "AUTO_EHR_EVAL",
          });

          const documentReceipts: Array<Record<string, unknown>> = [];
          const labReceipts: Array<Record<string, unknown>> = [];
          const allMappedFields: PrepopulatedResponseField[] = [];
          let firstDocId: string | null = null;
          const sourceType = mimeType.toLowerCase().includes("pdf") || /\.pdf$/i.test(fileName)
            ? "UPLOAD_PDF"
            : "UPLOAD_TEXT";

          for (const doc of parsedDocs) {
            const { documentId, deduplicated } = await persistClinicalDocument(
              client,
              patient.id,
              doc,
              sourceType,
              fileName,
            );
            if (!firstDocId) firstDocId = documentId;

            if (doc.category === "Laboratory" && doc.labData) {
              const labSaved = await persistLabResultAndAnalytes(
                client,
                patient.id,
                documentId,
                doc.labData,
              );
              labReceipts.push({
                lab_result_id: labSaved.labResultId,
                panel_name: doc.labData.panelName,
                collection_date: doc.labData.collectionDateDisplay,
                performing_lab: doc.labData.performingLab,
                overall_status: doc.labData.overallStatus,
                is_abnormal: doc.labData.isAbnormal,
                analyte_count: doc.labData.analytes.length,
                abnormal_count: doc.labData.analytes.filter((a) => a.isAbnormal).length,
                analytes: doc.labData.analytes,
                deduplicated: labSaved.deduplicated,
              });
            }

            documentReceipts.push({
              document_id: documentId,
              category: doc.category,
              modality: doc.modality,
              title: doc.title,
              display_date: doc.displayDate,
              laterality: doc.laterality,
              birads: doc.birads,
              breast_density: doc.breastDensity,
              facility: doc.facility,
              clinician: doc.clinician,
              accession_number: doc.accessionNumber,
              is_abnormal: doc.isAbnormal,
              findings: doc.findings,
              recommendation: doc.recommendation,
              biopsy_pathology_correlation: doc.biopsyPathologyCorrelation ?? null,
              pages: `${doc.startPage}-${doc.endPage}`,
              deduplicated,
            });

            const docFields = mapParsedDocumentToResponses(doc);
            for (const f of docFields) {
              if (!allMappedFields.some((x) => x.questionKey === f.questionKey)) {
                allMappedFields.push(f);
              }
            }
          }

          const evalRes = await prepopulateAndEvaluateSession(client, {
            patient,
            fields: allMappedFields,
            sourceDocumentId: firstDocId,
            overwriteExisting,
            autoEvaluate,
          });

          await client.query("COMMIT");

          await writeAuditLog(pool, {
            actor_id: req.actor!.actor_id,
            actor_role: req.actor!.actor_role,
            action: "INGEST_CLINICAL_DOCUMENT",
            resource_type: "patient",
            resource_id: patient.id,
            ip_address: extractIp(req),
            metadata: {
              mode,
              file_name: fileName,
              created_new_patient: patient.created_new,
              documents_parsed: documentReceipts.length,
              labs_parsed: labReceipts.length,
              fields_populated: evalRes.populatedFields.filter((f) => f.applied).length,
              triggered_pathways: evalRes.triggeredPathways.length,
            },
          });

          logger.info("Clinical document ingested and evaluated", {
            patient_id: patient.id,
            documents_parsed: documentReceipts.length,
            fields_populated: evalRes.populatedFields.length,
          });

          res.status(201).json({
            ok: true,
            ingestion_type: "CLINICAL_DOCUMENT",
            patient: {
              id: patient.id,
              mrn: patient.mrn,
              first_name: patient.first_name,
              last_name: patient.last_name,
              dob: patient.dob,
              sex_at_birth: patient.sex_at_birth,
              created_new: patient.created_new,
              session_id: patient.session_id,
              workqueue_item_id: patient.workqueue_item_id,
            },
            extracted_demographics: primaryDemo,
            extracted_history: mergedHistory,
            documents: documentReceipts,
            labs: labReceipts,
            populated_fields: evalRes.populatedFields,
            triggered_pathways: evalRes.triggeredPathways,
          });
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * POST /api/v1/workqueue/ingest/hl7
   * Dedicated HL7 v2.x (SIU, ORM, ORU^R01) endpoint returning standard HL7 ACK.
   */
  router.post(
    "/ingest/hl7",
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const parsedReq = IngestHl7RequestSchema.safeParse(req.body);
        if (!parsedReq.success) {
          res.status(400).json({
            error: "Invalid HL7 payload",
            details: parsedReq.error.flatten().fieldErrors,
          });
          return;
        }

        const result = await executeHl7Ingestion(pool, {
          rawHl7: parsedReq.data.raw_hl7,
          sourceLabel: parsedReq.data.source_label,
          targetPatientId: parsedReq.data.patient_id ?? null,
          actorId: req.actor!.actor_id,
          actorRole: req.actor!.actor_role,
          ipAddress: extractIp(req),
        });

        res.status(result.ok ? 201 : 422).json({
          ingestion_type: "HL7_V2",
          ...result,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/workqueue/ingest/hl7-log
   * Returns recent HL7 v2.x interface receipts and ACK logs.
   */
  router.get(
    "/ingest/hl7-log",
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const rows = await pool.query(
          `SELECT id, message_control_id, message_type, trigger_event, patient_id, mrn,
                  patient_name, source_label, parsed_summary, processing_status, error_detail,
                  ack_message, received_at
           FROM hl7_message_log
           ORDER BY received_at DESC
           LIMIT 50`,
        );
        res.json({ messages: rows.rows });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/workqueue/patients/:patientId/ingestion-summary
   * Returns full biometrics/history profile, structured documents, lab panels & analytes for a patient.
   */
  router.get(
    "/patients/:patientId/ingestion-summary",
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const patientId = req.params.patientId;
        if (!z.string().uuid().safeParse(patientId).success) {
          res.status(400).json({ error: "Invalid patient_id" });
          return;
        }

        const [patRes, docsRes, labsRes, analytesRes] = await Promise.all([
          pool.query(
            `SELECT id, mrn, first_name, last_name, dob::text AS dob, sex_at_birth,
                    phone, email, address, height_display, weight_display, bmi,
                    family_history_summary, family_history_json, surgical_history,
                    medical_history, medications, allergies, genetics_summary,
                    vitals_latest_json, risk_scores_json
             FROM patients WHERE id = $1 LIMIT 1`,
            [patientId],
          ),
          pool.query(
            `SELECT id, source_type, document_category, file_name, modality, title,
                    laterality, facility, clinician, accession_number, birads,
                    breast_density, is_abnormal, indication, findings, recommendation,
                    structured_data_json, document_date, created_at
             FROM clinical_documents
             WHERE patient_id = $1
             ORDER BY document_date DESC NULLS LAST, created_at DESC`,
            [patientId],
          ),
          pool.query(
            `SELECT id, clinical_document_id, collection_date::text AS collection_date,
                    collection_display, report_date::text AS report_date, report_display,
                    panel_name, specimen_source, accession_or_case_id, reference_id,
                    ordering_provider, ordering_clinic, performing_lab, lab_director,
                    overall_status, is_abnormal, summary_text, recommendations, created_at
             FROM lab_results
             WHERE patient_id = $1
             ORDER BY collection_date DESC NULLS LAST, created_at DESC`,
            [patientId],
          ),
          pool.query(
            `SELECT id, lab_result_id, panel_name, category_or_gene, analyte_name,
                    result_value, units, reference_range, abnormal_flag, is_abnormal, notes
             FROM lab_analytes
             WHERE patient_id = $1
             ORDER BY is_abnormal DESC, analyte_name ASC`,
            [patientId],
          ),
        ]);

        if (!patRes.rows[0]) {
          res.status(404).json({ error: "Patient not found" });
          return;
        }

        const analytesByLab = new Map<string, unknown[]>();
        for (const a of analytesRes.rows) {
          const arr = analytesByLab.get(a.lab_result_id) ?? [];
          arr.push(a);
          analytesByLab.set(a.lab_result_id, arr);
        }

        res.json({
          patient: patRes.rows[0],
          documents: docsRes.rows,
          lab_results: labsRes.rows.map((l) => ({
            ...l,
            analytes: analytesByLab.get(l.id) ?? [],
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );
}
