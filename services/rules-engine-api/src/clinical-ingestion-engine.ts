/**
 * ============================================================================
 * PORTABLE CLINICAL, RADIOLOGY, LAB & HL7 v2.x INGESTION ENGINE
 * ============================================================================
 * Native TypeScript port & enterprise upgrade of Clinical_Ingestion_Engine.gs.
 * Extracts, normalizes, and maps into the 69-model Clinical Rules Engine:
 *   1. Patient Demographics & Biometrics (Name, DOB, Age, Sex, MRN, Contact,
 *      Address, Height ft/in & cm, Weight lbs & kg, Computed BMI, Vitals)
 *   2. Medical, Surgical, Social, Reproductive & Structured Family History
 *   3. Radiology & Imaging Reports (Mammogram, US, MRI, CT, PET, X-Ray, DEXA,
 *      Biopsy, Laterality, Density, BI-RADS O->0, Lung-RADS, TI-RADS, Findings,
 *      Impressions, Recommendations, Date-Matched Biopsy<->Pathology correlation)
 *   4. Laboratory & Genetic Carrier Reports (Multi-page running-header coalescing,
 *      Natera Horizon, Quest, LabCorp, Urinalysis/Chemistry, Analytes & Abnormal Flags)
 *   5. Clinical Visit & Operative Notes (CC, HPI, Vitals, Exam, A&P, Clinician/Facility)
 *   6. HL7 v2.x Interface Router (SIU, ORM, ORU^R01) with MSH-10 deduplication
 *      and standard HL7 v2.5.1 ACK generation
 * ============================================================================
 */

import { extractText } from "unpdf";

export type DocumentCategory =
  | "Laboratory"
  | "Radiology"
  | "Pathology"
  | "Risk Assessment"
  | "Clinical Note"
  | "Order";

export interface ExtractedVitals {
  bp?: string;
  systolicBp?: number;
  diastolicBp?: number;
  hr?: string;
  heartRateBpm?: number;
  temp?: string;
  spo2?: string;
}

export interface ExtractedDemographics {
  patientName: string;
  firstName: string;
  lastName: string;
  mrn: string;
  dob: string; // MM-DD-YYYY
  dobIso: string; // YYYY-MM-DD
  age: string;
  sex: "Female" | "Male" | "Unknown";
  phone: string;
  email: string;
  address: string;
  heightDisplay: string;
  heightCm: number | null;
  weightDisplay: string;
  weightKg: number | null;
  bmi: string;
  bmiNumeric: number | null;
  vitals: ExtractedVitals;
}

export interface FamilyHistoryEntry {
  relative: string;
  condition: string;
  laterality: string;
  ageAtDiagnosis: string;
}

export interface ExtractedClinicalHistory {
  familyHistorySummary: string;
  familyHistoryEntries: FamilyHistoryEntry[];
  surgicalHistory: string;
  medicalHistory: string;
  medications: string;
  allergies: string;
  socialHistory: string;
  reproductiveHistory: string;
  geneticsSummary: string;
  riskScores: Record<string, string>;
}

export interface ExtractedLabAnalyte {
  categoryOrGene: string;
  analyteName: string;
  resultValue: string;
  units: string;
  referenceRange: string;
  abnormalFlag: string;
  isAbnormal: boolean;
  notes: string;
}

export interface ExtractedLabData {
  panelName: string;
  specimenSource: string;
  accessionOrCaseId: string;
  referenceId: string;
  collectionDateIso: string;
  collectionDateDisplay: string;
  receivedDateDisplay: string;
  reportDateIso: string;
  reportDateDisplay: string;
  orderingProvider: string;
  orderingClinic: string;
  performingLab: string;
  labDirector: string;
  overallStatus: string;
  isAbnormal: boolean;
  summaryText: string;
  recommendations: string;
  analytes: ExtractedLabAnalyte[];
}

export interface ParsedDocumentBlock {
  text: string;
  startPage: number;
  endPage: number;
}

export interface ParsedClinicalDocument {
  category: DocumentCategory;
  modality: string;
  dosISO: string;
  displayDate: string;
  title: string;
  laterality: string;
  facility: string;
  clinician: string;
  accessionNumber: string;
  birads: string;
  breastDensity: string;
  isAbnormal: boolean;
  indication: string;
  findings: string;
  recommendation: string;
  structuredExtras: Record<string, unknown>;
  demographics: ExtractedDemographics;
  clinicalHistory: ExtractedClinicalHistory;
  labData: ExtractedLabData | null;
  startPage: number;
  endPage: number;
  rawText: string;
  biopsyPathologyCorrelation?: {
    correlatedDocTitle: string;
    correlatedDate: string;
    dayDelta: number;
    pathologyFindings: string;
  };
}

export interface PrepopulatedResponseField {
  questionKey: string;
  answerValue: unknown;
  provenance: "AI_PARSED" | "EHR_LAB_IMPORT";
  confidenceScore: number;
  sourceExcerpt: string;
}

export interface ParsedHl7Message {
  msh: {
    sendingApplication: string;
    sendingFacility: string;
    messageType: string;
    triggerEvent: string;
    messageControlId: string;
  };
  pid: ExtractedDemographics;
  sch: {
    apptId?: string;
    apptDateIso?: string;
    apptTime?: string;
    reason?: string;
    status?: string;
  };
  aisList: Array<{ examCode: string; examDescription: string }>;
  obrList: Array<{
    fillerOrderNumber: string;
    examCode: string;
    examDescription: string;
    requestedDateIso: string;
    orderingProvider: string;
  }>;
  obxList: Array<{
    code: string;
    name: string;
    value: string;
    units: string;
    refRange: string;
    abnormalFlag: string;
  }>;
  nteList: string[];
}

// ============================================================================
// 1. DATE, NAME & PHONE UTILITIES
// ============================================================================

export function parseFlexibleDate(
  rawStr: string | null | undefined,
): { dosISO: string; displayDate: string } | null {
  const s = String(rawStr ?? "").trim();
  if (!s) return null;

  // YYYYMMDD (HL7 or compact)
  let m = s.match(/\b(19\d{2}|20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\b/);
  if (m) {
    return {
      dosISO: `${m[1]}-${m[2]}-${m[3]}`,
      displayDate: `${m[2]}-${m[3]}-${m[1]}`,
    };
  }

  // YYYY-MM-DD or YYYY/MM/DD
  m = s.match(/\b(19\d{2}|20\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})\b/);
  if (m) {
    const mm = m[2]!.padStart(2, "0");
    const dd = m[3]!.padStart(2, "0");
    return {
      dosISO: `${m[1]}-${mm}-${dd}`,
      displayDate: `${mm}-${dd}-${m[1]}`,
    };
  }

  // MM/DD/YYYY or MM-DD-YYYY or MM/DD/YY
  m = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
  if (m) {
    let yyyy = m[3]!;
    if (yyyy.length === 2) {
      yyyy = (parseInt(yyyy, 10) > 30 ? "19" : "20") + yyyy;
    }
    const mm = m[1]!.padStart(2, "0");
    const dd = m[2]!.padStart(2, "0");
    const mmNum = parseInt(mm, 10);
    const ddNum = parseInt(dd, 10);
    if (mmNum >= 1 && mmNum <= 12 && ddNum >= 1 && ddNum <= 31) {
      return {
        dosISO: `${yyyy}-${mm}-${dd}`,
        displayDate: `${mm}-${dd}-${yyyy}`,
      };
    }
  }

  // Month DD, YYYY (e.g. "October 14, 2025")
  const monthNames: Record<string, string> = {
    jan: "01",
    january: "01",
    feb: "02",
    february: "02",
    mar: "03",
    march: "03",
    apr: "04",
    april: "04",
    may: "05",
    jun: "06",
    june: "06",
    jul: "07",
    july: "07",
    aug: "08",
    august: "08",
    sep: "09",
    sept: "09",
    september: "09",
    oct: "10",
    october: "10",
    nov: "11",
    november: "11",
    dec: "12",
    december: "12",
  };
  m = s.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),?\s+(19\d{2}|20\d{2})\b/i,
  );
  if (m) {
    const mm = monthNames[m[1]!.toLowerCase()] ?? "01";
    const dd = m[2]!.padStart(2, "0");
    const yyyy = m[3]!;
    return {
      dosISO: `${yyyy}-${mm}-${dd}`,
      displayDate: `${mm}-${dd}-${yyyy}`,
    };
  }

  return null;
}

export function formatDateMmDdYyyy(val: string | null | undefined): string {
  if (!val) return "";
  const p = parseFlexibleDate(val);
  return p ? p.displayDate : String(val).trim();
}

export function extractTimeHhMm(val: string | null | undefined): string {
  const m = String(val ?? "").match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
  if (!m) return "";
  let hh = parseInt(m[1]!, 10);
  const mm = m[2]!;
  if (m[3]) {
    const mer = m[3].toUpperCase();
    if (mer === "PM" && hh < 12) hh += 12;
    if (mer === "AM" && hh === 12) hh = 0;
  }
  return `${String(hh).padStart(2, "0")}:${mm}`;
}

export function formatStandardPhone(rawPhone: string | null | undefined): string {
  const d = String(rawPhone ?? "").replace(/\D/g, "");
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 11 && d.charAt(0) === "1") {
    return `${d.slice(1, 4)}-${d.slice(4, 7)}-${d.slice(7)}`;
  }
  return String(rawPhone ?? "").trim();
}

export function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const clean = fullName.replace(/\s+/g, " ").trim();
  if (!clean) return { firstName: "Unknown", lastName: "Patient" };
  const parts = clean.split(" ");
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "Patient" };
  return {
    firstName: parts[0]!,
    lastName: parts.slice(1).join(" "),
  };
}

