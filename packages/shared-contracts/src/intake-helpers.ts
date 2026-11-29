/**
 * Shared patient intake helpers for:
 *  - "Review with a clinician" sentinel value
 *  - Personal cancer multi-selector -> individual legacy clinical rule booleans
 *  - Family cancer pedigree -> auto-derived relative counts, youngest ages, prostate history & generations
 */

export const REVIEW_WITH_CLINICIAN_VALUE = "REVIEW_WITH_CLINICIAN" as const;

export function isReviewWithClinicianValue(val: unknown): boolean {
  return val === REVIEW_WITH_CLINICIAN_VALUE;
}

export interface SharedPedigreeEntry {
  relation: string;
  degree: number;
  cancer_type: string;
  age_at_diagnosis?: number | null;
}

export const FAMILY_RELATIVE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
  degree: 1 | 2;
  generation: "parent" | "same" | "child" | "grandparent";
}> = [
  { value: "mother", label: "Mother (1st degree)", degree: 1, generation: "parent" },
  { value: "father", label: "Father (1st degree)", degree: 1, generation: "parent" },
  { value: "sister", label: "Sister (1st degree)", degree: 1, generation: "same" },
  { value: "brother", label: "Brother (1st degree)", degree: 1, generation: "same" },
  { value: "daughter", label: "Daughter (1st degree)", degree: 1, generation: "child" },
  { value: "son", label: "Son (1st degree)", degree: 1, generation: "child" },
  {
    value: "maternal_grandmother",
    label: "Maternal Grandmother (2nd degree)",
    degree: 2,
    generation: "grandparent",
  },
  {
    value: "paternal_grandmother",
    label: "Paternal Grandmother (2nd degree)",
    degree: 2,
    generation: "grandparent",
  },
  {
    value: "maternal_grandfather",
    label: "Maternal Grandfather (2nd degree)",
    degree: 2,
    generation: "grandparent",
  },
  {
    value: "paternal_grandfather",
    label: "Paternal Grandfather (2nd degree)",
    degree: 2,
    generation: "grandparent",
  },
  { value: "maternal_aunt", label: "Maternal Aunt (2nd degree)", degree: 2, generation: "parent" },
  { value: "paternal_aunt", label: "Paternal Aunt (2nd degree)", degree: 2, generation: "parent" },
  { value: "maternal_uncle", label: "Maternal Uncle (2nd degree)", degree: 2, generation: "parent" },
  { value: "paternal_uncle", label: "Paternal Uncle (2nd degree)", degree: 2, generation: "parent" },
];

export const CANCER_TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "breast", label: "Breast Cancer" },
  { value: "ovarian", label: "Ovarian Cancer" },
  { value: "colorectal", label: "Colon / Colorectal Cancer" },
  { value: "endometrial", label: "Uterine / Endometrial Cancer" },
  { value: "prostate", label: "Prostate Cancer" },
  { value: "pancreatic", label: "Pancreatic Cancer" },
  { value: "gastric", label: "Stomach (Gastric) Cancer" },
  { value: "melanoma_mesothelioma", label: "Melanoma or Mesothelioma" },
  { value: "renal", label: "Kidney (Renal) Cancer" },
  { value: "endocrine", label: "Thyroid, Pituitary, or Parathyroid Tumor" },
  { value: "lung", label: "Lung Cancer" },
  { value: "other", label: "Other Cancer" },
];

export const PERSONAL_CANCER_TO_BOOLEAN_KEY: Record<string, string> = {
  breast: "has_personal_breast_cancer",
  ovarian: "has_personal_ovarian_cancer",
  colorectal: "has_personal_colorectal_cancer",
  endometrial: "has_personal_endometrial_cancer",
  gastric: "has_personal_gastric_cancer",
  pancreatic: "has_personal_pancreatic_cancer",
  melanoma_mesothelioma: "has_personal_melanoma_or_mesothelioma",
  renal: "has_personal_renal_cancer_or_leiomyoma",
  endocrine: "has_endocrine_tumors_pituitary_parathyroid_medullary_thyroid",
};

/**
 * Computes downstream legacy clinical rule answer keys from:
 *  - `has_any_personal_cancer_history` + `personal_cancer_types_selected`
 *  - `has_any_family_cancer_history` + `family_cancer_pedigree`
 */
