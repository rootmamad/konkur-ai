import {
  AttemptScoreRow,
  computeAttemptTotalScore,
  resolveQuestionMaxScore,
} from './exam-score';

const row = (overrides: Partial<AttemptScoreRow>): AttemptScoreRow => ({
  selectedOption: null,
  textAnswer: null,
  isCorrect: null,
  correctionStatus: null,
  correctionTotalScore: null,
  questionMaxScore: null,
  ...overrides,
});

describe('computeAttemptTotalScore — multiple_choice', () => {
  it('all correct -> 5', () => {
    const rows = Array.from({ length: 5 }, () =>
      row({ selectedOption: 0, isCorrect: true }),
    );
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBe(5);
  });

  it('one wrong, no correct -> -1/3', () => {
    const rows = [row({ selectedOption: 0, isCorrect: false })];
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBeCloseTo(
      -1 / 3,
    );
  });

  it('1 correct + 3 wrong -> 0', () => {
    const rows = [
      row({ selectedOption: 0, isCorrect: true }),
      row({ selectedOption: 0, isCorrect: false }),
      row({ selectedOption: 0, isCorrect: false }),
      row({ selectedOption: 0, isCorrect: false }),
    ];
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBe(0);
  });

  it('1 correct + 4 wrong -> -1/3', () => {
    const rows = [
      row({ selectedOption: 0, isCorrect: true }),
      row({ selectedOption: 0, isCorrect: false }),
      row({ selectedOption: 0, isCorrect: false }),
      row({ selectedOption: 0, isCorrect: false }),
      row({ selectedOption: 0, isCorrect: false }),
    ];
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBeCloseTo(
      -1 / 3,
    );
  });

  it('all wrong -> negative (3 wrong -> -1)', () => {
    const rows = Array.from({ length: 3 }, () =>
      row({ selectedOption: 0, isCorrect: false }),
    );
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBe(-1);
  });

  it('unanswered / time-sync-only rows -> 0 and do not affect total', () => {
    const rows = [
      row({ selectedOption: 0, isCorrect: true }),
      row({}), // both null: time-sync
      row({ selectedOption: null }), // unanswered
    ];
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBe(1);
  });

  it('isCorrect null with selectedOption set -> 0', () => {
    const rows = [row({ selectedOption: 0, isCorrect: null })];
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBe(0);
  });

  it('mixed row (textAnswer set in MCQ mode) throws', () => {
    const rows = [row({ selectedOption: null, textAnswer: 'some answer' })];
    expect(() => computeAttemptTotalScore('multiple_choice', rows)).toThrow(
      'Mixed question types are not supported: textAnswer provided in multiple_choice mode',
    );
  });

  it('decimal precision preserved (no 2-decimal truncation)', () => {
    // 1 correct + 1 wrong = 1 - 1/3 = 0.666..., must not be truncated to 0.67
    const rows = [
      row({ selectedOption: 0, isCorrect: true }),
      row({ selectedOption: 0, isCorrect: false }),
    ];
    const result = computeAttemptTotalScore('multiple_choice', rows);
    expect(result).toBeCloseTo(2 / 3);
    expect(result).not.toBe(0.67);
  });

  it('negative total is not clamped to 0', () => {
    const rows = Array.from({ length: 10 }, () =>
      row({ selectedOption: 0, isCorrect: false }),
    );
    expect(computeAttemptTotalScore('multiple_choice', rows)).toBeCloseTo(
      -10 / 3,
    );
  });

  it('both selectedOption and textAnswer set in MCQ mode throws', () => {
    const rows = [row({ selectedOption: 0, textAnswer: 'should not coexist' })];
    expect(() => computeAttemptTotalScore('multiple_choice', rows)).toThrow(
      'Mixed question types are not supported: both selectedOption and textAnswer provided in multiple_choice mode',
    );
  });
});