export function parseFilenameMetadataHints(fileName: string): {
  patientName?: string;
  mrn?: string;
  dosISO?: string;
  displayDate?: string;
} {
  const base = String(fileName || "")
    .replace(/\.[^.]+$/, "")
    .trim();
  const parts = base.split("_");
  if (parts.length < 4) return {};
  const last = parts[0]!.replace(/[^A-Za-z\-']/g, "").trim();
  const first = parts[1]!.replace(/[^A-Za-z\-']/g, "").trim();
  const mrnCand = parts[2]!.trim().toUpperCase();
  const dosCand = parseFlexibleDate(parts[3]);
  if (!last || !first) return {};
  return {
    patientName: `${first} ${last}`
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase()),
    mrn: /^[A-Z0-9\-]{4,20}$/.test(mrnCand) && /\d/.test(mrnCand) ? mrnCand : "",
    dosISO: dosCand ? dosCand.dosISO : "",
    displayDate: dosCand ? dosCand.displayDate : "",
  };
}

// ============================================================================
// 2. FILE / PDF TEXT EXTRACTION
// ============================================================================

export async function extractReadableTextFromUpload(params: {
  fileName: string;
  mimeType: string;
  base64Data?: string;
  rawText?: string;
}): Promise<string> {
  if (params.rawText && params.rawText.trim().length > 0) {
    return params.rawText.trim();
  }
  if (!params.base64Data) {
    return "";
  }

  const strippedB64 = params.base64Data.includes(",")
    ? params.base64Data.slice(params.base64Data.indexOf(",") + 1)
    : params.base64Data;
  const buf = Buffer.from(strippedB64, "base64");
  const mt = String(params.mimeType || "").toLowerCase();
  const fn = String(params.fileName || "").toLowerCase();

  // Plain text / HL7 / CSV / Markdown / JSON / XML
  if (
    mt.startsWith("text/") ||
    mt.includes("json") ||
    mt.includes("xml") ||
    mt.includes("hl7") ||
    /\.(txt|md|csv|hl7|msg|json|xml)$/i.test(fn)
  ) {
    return buf.toString("utf8").trim();
  }

  // PDF binary extraction via pure-JS unpdf (page-by-page markers preserved)
  if (mt.includes("pdf") || fn.endsWith(".pdf")) {
    try {
      const result = await extractText(new Uint8Array(buf), { mergePages: false });
      const pages = Array.isArray(result.text) ? result.text : [String(result.text ?? "")];
      const marked = pages
        .map((pageTxt, idx) => `--- PAGE ${idx + 1} ---\n${String(pageTxt ?? "").trim()}`)
        .join("\n\n")
        .trim();
      if (marked.replace(/[^a-zA-Z0-9]/g, "").length > 15) {
        return marked;
      }
    } catch {
      // Fall through to UTF-8 text fallback if file was mislabeled text
    }

    const utf8Fallback = buf.toString("utf8");
    if (
      !utf8Fallback.startsWith("%PDF-") &&
      utf8Fallback.replace(/[^a-zA-Z0-9]/g, "").length > 20
    ) {
      return utf8Fallback.trim();
    }
  }

  return "";
}

// ============================================================================
// 3. PAGE-AWARE MULTI-DOCUMENT SPLITTER (COALESCES MULTI-PAGE LAB REPORTS)
// ============================================================================

export function splitMultiDocumentText(rawText: string): ParsedDocumentBlock[] {
  const cleanedText = String(rawText || "")
    .replace(/<!--\s*Page\s+\d+\s+of\s+\d+\s*-->/gi, "\n")
    .replace(/\r\n/g, "\n");

  const lines = cleanedText.split("\n");
  const rawBlocks: ParsedDocumentBlock[] = [];
  let currentLines: string[] = [];
  let currentPage = 1;
  let blockStartPage = 1;
  let blockEndPage = 1;

  const boundaryRegex =
    /^(?:['"`]?\s*(?:Patient\s*Name|PATIENT|RE)|Assessment\s*:\s*TC|OPERATIVE\s+REPORT|SURGICAL\s+PATHOLOGY(?:\s+CONSULTATION)?\s+REPORT|PATHOLOGY\s+REPORT|CYTOLOGY\s+REPORT|FINAL\s+PATHOLOGIC\s+DIAGNOSIS|CARRIER\s+SCREENING\s+REPORT|LABORATORY\s+REPORT|CONSULTATION\s+NOTE|PROGRESS\s+NOTE|OFFICE\s+VISIT|RADIOLOGY\s+REPORT|IMAGING\s+REPORT)\s*(?::|$)/i;
  const dateHeaderRegex =
    /^(?:Study\s*Date|Date\s*of\s*Exam|Exam\s*Date|Date\s*of\s*Service|Collection\s*Date|Specimen\s*Collection\s*Date\/Time|Specimen\s*Date|Report\s*Date)\s*:/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    const pageM = trimmed.match(/^---\s*PAGE\s+(\d+)\s*---$/i);
    if (pageM) {
      currentPage = parseInt(pageM[1]!, 10) || currentPage;
      if (currentLines.length === 0) blockStartPage = currentPage;
      blockEndPage = currentPage;
      continue;
    }

    if (boundaryRegex.test(trimmed) && currentLines.length > 0) {
      const carriedHeaderLines: string[] = [];
      while (currentLines.length > 0 && carriedHeaderLines.length < 10) {
        const prevTrim = currentLines[currentLines.length - 1]!.trim();
        if (
          !prevTrim ||
          dateHeaderRegex.test(prevTrim) ||
          /^(?:Accession|Case\s*File\s*ID|Patient\s*Number)\s*[:#]/i.test(prevTrim)
        ) {
          carriedHeaderLines.unshift(currentLines.pop()!);
        } else {
          break;
        }
      }
      const prevBody = currentLines.join("\n").trim();
      if (prevBody) {
        rawBlocks.push({ text: prevBody, startPage: blockStartPage, endPage: blockEndPage });
      }
      currentLines = carriedHeaderLines.concat([line]);
      blockStartPage = currentPage;
      blockEndPage = currentPage;
    } else {
      if (currentLines.length === 0) blockStartPage = currentPage;
      currentLines.push(line);
      blockEndPage = currentPage;
    }
  }

  if (currentLines.length > 0) {
    const tailBody = currentLines.join("\n").trim();
    if (tailBody) {
      rawBlocks.push({ text: tailBody, startPage: blockStartPage, endPage: blockEndPage });
    }
  }

  if (rawBlocks.length <= 1) {
    return rawBlocks.length
      ? rawBlocks
      : [{ text: cleanedText, startPage: 1, endPage: currentPage }];
  }

  // Coalesce running-header continuation pages (same Case File ID / Accession / Page 2+ of N)
  const mergedBlocks: ParsedDocumentBlock[] = [];
  let pendingLeadingBlock: ParsedDocumentBlock | null = null;

  for (let b = 0; b < rawBlocks.length; b++) {
    let blk = rawBlocks[b]!;
    if (pendingLeadingBlock) {
      blk = {
        text: `${pendingLeadingBlock.text}\n${blk.text}`,
        startPage: pendingLeadingBlock.startPage,
        endPage: blk.endPage,
      };
      pendingLeadingBlock = null;
    }

    const hasContent =
      /\b(?:FINDINGS|IMPRESSION|ASSESSMENT|BI-?RADS|LUNG-?RADS|TI-?RADS|DIAGNOSIS|SPECIMEN|CONDITIONS\s+SCREENED|FINAL\s+RESULTS|Urinalysis|Result|CHIEF\s+COMPLAINT|HISTORY\s+OF\s+PRESENT\s+ILLNESS|PLAN|Tyrer-?Cuzick|Hemoglobin|Cholesterol|Glucose|Creatinine|eGFR|PSA|CA-?125|DEXA|T-?score)\b/i.test(
        blk.text,
      );
    if (!hasContent && b < rawBlocks.length - 1) {
      pendingLeadingBlock = blk;
      continue;
    }

    if (mergedBlocks.length > 0) {
      const prev = mergedBlocks[mergedBlocks.length - 1]!;
      const prevCaseId =
        (prev.text.match(/\b(?:Case\s*File\s*ID|Accession(?:\s*No\.?)?)\s*[:#]\s*([A-Z0-9\-]{5,20})/i) ||
          [])[1] || "";
      const curCaseId =
        (blk.text.match(/\b(?:Case\s*File\s*ID|Accession(?:\s*No\.?)?)\s*[:#]\s*([A-Z0-9\-]{5,20})/i) ||
          [])[1] || "";
      const isPageNofM = /\b(?:pg|page)\s*[2-9]\s*(?:of|\/)\s*\d+/i.test(blk.text);

      if (
        (prevCaseId && curCaseId && prevCaseId.toUpperCase() === curCaseId.toUpperCase()) ||
        isPageNofM
      ) {
        prev.text += `\n${blk.text}`;
        prev.endPage = Math.max(prev.endPage, blk.endPage);
        continue;
      }
    }

    mergedBlocks.push(blk);
  }

  if (pendingLeadingBlock) {
    if (mergedBlocks.length > 0) {
      const last = mergedBlocks[mergedBlocks.length - 1]!;
      last.text += `\n${pendingLeadingBlock.text}`;
      last.endPage = Math.max(last.endPage, pendingLeadingBlock.endPage);
    } else {
      mergedBlocks.push(pendingLeadingBlock);
    }
  }

  return mergedBlocks;
}

// ============================================================================
// 4. DEMOGRAPHICS, BIOMETRICS & VITALS EXTRACTOR
// ============================================================================

export function extractPatientDemographicsAndBiometrics(src: string): ExtractedDemographics {
  // Patient Name (supports single-line, multi-line `Patient Name:\nTAYLOR CAMPBELL`, `CAMPBELL, TAYLOR`, `RE:`)
  let patientName = "";
  const namePatterns = [
    /(?:^|\n)\s*['"`]?\s*(?:Patient\s*Name|PATIENT|RE)\s*:\s*(?:\r?\n\s*)?([^\r\n|]+)/i,
    /\|\s*Patient\s*Name\s*:\s*\|\s*([^\r\n|]+)/i,
  ];
  for (const pat of namePatterns) {
    const m = src.match(pat);
    if (m && m[1]) {
      let cand = m[1]
        .replace(
          /\b(?:Date\s*of\s*Birth|D\/O\/B|DOB|Gender|Patient\s*(?:ID|Number)|MRN|Acct|Account|Age|Sex|Study\s*Date|Exam\s*Date|Report\s*Date)\b[\s\S]*$/i,
          "",
        )
        .trim();
      if (!cand) continue;
      if (cand.includes(",")) {
        const p = cand.split(",");
        cand = `${(p[1] ?? "").trim()} ${(p[0] ?? "").trim()}`;
      }
      cand = cand.replace(/[^A-Za-z\s\-'.]/g, " ").replace(/\s+/g, " ").trim();
      if (
        cand.length >= 3 &&
        !/^(?:Patient\s*Information|Test\s*Information|Unknown|None)$/i.test(cand)
      ) {
        patientName = cand.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
        break;
      }
    }
  }

  // MRN / Patient Number
  let mrn = "";
  const mrnPatterns = [
    /\|\s*(?:MRN|Patient\s*(?:ID|Number)|Medical\s*Record\s*(?:No\.?|Number|#))\s*:\s*\|\s*([A-Z0-9\-]{4,24})/i,
    /\b(?:MRN|Patient\s*(?:ID|Number)|Medical\s*Record\s*(?:No\.?|Number|#))\s*[:#\-]?\s*(?:\r?\n\s*)?([A-Z0-9\-]{4,24})\b/i,
  ];
  for (const pat of mrnPatterns) {
    const mm = src.match(pat);
    if (mm && mm[1]) {
      const cMrn = mm[1].trim().toUpperCase();
      if (!/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/.test(cMrn) && /\d/.test(cMrn)) {
        mrn = cMrn;
        break;
      }
    }
  }

  // Date of Birth (`MM-DD-YYYY` + ISO)
  let dob = "";
  let dobIso = "";
  const dobPatterns = [
    /\bMRN\/DOB\s*:\s*[A-Z0-9\-]+\s*,\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\b/i,
    /\|\s*(?:Date\s*of\s*Birth|D\/O\/B|DOB(?:\s*\/\s*Gender)?)\s*:\s*\|\s*([^\r\n|]+)/i,
    /(?:Date\s*of\s*Birth|D\/O\/B|DOB(?:\s*\/\s*Gender)?)\s*:\s*(?:\r?\n\s*)?([^\r\n|]+)/i,
  ];
  for (const pat of dobPatterns) {
    const dm = src.match(pat);
    if (dm && dm[1]) {
      const parsedDob = parseFlexibleDate(dm[1]);
      if (parsedDob) {
        const bYr = parseInt(parsedDob.dosISO.slice(0, 4), 10);
        if (bYr >= 1900 && bYr <= new Date().getFullYear()) {
          dob = parsedDob.displayDate;
          dobIso = parsedDob.dosISO;
          break;
        }
      }
    }
  }

  // Age & Biological Sex
  let age = "";
  const ageM = src.match(/\b(?:Patient\s*Age|AGE)\s*:\s*0?(\d{1,3})\s*(?:Y|yo|yrs?|years?)?\b/i);
  if (ageM && ageM[1]) {
    age = String(parseInt(ageM[1], 10));
  } else if (dobIso && dobIso.length >= 4) {
    const bYr = parseInt(dobIso.slice(0, 4), 10);
    if (!Number.isNaN(bYr)) age = String(new Date().getFullYear() - bYr);
  }

  const genderM = src.match(
    /(?:Gender|Sex|DOB\s*\/\s*Gender)\s*[:|]\s*(?:\r?\n\s*)?(?:\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\s*,\s*)?(Female|Male|F|M)\b/i,
  );
  let sex: "Female" | "Male" | "Unknown" = "Unknown";
  if (genderM && genderM[1]) {
    sex = genderM[1].toUpperCase().startsWith("M") ? "Male" : "Female";
  } else if (/\bFemale\b/i.test(src) && !/\bMale\b/i.test(src)) {
    sex = "Female";
  } else if (/\bMale\b/i.test(src) && !/\bFemale\b/i.test(src)) {
    sex = "Male";
  } else if (/\b(?:Mammogram|BI-?RADS|OBGYN|Breast\s+Density)\b/i.test(src)) {
    sex = "Female";
  }

  // Phone, Email & Address
  const phoneM = src.match(
    /\b(?:Phone|Tel|Mobile|Cell|Home)\s*[:#]?\s*(\(?\d{3}\)?[\s.\-]?\d{3}[\s.\-]?\d{4})\b/i,
  );
  const phone = phoneM ? formatStandardPhone(phoneM[1]) : "";
  const emailM = src.match(/\b([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})\b/);
  const email =
    emailM && !/natera\.com|nyimaging\.com|questdiagnostics\.com|labcorp\.com/i.test(emailM[1]!)
      ? emailM[1]!.toLowerCase()
      : "";
  const addrM = src.match(/\b(?:Patient\s*Address|Address)\s*:\s*([^\r\n]+)/i);
  const address = addrM ? addrM[1]!.trim() : "";

  // Height (ft/in & cm), Weight (lbs & kg), Auto-Calculated BMI
  let heightDisplay = "";
  let heightCm: number | null = null;
  let totalInches = 0;

  const htFtInM = src.match(
    /\b(?:Height|Ht)\s*[:\-]?\s*(\d)\s*(?:ft|'|feet)\s*(\d{1,2}(?:\.\d+)?)\s*(?:in|"|inches)?\b/i,
  );
  const htCmM = src.match(/\b(?:Height|Ht)\s*[:\-]?\s*(\d{2,3}(?:\.\d+)?)\s*cm\b/i);
  if (htFtInM) {
    const ft = parseInt(htFtInM[1]!, 10);
    const inc = parseFloat(htFtInM[2]!);
    totalInches = ft * 12 + inc;
    heightCm = Number((totalInches * 2.54).toFixed(1));
    heightDisplay = `${ft} ft ${inc} in (${heightCm} cm)`;
  } else if (htCmM) {
    const cm = parseFloat(htCmM[1]!);
    totalInches = cm / 2.54;
    heightCm = Number(cm.toFixed(1));
    const ft = Math.floor(totalInches / 12);
    const remIn = Math.round(totalInches % 12);
    heightDisplay = `${ft} ft ${remIn} in (${heightCm} cm)`;
  }

  let weightDisplay = "";
  let weightKg: number | null = null;
  let weightLbs = 0;

  const wtLbsM = src.match(/\b(?:Weight|Wt)\s*[:\-]?\s*(\d{2,3}(?:\.\d+)?)\s*(?:lbs?|pounds)\b/i);
  const wtKgM = src.match(/\b(?:Weight|Wt)\s*[:\-]?\s*(\d{2,3}(?:\.\d+)?)\s*kg\b/i);
  if (wtLbsM) {
    weightLbs = parseFloat(wtLbsM[1]!);
    weightKg = Number((weightLbs / 2.20462).toFixed(1));
    weightDisplay = `${weightLbs} lbs (${weightKg} kg)`;
  } else if (wtKgM) {
    const kg = parseFloat(wtKgM[1]!);
    weightKg = Number(kg.toFixed(1));
    weightLbs = Number((kg * 2.20462).toFixed(1));
    weightDisplay = `${weightLbs} lbs (${weightKg} kg)`;
  }

  let bmi = "";
  let bmiNumeric: number | null = null;
  const bmiDirectM = src.match(/\bBMI\s*[:\-]?\s*(\d{2}(?:\.\d+)?)\b/i);
  if (bmiDirectM) {
    bmiNumeric = Number(parseFloat(bmiDirectM[1]!).toFixed(1));
    bmi = String(bmiNumeric);
  } else if (totalInches > 0 && weightLbs > 0) {
    bmiNumeric = Number(((weightLbs / (totalInches * totalInches)) * 703).toFixed(1));
    bmi = String(bmiNumeric);
  }

  // Vitals (BP, HR, Temp, SpO2)
  const vitals: ExtractedVitals = {};
  const bpM = src.match(/\b(?:BP|Blood\s*Pressure)\s*[:\-]?\s*(\d{2,3})\/(\d{2,3})\b/i);
  const hrM = src.match(/\b(?:HR|Heart\s*Rate|Pulse)\s*[:\-]?\s*(\d{2,3})\b/i);
  const tempM = src.match(/\b(?:Temp|Temperature)\s*[:\-]?\s*(\d{2,3}(?:\.\d+)?)\s*°?[FC]?\b/i);
  const spo2M = src.match(/\b(?:SpO2|O2\s*Sat)\s*[:\-]?\s*(\d{2,3})%/i);
  if (bpM) {
    vitals.bp = `${bpM[1]}/${bpM[2]}`;
    vitals.systolicBp = parseInt(bpM[1]!, 10);
    vitals.diastolicBp = parseInt(bpM[2]!, 10);
  }
  if (hrM) {
    vitals.hr = hrM[1]!;
    vitals.heartRateBpm = parseInt(hrM[1]!, 10);
  }
  if (tempM) vitals.temp = tempM[1]!;
  if (spo2M) vitals.spo2 = `${spo2M[1]}%`;

  const { firstName, lastName } = splitFullName(patientName);

  return {
    patientName,
    firstName,
    lastName,
    mrn,
    dob,
    dobIso,
    age,
    sex,
    phone,
    email,
    address,
    heightDisplay,
    heightCm,
    weightDisplay,
    weightKg,
    bmi,
    bmiNumeric,
    vitals,
  };
}

// ============================================================================
// 5. MEDICAL, SURGICAL, SOCIAL, REPRODUCTIVE & STRUCTURED FAMILY HISTORY
// ============================================================================

export function extractStructuredClinicalAndFamilyHistory(src: string): ExtractedClinicalHistory {
  const famSectionM = src.match(
    /\b(?:FAMILY\s+HISTORY|FHX)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );
  const famCorpus = famSectionM ? famSectionM[1]! : src;

  const relatives = [
    "Mother",
    "Father",
    "Sister",
    "Brother",
    "Daughter",
    "Son",
    "Maternal Grandmother",
    "Paternal Grandmother",
    "Grandmother",
    "Grandfather",
    "Maternal Aunt",
    "Paternal Aunt",
    "Aunt",
    "Uncle",
    "Half-sister",
    "Cousin",
  ];
  const familyEntries: FamilyHistoryEntry[] = [];
  const seenKey = new Set<string>();

  for (const rel of relatives) {
    const rx = new RegExp(`\\b${rel}\\b\\s*[:\\-]?\\s*([^;\\r\\n]+)`, "gi");
    let m: RegExpExecArray | null;
    while ((m = rx.exec(famCorpus)) !== null) {
      const detail = m[1]!.trim();
      if (
        /\b(?:cancer|carcinoma|diabetes|hypertension|heart|stroke|ovarian|breast|colon|colorectal|pancreatic|gastric|prostate|melanoma|brca|lynch|aneurysm|aaa|hip\s+fracture)\b/i.test(
          detail,
        )
      ) {
        const ageDxM = detail.match(/\b(?:age\s*|@\s*|at\s+|dx\s*(?:age\s*)?)(\d{2})\b/i);
        const latM = detail.match(/\b(bilateral|left|right)\b/i);
        const cleanCond = detail.replace(/\s+/g, " ").trim();
        const dedupKey = `${rel.toLowerCase()}|${cleanCond.toLowerCase()}`;
        if (!seenKey.has(dedupKey)) {
          seenKey.add(dedupKey);
          familyEntries.push({
            relative: rel,
            condition: cleanCond,
            laterality: latM ? latM[1]!.charAt(0).toUpperCase() + latM[1]!.slice(1).toLowerCase() : "",
            ageAtDiagnosis: ageDxM ? ageDxM[1]! : "",
          });
        }
      }
    }
  }

  const famSummary =
    familyEntries.length > 0
      ? familyEntries.map((e) => `${e.relative}: ${e.condition}`).join("; ")
      : famSectionM
        ? famSectionM[1]!.replace(/\s+/g, " ").trim().slice(0, 300)
        : "";

  const extractBlock = (headerRx: RegExp): string => {
    const m = src.match(headerRx);
    return m && m[1] ? m[1].replace(/\s+/g, " ").trim().slice(0, 450) : "";
  };

  const surgicalHistory = extractBlock(
    /\b(?:PAST\s+SURGICAL\s+HISTORY|SURGICAL\s+HISTORY|PSH)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );
  const medicalHistory = extractBlock(
    /\b(?:PAST\s+MEDICAL\s+HISTORY|MEDICAL\s+HISTORY|PMH)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );
  const medications = extractBlock(
    /\b(?:CURRENT\s+MEDICATIONS|MEDICATIONS|MEDS)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );
  const allergies = extractBlock(
    /\b(?:ALLERGIES|DRUG\s+ALLERGIES)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );
  const socialHistory = extractBlock(
    /\b(?:SOCIAL\s+HISTORY|SHX)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );
  const reproductiveHistory = extractBlock(
    /\b(?:REPRODUCTIVE\s+(?:&|AND)?\s*HORMONAL\s+HISTORY|REPRODUCTIVE\s+HISTORY|OB\/?GYN\s+HISTORY|GYNECOLOGIC\s+HISTORY)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );

  const riskScores: Record<string, string> = {};
  const tcM = src.match(/Tyrer-?Cuzick[^\d]*([\d.]+%?)/i);
  if (tcM && tcM[1]) riskScores.tyrerCuzick = tcM[1];
  const gailM = src.match(/Gail[^\d]*([\d.]+%?)/i);
  if (gailM && gailM[1]) riskScores.gail = gailM[1];

  let geneticsSummary = "";
  if (/\bNEGATIVE\s+FOR\s+27\s+OUT\s+OF\s+27\s+DISEASES\b/i.test(src)) {
    geneticsSummary = "Natera Horizon 27 Carrier Screen: Negative (27/27 conditions)";
  } else if (/\bBRCA\s*(?:1|2|1\/2)?\s*(?:positive|pathogenic|mutation\s+detected|carrier)/i.test(src)) {
    geneticsSummary = "BRCA1/2 Pathogenic Mutation Detected";
  } else if (/\bLynch\s+syndrome|\b(?:MLH1|MSH2|MSH6|PMS2)\s+(?:positive|pathogenic|mutation)/i.test(src)) {
    geneticsSummary = "Lynch Syndrome / MMR Pathogenic Variant Detected";
  } else if (/\bBRCA\s*(?:1|2|1\/2)?\s*(?:negative|no\s+mutation)/i.test(src)) {
    geneticsSummary = "BRCA1/2 Negative";
  }

  return {
    familyHistorySummary: famSummary,
    familyHistoryEntries: familyEntries,
    surgicalHistory,
    medicalHistory,
    medications,
    allergies,
    socialHistory,
    reproductiveHistory,
    geneticsSummary,
    riskScores,
  };
}

// ============================================================================
// 6. DOCUMENT CLASSIFICATION & LABORATORY PARSER
// ============================================================================

export function classifyDocumentCategory(src: string, fileBase: string): DocumentCategory {
  const combined = `${src} ${fileBase}`;
  if (
    /\b(?:CARRIER\s+SCREENING\s+REPORT|CONDITIONS\s+SCREENED|natera|Horizon\s+\d+\s+panel|Urinalysis|Specimen\s+Collection\s+Date\/Time|Sp\s*Gravity|Urobil|Nitrite|Leuk|Glucose\s*\(urine\)|CBC\s+WITH\s+DIFF|COMPREHENSIVE\s+METABOLIC\s+PANEL|BASIC\s+METABOLIC\s+PANEL|LIPID\s+PANEL|HEMOGLOBIN\s+A1C|HbA1c|LABORATORY\s+REPORT|QUEST\s+DIAGNOSTICS|LABCORP|BIOREFERENCE)\b/i.test(
      combined,
    )
  ) {
    return "Laboratory";
  }
  if (
    /\b(?:SURGICAL\s+PATHOLOGY|PATHOLOGY\s+REPORT|PATHOLOGIC\s+DIAGNOSIS|CYTOLOGY|HISTOLOGIC)\b/i.test(
      src,
    )
  ) {
    return "Pathology";
  }
  if (/\b(?:Assessment\s*:\s*TC|Tyrer-?Cuzick|Lifetime\s+Breast\s+Cancer\s+Risk)\b/i.test(src)) {
    return "Risk Assessment";
  }
  if (
    /\b(?:BI-?RADS|BIRADS|LUNG-?RADS|TI-?RADS|MAMMOGRAM|MAMMOGRAPHY|TOMOSYNTHESIS|ULTRASOUND|SONOGRAM|BREAST\s+MRI|MRI\s+(?:OF\s+)?(?:THE\s+)?(?:BILATERAL\s+|LEFT\s+|RIGHT\s+)?(?:BREASTS?|BRAIN|SPINE|PROSTATE|ABDOMEN)|CT\s+(?:SCAN|CHEST|ABDOMEN|CORONARY)|LDCT|PET\/CT|BONE\s+DENSITOMETRY|DEXA|X-?RAY|RADIOGRAPH|IMPRESSION\s*:)\b/i.test(
      src,
    )
  ) {
    return "Radiology";
  }
  return "Clinical Note";
}

export function evaluateLabAnalyteAbnormality(resultVal: string, refRange: string): boolean {
  const res = String(resultVal || "").trim();
  const ref = String(refRange || "").trim();
  if (!res) return false;

  if (
    /^(?:Positive|Reactive|Detected|Carrier|Pathogenic|Abnormal|High|Low|Critical|Trace|Large|Moderate|Small|[1-4]\+)$/i.test(
      res,
    )
  ) {
    return true;
  }

  const numRes = parseFloat(res.replace(/^[<>]=?\s*/, ""));
  if (!Number.isNaN(numRes) && ref) {
    // Low - High range (e.g. "4.0 - 5.6", "70 to 99")
    const rangeM = ref.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/i);
    if (rangeM) {
      const low = parseFloat(rangeM[1]!);
      const high = parseFloat(rangeM[2]!);
      if (!Number.isNaN(low) && !Number.isNaN(high) && (numRes < low || numRes > high)) {
        return true;
      }
    }
    // Upper bound only (e.g. "< 100", "<= 5.7", "<30")
    const ltM = ref.match(/^<\s*=?\s*(\d+(?:\.\d+)?)/);
    if (ltM && numRes >= parseFloat(ltM[1]!)) {
      return true;
    }
    // Lower bound only (e.g. ">= 60", "> 40")
    const gtM = ref.match(/^>\s*=?\s*(\d+(?:\.\d+)?)/);
    if (gtM && numRes < parseFloat(gtM[1]!)) {
      return true;
    }
  }

  if (ref && /^(?:Negative|Clear|None\s+Seen)$/i.test(ref) && res.toLowerCase() !== ref.toLowerCase()) {
    return true;
  }

  return false;
}

export function extractStructuredLaboratoryData(
  src: string,
  fallbackDosIso: string,
  fallbackDispDate: string,
): ExtractedLabData {
  const collM = src.match(
    /(?:Specimen\s*Collection\s*Date\/Time|Sample\s*Collected|Collection\s*Date|Collected)\s*[:|]\s*(?:\r?\n\s*)?([^\r\n|]+)/i,
  );
  const repM = src.match(/(?:Report\s*Date)\s*[:|]\s*(?:\r?\n\s*)?([^\r\n|]+)/i);
  const recvM = src.match(/(?:Sample\s*Received|Date\s*Received)\s*[:|]\s*(?:\r?\n\s*)?([^\r\n|]+)/i);

  const collParsed = collM ? parseFlexibleDate(collM[1]) : null;
  const repParsed = repM ? parseFlexibleDate(repM[1]) : null;
  const recvParsed = recvM ? parseFlexibleDate(recvM[1]) : null;

  const collTime = collM ? extractTimeHhMm(collM[1]) : "";
  const repTime = repM ? extractTimeHhMm(repM[1]) : "";

  const collectionDateIso = collParsed ? collParsed.dosISO : fallbackDosIso || "";
  const collectionDateDisplay = collParsed
    ? collParsed.displayDate + (collTime ? ` ${collTime}` : "")
    : fallbackDispDate || "Undated";
  const reportDateIso = repParsed ? repParsed.dosISO : collectionDateIso;
  const reportDateDisplay = repParsed
    ? repParsed.displayDate + (repTime ? ` ${repTime}` : "")
    : collectionDateDisplay;

  const caseIdM = src.match(
    /(?:Case\s*File\s*ID|Accession(?:\s*No\.?)?|Specimen\s*ID)\s*[:|]\s*(?:\r?\n\s*)?([A-Z0-9\-]{5,24})/i,
  );
  const kitM = src.match(/Collection\s*Kit\s*[:|]\s*(?:\r?\n\s*)?([A-Z0-9\-]{5,24})/i);
  const refM = src.match(/Reference\s*ID\s*[:|]\s*(?:\r?\n\s*)?([A-Z0-9\-]{5,24})/i);
  const labUseM = src.match(/Laboratory\s*Use\s*Only\s*:\s*([^\r\n]+)/i);

  let accessionOrCaseId = caseIdM ? caseIdM[1]!.trim() : "";
  let referenceId = refM ? refM[1]!.trim() : kitM ? `Kit: ${kitM[1]!.trim()}` : "";
  if (labUseM && labUseM[1]) {
    const rnM = labUseM[1].match(/\bRN\s*:\s*([A-Z0-9]+)/i);
    const snM = labUseM[1].match(/\bSN\s*:\s*([A-Z0-9]+)/i);
    if (!accessionOrCaseId && rnM) accessionOrCaseId = `RN:${rnM[1]}`;
    if (!referenceId && snM) referenceId = `SN:${snM[1]}`;
  }

  const specM = src.match(
    /(?:Sample\s*Type|Specimen\s*Source|Specimen\s*Type)\s*[:|]\s*(?:\r?\n\s*)?([A-Za-z\s\/]+?)(?:\s*\||\r?\n|$)/i,
  );
  const specimenSource = specM
    ? specM[1]!.trim()
    : /Urinalysis/i.test(src)
      ? "Urine"
      : "Blood / Serum";

  let panelName = "Laboratory Panel";
  if (/Horizon\s+27\s+panel|CARRIER\s+SCREENING\s+REPORT/i.test(src)) {
    panelName = "Natera Horizon 27 Advanced Carrier Screening";
  } else {
    const panelHdrM = src.match(
      /(?:Panel\s*Name|Test\s*Name|Order\s*Name)\s*:\s*([^\r\n|]+)/i,
    );
    const uaM = src.match(/(Urinalysis[^\r\n|]*|Comprehensive\s+Metabolic\s+Panel[^\r\n|]*|Lipid\s+Panel[^\r\n|]*|Metabolic\s*&\s*Lipid\s+Panel[^\r\n|]*|CBC\s+with\s+Diff[^\r\n|]*)/i);
    if (panelHdrM && panelHdrM[1]) {
      panelName = panelHdrM[1].trim();
    } else if (uaM && uaM[1]) {
      panelName = uaM[1].replace(/\s*-\s*Final$/i, "").trim();
    }
  }

  const ordProvM = src.match(
    /(?:Ordering\s*Physician|Ordered\s*by|Signed\s*By)\s*[:|]\s*(?:\r?\n\s*)?([A-Za-z.\s,]+(?:MD|DO|NP|PA))/i,
  );
  const orderingProvider = ordProvM ? ordProvM[1]!.trim() : "";

  let orderingClinic = "";
  const clinicM = src.match(/(?:Ordering\s*Clinic|Clinic|Practice)\s*:\s*([^\r\n|]+)/i);
  if (clinicM && clinicM[1]) orderingClinic = clinicM[1].trim();

  let performingLab = "";
  if (/Natera,\s*Inc\./i.test(src)) {
    performingLab = "Natera, Inc. (CLIA ID: 05D1082992)";
  } else if (/Quest\s+Diagnostics/i.test(src)) {
    performingLab = "Quest Diagnostics";
  } else if (/LabCorp/i.test(src)) {
    performingLab = "LabCorp";
  } else if (/BioReference/i.test(src)) {
    performingLab = "BioReference Laboratories";
  } else {
    const perfLocM = src.match(/(?:Performing\s*Lab|Laboratory)\s*:\s*([^\r\n|]+)/i);
    if (perfLocM && perfLocM[1]) performingLab = perfLocM[1].trim();
  }

  const dirM = src.match(/(?:Reviewed\s*by|Lab\s*Director)\s*:\s*([^\r\n]+)/i);
  const labDirector = dirM ? dirM[1]!.trim() : "";

  const analytes: ExtractedLabAnalyte[] = [];
  let isAbnormal = false;

  if (/CONDITIONS\s+SCREENED/i.test(src)) {
    const condBlockM = src.match(
      /CONDITIONS\s+SCREENED([\s\S]*?)(?:Testing\s+Methodology|201\s+Industrial\s+Road|$)/i,
    );
    const condText = condBlockM ? condBlockM[1]! : src;
    const condLines = condText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    let currentInheritance = "Autosomal Recessive";
    for (let i = 0; i < condLines.length; i++) {
      const ln = condLines[i]!;
      if (/^Autosomal\s+Recessive$/i.test(ln)) {
        currentInheritance = "Autosomal Recessive";
        continue;
      }
      if (/^X-Linked$/i.test(ln)) {
        currentInheritance = "X-Linked";
        continue;
      }
      if (/^[A-Z]$/.test(ln) || /^Below\s+is\s+a\s+list/i.test(ln)) continue;

      const singleM = ln.match(
        /^(.+?\([A-Z0-9\/]+\))\s+((?:negative|positive|carrier|detected).*)$/i,
      );
      if (singleM) {
        const resVal = singleM[2]!.trim();
        const abn = !/^negative/i.test(resVal);
        if (abn) isAbnormal = true;
        analytes.push({
          categoryOrGene: currentInheritance,
          analyteName: singleM[1]!.trim(),
          resultValue: resVal,
          units: "",
          referenceRange: "Negative",
          abnormalFlag: abn ? "ABNORMAL" : "NORMAL",
          isAbnormal: abn,
          notes: "",
        });
        continue;
      }

      const multiHdrM = ln.match(/^(.+?\([A-Z0-9\/]+\))$/);
      if (multiHdrM && i + 1 < condLines.length) {
        const detailLines: string[] = [];
        while (
          i + 1 < condLines.length &&
          !/\([A-Z0-9\/]+\)/.test(condLines[i + 1]!) &&
          !/^[A-Z]$/.test(condLines[i + 1]!) &&
          !/^X-Linked$/i.test(condLines[i + 1]!)
        ) {
          i++;
          detailLines.push(condLines[i]!);
        }
        const combinedRes = detailLines.join(" ").trim();
        const abn = !/^negative/i.test(combinedRes);
        if (abn) isAbnormal = true;
        analytes.push({
          categoryOrGene: currentInheritance,
          analyteName: multiHdrM[1]!.trim(),
          resultValue: combinedRes,
          units: "",
          referenceRange: "Negative",
          abnormalFlag: abn ? "ABNORMAL" : "NORMAL",
          isAbnormal: abn,
          notes: "",
        });
      }
    }
  } else {
    // 1. Pipe-delimited tabular lab panels (e.g. `LDL Cholesterol | 198 | mg/dL | < 100 | H`)
    const tableLines = src.split(/\r?\n/);
    for (const rawLine of tableLines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (line.includes("|")) {
        const cells = line.split("|").map((c) => c.replace(/\$/g, "").trim());
        if (cells[0] === "") cells.shift();
        if (cells[cells.length - 1] === "") cells.pop();
        if (cells.length < 2) continue;

        const testName = cells[0]!.replace(/#$/, "").trim();
        const resultVal = (cells[1] ?? "").trim();
        if (!testName || !resultVal) continue;
        if (
          /^(?:Test|Analyte|Component|Result|Urinalysis|Performing\s+Location|Patient\s+Name|DOB|Report\s+Date|---)/i.test(
            testName,
          )
        ) {
          continue;
        }
        const units = (cells[2] ?? "").trim();
        const refRange = (cells[3] ?? "").replace(/^[A-Z0-9\-]{5,}$/, "").trim();
        const explicitFlag = (cells[4] ?? "").trim().toUpperCase();
        const abn =
          /^(?:H|L|HH|LL|A|HIGH|LOW|ABNORMAL|CRITICAL|\*)$/.test(explicitFlag) ||
          evaluateLabAnalyteAbnormality(resultVal, refRange);
        if (abn) isAbnormal = true;

        analytes.push({
          categoryOrGene: panelName,
          analyteName: testName,
          resultValue: resultVal,
          units,
          referenceRange: refRange,
          abnormalFlag: explicitFlag || (abn ? "ABNORMAL" : "NORMAL"),
          isAbnormal: abn,
          notes: "",
        });
        continue;
      }

      // 2. Colon / clinical key-value lab line: e.g. `Hemoglobin A1c: 6.9 % (Ref: 4.0-5.6) HIGH`
      const kvM = line.match(
        /^(Hemoglobin\s*A1c|HbA1c|LDL(?:\s+Cholesterol)?|HDL(?:\s+Cholesterol)?|Total\s+Cholesterol|Triglycerides|eGFR|UACR|Urine\s+Albumin[\s\/\-]+Creatinine\s+Ratio|AST(?:\s*\(SGOT\))?|ALT(?:\s*\(SGPT\))?|Platelets?|Albumin|PSA|Total\s+PSA|CA-?125|HE4|NT-?proBNP|Lp\(a\)|Lipoprotein\s*\(a\)|TSH|Creatinine|Glucose|Fasting\s+Glucose|INR|Hemoglobin|WBC|Hematocrit)\s*:\s*([<>]?\s*[\d.]+|Positive|Negative|Detected|Reactive)\s*([A-Za-z0-9%\/\^\*\-]*)\s*(?:\((?:Ref(?:erence)?\s*[:.]?\s*)?([^)]+)\))?\s*(HIGH|LOW|ABNORMAL|NORMAL|H|L)?$/i,
      );
      if (kvM) {
        const testName = kvM[1]!.trim();
        const resultVal = kvM[2]!.trim();
        const units = (kvM[3] ?? "").trim();
        const refRange = (kvM[4] ?? "").trim();
        const explicitFlag = (kvM[5] ?? "").trim().toUpperCase();
        const abn =
          /^(?:H|L|HIGH|LOW|ABNORMAL)$/.test(explicitFlag) ||
          evaluateLabAnalyteAbnormality(resultVal, refRange);
        if (abn) isAbnormal = true;
        analytes.push({
          categoryOrGene: panelName,
          analyteName: testName,
          resultValue: resultVal,
          units,
          referenceRange: refRange,
          abnormalFlag: explicitFlag || (abn ? "ABNORMAL" : "NORMAL"),
          isAbnormal: abn,
          notes: "",
        });
      }
    }
  }

  const finalSummaryM = src.match(/FINAL\s+RESULTS\s+SUMMARY\s*:\s*([^\r\n]+)/i);
  const summaryText = finalSummaryM
    ? finalSummaryM[1]!.trim()
    : `${panelName}: ${analytes.length} analyte(s) extracted${
        isAbnormal ? " (Abnormalities Detected)" : " (All Within Normal / Negative Limits)"
      }`;

  const recM = src.match(/RECOMMENDATIONS\s*[:\r\n]+\s*([\s\S]*?)(?:Reviewed\s*by|Clinicians\s+with|$)/i);

  return {
    panelName,
    specimenSource,
    accessionOrCaseId,
    referenceId,
    collectionDateIso,
    collectionDateDisplay,
    receivedDateDisplay: recvParsed ? recvParsed.displayDate : "",
    reportDateIso,
    reportDateDisplay,
    orderingProvider,
    orderingClinic,
    performingLab,
    labDirector,
    overallStatus: isAbnormal ? "ABNORMAL" : "FINAL / NORMAL",
    isAbnormal,
    summaryText,
    recommendations: recM ? recM[1]!.replace(/\s+/g, " ").trim() : "",
    analytes,
  };
}

// ============================================================================
// 7. RADIOLOGY, PATHOLOGY & CLINICAL VISIT NOTE EXTRACTOR
// ============================================================================

function extractRadiologyOrClinicalNoteFields(
  src: string,
  category: DocumentCategory,
  displayDate: string,
) {
  const scrubbedModCorpus = src.replace(
    /\b(?:COMPARISON|PRIOR\s+STUDIES|PRIOR\s+EXAMS)\s*:[\s\S]*?(?=\b(?:INDICATIONS|HISTORY|TECHNIQUE|FINDINGS|IMPRESSION|ASSESSMENT)\s*:|$)/gi,
    " ",
  );

  let modality: string = category;
  if (category === "Radiology") {
    if (/\b(?:BIOPSY|STEREOTACTIC|CORE\s+NEEDLE\s+BIOPSY|FNA)\b/i.test(scrubbedModCorpus)) {
      modality = "Biopsy";
    } else if (
      /\b(?:BREAST\s+MR[I1]|MR[I1]\s+(?:OF\s+(?:THE\s+)?)?(?:BILATERAL\s+|LEFT\s+|RIGHT\s+)?(?:BREASTS?|BRAIN|SPINE|PROSTATE|ABDOMEN)|MR\s+BREAST)\b/i.test(
        scrubbedModCorpus,
      )
    ) {
      modality = "MRI";
    } else if (
      /\b(?:ULTRASOUND|SONOGRAM|SONOGRAPHY)\b/i.test(scrubbedModCorpus) &&
      !/\b(?:MAMMOGRAM|MAMMOGRAPHY|TOMOSYNTHESIS)\b/i.test(scrubbedModCorpus)
    ) {
      modality = "Ultrasound";
    } else if (
      /\b(?:MAMMOGRAM|MAMMOGRAPHY|TOMOSYNTHESIS|BI-?RADS|BIRADS)\b/i.test(scrubbedModCorpus)
    ) {
      modality = "Mammogram";
    } else if (/\b(?:BONE\s+DENSITOMETRY|DEXA|DXA)\b/i.test(scrubbedModCorpus)) {
      modality = "DEXA";
    } else if (/\bPET(?:\/CT)?\b/i.test(scrubbedModCorpus)) {
      modality = "PET";
    } else if (/\b(?:CT|LDCT|CORONARY\s+CALCIUM)\b/i.test(scrubbedModCorpus)) {
      modality = "CT";
    } else if (/\b(?:X-?RAY|RADIOGRAPH)\b/i.test(scrubbedModCorpus)) {
      modality = "X-Ray";
    }
  } else if (category === "Clinical Note") {
    if (/\bOPERATIVE\s+REPORT\b/i.test(src)) modality = "Operative Note";
    else if (/\bCONSULTATION\s+NOTE\b/i.test(src)) modality = "Consult Note";
    else modality = "Office Visit Note";
  }

  const titleM = src.match(
    /(?:Exam\s*Description|Study\s*Description|EXAM(?:INATION)?|PROCEDURE)\s*:\s*(?:\r?\n\s*)?([^\r\n|]+)/i,
  );
  const rawTitle = titleM ? titleM[1]!.trim() : `${modality} Report`;
  const title = displayDate && displayDate !== "Undated" ? `${displayDate} — ${rawTitle}` : rawTitle;

  let laterality = "";
  if (/\bBILATERAL\b/i.test(`${title} ${scrubbedModCorpus}`)) laterality = "Bilateral";
  else if (/\bLEFT\b/i.test(title) && !/\bRIGHT\b/i.test(title)) laterality = "Left";
  else if (/\bRIGHT\b/i.test(title) && !/\bLEFT\b/i.test(title)) laterality = "Right";

  // BI-RADS (normalizing OCR `O` -> `0`)
  let birads = "";
  const biradsM = src.match(
    /\b(?:BI-?RADS?|BIRADS?)(?:\s+CATEGORY)?\s*[:\-–—]?\s*([0O1-6][A-C]?(?:\s*[-–—:]\s*[A-Za-z\s\/]+)?)/i,
  );
  if (biradsM && biradsM[1]) {
    birads = `BI-RADS ${biradsM[1].trim()}`
      .replace(/\b(BI-?RADS?|BIRADS?)\s*O\b/i, "BI-RADS 0")
      .replace(/\s+/g, " ")
      .slice(0, 75);
  }

  // Breast Density
  let breastDensity = "";
  if (/almost\s+entirely\s+fatty/i.test(src)) breastDensity = "Almost entirely fatty";
  else if (/scattered\s+(?:areas\s+of\s+)?fibroglandular/i.test(src))
    breastDensity = "Scattered areas of fibroglandular density";
  else if (/heterogeneously\s+dense/i.test(src)) breastDensity = "Heterogeneously dense";
  else if (/extremely\s+dense/i.test(src)) breastDensity = "Extremely dense";

  const accM = src.match(
    /\b(?:ACC|Accession(?:\s*(?:No\.?|Number|#))?|Specimen\s*ID)\s*[:#|]\s*(?:\r?\n\s*)?([A-Z0-9\-]{5,24})\b/i,
  );
  const accessionNumber = accM ? accM[1]!.trim().toUpperCase() : "";

  const clinM = src.match(
    /(?:Interpreting\s+Radiologist|Electronically\s+Signed\s+By|Attending\s+Physician|Pathologist|Provider|Surgeon)\s*:\s*([^\r\n]+)/i,
  );
  const clinician = clinM ? clinM[1]!.trim() : "";

  const facM = src.match(/(?:Location|Facility|Performed\s+At)\s*:\s*(?:\r?\n\s*)?([^\r\n|]+)/i);
  const facility = facM ? facM[1]!.trim() : "";

  const indM = src.match(
    /\b(?:CLINICAL\s+HISTORY|INDICATIONS?|CHIEF\s+COMPLAINT|REASON\s+FOR\s+VISIT)\s*:\s*([\s\S]*?)(?=\n\s*[A-Z][A-Z\s\/&]{2,}:|$)/i,
  );
  const findM = src.match(
    /\b(?:FINDINGS|HISTORY\s+OF\s+PRESENT\s+ILLNESS|HPI|PHYSICAL\s+EXAM|FINAL\s+(?:PATHOLOGIC\s+)?DIAGNOSIS|DIAGNOSIS)\s*:\s*([\s\S]*?)(?=\b(?:IMPRESSION|ASSESSMENT\s*(?:&|AND)?\s*PLAN|PLAN|RECOMMENDATIONS?|Electronically\s+Signed)\b|$)/i,
  );
  const impM = src.match(
    /\b(?:IMPRESSION|ASSESSMENT\s*(?:&|AND)?\s*PLAN|PLAN|RECOMMENDATIONS?)\s*:\s*([\s\S]*?)(?=\b(?:Electronically\s+Signed|CONFIDENTIAL|Page\s+\d+)\b|$)/i,
  );

  const indication = indM ? indM[1]!.replace(/\s+/g, " ").trim() : "";
  const findings = findM
    ? findM[1]!.replace(/\s+/g, " ").trim()
    : src.slice(0, 700).replace(/\s+/g, " ").trim();
  const recommendation = impM ? impM[1]!.replace(/\s+/g, " ").trim() : "";

  // Structured Imaging Scores (Lung-RADS, TI-RADS, DEXA T-Score, Coronary Calcium Agatston)
  const structuredExtras: Record<string, unknown> = {};
  const lungRadsM = src.match(/\bLung-?RADS\s*(?:Category\s*)?[:\-]?\s*([1-4][ABX]?)\b/i);
  if (lungRadsM) structuredExtras.lungRads = lungRadsM[1]!.toUpperCase();

  const tiRadsM = src.match(/\b(?:ACR\s+)?TI-?RADS\s*(?:TR)?\s*[:\-]?\s*([1-5])\b/i);
  if (tiRadsM) structuredExtras.tiRads = parseInt(tiRadsM[1]!, 10);

  const dexaM = src.match(
    /\b(?:Femoral\s+Neck\s+)?T-?score\s*[:=]?\s*(-?\d+(?:\.\d+)?)\b/i,
  );
  if (dexaM) structuredExtras.dexaTScore = parseFloat(dexaM[1]!);

  const cacM = src.match(
    /\b(?:Agatston|Coronary\s+(?:Artery\s+)?Calcium)\s*(?:Score)?\s*[:=]?\s*(\d{1,5}(?:\.\d+)?)\b/i,
  );
  if (cacM) structuredExtras.coronaryCalciumAgatston = parseFloat(cacM[1]!);

  const thyroidSizeM = src.match(/thyroid\s+nodule[^.\n]*?(\d+(?:\.\d+)?)\s*cm\b/i);
  if (thyroidSizeM) structuredExtras.thyroidNoduleSizeCm = parseFloat(thyroidSizeM[1]!);

  const pancCystSizeM = src.match(/pancreatic\s+cyst[^.\n]*?(\d+(?:\.\d+)?)\s*cm\b/i);
  if (pancCystSizeM) structuredExtras.pancreaticCystSizeCm = parseFloat(pancCystSizeM[1]!);

  const isAbnormal = Boolean(
    /\bBI-?RADS\s*[03456]\b/i.test(birads) ||
      (typeof structuredExtras.lungRads === "string" && /^[34]/.test(structuredExtras.lungRads)) ||
      (typeof structuredExtras.tiRads === "number" && structuredExtras.tiRads >= 4) ||
      (typeof structuredExtras.dexaTScore === "number" && structuredExtras.dexaTScore <= -2.5) ||
      (typeof structuredExtras.coronaryCalciumAgatston === "number" &&
        structuredExtras.coronaryCalciumAgatston >= 100) ||
      (category === "Pathology" &&
        /\b(?:carcinoma|DCIS|LCIS|ADH|ALH|malignan|atypia|atypical\s+ductal\s+hyperplasia|atypical\s+lobular\s+hyperplasia)\b/i.test(
          findings,
        )),
  );

  return {
    modality,
    title,
    laterality,
    facility,
    clinician,
    accessionNumber,
    birads,
    breastDensity,
    isAbnormal,
    indication,
    findings,
    recommendation,
    structuredExtras,
  };
}

export function extractDocumentDos(
  src: string,
  fileBase: string,
): { dosISO: string; displayDate: string } {
  const cleaned = String(src || "")
    .replace(/\b(?:Date\s*of\s*Birth|D\/O\/B|DOB(?:\s*\/\s*Gender)?|MRN\/DOB)\s*:\s*[^\r\n]*/gi, " ")
    .replace(
      /\b(?:COMPARISON|PRIOR\s+STUDIES)\s*:[\s\S]*?(?=\b(?:INDICATIONS|HISTORY|TECHNIQUE|FINDINGS|IMPRESSION)\s*:|$)/gi,
      " ",
    );

  const m = cleaned.match(
    /(?:Specimen\s*Collection\s*Date\/Time|Sample\s*Collected|Collection\s*Date|Exam\s*Date|Study\s*Date|Date\s*of\s*Service|Date\s*of\s*Visit|Encounter\s*Date|Report\s*Date)\s*[:|]\s*(?:\r?\n\s*)?([^\r\n|]+)/i,
  );
  if (m && m[1]) {
    const p = parseFlexibleDate(m[1]);
    if (p) return p;
  }
  const fileP = parseFlexibleDate(fileBase);
  if (fileP) return fileP;
  return { dosISO: "", displayDate: "Undated" };
}

// ============================================================================
// 8. MASTER DETERMINISTIC CLINICAL PARSER + BIOPSY<->PATHOLOGY CORRELATION
// ============================================================================

export function parseClinicalDocumentText(
  rawText: string,
  fileName: string,
  pageRange: { startPage: number; endPage: number } = { startPage: 1, endPage: 1 },
): ParsedClinicalDocument {
  const src = String(rawText || "")
    .replace(/\u2013|\u2014/g, "-")
    .replace(
      /\*\* INBOUND NOTIFICATION: FAX RECEIVED SUCCESSFULLY \*\*[\s\S]*?(?=(?:Patient\s*Information|Patient\s*Name|Specimen\s*Collection|Study\s*Date|EXAM|CHIEF\s+COMPLAINT|natera))/i,
      " ",
    );
  const fileBase = String(fileName || "").replace(/\.[^.]+$/, "");

  const demographics = extractPatientDemographicsAndBiometrics(src);
  const clinicalHistory = extractStructuredClinicalAndFamilyHistory(src);
  const category = classifyDocumentCategory(src, fileBase);
  const dosObj = extractDocumentDos(src, fileBase);

  // Strict DOB !== DOS isolation
  if (demographics.dob && demographics.dob === dosObj.displayDate) {
    demographics.dob = "";
    demographics.dobIso = "";
  }

  if (category === "Laboratory") {
    const labData = extractStructuredLaboratoryData(src, dosObj.dosISO, dosObj.displayDate);
    return {
      category: "Laboratory",
      modality: "Laboratory",
      dosISO: labData.collectionDateIso || labData.reportDateIso || dosObj.dosISO,
      displayDate: labData.collectionDateDisplay || labData.reportDateDisplay || dosObj.displayDate,
      title: labData.panelName,
      laterality: "",
      facility: labData.performingLab || labData.orderingClinic || "",
      clinician: labData.orderingProvider || labData.labDirector || "",
      accessionNumber: labData.accessionOrCaseId || "",
      birads: "",
      breastDensity: "",
      isAbnormal: labData.isAbnormal,
      indication: "",
      findings: labData.summaryText,
      recommendation: labData.recommendations || "",
      structuredExtras: {
        analyteCount: labData.analytes.length,
        abnormalCount: labData.analytes.filter((a) => a.isAbnormal).length,
      },
      demographics,
      clinicalHistory,
      labData,
      startPage: pageRange.startPage,
      endPage: pageRange.endPage,
      rawText: src,
    };
  }

  const radOrNote = extractRadiologyOrClinicalNoteFields(src, category, dosObj.displayDate);

  return {
    category,
    modality: radOrNote.modality,
    dosISO: dosObj.dosISO,
    displayDate: dosObj.displayDate,
    title: radOrNote.title,
    laterality: radOrNote.laterality,
    facility: radOrNote.facility,
    clinician: radOrNote.clinician,
    accessionNumber: radOrNote.accessionNumber,
    birads: radOrNote.birads,
    breastDensity: radOrNote.breastDensity,
    isAbnormal: radOrNote.isAbnormal,
    indication: radOrNote.indication,
    findings: radOrNote.findings,
    recommendation: radOrNote.recommendation,
    structuredExtras: radOrNote.structuredExtras,
    demographics,
    clinicalHistory,
    labData: null,
    startPage: pageRange.startPage,
    endPage: pageRange.endPage,
    rawText: src,
  };
}

/**
 * Date-matches Biopsy radiology reports with Surgical Pathology reports (<= 14 days apart).
 */
export function correlateBiopsyAndPathologyDocs(docs: ParsedClinicalDocument[]): void {
  const biopsies = docs.filter(
    (d) =>
      d.category === "Radiology" &&
      (d.modality === "Biopsy" || /\bbiopsy\b/i.test(`${d.title} ${d.findings}`)),
  );
  const pathologies = docs.filter((d) => d.category === "Pathology");

  for (const bx of biopsies) {
    if (!bx.dosISO) continue;
    const bxTime = new Date(bx.dosISO).getTime();
    for (const pathDoc of pathologies) {
      if (!pathDoc.dosISO) continue;
      const pathTime = new Date(pathDoc.dosISO).getTime();
      const dayDelta = Math.abs(Math.round((pathTime - bxTime) / 86_400_000));
      if (dayDelta <= 14) {
        bx.biopsyPathologyCorrelation = {
          correlatedDocTitle: pathDoc.title,
          correlatedDate: pathDoc.displayDate,
          dayDelta,
          pathologyFindings: pathDoc.findings.slice(0, 260),
        };
        bx.structuredExtras = {
          ...bx.structuredExtras,
          biopsyPathologyCorrelation: bx.biopsyPathologyCorrelation,
        };
        pathDoc.structuredExtras = {
          ...pathDoc.structuredExtras,
          correlatedBiopsyTitle: bx.title,
          correlatedBiopsyDate: bx.displayDate,
          dayDelta,
        };
      }
    }
  }
}

// ============================================================================
// 9. AUTO-PREPOPULATION MAPPER -> 69-MODEL ASSESSMENT QUESTION KEYS
// ============================================================================

export function mapParsedDocumentToResponses(
  doc: ParsedClinicalDocument,
): PrepopulatedResponseField[] {
  const out: PrepopulatedResponseField[] = [];
  const seen = new Set<string>();

  const push = (
    questionKey: string,
    answerValue: unknown,
    provenance: "AI_PARSED" | "EHR_LAB_IMPORT",
    confidenceScore: number,
    sourceExcerpt: string,
  ) => {
    if (seen.has(questionKey) || answerValue === null || answerValue === undefined) return;
    seen.add(questionKey);
    out.push({
      questionKey,
      answerValue,
      provenance,
      confidenceScore,
      sourceExcerpt: sourceExcerpt.slice(0, 320),
    });
  };

  const d = doc.demographics;
  const h = doc.clinicalHistory;
  const corpus = doc.rawText;

  // 1. Biometrics & Vitals
  if (d.heightCm && d.heightCm >= 100 && d.heightCm <= 250) {
    push("height_cm", d.heightCm, "AI_PARSED", 0.96, `Extracted Height: ${d.heightDisplay}`);
  }
  if (d.weightKg && d.weightKg >= 25 && d.weightKg <= 350) {
    push("weight_kg", d.weightKg, "AI_PARSED", 0.96, `Extracted Weight: ${d.weightDisplay}`);
  }
  if (d.vitals.systolicBp && d.vitals.systolicBp >= 70 && d.vitals.systolicBp <= 260) {
    push(
      "systolic_bp_mmhg",
      d.vitals.systolicBp,
      "EHR_LAB_IMPORT",
      0.97,
      `Recorded Blood Pressure: ${d.vitals.bp}`,
    );
  }
  if (d.vitals.heartRateBpm && d.vitals.heartRateBpm >= 30 && d.vitals.heartRateBpm <= 220) {
    push(
      "heart_rate_bpm",
      d.vitals.heartRateBpm,
      "EHR_LAB_IMPORT",
      0.97,
      `Recorded Heart Rate: ${d.vitals.hr} bpm`,
    );
  }

  // 2. Radiology & Pathology Markers
  if (doc.breastDensity) {
    const densityMap: Record<string, string> = {
      "Almost entirely fatty": "A",
      "Scattered areas of fibroglandular density": "B",
      "Heterogeneously dense": "C",
      "Extremely dense": "D",
    };
    const code = densityMap[doc.breastDensity];
    if (code) {
      push(
        "breast_density_birads",
        code,
        "AI_PARSED",
        0.96,
        `Mammography Breast Density: ${doc.breastDensity} (BI-RADS ${code})`,
      );
    }
  }

  if (
    /\b(?:atypical\s+ductal\s+hyperplasia|atypical\s+lobular\s+hyperplasia|\bADH\b|\bALH\b|\bLCIS\b|lobular\s+carcinoma\s+in\s+situ)\b/i.test(
      corpus,
    )
  ) {
    push(
      "has_atypical_hyperplasia_or_lcis",
      true,
      "AI_PARSED",
      0.95,
      `Pathology/History indicates high-risk breast lesion (ADH/ALH/LCIS): ${doc.findings.slice(0, 180)}`,
    );
  }

  if (doc.modality === "Biopsy" || /\bprior\s+breast\s+biops(?:y|ies)\b/i.test(corpus)) {
    const cntM = corpus.match(/\b(\d)\s+prior\s+breast\s+biops/i);
    push(
      "breast_biopsy_count",
      cntM ? parseInt(cntM[1]!, 10) : 1,
      "AI_PARSED",
      0.9,
      `Breast biopsy documented in ${doc.title}`,
    );
  }

  if (typeof doc.structuredExtras.dexaTScore === "number") {
    push(
      "dexa_femoral_neck_t_score",
      doc.structuredExtras.dexaTScore,
      "EHR_LAB_IMPORT",
      0.96,
      `DEXA T-Score: ${doc.structuredExtras.dexaTScore}`,
    );
  }
  if (typeof doc.structuredExtras.coronaryCalciumAgatston === "number") {
    push(
      "coronary_calcium_agatston_score",
      doc.structuredExtras.coronaryCalciumAgatston,
      "EHR_LAB_IMPORT",
      0.96,
      `Coronary Calcium Agatston Score: ${doc.structuredExtras.coronaryCalciumAgatston}`,
    );
  }
  if (typeof doc.structuredExtras.lungRads === "string") {
    push(
      "lung_rads_category",
      doc.structuredExtras.lungRads,
      "EHR_LAB_IMPORT",
      0.96,
      `Lung-RADS Category: ${doc.structuredExtras.lungRads}`,
    );
  }
  if (typeof doc.structuredExtras.tiRads === "number") {
    push("has_known_thyroid_nodule", true, "AI_PARSED", 0.94, `Thyroid nodule (TI-RADS ${doc.structuredExtras.tiRads})`);
    push(
      "thyroid_nodule_tirads_level",
      doc.structuredExtras.tiRads,
      "EHR_LAB_IMPORT",
      0.95,
      `ACR TI-RADS Level: TR${doc.structuredExtras.tiRads}`,
    );
  }
  if (typeof doc.structuredExtras.thyroidNoduleSizeCm === "number") {
    push("has_known_thyroid_nodule", true, "AI_PARSED", 0.94, `Thyroid nodule size: ${doc.structuredExtras.thyroidNoduleSizeCm} cm`);
    push(
      "thyroid_nodule_size_cm",
      doc.structuredExtras.thyroidNoduleSizeCm,
      "EHR_LAB_IMPORT",
      0.94,
      `Thyroid nodule size: ${doc.structuredExtras.thyroidNoduleSizeCm} cm`,
    );
  }
  if (typeof doc.structuredExtras.pancreaticCystSizeCm === "number") {
    push("has_known_pancreatic_cyst", true, "AI_PARSED", 0.94, `Pancreatic cyst size: ${doc.structuredExtras.pancreaticCystSizeCm} cm`);
    push(
      "pancreatic_cyst_size_cm",
      doc.structuredExtras.pancreaticCystSizeCm,
      "EHR_LAB_IMPORT",
      0.94,
      `Pancreatic cyst size: ${doc.structuredExtras.pancreaticCystSizeCm} cm`,
    );
  }

  // 3. Medical, Surgical, Social & Reproductive History
  const pmhCorpus = `${h.medicalHistory} ${h.surgicalHistory} ${doc.indication} ${doc.findings}`;
  if (/\b(?:hypertension|HTN|high\s+blood\s+pressure)\b/i.test(pmhCorpus)) {
    push("has_hypertension", true, "AI_PARSED", 0.92, `PMH mentions hypertension`);
  }
  if (/\b(?:type\s*[12]\s+diabetes|diabetes\s+mellitus|\bT2DM\b|\bDM2\b)\b/i.test(pmhCorpus)) {
    push("has_diabetes", true, "AI_PARSED", 0.92, `PMH mentions diabetes mellitus`);
  }
  if (/\b(?:atrial\s+fibrillation|\bAFib\b|\bA-?fib\b)\b/i.test(pmhCorpus)) {
    push("has_atrial_fibrillation", true, "AI_PARSED", 0.93, `PMH mentions atrial fibrillation`);
  }
  if (/\b(?:congestive\s+heart\s+failure|heart\s+failure|\bCHF\b|\bHFrEF\b|\bHFpEF\b)\b/i.test(pmhCorpus)) {
    push("has_heart_failure", true, "AI_PARSED", 0.92, `PMH mentions heart failure`);
  }
  if (/\b(?:COPD|chronic\s+obstructive\s+pulmonary|emphysema)\b/i.test(pmhCorpus)) {
    push("copd_history", true, "AI_PARSED", 0.92, `PMH mentions COPD/emphysema`);
  }
  if (/\b(?:prior\s+stroke|history\s+of\s+stroke|cerebrovascular\s+accident|\bCVA\b|\bTIA\b)\b/i.test(pmhCorpus)) {
    push("has_prior_stroke_or_tia", true, "AI_PARSED", 0.91, `PMH mentions prior stroke/TIA`);
  }
  if (/\b(?:deep\s+vein\s+thrombosis|pulmonary\s+embolism|prior\s+DVT|prior\s+PE)\b/i.test(pmhCorpus)) {
    push("has_prior_dvt_or_pe", true, "AI_PARSED", 0.92, `PMH mentions prior DVT/PE`);
  }
  if (/\b(?:rheumatoid\s+arthritis)\b/i.test(pmhCorpus)) {
    push("has_rheumatoid_arthritis", true, "AI_PARSED", 0.91, `PMH mentions rheumatoid arthritis`);
  }
  if (/\b(?:cirrhosis|chronic\s+hepatitis\s+B|chronic\s+HBV)\b/i.test(pmhCorpus)) {
    push("has_chronic_hbv_or_cirrhosis", true, "AI_PARSED", 0.93, `PMH mentions chronic HBV/cirrhosis`);
  }
  if (/\b(?:personal\s+history\s+of\s+breast\s+cancer|invasive\s+ductal\s+carcinoma|invasive\s+lobular\s+carcinoma|\bDCIS\b)\b/i.test(pmhCorpus)) {
    push("has_personal_breast_cancer", true, "AI_PARSED", 0.93, `History/Pathology indicates personal breast cancer`);
  }
  if (/\b(?:personal\s+history\s+of\s+(?:colon|colorectal)\s+cancer)\b/i.test(pmhCorpus)) {
    push("has_personal_colorectal_cancer", true, "AI_PARSED", 0.92, `PMH indicates colorectal cancer`);
  }
  if (/\b(?:personal\s+history\s+of\s+ovarian\s+cancer)\b/i.test(pmhCorpus)) {
    push("has_personal_ovarian_cancer", true, "AI_PARSED", 0.92, `PMH indicates ovarian cancer`);
  }

  // Medications
  if (/\b(?:prednisone|dexamethasone|methylprednisolone|chronic\s+steroid|glucocorticoid)\b/i.test(h.medications)) {
    push("uses_long_term_glucocorticoids", true, "AI_PARSED", 0.89, `Medications: ${h.medications.slice(0, 140)}`);
  }
  if (/\b(?:aspirin|clopidogrel|plavix|ibuprofen|naproxen|meloxicam|celecoxib)\b/i.test(h.medications)) {
    push("uses_nsaid_or_antiplatelet", true, "AI_PARSED", 0.9, `Medications: ${h.medications.slice(0, 140)}`);
  }

  // Smoking / Pack-years
  const smokeCorpus = `${h.socialHistory} ${corpus}`;
  const packYrM = smokeCorpus.match(/\b(\d{1,3}(?:\.\d+)?)\s*pack[\s\-]*years?\b/i);
  if (packYrM) {
    push("pack_years", parseFloat(packYrM[1]!), "AI_PARSED", 0.94, `Smoking history: ${packYrM[0]}`);
  }
  if (/\bcurrent\s+(?:daily\s+)?smoker\b/i.test(smokeCorpus)) {
    push("smoking_status", "current", "AI_PARSED", 0.93, "Social history: Current smoker");
  } else if (/\bformer\s+smoker\b/i.test(smokeCorpus)) {
    push("smoking_status", "former", "AI_PARSED", 0.93, "Social history: Former smoker");
  } else if (/\bnever\s+smoker\b|\bnon-?smoker\b/i.test(smokeCorpus)) {
    push("smoking_status", "never", "AI_PARSED", 0.92, "Social history: Never smoker");
  }

  // Reproductive History
  const reproCorpus = `${h.reproductiveHistory} ${corpus}`;
  const menarcheM = reproCorpus.match(/\bmenarche\s*(?:at\s*age\s*|age\s*[:\-]?\s*)?(\d{1,2})\b/i);
  if (menarcheM) {
    push("age_at_menarche", parseInt(menarcheM[1]!, 10), "AI_PARSED", 0.91, `Menarche age: ${menarcheM[1]}`);
  }
  const firstBirthM = reproCorpus.match(/\bfirst\s+(?:live\s+)?birth\s*(?:at\s*age\s*|age\s*[:\-]?\s*)?(\d{2})\b/i);
  if (firstBirthM) {
    push("age_at_first_live_birth", parseInt(firstBirthM[1]!, 10), "AI_PARSED", 0.9, `First live birth age: ${firstBirthM[1]}`);
  }
  if (/\bpost-?menopausal\b/i.test(reproCorpus)) {
    push("is_postmenopausal", true, "AI_PARSED", 0.92, "Reproductive history: Postmenopausal");
  }

  // 4. Genetics & Structured Family History -> Pedigree & First-Degree Counts
  if (/Mutation\s+Detected|Lynch\s+Syndrome/i.test(h.geneticsSummary)) {
    push("known_brca_or_lynch_family_mutation", true, "EHR_LAB_IMPORT", 0.98, h.geneticsSummary);
  }

  if (h.familyHistoryEntries.length > 0) {
    const firstDegreeSet = new Set(["mother", "father", "sister", "brother", "daughter", "son"]);
    let fdrBreast = 0;
    let fdrCrc = 0;
    let fdrOvarian = 0;
    let fdrPancreatic = 0;
    let fdrGastric = 0;
    let youngestBreast: number | null = null;
    let youngestCrc: number | null = null;

    for (const entry of h.familyHistoryEntries) {
      const isFdr = firstDegreeSet.has(entry.relative.toLowerCase());
      const cond = entry.condition.toLowerCase();
      const dxAge = entry.ageAtDiagnosis ? parseInt(entry.ageAtDiagnosis, 10) : null;

      if (cond.includes("breast")) {
        if (isFdr) fdrBreast += 1;
        if (dxAge && (youngestBreast === null || dxAge < youngestBreast)) youngestBreast = dxAge;
      }
      if (cond.includes("colon") || cond.includes("colorectal")) {
        if (isFdr) fdrCrc += 1;
        if (dxAge && (youngestCrc === null || dxAge < youngestCrc)) youngestCrc = dxAge;
      }
      if (cond.includes("ovarian") && isFdr) fdrOvarian += 1;
      if (cond.includes("pancreatic") && isFdr) fdrPancreatic += 1;
      if (cond.includes("gastric") && isFdr) fdrGastric += 1;
      if (cond.includes("prostate")) {
        push("has_prostate_cancer_family_history", true, "AI_PARSED", 0.92, `${entry.relative}: ${entry.condition}`);
      }
      if (cond.includes("aneurysm") || cond.includes("aaa")) {
        push("has_family_history_aaa", true, "AI_PARSED", 0.92, `${entry.relative}: ${entry.condition}`);
      }
      if (cond.includes("hip fracture") && (entry.relative.toLowerCase() === "mother" || entry.relative.toLowerCase() === "father")) {
        push("parent_hip_fracture_history", true, "AI_PARSED", 0.92, `${entry.relative}: ${entry.condition}`);
      }
      if (cond.includes("diabetes")) {
        push("has_family_history_diabetes", true, "AI_PARSED", 0.91, `${entry.relative}: ${entry.condition}`);
      }
    }

    if (fdrBreast > 0) {
      push("first_degree_breast_cancer_count", fdrBreast, "AI_PARSED", 0.95, `Family history: ${h.familyHistorySummary}`);
    }
    if (youngestBreast !== null) {
      push("youngest_family_breast_cancer_age", youngestBreast, "AI_PARSED", 0.94, `Youngest family breast cancer dx age: ${youngestBreast}`);
    }
    if (fdrCrc > 0) {
      push("first_degree_crc_count", fdrCrc, "AI_PARSED", 0.95, `Family history: ${h.familyHistorySummary}`);
    }
    if (youngestCrc !== null) {
      push("youngest_family_crc_age", youngestCrc, "AI_PARSED", 0.94, `Youngest family CRC dx age: ${youngestCrc}`);
    }
    if (fdrOvarian > 0) {
      push("first_degree_ovarian_cancer_count", fdrOvarian, "AI_PARSED", 0.95, `Family history: ${h.familyHistorySummary}`);
    }
    if (fdrPancreatic > 0) {
      push("first_degree_pancreatic_cancer_count", fdrPancreatic, "AI_PARSED", 0.95, `Family history: ${h.familyHistorySummary}`);
    }
    if (fdrGastric > 0) {
      push("first_degree_gastric_cancer_count", fdrGastric, "AI_PARSED", 0.95, `Family history: ${h.familyHistorySummary}`);
    }
  }

  // 5. Structured Lab Analytes -> Exact Lab Question Keys
  if (doc.labData && doc.labData.analytes.length > 0) {
    const labMatchers: Array<{ rx: RegExp; key: string }> = [
      { rx: /\b(?:hba1c|hemoglobin\s*a1c|a1c)\b/i, key: "lab_hba1c_percent" },
      { rx: /\bldl\b/i, key: "lab_ldl_mg_dl" },
      { rx: /\bhdl\b/i, key: "lab_hdl_mg_dl" },
      { rx: /\btotal\s+cholesterol\b|^cholesterol$/i, key: "lab_total_cholesterol_mg_dl" },
      { rx: /\begfr\b/i, key: "lab_egfr_ml_min" },
      { rx: /\b(?:uacr|albumin[\s\/\-]+creatinine)\b/i, key: "lab_uacr_mg_g" },
      { rx: /\bast\b|\bsgot\b/i, key: "lab_ast_u_l" },
      { rx: /\balt\b|\bsgpt\b/i, key: "lab_alt_u_l" },
      { rx: /\bplatelets?\b|\bplt\b/i, key: "lab_platelets_10e9_l" },
      { rx: /^albumin\b/i, key: "lab_albumin_g_dl" },
      { rx: /\bpsa\b/i, key: "lab_psa_ng_ml" },
      { rx: /\bca-?125\b/i, key: "lab_ca125_u_ml" },
      { rx: /\bhe4\b/i, key: "lab_he4_pmol_l" },
      { rx: /\bnt-?probnp\b/i, key: "lab_nt_probnp_pg_ml" },
      { rx: /\blp\(a\)|lipoprotein\s*\(a\)/i, key: "lab_lpa_nmol_l" },
    ];

    for (const a of doc.labData.analytes) {
      const numeric = parseFloat(a.resultValue.replace(/^[<>]=?\s*/, ""));
      if (Number.isNaN(numeric)) continue;
      for (const m of labMatchers) {
        if (m.rx.test(a.analyteName)) {
          push(
            m.key,
            numeric,
            "EHR_LAB_IMPORT",
            0.99,
            `${a.analyteName}: ${a.resultValue} ${a.units} (Ref: ${a.referenceRange || "N/A"}) [${a.abnormalFlag}]`,
          );
          break;
        }
      }
    }
  }

  return out;
}

// ============================================================================
// 10. HL7 v2.x (SIU, ORM, ORU^R01) PARSER & ACK GENERATOR
// ============================================================================

export function isHl7Payload(text: string): boolean {
  const trimmed = String(text || "").trim();
  return /^(?:FHS|BHS|MSH)[|^~\\&]/.test(trimmed);
}

export function splitHl7Messages(rawText: string): string[] {
  const lines = String(rawText || "")
    .replace(/\r\n/g, "\r")
    .replace(/\n/g, "\r")
    .split("\r");
  const msgs: string[] = [];
  let cur: string[] = [];

  for (const rawLine of lines) {
    const ln = rawLine.trim();
    if (!ln || /^(?:FHS|BHS|BTS|FTS)[|^~\\&]/.test(ln)) continue;
    if (/^MSH[^A-Za-z0-9]/.test(ln) && cur.length > 0) {
      msgs.push(cur.join("\r"));
      cur = [ln];
    } else {
      cur.push(ln);
    }
  }
  if (cur.length > 0) msgs.push(cur.join("\r"));
  return msgs.filter((m) => /^MSH[^A-Za-z0-9]/.test(m));
}

export function parseHl7Segments(hl7Text: string): ParsedHl7Message {
  const raw = String(hl7Text || "").trim();
  const fSep = raw.charAt(3) || "|";
  const cSep = raw.charAt(4) || "^";
  const rSep = raw.charAt(5) || "~";
  const lines = raw.split(/\r\n|\r|\n/).filter(Boolean);

  const getF = (arr: string[], idx: number, isMsh: boolean) => {
    const i = isMsh ? idx - 1 : idx;
    return i >= 0 && i < arr.length ? String(arr[i] ?? "") : "";
  };
  const getC = (val: string, idx: number) => {
    const p = String(val || "").split(cSep);
    return idx >= 0 && idx < p.length ? String(p[idx] ?? "").trim() : "";
  };

  const out: ParsedHl7Message = {
    msh: {
      sendingApplication: "",
      sendingFacility: "",
      messageType: "",
      triggerEvent: "",
      messageControlId: "",
    },
    pid: {
      patientName: "",
      firstName: "Unknown",
      lastName: "Patient",
      mrn: "",
      dob: "",
      dobIso: "",
      age: "",
      sex: "Unknown",
      phone: "",
      email: "",
      address: "",
      heightDisplay: "",
      heightCm: null,
      weightDisplay: "",
      weightKg: null,
      bmi: "",
      bmiNumeric: null,
      vitals: {},
    },
    sch: {},
    aisList: [],
    obrList: [],
    obxList: [],
    nteList: [],
  };

  for (const line of lines) {
    const f = line.split(fSep);
    const seg = f[0];

    if (seg === "MSH") {
      const mType = getF(f, 9, true);
      out.msh = {
        sendingApplication: getF(f, 3, true),
        sendingFacility: getF(f, 4, true),
        messageType: getC(mType, 0).toUpperCase(),
        triggerEvent: getC(mType, 1).toUpperCase(),
        messageControlId: getF(f, 10, true).trim(),
      };
    } else if (seg === "PID") {
      const pid3 = getF(f, 3, false).split(rSep)[0] ?? "";
      const pid5 = getF(f, 5, false).split(rSep)[0] ?? "";
      const rawDob = getF(f, 7, false).slice(0, 8);
      const dobParsed = parseFlexibleDate(rawDob);
      const pid11 = getF(f, 11, false).split(rSep)[0] ?? "";
      const addrParts = [getC(pid11, 0), getC(pid11, 2), getC(pid11, 3), getC(pid11, 4)].filter(
        Boolean,
      );
      const lastName = getC(pid5, 0) || "Patient";
      const firstName = getC(pid5, 1) || "Unknown";
      const fullName = `${firstName} ${lastName}`.trim();
      const sexChar = getF(f, 8, false).trim().toUpperCase();

      out.pid = {
        ...out.pid,
        mrn: getC(pid3, 0).toUpperCase(),
        patientName: fullName,
        firstName,
        lastName,
        dob: dobParsed ? dobParsed.displayDate : "",
        dobIso: dobParsed ? dobParsed.dosISO : "",
        age:
          dobParsed && dobParsed.dosISO.length >= 4
            ? String(new Date().getFullYear() - parseInt(dobParsed.dosISO.slice(0, 4), 10))
            : "",
        sex: sexChar === "M" ? "Male" : sexChar === "F" ? "Female" : "Unknown",
        phone: formatStandardPhone(getC(getF(f, 13, false).split(rSep)[0] ?? "", 0)),
        address: addrParts.join(", "),
      };
    } else if (seg === "SCH") {
      const startRaw = getC(getF(f, 11, false), 3) || getC(getF(f, 11, false), 0);
      const dtObj = parseFlexibleDate(startRaw);
      out.sch = {
        apptId: getC(getF(f, 2, false), 0) || getC(getF(f, 1, false), 0),
        apptDateIso: dtObj ? dtObj.dosISO : "",
        apptTime:
          startRaw.length >= 12 ? `${startRaw.slice(8, 10)}:${startRaw.slice(10, 12)}` : "",
        reason: getC(getF(f, 7, false), 1) || getC(getF(f, 7, false), 0),
        status: getC(getF(f, 25, false), 0) || "BOOKED",
      };
    } else if (seg === "AIS") {
      out.aisList.push({
        examCode: getC(getF(f, 3, false), 0),
        examDescription: getC(getF(f, 3, false), 1),
      });
    } else if (seg === "OBR") {
      const obsDt = getF(f, 7, false) || getF(f, 6, false);
      const dtObj = parseFlexibleDate(obsDt);
      out.obrList.push({
        fillerOrderNumber: getC(getF(f, 3, false), 0) || getC(getF(f, 2, false), 0),
        examCode: getC(getF(f, 4, false), 0),
        examDescription: getC(getF(f, 4, false), 1) || getC(getF(f, 4, false), 0),
        requestedDateIso: dtObj ? dtObj.dosISO : "",
        orderingProvider: [getC(getF(f, 16, false), 2), getC(getF(f, 16, false), 1)]
          .filter(Boolean)
          .join(" "),
      });
    } else if (seg === "OBX") {
      out.obxList.push({
        code: getC(getF(f, 3, false), 0),
        name: getC(getF(f, 3, false), 1) || getC(getF(f, 3, false), 0),
        value: getF(f, 5, false).trim(),
        units: getC(getF(f, 6, false), 0),
        refRange: getF(f, 7, false).trim(),
        abnormalFlag: getF(f, 8, false).trim().toUpperCase(),
      });
    } else if (seg === "NTE") {
      out.nteList.push(getF(f, 3, false).trim());
    }
  }

  return out;
}

export function convertHl7OruToLabData(parsed: ParsedHl7Message): ExtractedLabData {
  const obr = parsed.obrList[0];
  const collIso = obr?.requestedDateIso || new Date().toISOString().slice(0, 10);
  const collDisp = formatDateMmDdYyyy(collIso);
  let isAbnormal = false;

  const analytes: ExtractedLabAnalyte[] = parsed.obxList.map((obx) => {
    const abn = Boolean(
      (obx.abnormalFlag && obx.abnormalFlag !== "N") ||
        evaluateLabAnalyteAbnormality(obx.value, obx.refRange),
    );
    if (abn) isAbnormal = true;
    return {
      categoryOrGene: obr?.examDescription || "HL7 Lab Panel",
      analyteName: obx.name || obx.code,
      resultValue: obx.value,
      units: obx.units,
      referenceRange: obx.refRange,
      abnormalFlag: obx.abnormalFlag || (abn ? "ABNORMAL" : "NORMAL"),
      isAbnormal: abn,
      notes: obx.code ? `LOINC/Code: ${obx.code}` : "",
    };
  });

  const panelName = obr?.examDescription || "HL7 ORU^R01 Lab Result";

  return {
    panelName,
    specimenSource: "Blood / Serum",
    accessionOrCaseId: obr?.fillerOrderNumber || "",
    referenceId: parsed.msh.messageControlId || "",
    collectionDateIso: collIso,
    collectionDateDisplay: collDisp,
    receivedDateDisplay: collDisp,
    reportDateIso: collIso,
    reportDateDisplay: collDisp,
    orderingProvider: obr?.orderingProvider || "",
    orderingClinic: parsed.msh.sendingFacility || "",
    performingLab: parsed.msh.sendingFacility || "",
    labDirector: "",
    overallStatus: isAbnormal ? "ABNORMAL" : "FINAL",
    isAbnormal,
    summaryText: `${panelName}: ${analytes.length} result(s)${isAbnormal ? " (Abnormalities Detected)" : ""}`,
    recommendations: parsed.nteList.join(" | "),
    analytes,
  };
}

export function buildHl7Ack(ctrlId: string, code: "AA" | "AE" | "AR", text: string): string {
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const id = String(ctrlId || `ACK${Date.now()}`);
  const cleanText = String(text || "").replace(/[\r\n|]+/g, " ").slice(0, 200);
  return `MSH|^~\\&|RADMGMT_HRP|INGESTION_ENGINE|EXTERNAL|FACILITY|${ts}||ACK|${id}|P|2.5.1\rMSA|${code}|${id}|${cleanText}\r`;
}