export function deriveCancerAndPedigreeAnswers(
  rawAnswers: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rawAnswers };

  // 1. Personal Cancer Multi-Selector -> Legacy Individual Boolean Keys
  if (rawAnswers.has_any_personal_cancer_history === false) {
    out.has_active_cancer = false;
    for (const key of Object.values(PERSONAL_CANCER_TO_BOOLEAN_KEY)) {
      if (out[key] === undefined) out[key] = false;
    }
  } else if (Array.isArray(rawAnswers.personal_cancer_types_selected)) {
    const selected = new Set(
      (rawAnswers.personal_cancer_types_selected as unknown[]).map((v) => String(v).toLowerCase()),
    );
    for (const [slug, boolKey] of Object.entries(PERSONAL_CANCER_TO_BOOLEAN_KEY)) {
      out[boolKey] = selected.has(slug);
    }
  }

  // 2. Family Cancer Pedigree -> First-degree counts, youngest ages, prostate family history & generations
  if (rawAnswers.has_any_family_cancer_history === false) {
    if (out.first_degree_breast_cancer_count === undefined) out.first_degree_breast_cancer_count = 0;
    if (out.first_degree_ovarian_cancer_count === undefined) out.first_degree_ovarian_cancer_count = 0;
    if (out.first_degree_crc_count === undefined) out.first_degree_crc_count = 0;
    if (out.first_degree_pancreatic_cancer_count === undefined) out.first_degree_pancreatic_cancer_count = 0;
    if (out.first_degree_gastric_cancer_count === undefined) out.first_degree_gastric_cancer_count = 0;
    if (out.family_cancer_generations_affected === undefined) out.family_cancer_generations_affected = 0;
    if (out.has_prostate_cancer_family_history === undefined) out.has_prostate_cancer_family_history = false;
  }

  const pedigree = rawAnswers.family_cancer_pedigree;
  if (Array.isArray(pedigree) && pedigree.length > 0) {
    let firstDegBreast = 0;
    let firstDegOvarian = 0;
    let firstDegCrc = 0;
    let firstDegPancreatic = 0;
    let firstDegGastric = 0;
    let hasProstateFamily = false;
    let youngestBreast: number | null = null;
    let youngestCrc: number | null = null;
    const generations = new Set<string>();

    const firstDegRels = new Set([
      "mother",
      "father",
      "sister",
      "brother",
      "daughter",
      "son",
      "parent",
      "sibling",
    ]);

    for (const raw of pedigree) {
      if (!raw || typeof raw !== "object") continue;
      const entry = raw as Partial<SharedPedigreeEntry>;
      const rel = String(entry.relation ?? "").toLowerCase();
      const cancer = String(entry.cancer_type ?? "").toLowerCase();
      const isFirstDeg = entry.degree === 1 || firstDegRels.has(rel);
      const rawAge: unknown = entry.age_at_diagnosis;
      const dxAge =
        typeof rawAge === "number" && Number.isFinite(rawAge)
          ? rawAge
          : typeof rawAge === "string" && rawAge.trim() !== ""
            ? Number(rawAge)
            : null;
      const validAge = dxAge !== null && Number.isFinite(dxAge) && dxAge > 0 ? dxAge : null;

      const relMeta = FAMILY_RELATIVE_OPTIONS.find((o) => o.value === rel);
      if (relMeta) {
        generations.add(relMeta.generation);
      } else if (rel.includes("grand")) {
        generations.add("grandparent");
      } else if (rel.includes("mother") || rel.includes("father") || rel.includes("aunt") || rel.includes("uncle")) {
        generations.add("parent");
      } else if (rel.includes("daughter") || rel.includes("son")) {
        generations.add("child");
      } else {
        generations.add("same");
      }

      if (cancer.includes("breast")) {
        if (isFirstDeg) firstDegBreast += 1;
        if (validAge !== null && (youngestBreast === null || validAge < youngestBreast)) {
          youngestBreast = validAge;
        }
      }
      if (cancer.includes("ovarian") && isFirstDeg) {
        firstDegOvarian += 1;
      }
      if (
        cancer.includes("colon") ||
        cancer.includes("colorectal") ||
        cancer.includes("endometrial") ||
        cancer.includes("uterine")
      ) {
        if (isFirstDeg) firstDegCrc += 1;
        if (validAge !== null && (youngestCrc === null || validAge < youngestCrc)) {
          youngestCrc = validAge;
        }
      }
      if (cancer.includes("pancrea") && isFirstDeg) {
        firstDegPancreatic += 1;
      }
      if ((cancer.includes("gastric") || cancer.includes("stomach")) && isFirstDeg) {
        firstDegGastric += 1;
      }
      if (cancer.includes("prostate")) {
        hasProstateFamily = true;
      }
    }

    out.first_degree_breast_cancer_count = firstDegBreast;
    out.first_degree_ovarian_cancer_count = firstDegOvarian;
    out.first_degree_crc_count = firstDegCrc;
    out.first_degree_pancreatic_cancer_count = firstDegPancreatic;
    out.first_degree_gastric_cancer_count = firstDegGastric;
    out.family_cancer_generations_affected = generations.size;
    if (youngestBreast !== null) out.youngest_family_breast_cancer_age = youngestBreast;
    if (youngestCrc !== null) out.youngest_family_crc_age = youngestCrc;
    if (hasProstateFamily) out.has_prostate_cancer_family_history = true;
  }

  // 3. Cross-Assessment Reuse: Alcohol Consumption (Demographics <-> Gastroenterology AUDIT-C)
  if (rawAnswers.consumes_alcohol === false && out.alcohol_drinks_per_week === undefined) {
    out.alcohol_drinks_per_week = 0;
  } else if (
    rawAnswers.consumes_alcohol === undefined &&
    typeof rawAnswers.alcohol_drinks_per_week === "number" &&
    Number.isFinite(rawAnswers.alcohol_drinks_per_week)
  ) {
    out.consumes_alcohol = rawAnswers.alcohol_drinks_per_week > 0;
  }

  // 4. Cross-Assessment Reuse: Recent TIA (Acute) -> Prior Stroke/TIA (Cardio CHA2DS2-VASc, HAS-BLED, Carotid)
  if (
    rawAnswers.has_transient_neuro_symptoms === true &&
    out.has_prior_stroke_or_tia === undefined
  ) {
    out.has_prior_stroke_or_tia = true;
  }

  return out;
}