describe('computeAttemptTotalScore — descriptive', () => {
  it('one graded question max 4 total 2.5 -> 2.5 (not normalized)', () => {
    const rows = [
      row({
        textAnswer: 'answer',
        correctionStatus: 'graded',
        correctionTotalScore: 2.5,
        questionMaxScore: 4,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(2.5);
  });

  it('full credit max 4 total 4 -> 4', () => {
    const rows = [
      row({
        textAnswer: 'answer',
        correctionStatus: 'graded',
        correctionTotalScore: 4,
        questionMaxScore: 4,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(4);
  });

  it('different بارم: max 3 total 2 + max 5 total 4.75 -> 6.75', () => {
    const rows = [
      row({
        textAnswer: 'a1',
        correctionStatus: 'graded',
        correctionTotalScore: 2,
        questionMaxScore: 3,
      }),
      row({
        textAnswer: 'a2',
        correctionStatus: 'graded',
        correctionTotalScore: 4.75,
        questionMaxScore: 5,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(6.75);
  });

  it('graded total above max -> capped at max', () => {
    const rows = [
      row({
        textAnswer: 'answer',
        correctionStatus: 'graded',
        correctionTotalScore: 10,
        questionMaxScore: 4,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(4);
  });

  it('graded total below 0 -> 0', () => {
    const rows = [
      row({
        textAnswer: 'answer',
        correctionStatus: 'graded',
        correctionTotalScore: -3,
        questionMaxScore: 4,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(0);
  });

  it.each([['needs_review'], ['grading'], [null]] as Array<
    [AttemptScoreRow['correctionStatus']]
  >)('correctionStatus %s -> 0', (status) => {
    const rows = [
      row({
        textAnswer: 'answer',
        correctionStatus: status,
        correctionTotalScore: 5,
        questionMaxScore: 4,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(0);
  });

  it('correctionTotalScore null -> 0', () => {
    const rows = [
      row({
        textAnswer: 'answer',
        correctionStatus: 'graded',
        correctionTotalScore: null,
        questionMaxScore: 4,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(0);
  });

  it('ungraded question contributes 0, graded others still sum', () => {
    const rows = [
      row({
        textAnswer: 'a1',
        correctionStatus: 'graded',
        correctionTotalScore: 2,
        questionMaxScore: 4,
      }),
      row({
        textAnswer: 'a2',
        correctionStatus: 'needs_review',
        correctionTotalScore: 9,
        questionMaxScore: 5,
      }),
      row({
        textAnswer: 'a3',
        correctionStatus: 'graded',
        correctionTotalScore: 1.5,
        questionMaxScore: 3,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(3.5);
  });

  it('numeric strings handled with Number()', () => {
    const rows = [
      row({
        textAnswer: 'a1',
        correctionStatus: 'graded',
        correctionTotalScore: '2.5',
        questionMaxScore: '4',
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(2.5);
  });

  it('mixed row (selectedOption set in descriptive mode) throws', () => {
    const rows = [row({ selectedOption: 0, textAnswer: null })];
    expect(() => computeAttemptTotalScore('descriptive', rows)).toThrow(
      'Mixed question types are not supported: selectedOption provided in descriptive mode',
    );
  });

  it('both selectedOption and textAnswer set in descriptive mode throws', () => {
    const rows = [row({ selectedOption: 0, textAnswer: 'should not coexist' })];
    expect(() => computeAttemptTotalScore('descriptive', rows)).toThrow(
      'Mixed question types are not supported: both selectedOption and textAnswer provided in descriptive mode',
    );
  });

  it('decimal precision preserved', () => {
    const rows = [
      row({
        textAnswer: 'a1',
        correctionStatus: 'graded',
        correctionTotalScore: 2.5,
        questionMaxScore: 4,
      }),
      row({
        textAnswer: 'a2',
        correctionStatus: 'graded',
        correctionTotalScore: 4.75,
        questionMaxScore: 5,
      }),
    ];
    expect(computeAttemptTotalScore('descriptive', rows)).toBe(7.25);
  });
});

describe('resolveQuestionMaxScore', () => {
  it.each([
    [4, 4],
    [4.5, 4.5],
    ['3', 3],
    ['2.5', 2.5],
    [null, 1],
    [0, 1],
    [-1, 1],
    [-100, 1],
    [NaN, 1],
    [Infinity, 1],
    ['', 1],
    ['abc', 1],
  ])('resolveQuestionMaxScore(%j) -> %j', (value, expected) => {
    expect(resolveQuestionMaxScore(value)).toBe(expected);
  });
});
