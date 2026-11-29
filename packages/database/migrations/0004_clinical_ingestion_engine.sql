-- Migration: 0004_clinical_ingestion_engine.sql
-- Portable Clinical, Radiology, Lab & HL7 v2.x Ingestion Engine Tables & Extensions

-- 1. Extend patients master profile with extracted biometrics, medical/surgical/family history, medications & allergies
ALTER TABLE patients ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS height_display VARCHAR(40);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS weight_display VARCHAR(40);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS bmi NUMERIC(5,2);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS family_history_summary TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS family_history_json JSONB DEFAULT '[]'::jsonb;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS surgical_history TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS medical_history TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS medications TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS allergies TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS genetics_summary TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS vitals_latest_json JSONB DEFAULT '{}'::jsonb;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS risk_scores_json JSONB DEFAULT '{}'::jsonb;

-- 2. Extend clinical_documents with structured radiology, pathology & clinical note metadata
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS file_name VARCHAR(255);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS modality VARCHAR(80);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS title VARCHAR(255);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS laterality VARCHAR(30);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS facility VARCHAR(200);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS clinician VARCHAR(200);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS accession_number VARCHAR(100);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS birads VARCHAR(80);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS breast_density VARCHAR(100);
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS is_abnormal BOOLEAN DEFAULT FALSE;
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS indication TEXT;
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS findings TEXT;
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS recommendation TEXT;
ALTER TABLE clinical_documents ADD COLUMN IF NOT EXISTS structured_data_json JSONB DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_clinical_documents_patient_date
  ON clinical_documents(patient_id, document_date DESC NULLS LAST, created_at DESC);

-- 3. Laboratory Orders & Panels Header Table
CREATE TABLE IF NOT EXISTS lab_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    clinical_document_id UUID REFERENCES clinical_documents(id) ON DELETE SET NULL,
    collection_date DATE,
    collection_display VARCHAR(60),
    report_date DATE,
    report_display VARCHAR(60),
    panel_name VARCHAR(255) NOT NULL,
    specimen_source VARCHAR(80),
    accession_or_case_id VARCHAR(100),
    reference_id VARCHAR(100),
    ordering_provider VARCHAR(200),
    ordering_clinic VARCHAR(255),
    performing_lab VARCHAR(255),
    lab_director VARCHAR(200),
    overall_status VARCHAR(40) NOT NULL DEFAULT 'FINAL',
    is_abnormal BOOLEAN NOT NULL DEFAULT FALSE,
    summary_text TEXT,
    recommendations TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lab_results_patient
  ON lab_results(patient_id, collection_date DESC NULLS LAST, created_at DESC);

-- 4. Individual Lab Analytes & Genetic Carrier Markers Table
CREATE TABLE IF NOT EXISTS lab_analytes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lab_result_id UUID NOT NULL REFERENCES lab_results(id) ON DELETE CASCADE,
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    collection_date DATE,
    panel_name VARCHAR(255),
    category_or_gene VARCHAR(120),
    analyte_name VARCHAR(255) NOT NULL,
    result_value TEXT NOT NULL,
    units VARCHAR(60),
    reference_range VARCHAR(120),
    abnormal_flag VARCHAR(30) NOT NULL DEFAULT 'NORMAL',
    is_abnormal BOOLEAN NOT NULL DEFAULT FALSE,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lab_analytes_result ON lab_analytes(lab_result_id);
CREATE INDEX IF NOT EXISTS idx_lab_analytes_patient ON lab_analytes(patient_id, is_abnormal);

-- 5. HL7 v2.x Interface Log (MSH-10 Idempotency & Audit Trail)
CREATE TABLE IF NOT EXISTS hl7_message_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    message_control_id VARCHAR(128) UNIQUE NOT NULL,
    message_type VARCHAR(30) NOT NULL,
    trigger_event VARCHAR(30),
    patient_id UUID REFERENCES patients(id) ON DELETE SET NULL,
    mrn VARCHAR(100),
    patient_name VARCHAR(200),
    source_label VARCHAR(120) NOT NULL DEFAULT 'UI_UPLOAD',
    parsed_summary TEXT,
    processing_status VARCHAR(30) NOT NULL DEFAULT 'PROCESSED',
    error_detail TEXT,
    ack_message TEXT,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hl7_message_log_received ON hl7_message_log(received_at DESC);
