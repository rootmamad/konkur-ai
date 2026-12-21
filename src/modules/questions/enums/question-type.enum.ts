/**
 * Question kinds (spec sections 4, 12).
 * Free-text/essay questions use DESCRIPTIVE;
 * their answers live on response.text_answer + correction rows.
 */
export enum QuestionType {
  MULTIPLE_CHOICE = 'multiple_choice',
  TRUE_FALSE = 'true_false',
  FILL_BLANK = 'fill_blank',
  DESCRIPTIVE = 'descriptive',
  MULTI_PART = 'multi_part',
}

/**
 * The question kinds the answering pipeline implements (spec 4/12 — decision:
 * multiple_choice + descriptive only). TRUE_FALSE / FILL_BLANK / MULTI_PART stay
 * in the DB enum for legacy/future rows and remain readable through list/query
 * filters, but question authoring and exam creation must NOT accept them, so a
 * student can never enter an exam whose answers cannot be submitted.
 */
export const SUPPORTED_QUESTION_TYPES = [
  QuestionType.MULTIPLE_CHOICE,
  QuestionType.DESCRIPTIVE,
] as const;

export type SupportedQuestionType = (typeof SUPPORTED_QUESTION_TYPES)[number];

/** Type guard for the supported set (unknown-safe for runtime checks). */
export function isSupportedQuestionType(
  type: unknown,
): type is SupportedQuestionType {
  return (
    typeof type === 'string' &&
    (SUPPORTED_QUESTION_TYPES as readonly string[]).includes(type)
  );
}
