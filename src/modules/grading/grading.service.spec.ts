import { BadRequestException } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { Db } from '../../db/db.module';
import {
  attempt,
  correction,
  question,
  response,
  rubric,
} from '../../db/schema';
import { AIService } from '../ai/ai.service';
import {
  buildGradePrompt,
  GRADE_MODEL_VERSION,
  GRADE_PROMPT_VERSION,
  parseGradeOutput,
  GradingService,
} from './grading.service';
import { SEVEN_CLAUSES } from '../chat/chat-ai.service';

const ATTEMPT_ID = '9d8c7b6a-5f4e-4d3c-2b1a-0f9e8d7c6b5a';
const RESPONSE_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const QUESTION_ID = '7a9b1c3d-5e7f-4a9b-8c1d-3e5f7a9b1c3d';

const dialect = new PgDialect();

const text = (condition: SQL | undefined): string =>
  condition ? dialect.sqlToQuery(condition).sql.toLowerCase() : '';
const params = (condition: SQL | undefined): unknown[] =>
  condition ? dialect.sqlToQuery(condition).params : [];

type Row = Record<string, unknown>;

const TABLES: Record<string, unknown> = {
  response,
  question,
  correction,
  rubric,
  attempt,
};

const RUBRIC_ROW = [
  { partKey: 'گام اول', maxScore: '1.50', order: 1 },
  { partKey: 'گام دوم', maxScore: '2.50', order: 0 },
];

function makeDb(fixtures: Record<string, Row[][]> = {}) {
  const queues = new Map<unknown, Row[][]>();
  for (const [name, sets] of Object.entries(fixtures)) {
    const table = TABLES[name];
    if (!table) throw new Error(`Unknown table fixture: ${name}`);
    queues.set(table, [...sets]);
  }

  const conditions: SQL[] = [];
  const updated: Array<{ table: unknown; values: Row; condition: SQL }> = [];

  const take = (table: unknown): Row[] => queues.get(table)?.shift() ?? [];

  const makeChain = (table: unknown, result: Row[]) => {
    const chain = {
      innerJoin() {
        return chain;
      },
      leftJoin() {
        return chain;
      },
      where(condition: SQL) {
        conditions.push(condition);
        return chain;
      },
      // Reads without `.limit` are awaited directly.
      then(resolve: (value: Row[]) => void) {
        void Promise.resolve(result).then(resolve);
      },
    };
    return chain;
  };

  const select = jest.fn(() => ({
    from: jest.fn((table: unknown) => makeChain(table, take(table))),
  }));

  const update = jest.fn((table: unknown) => ({
    set: jest.fn((values: Row) => ({
      where: jest.fn((condition: SQL) => {
        updated.push({ table, values, condition });
        return Promise.resolve();
      }),
    })),
  }));

  return {
    db: { select, update } as unknown as Db,
    conditions,
    updated,
  };
}

/** Model stub: happy paths run the REAL parse; failures reject like runJob.
 * `raw` can be a single value or an array returned in sequence per call. */
function makeAi(raw?: string | Error | Array<string | Error>) {
  const queue = Array.isArray(raw) ? [...raw] : raw != null ? [raw] : [];
  const runJob = jest.fn(
    (input: {
      parse?: (raw: string) => unknown;
      operation?: string;
      promptVersion?: string;
      prompt?: string;
    }) => {
      const next = queue.shift();
      if (next instanceof Error) return Promise.reject(next);
      if (!input.parse) {
        return Promise.reject(new Error('parse required in this test'));
      }
      if (next == null) {
        return Promise.reject(new Error('no more mock responses'));
      }
      try {
        return Promise.resolve(input.parse(next));
      } catch (err: unknown) {
        return Promise.reject(
          err instanceof Error ? err : new Error(String(err)),
        );
      }
    },
  );
  return { service: { runJob } as unknown as AIService, runJob };
}

function pendingRow(): Row {
  return {
    responseId: RESPONSE_ID,
    questionId: QUESTION_ID,
    textAnswer: 'پاسخ من',
    questionText: 'مقدار نیرو را بیابید.',
    questionType: 'descriptive',
  };
}

