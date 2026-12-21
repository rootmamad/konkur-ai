/**
 * Pure Konkur attempt scoring helper.
 *
 * Implements the project-owner scoring rules:
 *  - MCQ exams: Iranian Konkur negative marking (correct +1, incorrect -1/3,
 *    unanswered 0). Final score may be negative and is never clamped.
 *  - Descriptive exams: each question awards its actual graded بارم (raw
 *    correctionTotalScore, clamped to [0, questionMaxScore]), never
 *    normalized. Ungraded answers contribute 0.
 *  - Exams are entirely MCQ or entirely descriptive; mixed rows throw.
 *
 * This file has no NestJS or Drizzle dependencies. It is intentionally not
 * wired into finishExam / GradingService yet — that wiring is a separate task.
 */

export type ExamQuestionMode = 'multiple_choice' | 'descriptive';

export interface AttemptScoreRow {
  /** Selected option index (MCQ). null when unanswered / time-sync-only. */
  selectedOption: number | null;
  /** Free-text answer (descriptive). null when unanswered / time-sync-only. */
  textAnswer: string | null;
  /** Whether the choice was correct. null when the key is unknown / not graded. */
  isCorrect: boolean | null;
  /** Correction review state for descriptive responses. */
  correctionStatus: 'graded' | 'needs_review' | 'grading' | null;
  /** Total graded score for a descriptive response (rawnumeric, may be a string). */
  correctionTotalScore: string | number | null;
  /** The question's own max score (بارم). May be a string/number/null. */
  questionMaxScore: string | number | null;
}

/**
 * Resolve a question's max score (بارم) from a raw DB/DTO value.
 * Returns the value when it is a finite positive number, otherwise 1.
 */
export function resolveQuestionMaxScore(value: string | number | null): number {
  const max = Number(value);
  return Number.isFinite(max) && max > 0 ? max : 1;
}

/**
 * Compute the total score for one attempt.
 * Returns the full JS number — no integer or 2-decimal rounding is applied
 * inside this helper.
 */
export function computeAttemptTotalScore(
  mode: ExamQuestionMode,
  rows: AttemptScoreRow[],
): number {
  if (mode === 'multiple_choice') {
    let correct = 0;
    let wrong = 0;
    for (const row of rows) {
      // A row carrying both a choice and a text answer is malformed.
      if (row.selectedOption != null && row.textAnswer != null) {
        throw new Error(
          'Mixed question types are not supported: both selectedOption and textAnswer provided in multiple_choice mode',
        );
      }
      // Time-sync rows (both null/undefined) are ignored.
      if (row.selectedOption == null && row.textAnswer == null) continue;
      // Mixed question types are not supported in MCQ mode.
      if (row.selectedOption == null && row.textAnswer != null) {
        throw new Error(
          'Mixed question types are not supported: textAnswer provided in multiple_choice mode',
        );
      }
      // Only rows with selectedOption != null are considered answered.
      if (row.selectedOption == null) continue;

      if (row.isCorrect === true) correct += 1;
      else if (row.isCorrect === false) wrong += 1;
      // isCorrect === null -> 0 (unknown key / not graded)
    }
    return correct - wrong / 3;
  }

  // descriptive
  let total = 0;
  for (const row of rows) {
    // A row carrying both a choice and a text answer is malformed.
    if (row.selectedOption != null && row.textAnswer != null) {
      throw new Error(
        'Mixed question types are not supported: both selectedOption and textAnswer provided in descriptive mode',
      );
    }
    // Time-sync rows (both null/undefined) are ignored.
    if (row.selectedOption == null && row.textAnswer == null) continue;
    // Mixed question types are not supported in descriptive mode.
    if (row.selectedOption != null && row.textAnswer == null) {
      throw new Error(
        'Mixed question types are not supported: selectedOption provided in descriptive mode',
      );
    }
    // Only rows with textAnswer != null are considered answered.
    if (row.textAnswer == null) continue;

    // Ungraded (not graded or no total score) contributes 0.
    if (row.correctionStatus !== 'graded' || row.correctionTotalScore == null)
      continue;

    const awarded = Number(row.correctionTotalScore);
    if (!Number.isFinite(awarded)) continue;

    const maxScore = resolveQuestionMaxScore(row.questionMaxScore);
    total += Math.min(Math.max(awarded, 0), maxScore);
  }
  return total;
}
