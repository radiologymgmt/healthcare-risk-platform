"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  HeartPulse,
  Link2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  UserPlus,
  Users,
} from "lucide-react";

export interface IngestTargetPatientOption {
  id: string;
  workqueue_item_id: string;
  mrn: string | null;
  first_name: string;
  last_name: string;
  dob: string;
}

interface IngestionResponse {
  ok: boolean;
  ingestion_type?: "CLINICAL_DOCUMENT" | "HL7_V2";
  error?: string;
  patient?: {
    id: string;
    mrn: string;
    first_name: string;
    last_name: string;
    dob: string;
    sex_at_birth: string;
    created_new: boolean;
    session_id: string;
    workqueue_item_id: string;
  };
  extracted_demographics?: {
    patientName: string;
    mrn: string;
    dob: string;
    age: string;
    sex: string;
    phone: string;
    email: string;
    address: string;
    heightDisplay: string;
    weightDisplay: string;
    bmi: string;
    vitals: { bp?: string; hr?: string; temp?: string; spo2?: string };
  };
  extracted_history?: {
    familyHistorySummary: string;
    surgicalHistory: string;
    medicalHistory: string;
    medications: string;
    allergies: string;
    geneticsSummary: string;
    riskScores: Record<string, string>;
  };
  documents?: Array<{
    document_id: string;
    category: string;
    modality: string;
    title: string;
    display_date: string;
    laterality: string;
    birads: string;
    breast_density: string;
    facility: string;
    clinician: string;
    accession_number: string;
    is_abnormal: boolean;
    findings: string;
    recommendation: string;
    biopsy_pathology_correlation?: {
      correlatedDocTitle: string;
      correlatedDate: string;
      dayDelta: number;
      pathologyFindings: string;
    } | null;
    pages: string;
    deduplicated: boolean;
  }>;
  labs?: Array<{
    lab_result_id: string;
    panel_name: string;
    collection_date: string;
    performing_lab: string;
    overall_status: string;
    is_abnormal: boolean;
    analyte_count: number;
    abnormal_count: number;
    analytes: Array<{
      categoryOrGene: string;
      analyteName: string;
      resultValue: string;
      units: string;
      referenceRange: string;
      abnormalFlag: string;
      isAbnormal: boolean;
    }>;
  }>;
  populated_fields?: Array<{
    question_key: string;
    answer_value: unknown;
    provenance: string;
    confidence_score: number;
    source_excerpt: string;
    applied: boolean;
  }>;
  triggered_pathways?: Array<{
    rule_code: string;
    display_name: string;
    specialty: string;
    acuity_level: string;
    calculated_score: number | null;
    recommended_intervention: string;
    cpt_codes: string[];
    icd10_codes: string[];
  }>;
  // HL7-specific response fields
  processed_count?: number;
  duplicate_count?: number;
  ack_message?: string;
  receipts?: Array<{
    message_control_id: string;
    message_type: string;
    status: string;
    patient_id?: string;
    workqueue_item_id?: string;
    mrn?: string;
    patient_name?: string;
    created_new_patient?: boolean;
    summary?: string;
    populated_count?: number;
    triggered_count?: number;
  }>;
}

interface Hl7LogRow {
  id: string;
  message_control_id: string;
  message_type: string;
  mrn: string | null;
  patient_name: string | null;
  source_label: string;
  parsed_summary: string | null;
  processing_status: string;
  ack_message: string | null;
  received_at: string;
}

const SAMPLE_BREAST_PACKET = `--- PAGE 1 ---
Patient Name: BENNETT, RACHEL
MRN: SYN-BR-44210
Date of Birth: 05/21/1975
Sex: Female
Phone: (516) 555-0188
Email: rachel.bennett.synthetic@example.org
Address: 420 Park Ave, Huntington, NY 11743
Height: 5 ft 6 in
Weight: 146 lbs
BP: 136/82  HR: 72
Study Date: 11/12/2025
Exam Description: Bilateral Screening Digital Breast Tomosynthesis Mammogram & Stereotactic Biopsy
Facility: RadManagement Synthetic Breast Center
Interpreting Radiologist: Dr. Laura Vance, MD
Accession No: ACC-MAM-90211
FAMILY HISTORY: Mother: breast cancer at age 44; Sister: ovarian cancer at age 47
PAST MEDICAL HISTORY: Hypertension, Hyperlipidemia
PAST SURGICAL HISTORY: Prior benign breast biopsy (2021)
REPRODUCTIVE HISTORY: Menarche at age 11; First live birth at age 32
CURRENT MEDICATIONS: Lisinopril 10 mg daily, Aspirin 81 mg daily
ALLERGIES: Penicillin (rash)
FINDINGS: The breasts are extremely dense, which lowers the sensitivity of mammography. Grouped calcifications in the upper outer quadrant of the right breast sampled via stereotactic core needle biopsy.
IMPRESSION: BI-RADS Category O - Incomplete: Additional diagnostic breast MRI and pathology correlation recommended.
--- PAGE 2 ---
SURGICAL PATHOLOGY REPORT
Patient Name: RACHEL BENNETT
MRN: SYN-BR-44210
Date of Service: 11/15/2025
Accession No: PATH-2025-4410
Pathologist: Dr. Martin Lin, MD
FINAL PATHOLOGIC DIAGNOSIS: Right breast stereotactic core biopsy demonstrates Atypical Ductal Hyperplasia (ADH) and focal Lobular Carcinoma In Situ (LCIS). Negative for invasive carcinoma.`;