describe('parseGradeOutput — server validation (spec 6)', () => {
  const rubricParts = [
    { partKey: 'گام اول', maxScore: 1.5 },
    { partKey: 'گام دوم', maxScore: 2.5 },
  ];

  it('accepts strict parts, trims evidence, and keeps the uncertain flag', () => {
    const parsed = parseGradeOutput(
      '{"parts":[{"partKey":"گام اول","score":1.5,"evidence":"  F=ma  "}],"uncertain":true}',
      rubricParts,
    );
    expect(parsed).toEqual({
      parts: [{ partKey: 'گام اول', score: 1.5, evidence: 'F=ma' }],
      uncertain: true,
    });
  });

  it.each([
    ['non-JSON', 'سلام'],
    ['non-object JSON', '[1,2]'],
    ['missing parts', '{"uncertain":false}'],
    ['empty parts', '{"parts":[],"uncertain":false}'],
    [
      'unknown partKey',
      '{"parts":[{"partKey":"نامعلوم","score":1,"evidence":"x"}],"uncertain":false}',
    ],
    [
      'score above max',
      '{"parts":[{"partKey":"گام اول","score":2,"evidence":"x"}],"uncertain":false}',
    ],
    [
      'negative score',
      '{"parts":[{"partKey":"گام اول","score":-0.5,"evidence":"x"}],"uncertain":false}',
    ],
    [
      'string score',
      '{"parts":[{"partKey":"گام اول","score":"1","evidence":"x"}],"uncertain":false}',
    ],
    [
      'empty evidence',
      '{"parts":[{"partKey":"گام اول","score":1,"evidence":"   "}],"uncertain":false}',
    ],
    [
      'duplicate partKey',
      '{"parts":[{"partKey":"گام اول","score":1,"evidence":"x"},{"partKey":"گام اول","score":0.5,"evidence":"y"}],"uncertain":false}',
    ],
    [
      'non-boolean uncertain',
      '{"parts":[{"partKey":"گام اول","score":1,"evidence":"x"}],"uncertain":"no"}',
    ],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseGradeOutput(raw, rubricParts)).toThrow();
  });
});