function matchesConditionMap(
  condMap: Record<string, unknown>,
  derived: Record<string, unknown>,
): boolean {
  for (const [depKey, expected] of Object.entries(condMap)) {
    const actual = derived[depKey];
    if (Array.isArray(expected)) {
      if (!expected.includes(actual)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

export interface VisibilityCheckQuestion {
  question_key: string;
  data_source: string;
  display_conditions?: Record<string, unknown> | null;
}

/**
 * Unified patient-facing visibility evaluator used identically across Patient Web and Mobile PWA.
 * Enforces auto-derived suppression, EHR_LAB omission unless pre-populated, demographic bounds,
 * AND-gates (`depends_on`), OR-gates (`depends_on_any`), and cross-assessment `suppress_when`.
 */
export function evaluateQuestionVisibility(
  question: VisibilityCheckQuestion,
  answers: Record<string, unknown>,
  demographics?: { sex_at_birth?: string; age?: number },
  prepopulatedKeys?: ReadonlySet<string>,
): boolean {
  const cond = (question.display_conditions ?? {}) as Record<string, unknown>;

  if (cond.auto_derived_from_parent === true) {
    return false;
  }

  if (question.data_source === "EHR_LAB" && !prepopulatedKeys?.has(question.question_key)) {
    return false;
  }

  if (demographics?.sex_at_birth && cond.sex_at_birth !== undefined) {
    const allowed = Array.isArray(cond.sex_at_birth) ? cond.sex_at_birth : [cond.sex_at_birth];
    if (!allowed.includes(demographics.sex_at_birth)) return false;
  }

  if (demographics?.age !== undefined) {
    if (typeof cond.min_age === "number" && demographics.age < cond.min_age) return false;
    if (typeof cond.max_age === "number" && demographics.age > cond.max_age) return false;
  }

  const needsDerived =
    (cond.depends_on && typeof cond.depends_on === "object") ||
    Array.isArray(cond.depends_on_any) ||
    (cond.suppress_when && typeof cond.suppress_when === "object");

  if (!needsDerived) return true;

  const derived = deriveCancerAndPedigreeAnswers(answers);

  if (cond.suppress_when && typeof cond.suppress_when === "object") {
    if (matchesConditionMap(cond.suppress_when as Record<string, unknown>, derived)) {
      return false;
    }
  }

  if (cond.depends_on && typeof cond.depends_on === "object") {
    if (!matchesConditionMap(cond.depends_on as Record<string, unknown>, derived)) {
      return false;
    }
  }

  if (Array.isArray(cond.depends_on_any) && cond.depends_on_any.length > 0) {
    const anyMatched = cond.depends_on_any.some(
      (clause) =>
        clause &&
        typeof clause === "object" &&
        matchesConditionMap(clause as Record<string, unknown>, derived),
    );
    if (!anyMatched) return false;
  }

  return true;
}