const SAMPLE_LAB_GENETICS_PACKET = `--- PAGE 1 ---
LABORATORY REPORT
Patient Name: SULLIVAN, DAVID
MRN: SYN-LAB-77102
Date of Birth: 09/14/1964
Sex: Male
Phone: (631) 555-0139
Height: 5 ft 10 in
Weight: 214 lbs
BP: 148/92  HR: 78
Panel Name: Comprehensive Cardiometabolic, Renal & Hepatic Panel
Performing Lab: Quest Diagnostics
Specimen Collection Date/Time: 11/18/2025 08:10 AM
Report Date: 11/19/2025
Accession No: QST-884120
Ordering Physician: Dr. Elena Torres, MD
PAST MEDICAL HISTORY: Type 2 Diabetes, Hypertension
SOCIAL HISTORY: Former smoker, 32 pack-years
Hemoglobin A1c | 7.6 | % | 4.0 - 5.6 | H
LDL Cholesterol | 194 | mg/dL | < 100 | H
HDL Cholesterol | 38 | mg/dL | > 40 | L
Total Cholesterol | 268 | mg/dL | < 200 | H
eGFR | 52 | mL/min | >= 60 | L
UACR | 64 | mg/g | < 30 | H
AST | 68 | U/L | 10 - 40 | H
ALT | 54 | U/L | 9 - 46 | H
Platelets | 132 | 10^9/L | 150 - 400 | L
Total PSA | 5.2 | ng/mL | 0.0 - 4.0 | H
--- PAGE 2 ---
CARRIER SCREENING REPORT
Case File ID: NATERA-77102-A
Patient Name: DAVID SULLIVAN
Sample Collected: 11/18/2025
Performing Lab: Natera, Inc.
CONDITIONS SCREENED
Autosomal Recessive
Alpha-Thalassemia (HBA1/HBA2) negative
Cystic Fibrosis (CFTR) negative
Spinal Muscular Atrophy (SMN1)
negative (2 copies detected)
--- PAGE 3 ---
Patient Name: DAVID SULLIVAN
Case File ID: NATERA-77102-A
Page 2 of 2
X-Linked
Fragile X Syndrome (FMR1)
negative (30 CGG repeats)`;

function buildSampleHl7Batch(): string {
  const suffix = Date.now().toString().slice(-5);
  return [
    `MSH|^~\\&|QUEST_LAB|NY_CLINIC|RADMGMT_HRP|WORKQUEUE|20251128091500||ORU^R01|MSG-ORU-${suffix}|P|2.5.1`,
    `PID|1||SYN-HL7-${suffix}^^^MRN||MORALES^CARLOS||19610822|M|||88 Oak St^^Garden City^NY^11530||(516)555-0177`,
    `OBR|1|ORD-${suffix}|FIL-${suffix}|CARDIO^Cardiometabolic & Prostate Lab Panel|||20251128080000|||||||||4421^PATEL^ANITA`,
    `OBX|1|NM|PSA^Total PSA||5.8|ng/mL|0.0-4.0|H|||F`,
    `OBX|2|NM|LDL^LDL Cholesterol||198|mg/dL|<100|H|||F`,
    `OBX|3|NM|A1C^Hemoglobin A1c||7.1|%|4.0-5.6|H|||F`,
    `OBX|4|NM|EGFR^eGFR||55|mL/min|>=60|L|||F`,
    `NTE|1|L|Elevated PSA and LDL cholesterol; recommend multiparametric prostate MRI and cardiovascular risk consultation.`,
    `MSH|^~\\&|EPIC_SCHED|NY_IMAGING|RADMGMT_HRP|CALENDAR|20251128092000||SIU^S12|MSG-SIU-${suffix}|P|2.5.1`,
    `SCH|SIU-${suffix}|SIU-${suffix}|||||RISK_REVIEW_CONSULT^Preventive Risk Review Consult||||^^^20261205140000||||||||||||||BOOKED`,
    `PID|1||SYN-HL7-${suffix}^^^MRN||MORALES^CARLOS||19610822|M`,
    `AIS|1||72197^Multiparametric Prostate MRI & Risk Review`,
  ].join("\n");
}