describe('GradingService.gradeAttempt (spec 6, 15.1-item 5)', () => {
  const GOOD =
    '{"parts":[{"partKey":"گام اول","score":1.5,"evidence":"F=ma"},{"partKey":"گام دوم","score":2.25,"evidence":"جمع درست"}],"uncertain":false,"total":99}';

  it('grades the pending row: server total, model total ignored, graded', async () => {
    const recomputeRows = [
      {
        responseId: RESPONSE_ID,
        questionId: QUESTION_ID,
        selectedOption: null,
        textAnswer: 'پاسخ من',
        isCorrect: null,
        correctionStatus: 'graded',
        correctionTotalScore: '3.75',
      },
    ];
    const rubricSumRows = [
      { questionId: QUESTION_ID, maxScore: '1.50' },
      { questionId: QUESTION_ID, maxScore: '2.50' },
    ];
    const { db, updated, conditions } = makeDb({
      // First response select: pending needs_review row.
      // Second response select (recompute left join): the now-graded row.
      response: [[pendingRow()], recomputeRows],
      // First rubric select: loadRubric inside gradeOne.
      // Second rubric select: recompute rubric maxScore sum.
      rubric: [RUBRIC_ROW, rubricSumRows],
      attempt: [[]],
    });
    const { service: aiService, runJob } = makeAi(GOOD);
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).toHaveBeenCalledTimes(1);
    const input = runJob.mock.calls[0][0] as {
      operation: string;
      promptVersion: string;
      prompt: string;
    };
    expect(input.operation).toBe('grade');
    expect(input.promptVersion).toBe(GRADE_PROMPT_VERSION);
    expect(input.prompt).toContain(SEVEN_CLAUSES);
    expect(input.prompt).toContain('مقدار نیرو را بیابید.');
    expect(input.prompt).toContain('- گام دوم: حداکثر 2.5');
    expect(input.prompt).toContain('- گام اول: حداکثر 1.5');
    expect(input.prompt).toContain('پاسخ من');

    expect(updated).toHaveLength(2);
    // Correction write from gradeOne.
    expect(updated[0].table).toBe(correction);
    expect(updated[0].values).toEqual({
      partScores: [
        { partKey: 'گام اول', score: 1.5, evidence: 'F=ma' },
        { partKey: 'گام دوم', score: 2.25, evidence: 'جمع درست' },
      ],
      totalScore: '3.75', // Σ parts in JS — the model's total:99 is ignored
      status: 'graded',
      modelVersion: GRADE_MODEL_VERSION,
    });
    // Attempt totalScore recompute from the shared helper.
    expect(updated[1].table).toBe(attempt);
    expect(updated[1].values.totalScore).toBe(3.75);
    // Guarded write: only a still-pending row can be touched.
    const where = text(updated[0].condition);
    expect(where).toContain('"correction"."response_id" =');
    expect(where).toContain('"correction"."status" =');
    expect(params(updated[0].condition)).toContain('needs_review');
    // The read itself only takes needs_review rows (idempotent re-finish).
    const readWhere = text(conditions[0]);
    expect(readWhere).toContain('"correction"."status" =');
    expect(params(conditions[0])).toContain('needs_review');
    expect(readWhere).toContain('"response"."text_answer" is not null');
  });

  it('graded descriptive with max 4 total 2.5 -> attempt update sets totalScore 2.5', async () => {
    const GOOD_TOTAL_2_5 =
      '{"parts":[{"partKey":"گام اول","score":1.5,"evidence":"x"},{"partKey":"گام دوم","score":1.0,"evidence":"y"}],"uncertain":false}';
    const recomputeRows = [
      {
        responseId: RESPONSE_ID,
        questionId: QUESTION_ID,
        selectedOption: null,
        textAnswer: 'پاسخ من',
        isCorrect: null,
        correctionStatus: 'graded',
        correctionTotalScore: '2.50',
      },
    ];
    const rubricSumRows = [
      { questionId: QUESTION_ID, maxScore: '1.50' },
      { questionId: QUESTION_ID, maxScore: '2.50' },
    ];
    const { db, updated } = makeDb({
      response: [[pendingRow()], recomputeRows],
      rubric: [RUBRIC_ROW, rubricSumRows],
      attempt: [[]],
    });
    const { service: aiService, runJob } = makeAi(GOOD_TOTAL_2_5);
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).toHaveBeenCalledTimes(1);
    expect(updated).toHaveLength(2);
    expect(updated[0].table).toBe(correction);
    expect(updated[0].values.totalScore).toBe('2.50');
    // Attempt totalScore = the graded row's total (2.5), not the model sum.
    expect(updated[1].table).toBe(attempt);
    expect(updated[1].values.totalScore).toBe(2.5);
  });

  it('keeps needs_review (with parts) when the model is uncertain', async () => {
    const { db, updated } = makeDb({
      response: [[pendingRow()]],
      rubric: [RUBRIC_ROW],
    });
    const { service: aiService, runJob } = makeAi(
      '{"parts":[{"partKey":"گام اول","score":1.5,"evidence":"F=ma"}],"uncertain":true}',
    );
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).toHaveBeenCalledTimes(1);
    expect(updated).toHaveLength(1);
    expect(updated[0].values.status).toBe('needs_review');
    expect(updated[0].values.partScores).toEqual([
      { partKey: 'گام اول', score: 1.5, evidence: 'F=ma' },
    ]);
    expect(updated[0].values.totalScore).toBe('1.50');
    expect(updated[0].values.modelVersion).toBe(GRADE_MODEL_VERSION);
  });

  it('never writes when the model output is invalid (stays needs_review)', async () => {
    const { db, updated } = makeDb({
      response: [[pendingRow()]],
      rubric: [RUBRIC_ROW],
    });
    const { service: aiService, runJob } = makeAi(
      new BadRequestException('AI output failed schema validation'),
    );
    const service = new GradingService(db, aiService);

    await expect(service.gradeAttempt(ATTEMPT_ID)).resolves.toBeUndefined();

    expect(runJob).toHaveBeenCalledTimes(1);
    expect(updated).toHaveLength(0);
  });

  it('a job failure leaves the row untouched and does not throw', async () => {
    const { db, updated } = makeDb({
      response: [[pendingRow()]],
      rubric: [RUBRIC_ROW],
    });
    const { service: aiService, runJob } = makeAi(
      new Error('AI request failed: boom'),
    );
    const service = new GradingService(db, aiService);

    await expect(service.gradeAttempt(ATTEMPT_ID)).resolves.toBeUndefined();
    expect(runJob).toHaveBeenCalledTimes(1);
    expect(updated).toHaveLength(0);
  });

  it('skips already-graded rows — nothing pending, nothing runs', async () => {
    const { db, updated, conditions } = makeDb({
      // The needs_review join filters them out server-side: empty result.
      response: [[]],
      rubric: [RUBRIC_ROW],
    });
    const { service: aiService, runJob } = makeAi();
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).not.toHaveBeenCalled();
    expect(updated).toHaveLength(0);
    expect(text(conditions[0])).toContain('"response"."attempt_id" =');
    expect(params(conditions[0])).toContain(ATTEMPT_ID);
  });

  it('skips a response without rubric parts instead of inventing a score', async () => {
    const { db, updated } = makeDb({
      response: [[pendingRow()]],
      rubric: [[]],
    });
    const { service: aiService, runJob } = makeAi(GOOD);
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).not.toHaveBeenCalled();
    expect(updated).toHaveLength(0);
  });

  /* ── Recompute: attempt.total_score wiring ───────────────────────── */

  it('sums different بارم across questions: max 3→2 + max 5→4.75 = 6.75', async () => {
    const Q2 = '4d5e6f7a-8b9c-4d1e-2f3a-4b5c6d7e8f9a';
    const GOOD_Q1 =
      '{"parts":[{"partKey":"a","score":1,"evidence":"x"},{"partKey":"b","score":1,"evidence":"y"}],"uncertain":false}';
    const GOOD_Q2 =
      '{"parts":[{"partKey":"x","score":2,"evidence":"x"},{"partKey":"y","score":2.75,"evidence":"y"}],"uncertain":false}';
    const pendingRows = [
      { ...pendingRow(), responseId: 'resp-1', questionId: QUESTION_ID },
      {
        ...pendingRow(),
        responseId: 'resp-2',
        questionId: Q2,
        textAnswer: 'پاسخ دوم',
      },
    ];
    const recomputeRows = [
      {
        responseId: 'resp-1',
        questionId: QUESTION_ID,
        selectedOption: null,
        textAnswer: 'پاسخ من',
        isCorrect: null,
        correctionStatus: 'graded',
        correctionTotalScore: '2.00',
      },
      {
        responseId: 'resp-2',
        questionId: Q2,
        selectedOption: null,
        textAnswer: 'پاسخ دوم',
        isCorrect: null,
        correctionStatus: 'graded',
        correctionTotalScore: '4.75',
      },
    ];
    const rubricSumRows = [
      { questionId: QUESTION_ID, maxScore: '1.00' },
      { questionId: QUESTION_ID, maxScore: '2.00' },
      { questionId: Q2, maxScore: '2.00' },
      { questionId: Q2, maxScore: '3.00' },
    ];
    const { db, updated } = makeDb({
      response: [pendingRows, recomputeRows],
      rubric: [
        [
          { partKey: 'a', maxScore: '1.00', order: 1 },
          { partKey: 'b', maxScore: '2.00', order: 0 },
        ],
        [
          { partKey: 'x', maxScore: '2.00', order: 1 },
          { partKey: 'y', maxScore: '3.00', order: 0 },
        ],
        rubricSumRows,
      ],
      attempt: [[]],
    });
    const { service: aiService, runJob } = makeAi([GOOD_Q1, GOOD_Q2]);
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).toHaveBeenCalledTimes(2);
    // Attempt totalScore = clamp(2,0,3) + clamp(4.75,0,5) = 6.75
    const attemptUpdate = updated.find((u) => u.table === attempt);
    expect(attemptUpdate).toBeDefined();
    expect(attemptUpdate!.values.totalScore).toBe(6.75);
  });

  it('uncertain row stays needs_review and triggers no attempt update', async () => {
    const { db, updated } = makeDb({
      response: [[pendingRow()]],
      rubric: [RUBRIC_ROW],
      attempt: [[]],
    });
    const { service: aiService } = makeAi(
      '{"parts":[{"partKey":"گام اول","score":1.5,"evidence":"F=ma"}],"uncertain":true}',
    );
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(updated).toHaveLength(1);
    expect(updated[0].values.status).toBe('needs_review');
    // No attempt update because nothing was graded.
    expect(updated.find((u) => u.table === attempt)).toBeUndefined();
  });

  it('no-rubric row leaves needs_review and triggers no attempt update', async () => {
    const { db, updated } = makeDb({
      response: [[pendingRow()]],
      rubric: [[]],
      attempt: [[]],
    });
    const { service: aiService, runJob } = makeAi(GOOD);
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).not.toHaveBeenCalled();
    expect(updated).toHaveLength(0);
    expect(updated.find((u) => u.table === attempt)).toBeUndefined();
  });

  it('some rows fail, some graded → attempt totalScore reflects only graded rows', async () => {
    const recomputeRows = [
      {
        responseId: RESPONSE_ID,
        questionId: QUESTION_ID,
        selectedOption: null,
        textAnswer: 'پاسخ من',
        isCorrect: null,
        correctionStatus: 'graded',
        correctionTotalScore: '2.00',
      },
    ];
    const { db, updated } = makeDb({
      response: [[pendingRow()], recomputeRows],
      rubric: [
        [{ partKey: 'a', maxScore: '2.00', order: 1 }],
        [{ questionId: QUESTION_ID, maxScore: '2.00' }],
      ],
      attempt: [[]],
    });
    const GOOD_A =
      '{"parts":[{"partKey":"a","score":2,"evidence":"x"}],"uncertain":false}';
    const { service: aiService, runJob } = makeAi([
      GOOD_A,
      new Error('row 2 AI failure'),
    ]);
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).toHaveBeenCalledTimes(1);
    expect(updated).toHaveLength(2); // correction write + attempt update
    const attemptUpdate = updated.find((u) => u.table === attempt);
    expect(attemptUpdate).toBeDefined();
    expect(attemptUpdate!.values.totalScore).toBe(2);
  });

  it('no pending rows → no attempt update (idempotent)', async () => {
    const { db, updated } = makeDb({
      response: [[]],
      rubric: [RUBRIC_ROW],
      attempt: [[]],
    });
    const { service: aiService, runJob } = makeAi(GOOD);
    const service = new GradingService(db, aiService);

    await service.gradeAttempt(ATTEMPT_ID);

    expect(runJob).not.toHaveBeenCalled();
    expect(updated).toHaveLength(0);
    expect(updated.find((u) => u.table === attempt)).toBeUndefined();
  });

  it('mixed response row in recompute propagates the error', async () => {
    const mixedRow = {
      responseId: RESPONSE_ID,
      questionId: QUESTION_ID,
      selectedOption: 1,
      textAnswer: 'should not coexist',
      isCorrect: null,
      correctionStatus: 'graded',
      correctionTotalScore: '1.00',
    };
    const { db, updated } = makeDb({
      response: [[pendingRow()], [mixedRow]],
      rubric: [RUBRIC_ROW, [{ questionId: QUESTION_ID, maxScore: '2.00' }]],
      attempt: [[]],
    });
    const { service: aiService } = makeAi(GOOD);
    const service = new GradingService(db, aiService);

    await expect(service.gradeAttempt(ATTEMPT_ID)).rejects.toThrow(
      'Mixed question types are not supported',
    );
    // No attempt update because the error propagated before recompute completed.
    expect(updated.find((u) => u.table === attempt)).toBeUndefined();
  });
});

describe('buildGradePrompt — pure contract', () => {
  it('carries the clauses verbatim, rubric sorted by order, and no total request', () => {
    const prompt = buildGradePrompt({
      questionText: 'مقدار نیرو را بیابید.',
      questionType: 'descriptive',
      textAnswer: 'پاسخ من',
      rubric: RUBRIC_ROW.map((part) => ({
        partKey: part.partKey,
        maxScore: Number(part.maxScore),
        order: part.order,
      })),
    });

    expect(prompt).toContain(SEVEN_CLAUSES);
    expect(prompt.indexOf('- گام دوم: حداکثر 2.5')).toBeLessThan(
      prompt.indexOf('- گام اول: حداکثر 1.5'),
    );
    expect(prompt).toContain('پاسخ دانش‌آموز:');
    expect(prompt).toContain('مجموع کل (total) را برنگردان');
    expect(prompt).toContain('"uncertain":false');
  });
});
