import { BadRequestException } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { Db } from '../../db/db.module';
import { answerKey } from '../../db/schema/answer-key';
import { explanation } from '../../db/schema/explanation';
import { question } from '../../db/schema/question';
import { rubric } from '../../db/schema/rubric';
import { topic } from '../../db/schema/topic';
import { QuestionType } from './enums/question-type.enum';
import { QuestionsService } from './questions.service';

const dialect = new PgDialect();

type Row = Record<string, unknown>;

const QUESTION_ID = '5b7f5c62-0d2e-4d1f-9a3b-8c6e2f4a1d09';
const VERSION = 1;

const STEM = 'What is the derivative of f(x)=x^2 at x=2?';
const OPTIONS_4 = [
  { index: 0, text: '2x' },
  { index: 1, text: '4' },
  { index: 2, text: 'x' },
  { index: 3, text: '2' },
];
const OPTIONS_TEXTS_4 = OPTIONS_4.map((o) => o.text);
const OPTIONS_3 = OPTIONS_4.slice(0, 3);

function toCamel(snake: string): string {
  return snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

/** Captures a rejected call, asserts it is a BadRequestException with the exact message. */
async function expectRejectsBadRequest(
  call: () => Promise<unknown>,
  message: string,
): Promise<void> {
  let error: unknown;
  await call().catch((e: unknown) => {
    error = e;
  });
  expect(error).toBeInstanceOf(BadRequestException);
  expect((error as Error).message).toBe(message);
}

function questionRow(overrides: Row = {}): Row {
  return {
    id: QUESTION_ID,
    version: VERSION,
    text: STEM,
    type: QuestionType.MULTIPLE_CHOICE,
    options: OPTIONS_4,
    status: 'draft',
    subject: 'math',
    ...overrides,
  };
}

function keyRow(overrides: Row = {}): Row {
  return {
    questionId: QUESTION_ID,
    questionVersion: VERSION,
    correctOptionIndex: 2,
    correctText: null,
    ...overrides,
  };
}

interface MakeDbData {
  questions?: Row[];
  keys?: Row[];
  explanations?: Row[];
  rubric?: Row[];
  topics?: Row[];
}

/**
 * Fluent mock of the chains used by QuestionsService:
 *   select(...).from(t).where(c).limit(n)
 *   update(t).set(v).where(c)
 *   insert(t).values(v)
 *   transaction(callback)
 *
 * Conditions are rendered to real SQL with `dialect.sqlToQuery` and
 * equality predicates are evaluated against the in-memory rows (column names
 * are converted snake_case -> camelCase to match the stored Row shape), so the
 * mock behaves like a read-through store for the enrich selects at the end of
 * every update/create.
 */
function makeDb(data: MakeDbData = {}) {
  const tables = new Map<unknown, Row[]>([
    [question, [...(data.questions ?? [])]],
    [answerKey, [...(data.keys ?? [])]],
    [explanation, [...(data.explanations ?? [])]],
    [rubric, [...(data.rubric ?? [])]],
    [
      topic,
      [...(data.topics ?? [{ id: 'topic-1', slug: 'math', title: 'Math' }])],
    ],
  ]);

  const conditions: { table: unknown; condition: SQL }[] = [];
  const updates: { table: unknown; values: Row; condition: SQL }[] = [];
  const inserts: { table: unknown; values: Row }[] = [];
  let transactionCalls = 0;

  function extractEq(condition: SQL): Record<string, unknown> {
    const { sql: text, params: renderedParams } = dialect.sqlToQuery(condition);
    const eqs: Record<string, unknown> = {};
    for (const m of text.matchAll(/"([^"]+)"\."([^"]+)" = \$(\d+)/g)) {
      eqs[toCamel(m[2])] = renderedParams[Number(m[3]) - 1];
    }
    return eqs;
  }

  function filterRows(rows: Row[], condition: SQL): Row[] {
    const eqs = extractEq(condition);
    return rows.filter((row) =>
      Object.entries(eqs).every(([k, v]) => row[k] === v),
    );
  }

  const select = jest.fn(() => {
    return {
      from: (table: unknown) => {
        let rows: Row[] = tables.get(table) ?? [];
        const chain = {
          innerJoin: () => chain,
          where: (condition: SQL) => {
            conditions.push({ table, condition });
            rows = filterRows(rows, condition);
            return chain;
          },
          orderBy: () => chain,
          limit: (count: number) => Promise.resolve(rows.slice(0, count)),
          then: (resolve: (value: Row[]) => void) => resolve(rows),
        };
        return chain;
      },
    };
  });

  const insert = jest.fn((table: unknown) => ({
    values: (values: Row) => {
      inserts.push({ table, values });
      const tableRows = tables.get(table);
      const row: Row = {
        ...values,
        id: values.id ?? `mock-id-${inserts.length}`,
      };
      if (tableRows) tableRows.push(row);
      const result = {
        then: (resolve: (value: Row[]) => void) => resolve([row]),
      };
      return { returning: () => result, then: result.then };
    },
  }));

  const update = jest.fn((table: unknown) => ({
    set: (values: Row) => {
      const chain = {
        where: (condition: SQL) => {
          updates.push({ table, values, condition });
          const eqs = extractEq(condition);
          const tableRows = tables.get(table);
          if (tableRows) {
            for (const row of tableRows) {
              if (Object.entries(eqs).every(([k, v]) => row[k] === v)) {
                Object.assign(row, values);
              }
            }
          }
          return {
            then: (resolve: (value: unknown) => void) => resolve([]),
          };
        },
      };
      return chain;
    },
  }));

  const transaction = jest.fn(async (callback: (tx: any) => unknown) => {
    transactionCalls++;
    const tx = { select, insert, update };
    return await callback(tx);
  });

  const db = { select, insert, update, transaction } as unknown as Db;

  return {
    db,
    log: {
      conditions,
      updates,
      inserts,
      transactionCalls: () => transactionCalls,
      select,
      insert,
      update,
      transaction,
    },
  };
}

function build(data: MakeDbData = {}) {
  const { db, log } = makeDb(data);
  const service = new QuestionsService(db);
  return { service, log };
}

const baseCreateDto = {
  text: 'New question',
  subject: 'math',
  topic: 'math',
  difficulty: 3,
};

describe('QuestionsService.updateQuestion — MCQ shape + answer-key invariant', () => {
  it('T1 shrink options 4 -> 2, omit correctOptionIndex, stored key 3 -> rejects exactly 4, no transaction', async () => {
    const { service, log } = build({
      questions: [questionRow()],
      keys: [keyRow({ correctOptionIndex: 3 })],
    });

    await expectRejectsBadRequest(
      () => service.updateQuestion(QUESTION_ID, { options: ['A', 'B'] }),
      'Multiple-choice question needs exactly 4 options (got 2)',
    );
    expect(log.transaction).not.toHaveBeenCalled();
    expect(log.updates).toHaveLength(0);
  });

  it('T2 rewrite the 4 option texts, omit correctOptionIndex, stored key 2 -> succeeds; answer_key untouched', async () => {
    const { service, log } = build({
      questions: [questionRow()],
      keys: [keyRow({ correctOptionIndex: 2 })],
    });

    await expect(
      service.updateQuestion(QUESTION_ID, { options: OPTIONS_TEXTS_4 }),
    ).resolves.toBeDefined();

    expect(log.transaction).toHaveBeenCalledTimes(1);
    expect(log.updates.filter((u) => u.table === answerKey)).toHaveLength(0);
  });

  it('T3 supply 4 options + correctOptionIndex = 1 -> succeeds; answer_key index becomes 1', async () => {
    const { service, log } = build({
      questions: [questionRow()],
      keys: [keyRow({ correctOptionIndex: 2 })],
    });

    await expect(
      service.updateQuestion(QUESTION_ID, {
        options: OPTIONS_TEXTS_4,
        correctOptionIndex: 1,
      }),
    ).resolves.toBeDefined();

    const keyUpdates = log.updates.filter((u) => u.table === answerKey);
    expect(keyUpdates).toHaveLength(1);
    expect(keyUpdates[0].values).toMatchObject({
      correctOptionIndex: 1,
    });
  });

  it('T4 text-only edit on a healthy MCQ (4 options, key 2) -> succeeds; answer_key untouched', async () => {
    const { service, log } = build({
      questions: [questionRow()],
      keys: [keyRow({ correctOptionIndex: 2 })],
    });

    await expect(
      service.updateQuestion(QUESTION_ID, { text: 'Edited stem' }),
    ).resolves.toBeDefined();

    expect(log.updates.filter((u) => u.table === answerKey)).toHaveLength(0);
  });

  it('T5 descriptive -> multiple_choice with 4 options + index 2 -> succeeds; key written', async () => {
    const { service, log } = build({
      questions: [questionRow({ type: QuestionType.DESCRIPTIVE })],
      keys: [keyRow({ correctOptionIndex: null })],
    });

    await expect(
      service.updateQuestion(QUESTION_ID, {
        questionType: QuestionType.MULTIPLE_CHOICE,
        options: OPTIONS_TEXTS_4,
        correctOptionIndex: 2,
      }),
    ).resolves.toBeDefined();

    const keyUpdates = log.updates.filter((u) => u.table === answerKey);
    expect(keyUpdates).toHaveLength(1);
    expect(keyUpdates[0].values).toMatchObject({
      correctOptionIndex: 2,
    });
  });

  it('T6 descriptive -> multiple_choice with 4 options, no index -> rejects missing key, no transaction', async () => {
    const { service, log } = build({
      questions: [questionRow({ type: QuestionType.DESCRIPTIVE })],
      keys: [keyRow({ correctOptionIndex: null })],
    });

    await expectRejectsBadRequest(
      () =>
        service.updateQuestion(QUESTION_ID, {
          questionType: QuestionType.MULTIPLE_CHOICE,
          options: OPTIONS_TEXTS_4,
        }),
      'Multiple-choice question requires correctOptionIndex in range 0-3',
    );
    expect(log.transaction).not.toHaveBeenCalled();
    expect(log.updates).toHaveLength(0);
  });

  it('T7 descriptive -> multiple_choice with index 4 -> rejects out of range', async () => {
    const { service, log } = build({
      questions: [questionRow({ type: QuestionType.DESCRIPTIVE })],
      keys: [keyRow({ correctOptionIndex: null })],
    });

    await expectRejectsBadRequest(
      () =>
        service.updateQuestion(QUESTION_ID, {
          questionType: QuestionType.MULTIPLE_CHOICE,
          options: OPTIONS_TEXTS_4,
          correctOptionIndex: 4,
        }),
      'correctOptionIndex 4 is out of range for 4 options (expected 0-3)',
    );
    expect(log.transaction).not.toHaveBeenCalled();
    expect(log.updates).toHaveLength(0);
  });

  it('T8 multiple_choice -> descriptive -> succeeds; stored key cleared to null', async () => {
    const { service, log } = build({
      questions: [questionRow()],
      keys: [keyRow({ correctOptionIndex: 2 })],
    });

    await expect(
      service.updateQuestion(QUESTION_ID, {
        questionType: QuestionType.DESCRIPTIVE,
      }),
    ).resolves.toBeDefined();

    const keyUpdates = log.updates.filter((u) => u.table === answerKey);
    expect(keyUpdates).toHaveLength(1);
    expect(keyUpdates[0].values).toMatchObject({
      correctOptionIndex: null,
    });
  });

  it('T9 MCQ with stored key null (born keyless), text-only edit -> rejects missing key', async () => {
    const { service, log } = build({
      questions: [questionRow()],
      keys: [keyRow({ correctOptionIndex: null })],
    });

    await expectRejectsBadRequest(
      () => service.updateQuestion(QUESTION_ID, { text: 'Edited stem' }),
      'Multiple-choice question requires correctOptionIndex in range 0-3',
    );
    expect(log.transaction).not.toHaveBeenCalled();
    expect(log.updates).toHaveLength(0);
  });

  it('T10 descriptive text/explanation edit with no options/index -> succeeds; answer_key never written or cleared', async () => {
    const { service, log } = build({
      questions: [questionRow({ type: QuestionType.DESCRIPTIVE })],
      keys: [keyRow({ correctOptionIndex: null })],
    });

    await expect(
      service.updateQuestion(QUESTION_ID, {
        text: 'Edited stem',
        explanation: 'New explanation',
      }),
    ).resolves.toBeDefined();

    expect(log.transaction).toHaveBeenCalledTimes(1);
    expect(log.updates.filter((u) => u.table === answerKey)).toHaveLength(0);
  });

  it('T11 legacy MCQ with 3 stored options, text-only edit -> rejects exactly 4', async () => {
    const { service, log } = build({
      questions: [questionRow({ options: OPTIONS_3 })],
      keys: [keyRow({ correctOptionIndex: 1 })],
    });

    await expectRejectsBadRequest(
      () => service.updateQuestion(QUESTION_ID, { text: 'Edited stem' }),
      'Multiple-choice question needs exactly 4 options (got 3)',
    );
    expect(log.transaction).not.toHaveBeenCalled();
    expect(log.updates).toHaveLength(0);
  });

  it('T12 descriptive update that also sends correctOptionIndex -> succeeds, dto index ignored, stored index cleared to null', async () => {
    const { service, log } = build({
      questions: [questionRow({ type: QuestionType.DESCRIPTIVE })],
      keys: [keyRow({ correctOptionIndex: 1 })],
    });

    await expect(
      service.updateQuestion(QUESTION_ID, {
        text: 'Edited stem',
        correctOptionIndex: 2,
      }),
    ).resolves.toBeDefined();

    const keyUpdates = log.updates.filter((u) => u.table === answerKey);
    expect(keyUpdates).toHaveLength(1);
    expect(keyUpdates[0].values).toMatchObject({
      correctOptionIndex: null,
    });
  });
});

describe('QuestionsService.createQuestion — MCQ shape (assertChoiceShape)', () => {
  it('C1 MCQ with 3 options -> rejects exactly 4', async () => {
    const { service, log } = build();

    await expectRejectsBadRequest(
      () =>
        service.createQuestion({
          ...baseCreateDto,
          questionType: QuestionType.MULTIPLE_CHOICE,
          options: ['A', 'B', 'C'],
        }),
      'Multiple-choice question needs exactly 4 options (got 3)',
    );
    expect(log.transaction).not.toHaveBeenCalled();
    expect(log.inserts).toHaveLength(0);
  });

  it('C2 MCQ with 4 options, no key -> succeeds; answer_key row exists with null index', async () => {
    const { service, log } = build();

    await expect(
      service.createQuestion({
        ...baseCreateDto,
        questionType: QuestionType.MULTIPLE_CHOICE,
        options: OPTIONS_TEXTS_4,
      }),
    ).resolves.toBeDefined();

    expect(log.transaction).toHaveBeenCalledTimes(1);
    const keyInserts = log.inserts.filter((i) => i.table === answerKey);
    expect(keyInserts).toHaveLength(1);
    expect(keyInserts[0].values).toMatchObject({
      correctOptionIndex: null,
    });
  });

  it('C3 MCQ with index 4 -> rejects out of range', async () => {
    const { service, log } = build();

    await expectRejectsBadRequest(
      () =>
        service.createQuestion({
          ...baseCreateDto,
          questionType: QuestionType.MULTIPLE_CHOICE,
          options: OPTIONS_TEXTS_4,
          correctOptionIndex: 4,
        }),
      'correctOptionIndex 4 is out of range for 4 options (expected 0-3)',
    );
    expect(log.transaction).not.toHaveBeenCalled();
    expect(log.inserts).toHaveLength(0);
  });

  it('C4 descriptive with no options -> succeeds (unchanged)', async () => {
    const { service, log } = build();

    await expect(
      service.createQuestion({
        ...baseCreateDto,
        questionType: QuestionType.DESCRIPTIVE,
      }),
    ).resolves.toBeDefined();

    expect(log.transaction).toHaveBeenCalledTimes(1);
    const keyInserts = log.inserts.filter((i) => i.table === answerKey);
    expect(keyInserts).toHaveLength(1);
    expect(keyInserts[0].values).toMatchObject({
      correctOptionIndex: null,
    });
  });
});