interface DocumentIngestionPanelProps {
  patients: IngestTargetPatientOption[];
  initialMode?: "create_or_match" | "attach_to_patient";
  initialPatientId?: string | null;
  onIngested: (workqueueItemId?: string) => Promise<void>;
  onOpenPatientInWorkqueue: (workqueueItemId: string) => void;
}

export function DocumentIngestionPanel({
  patients,
  initialMode = "create_or_match",
  initialPatientId = null,
  onIngested,
  onOpenPatientInWorkqueue,
}: DocumentIngestionPanelProps) {
  const [mode, setMode] = useState<"create_or_match" | "attach_to_patient">(initialMode);
  const [selectedPatientId, setSelectedPatientId] = useState<string>(initialPatientId ?? "");
  const [overwriteExisting, setOverwriteExisting] = useState(false);

  const [fileName, setFileName] = useState("");
  const [mimeType, setMimeType] = useState("text/plain");
  const [base64Data, setBase64Data] = useState<string | null>(null);
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(0);
  const [rawText, setRawText] = useState("");
  const [dragActive, setDragActive] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<IngestionResponse | null>(null);

  const [hl7Logs, setHl7Logs] = useState<Hl7LogRow[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMode(initialMode);
    if (initialPatientId) {
      setSelectedPatientId(initialPatientId);
    }
  }, [initialMode, initialPatientId]);

  const loadHl7Log = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await fetch("/api/provider/ingest/hl7-log", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { messages?: Hl7LogRow[] };
        setHl7Logs(data.messages ?? []);
      }
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  useEffect(() => {
    void loadHl7Log();
  }, [loadHl7Log]);

  function handleFileSelected(file: File | null) {
    if (!file) return;
    setError(null);
    setReceipt(null);
    setFileName(file.name);
    setMimeType(file.type || "application/octet-stream");
    setFileSizeBytes(file.size);

    const isTextLike =
      file.type.startsWith("text/") || /\.(txt|md|csv|hl7|msg|json|xml)$/i.test(file.name);

    const reader = new FileReader();
    if (isTextLike) {
      reader.onload = () => {
        setRawText(typeof reader.result === "string" ? reader.result : "");
        setBase64Data(null);
      };
      reader.readAsText(file);
    } else {
      reader.onload = () => {
        const dataUrl = typeof reader.result === "string" ? reader.result : "";
        setBase64Data(dataUrl);
        setRawText("");
      };
      reader.readAsDataURL(file);
    }
  }

  function loadSyntheticSample(kind: "breast" | "labs" | "hl7") {
    setError(null);
    setReceipt(null);
    setBase64Data(null);
    setFileSizeBytes(0);
    if (kind === "breast") {
      setFileName("Bennett_Rachel_Mammogram_Pathology_Packet.txt");
      setMimeType("text/plain");
      setRawText(SAMPLE_BREAST_PACKET);
    } else if (kind === "labs") {
      setFileName("Sullivan_David_Quest_Natera_Labs.txt");
      setMimeType("text/plain");
      setRawText(SAMPLE_LAB_GENETICS_PACKET);
    } else {
      setFileName("HL7_ORU_SIU_Batch.hl7");
      setMimeType("application/hl7-v2");
      setRawText(buildSampleHl7Batch());
    }
  }

  async function handleIngestSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setReceipt(null);

    if (mode === "attach_to_patient" && !selectedPatientId) {
      setError("Please select an existing patient to attach this document to.");
      return;
    }
    if (!base64Data && rawText.trim().length < 15) {
      setError("Upload a PDF/text/HL7 file or paste clinical report content before ingesting.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/provider/ingest/document", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          patient_id: mode === "attach_to_patient" ? selectedPatientId : null,
          file_name: fileName || "Clinical_Report.txt",
          mime_type: mimeType || "text/plain",
          base64_data: base64Data ?? undefined,
          raw_text: base64Data ? undefined : rawText,
          overwrite_existing_answers: overwriteExisting,
          auto_evaluate: true,
        }),
      });
      const data = (await res.json()) as IngestionResponse;
      if (!res.ok || !data.ok) {
        setError(data.error ?? "Document ingestion failed. Please check the file format.");
        return;
      }

      setReceipt(data);
      const targetWqId =
        data.patient?.workqueue_item_id ??
        data.receipts?.find((r) => r.workqueue_item_id)?.workqueue_item_id;
      await onIngested(targetWqId);
      await loadHl7Log();
    } catch {
      setError("Network error while ingesting clinical document.");
    } finally {
      setSubmitting(false);
    }
  }

  const targetWqIdForOpen =
    receipt?.patient?.workqueue_item_id ??
    receipt?.receipts?.find((r) => r.workqueue_item_id)?.workqueue_item_id;

  return (
    <div className="space-y-5">
      {/* Banner Header */}
      <div className="rounded-xl border border-[var(--border)] bg-white p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--teal-soft)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--teal-dark)]">
            <Sparkles className="h-3.5 w-3.5" />
            Clinical, Radiology, Laboratory &amp; HL7 v2.x Ingestion Engine
          </div>
          <h2 className="text-lg font-bold text-[var(--navy)]">
            Upload Clinical Documents to Create or Pre-Populate a Patient Chart
          </h2>
          <p className="text-xs text-[var(--muted)] max-w-3xl">
            Upload multi-page PDFs, radiology/pathology reports, Quest/LabCorp/Natera genetic lab
            panels, office visit notes, or HL7 v2.x (<code>SIU</code>, <code>ORM</code>,{" "}
            <code>ORU^R01</code>) messages. Extracted demographics, biometrics, medical/family
            history, imaging findings, and lab analytes automatically pre-populate the 69-model
            clinical risk engine with source provenance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[var(--navy)]">
          <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--teal)]" />
            BI-RADS O→0 · Biopsy↔Pathology Match · MSH-10 Dedup
          </span>
        </div>
      </div>

      {/* Main 2-Column Layout: Left Upload Form + Right Extraction Receipt & HL7 Log */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: Upload & Mode Form */}
        <form
          onSubmit={(e) => void handleIngestSubmit(e)}
          className="lg:col-span-5 rounded-xl border border-[var(--border)] bg-white p-5 shadow-xs space-y-4"
        >
          {/* Mode Toggle */}
          <div className="space-y-1.5">
            <span className="text-xs font-bold text-[var(--navy)] uppercase tracking-wide">
              1. Destination Mode
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                id="ingest-mode-create"
                type="button"
                onClick={() => setMode("create_or_match")}
                className={`rounded-lg border p-3 text-left transition-all cursor-pointer ${
                  mode === "create_or_match"
                    ? "border-[var(--navy)] bg-[var(--navy)] text-white shadow-xs"
                    : "border-[var(--border)] bg-[var(--bg)]/50 text-[var(--navy)] hover:border-[var(--teal)]"
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <UserPlus className="h-3.5 w-3.5 shrink-0" />
                  Create / Auto-Match Patient
                </div>
                <p
                  className={`text-[11px] mt-0.5 ${
                    mode === "create_or_match" ? "text-slate-200" : "text-[var(--muted)]"
                  }`}
                >
                  Creates a new chart or matches by MRN / Name + DOB
                </p>
              </button>

              <button
                id="ingest-mode-attach"
                type="button"
                onClick={() => setMode("attach_to_patient")}
                className={`rounded-lg border p-3 text-left transition-all cursor-pointer ${
                  mode === "attach_to_patient"
                    ? "border-[var(--navy)] bg-[var(--navy)] text-white shadow-xs"
                    : "border-[var(--border)] bg-[var(--bg)]/50 text-[var(--navy)] hover:border-[var(--teal)]"
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Users className="h-3.5 w-3.5 shrink-0" />
                  Add to Existing Patient
                </div>
                <p
                  className={`text-[11px] mt-0.5 ${
                    mode === "attach_to_patient" ? "text-slate-200" : "text-[var(--muted)]"
                  }`}
                >
                  Pre-populate &amp; re-score an existing patient chart
                </p>
              </button>
            </div>
          </div>

          {/* Patient Picker when Attaching */}
          {mode === "attach_to_patient" && (
            <div className="space-y-1.5">
              <label
                htmlFor="ingest-patient-select"
                className="block text-xs font-bold text-[var(--navy)]"
              >
                Select Patient Chart *
              </label>
              <select
                id="ingest-patient-select"
                required
                value={selectedPatientId}
                onChange={(e) => setSelectedPatientId(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs text-[var(--navy)]"
              >
                <option value="">-- Choose a patient from Workqueue --</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.last_name}, {p.first_name} — MRN: {p.mrn ?? "N/A"} (DOB: {p.dob})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* File Dropzone */}
          <div className="space-y-1.5">
            <span className="text-xs font-bold text-[var(--navy)] uppercase tracking-wide">
              2. Upload Document or HL7 File
            </span>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const dropped = e.dataTransfer.files?.[0] ?? null;
                handleFileSelected(dropped);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`rounded-xl border-2 border-dashed p-5 text-center cursor-pointer transition-colors ${
                dragActive
                  ? "border-[var(--teal)] bg-[var(--teal-soft)]/50"
                  : "border-slate-300 bg-[var(--bg)]/50 hover:border-[var(--teal)]"
              }`}
            >
              <input
                ref={fileInputRef}
                id="ingest-file-input"
                type="file"
                accept=".pdf,.txt,.md,.csv,.hl7,.msg,application/pdf,text/plain"
                className="hidden"
                onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
              />
              <Upload className="h-6 w-6 text-[var(--teal)] mx-auto mb-1.5" />
              <p className="text-xs font-bold text-[var(--navy)]">
                Drop PDF, Clinical Note, Lab Report, or HL7 (.hl7) file here
              </p>
              <p className="text-[11px] text-[var(--muted)] mt-0.5">
                Supports multi-page PDF packets, Quest/LabCorp/Natera reports, radiology reports,
                and HL7 v2.x batches
              </p>
              {fileName && (
                <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-white border border-[var(--teal)]/40 px-3 py-1 text-[11px] font-semibold text-[var(--navy)]">
                  <FileText className="h-3.5 w-3.5 text-[var(--teal)]" />
                  {fileName}
                  {fileSizeBytes > 0 && ` (${Math.max(1, Math.round(fileSizeBytes / 1024))} KB)`}
                </div>
              )}
            </div>
          </div>

          {/* Synthetic Sample Loader Buttons */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-bold text-[var(--muted)] uppercase tracking-wide">
              Quick-Load Synthetic Demo Samples (Zero PHI):
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                id="sample-breast-btn"
                type="button"
                onClick={() => loadSyntheticSample("breast")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--navy)] cursor-pointer"
              >
                <FileText className="h-3 w-3 text-[var(--teal)]" />
                Breast Mammo + Pathology
              </button>
              <button
                id="sample-labs-btn"
                type="button"
                onClick={() => loadSyntheticSample("labs")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--navy)] cursor-pointer"
              >
                <FlaskConical className="h-3 w-3 text-[var(--teal)]" />
                Quest + Natera Lab Panel
              </button>
              <button
                id="sample-hl7-btn"
                type="button"
                onClick={() => loadSyntheticSample("hl7")}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--navy)] cursor-pointer"
              >
                <FileCode2 className="h-3 w-3 text-[var(--teal)]" />
                HL7 ORU^R01 + SIU^S12
              </button>
            </div>
          </div>

          {/* Direct Paste Box */}
          <div className="space-y-1">
            <label htmlFor="ingest-raw-text" className="block text-xs font-bold text-[var(--navy)]">
              3. Or Paste Clinical Text / HL7 v2.x Payload Directly
            </label>
            <textarea
              id="ingest-raw-text"
              rows={7}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                if (e.target.value.trim()) setBase64Data(null);
              }}
              placeholder="Paste radiology report, lab results, office visit note, or HL7 v2.x MSH|... message here..."
              className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs font-mono text-[var(--navy)] focus:outline-none focus:ring-2 focus:ring-[var(--teal)]"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={overwriteExisting}
              onChange={(e) => setOverwriteExisting(e.target.checked)}
              className="h-4 w-4 accent-[var(--teal)]"
            />
            <span>Overwrite existing manually entered or clinician-corrected answers</span>
          </label>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-700 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            id="ingest-submit-btn"
            type="submit"
            disabled={submitting}
            className="w-full h-11 rounded-xl bg-[var(--navy)] hover:bg-[#133b66] text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {submitting ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                Parsing Document, Pre-Populating Chart &amp; Running 69 Models...
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {mode === "attach_to_patient"
                  ? "Ingest Document & Pre-Populate Selected Patient"
                  : "Ingest Document, Create / Match Patient & Evaluate Risk"}
              </>
            )}
          </button>
        </form>

        {/* RIGHT: Live Extraction Receipt + Recent HL7 Log */}
        <div className="lg:col-span-7 space-y-4">
          {!receipt ? (
            <div className="rounded-xl border border-[var(--border)] bg-white p-6 shadow-xs space-y-4">
              <h3 className="text-sm font-bold text-[var(--navy)]">
                What the Clinical Ingestion Engine Automatically Extracts &amp; Pre-Populates
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/50 p-3 space-y-1">
                  <p className="font-bold text-[var(--navy)] flex items-center gap-1.5">
                    <HeartPulse className="h-3.5 w-3.5 text-[var(--teal)]" />
                    1. Demographics &amp; Biometrics
                  </p>
                  <p className="text-[var(--muted)]">
                    Name, DOB (MM-DD-YYYY), Age, Sex, MRN, Phone/Email, Address, Height (ft/in &amp;
                    cm), Weight (lbs &amp; kg), Auto-BMI, and Vitals (BP, HR, Temp, SpO2).
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/50 p-3 space-y-1">
                  <p className="font-bold text-[var(--navy)] flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-[var(--teal)]" />
                    2. Medical, Surgical &amp; Family History
                  </p>
                  <p className="text-[var(--muted)]">
                    PMH, PSH, Allergies, Medications, Social/Smoking, Reproductive history, Genetics
                    (BRCA/Lynch/Natera), and structured Family History pedigree counts &amp; ages.
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/50 p-3 space-y-1">
                  <p className="font-bold text-[var(--navy)] flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5 text-[var(--teal)]" />
                    3. Radiology &amp; Pathology Correlation
                  </p>
                  <p className="text-[var(--muted)]">
                    Mammogram, US, MRI, CT, PET, X-Ray, DEXA, Biopsy, BI-RADS (O→0 normalized),
                    Breast Density, Lung-RADS, TI-RADS, and Date-Matched Biopsy↔Pathology links.
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/50 p-3 space-y-1">
                  <p className="font-bold text-[var(--navy)] flex items-center gap-1.5">
                    <FlaskConical className="h-3.5 w-3.5 text-[var(--teal)]" />
                    4. Labs, Carrier Panels &amp; HL7 v2.x
                  </p>
                  <p className="text-[var(--muted)]">
                    Multi-page running-header coalescing, every analyte/gene + out-of-range flags,
                    plus real-time HL7 <code>SIU</code>, <code>ORM</code> &amp; <code>ORU^R01</code>{" "}
                    routing with <code>MSH-10</code> dedup &amp; <code>ACK</code>.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--teal)]/60 bg-white p-5 shadow-xs space-y-4">
              {/* Receipt Banner */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 px-2.5 py-0.5 text-[11px] font-bold">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {receipt.ingestion_type === "HL7_V2"
                        ? `HL7 v2.x Processed (${receipt.processed_count ?? 0} msg, ${receipt.duplicate_count ?? 0} deduped)`
                        : receipt.patient?.created_new
                          ? "New Patient Created & Evaluated"
                          : "Existing Patient Pre-Populated & Re-Evaluated"}
                    </span>
                  </div>
                  {receipt.patient && (
                    <h3 className="text-base font-bold text-[var(--navy)]">
                      {receipt.patient.first_name} {receipt.patient.last_name}{" "}
                      <span className="font-mono text-xs font-normal text-[var(--muted)]">
                        · MRN {receipt.patient.mrn} · DOB {receipt.patient.dob} ·{" "}
                        {receipt.patient.sex_at_birth}
                      </span>
                    </h3>
                  )}
                </div>

                {targetWqIdForOpen && (
                  <button
                    id="open-ingested-patient-btn"
                    type="button"
                    onClick={() => onOpenPatientInWorkqueue(targetWqIdForOpen)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--teal)] hover:bg-[var(--teal-dark)] text-white px-3.5 py-2 text-xs font-bold cursor-pointer"
                  >
                    Open Patient in Workqueue
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* HL7 Receipt + ACK */}
              {receipt.ingestion_type === "HL7_V2" && (
                <div className="space-y-3">
                  <div className="space-y-2">
                    {(receipt.receipts ?? []).map((r) => (
                      <div
                        key={r.message_control_id}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <p className="font-bold text-[var(--navy)]">
                            {r.message_type} · Control ID{" "}
                            <span className="font-mono">{r.message_control_id}</span>
                          </p>
                          <p className="text-[var(--muted)] mt-0.5">{r.summary}</p>
                        </div>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-100 text-teal-900">
                          {r.status}
                        </span>
                      </div>
                    ))}
                  </div>
                  {receipt.ack_message && (
                    <div className="space-y-1">
                      <p className="text-[11px] font-bold uppercase text-[var(--muted)]">
                        Generated Standard HL7 v2.5.1 ACK Response
                      </p>
                      <pre className="rounded-lg bg-slate-900 text-emerald-300 p-3 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap">
                        {receipt.ack_message.replace(/\r/g, "\n")}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {/* Demographics & History Summary */}
              {receipt.extracted_demographics && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/50 p-3 space-y-1">
                    <p className="font-bold text-[var(--navy)]">Extracted Biometrics &amp; Vitals</p>
                    <p className="text-slate-700">
                      Height: <strong>{receipt.extracted_demographics.heightDisplay || "—"}</strong>{" "}
                      · Weight: <strong>{receipt.extracted_demographics.weightDisplay || "—"}</strong>{" "}
                      · BMI: <strong>{receipt.extracted_demographics.bmi || "—"}</strong>
                    </p>
                    <p className="text-slate-700">
                      BP: <strong>{receipt.extracted_demographics.vitals?.bp || "—"}</strong> · HR:{" "}
                      <strong>{receipt.extracted_demographics.vitals?.hr || "—"}</strong>
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/50 p-3 space-y-1">
                    <p className="font-bold text-[var(--navy)]">Extracted Medical &amp; Family History</p>
                    <p className="text-slate-700">
                      Family:{" "}
                      <strong>{receipt.extracted_history?.familyHistorySummary || "—"}</strong>
                    </p>
                    <p className="text-slate-700">
                      PMH: <strong>{receipt.extracted_history?.medicalHistory || "—"}</strong>
                    </p>
                  </div>
                </div>
              )}

              {/* Parsed Documents (with Biopsy<->Pathology Correlation) */}
              {receipt.documents && receipt.documents.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--muted)]">
                    Parsed Clinical Documents ({receipt.documents.length})
                  </h4>
                  {receipt.documents.map((doc) => (
                    <div
                      key={doc.document_id}
                      className="rounded-lg border border-[var(--border)] p-3 text-xs space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-[var(--navy)]">{doc.title}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 text-[10px] font-bold">
                            {doc.category} · {doc.modality}
                          </span>
                          {doc.birads && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 border border-amber-300 text-[10px] font-bold">
                              {doc.birads}
                            </span>
                          )}
                          {doc.breast_density && (
                            <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-900 text-[10px] font-semibold">
                              {doc.breast_density}
                            </span>
                          )}
                          {doc.is_abnormal && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-900 text-[10px] font-bold">
                              ABNORMAL
                            </span>
                          )}
                        </div>
                      </div>
                      {doc.findings && (
                        <p className="text-slate-700 leading-relaxed">{doc.findings.slice(0, 320)}</p>
                      )}
                      {doc.biopsy_pathology_correlation && (
                        <div className="rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-[11px] text-teal-950 flex items-start gap-1.5">
                          <Link2 className="h-3.5 w-3.5 text-teal-700 shrink-0 mt-0.5" />
                          <span>
                            <strong>Biopsy ↔ Pathology Correlated</strong> (
                            {doc.biopsy_pathology_correlation.dayDelta} day delta):{" "}
                            {doc.biopsy_pathology_correlation.correlatedDocTitle} —{" "}
                            {doc.biopsy_pathology_correlation.pathologyFindings}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Extracted Lab Panels & Analytes Table */}
              {receipt.labs && receipt.labs.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--muted)]">
                    Extracted Laboratory &amp; Genetic Analytes ({receipt.labs.length} Panel
                    {receipt.labs.length > 1 ? "s" : ""})
                  </h4>
                  {receipt.labs.map((lab) => (
                    <div
                      key={lab.lab_result_id}
                      className="rounded-lg border border-[var(--border)] overflow-hidden"
                    >
                      <div className="px-3 py-2 bg-[var(--bg)] border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-[var(--navy)]">
                          {lab.panel_name} ({lab.collection_date})
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            lab.is_abnormal
                              ? "bg-rose-100 text-rose-900"
                              : "bg-emerald-100 text-emerald-900"
                          }`}
                        >
                          {lab.analyte_count} Analytes · {lab.abnormal_count} Abnormal
                        </span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-50 text-[var(--navy)] border-b border-[var(--border)]">
                              <th className="py-1.5 px-3 font-bold">Analyte / Gene</th>
                              <th className="py-1.5 px-3 font-bold">Result</th>
                              <th className="py-1.5 px-3 font-bold">Ref Range</th>
                              <th className="py-1.5 px-3 font-bold">Flag</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {lab.analytes.map((a, idx) => (
                              <tr key={`${a.analyteName}-${idx}`}>
                                <td className="py-1.5 px-3 font-medium text-[var(--navy)]">
                                  {a.analyteName}
                                </td>
                                <td className="py-1.5 px-3 font-mono">
                                  {a.resultValue} {a.units}
                                </td>
                                <td className="py-1.5 px-3 text-[var(--muted)]">
                                  {a.referenceRange || "—"}
                                </td>
                                <td className="py-1.5 px-3">
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                      a.isAbnormal
                                        ? "bg-rose-100 text-rose-900"
                                        : "bg-emerald-100 text-emerald-900"
                                    }`}
                                  >
                                    {a.abnormalFlag}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Auto-Populated Risk Assessment Fields */}
              {receipt.populated_fields && receipt.populated_fields.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--muted)]">
                    Auto-Populated Assessment Fields ({receipt.populated_fields.length})
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {receipt.populated_fields.map((f) => (
                      <div
                        key={f.question_key}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/40 p-2.5 text-xs space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-[11px] text-[var(--navy)]">
                            {f.question_key}
                          </span>
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--teal-soft)] text-[var(--teal-dark)]">
                            {String(f.answer_value)}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--muted)] truncate" title={f.source_excerpt}>
                          {f.source_excerpt}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Triggered Risk Pathways */}
              {receipt.triggered_pathways && receipt.triggered_pathways.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--muted)] flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-[var(--teal)]" />
                    Immediately Triggered Clinical Risk Pathways ({receipt.triggered_pathways.length})
                  </h4>
                  <div className="space-y-1.5">
                    {receipt.triggered_pathways.map((pw) => (
                      <div
                        key={pw.rule_code}
                        className="rounded-lg border border-amber-200 bg-amber-50/60 p-2.5 text-xs flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <p className="font-bold text-[var(--navy)]">
                            {pw.display_name}{" "}
                            <span className="font-normal text-[var(--muted)]">
                              ({pw.specialty})
                            </span>
                          </p>
                          <p className="text-[11px] text-slate-700">{pw.recommended_intervention}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {pw.cpt_codes.map((c) => (
                            <span
                              key={c}
                              className="px-1.5 py-0.5 rounded bg-white border border-slate-300 font-mono text-[10px] font-bold text-[var(--navy)]"
                            >
                              CPT {c}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Recent HL7 v2.x Interface Log */}
          <div className="rounded-xl border border-[var(--border)] bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--navy)] flex items-center gap-1.5">
                <FileSpreadsheet className="h-4 w-4 text-[var(--teal)]" />
                HL7 v2.x Interface Audit Log (MSH-10 Idempotency — {hl7Logs.length})
              </h3>
              <button
                type="button"
                onClick={() => void loadHl7Log()}
                disabled={loadingLogs}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--teal-dark)] hover:underline cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${loadingLogs ? "animate-spin" : ""}`} />
                Refresh Log
              </button>
            </div>
            {hl7Logs.length === 0 ? (
              <p className="text-xs text-[var(--muted)]">
                No HL7 v2.x messages ingested yet. Load the{" "}
                <strong>HL7 ORU^R01 + SIU^S12</strong> sample on the left or POST directly to{" "}
                <code>/api/v1/ingestion/hl7</code>.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-slate-50 text-[var(--navy)]">
                      <th className="py-1.5 px-2.5 font-bold">MSH-10 ID</th>
                      <th className="py-1.5 px-2.5 font-bold">Type</th>
                      <th className="py-1.5 px-2.5 font-bold">Patient / MRN</th>
                      <th className="py-1.5 px-2.5 font-bold">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)] text-[11px]">
                    {hl7Logs.slice(0, 8).map((row) => (
                      <tr key={row.id}>
                        <td className="py-1.5 px-2.5 font-mono text-[var(--navy)]">
                          {row.message_control_id}
                        </td>
                        <td className="py-1.5 px-2.5 font-semibold">{row.message_type}</td>
                        <td className="py-1.5 px-2.5">
                          {row.patient_name ?? "—"} ({row.mrn ?? "—"})
                        </td>
                        <td className="py-1.5 px-2.5 text-[var(--muted)]">
                          {row.parsed_summary ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
