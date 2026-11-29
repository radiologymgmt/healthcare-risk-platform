import {
  evaluateQuestionVisibility,
  type QuestionDto,
} from "@healthcare/shared-contracts";

export function computeAgeFromDob(dob: string, refDate: Date = new Date()): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return undefined;
  const birth = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(birth.getTime())) return undefined;
  let age = refDate.getUTCFullYear() - birth.getUTCFullYear();
  const m = refDate.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && refDate.getUTCDate() < birth.getUTCDate())) {
    age -= 1;
  }
  return Math.max(0, age);
}

/**
 * Evaluates knockout branching (`depends_on`, `depends_on_any`, `suppress_when`),
 * demographic conditions, auto-derived suppression, and EHR_LAB omission purely in memory.
 */
export function isQuestionVisible(
  question: QuestionDto,
  answers: Record<string, unknown>,
  demographics: { sex_at_birth?: string; age?: number },
  prepopulatedKeys?: ReadonlySet<string>,
): boolean {
  return evaluateQuestionVisibility(question, answers, demographics, prepopulatedKeys);
}

export function getVisibleQuestions(
  questions: readonly QuestionDto[],
  answers: Record<string, unknown>,
  demographics: { sex_at_birth?: string; age?: number },
  prepopulatedKeys?: ReadonlySet<string>,
): QuestionDto[] {
  return questions.filter((q) => isQuestionVisible(q, answers, demographics, prepopulatedKeys));
}
