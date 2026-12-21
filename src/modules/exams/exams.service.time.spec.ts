import { ExamsController } from './exams.controller';
import type { Db } from '../../db/db.module';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { QuestionType } from '../questions/enums/question-type.enum';
import { ExamsService } from './exams.service';

const ATTEMPT_ID = '2f1c6a4e-8b3d-4c5f-9a7e-1d2b3c4e5f60';
const USER_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const STUDENT_ID = '0b6a2d3c-1e4f-4a5b-8c6d-7e8f9a0b1c2d';
const QUESTION_ID = '7c6d5e4f-3a2b-4c1d-9e8f-7a6b5c4d3e2f';

type AttemptContext = {
  id: string;
  status: string;
  startedAt: Date;
  submittedAt: Date | null;
  totalScore: number | null;
  questionOrder: string[];
  settings: { durationSeconds: number };
};

function makeContext(): AttemptContext {
  return {
    id: ATTEMPT_ID,
    status: 'in_progress',
    startedAt: new Date(),
    submittedAt: null,
    totalScore: null,
    questionOrder: [QUESTION_ID],
    settings: { durationSeconds: 600 },
  };
}

type SavedAnswer = {
  valuesList: Record<string, unknown>[];
  setList: Record<string, unknown>[];
};

/**
 * Mock DB for the answer create-vs-overwrite flow. `insert(...).values(...)
 * .onConflictDoNothing().returning()` models the unique index: by default the
 * FIRST insert creates the row and every later insert conflicts (returns no
 * row); `alwaysConflict` makes every call take the overwrite branch. Selects
 * feed the question row then the answer-key row. The `update(...).set()`
 * chain records the overwrite payload.
 */
function answerDb(options: { alwaysConflict?: boolean } = {}) {
  const saved: SavedAnswer = { valuesList: [], setList: [] };
  let selectCall = 0;
  let insertCall = 0;

  const limit = jest.fn(() => {
    selectCall += 1;
    return Promise.resolve(
      selectCall % 2 === 1
        ? [
            {
              version: 3,
              type: QuestionType.MULTIPLE_CHOICE,
              options: [{ index: 0 }, { index: 1 }, { index: 2 }, { index: 3 }],
            },
          ]
        : [{ correctOptionIndex: 1 }],
    );
  });
  const where = jest.fn(() => ({ limit }));
  const from = jest.fn(() => ({ where }));
  const select = jest.fn(() => ({ from }));

  const insert = jest.fn(() => ({
    values: jest.fn((values: Record<string, unknown>) => {
      insertCall += 1;
      saved.valuesList.push(values);
      const created = !options.alwaysConflict && insertCall === 1;
      return {
        onConflictDoNothing: jest.fn(() => ({
          returning: jest.fn(() =>
            Promise.resolve(created ? [{ id: 'resp-created' }] : []),
          ),
        })),
      };
    }),
  }));

  const update = jest.fn(() => ({
    set: jest.fn((set: Record<string, unknown>) => {
      saved.setList.push(set);
      return { where: jest.fn(() => Promise.resolve()) };
    }),
  }));

  return { db: { select, insert, update } as unknown as Db, saved };
}

type PrivateService = {
  requireStudentId(userId: string): Promise<string>;
  loadOwnedAttempt(
    executor: unknown,
    attemptId: string,
    studentId: string,
    lock?: boolean,
  ): Promise<AttemptContext>;
  countPriorAttempts(
    studentId: string,
    questionId: string,
    attemptId: string,
  ): Promise<number>;
  recordAnswerOutcome(
    executor: unknown,
    studentId: string,
    questionId: string,
    isCorrect: boolean,
    answeredAt: Date,
  ): Promise<void>;
};

function stubAttempt(service: ExamsService): {
  recordAnswerOutcome: jest.Mock;
} {
  const priv = service as unknown as PrivateService;
  jest.spyOn(priv, 'requireStudentId').mockResolvedValue(STUDENT_ID);
  jest.spyOn(priv, 'loadOwnedAttempt').mockResolvedValue(makeContext());
  jest.spyOn(priv, 'countPriorAttempts').mockResolvedValue(0);
  const spy = jest
    .spyOn(priv, 'recordAnswerOutcome')
    .mockResolvedValue() as unknown as jest.Mock;
  return { recordAnswerOutcome: spy };
}

describe('ExamsService per-question active time', () => {
  it('stores the submitted cumulative activeSeconds on a new answer (insert)', async () => {
    const { db, saved } = answerDb();
    const service = new ExamsService(db);
    const { recordAnswerOutcome } = stubAttempt(service);

    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1, 42);

    expect(saved.valuesList[0]).toMatchObject({
      attemptId: ATTEMPT_ID,
      questionId: QUESTION_ID,
      selectedOption: 1,
      activeSeconds: 42,
    });
    // Created -> no overwrite step, but the outcome IS recorded once.
    expect(saved.setList).toHaveLength(0);
    expect(recordAnswerOutcome).toHaveBeenCalledTimes(1);
  });

  it('a later save overwrites the same row to 95 without a new insert', async () => {
    const { db, saved } = answerDb();
    const service = new ExamsService(db);
    const { recordAnswerOutcome } = stubAttempt(service);

    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1, 20);
    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1, 95);

    // First call inserted with 20; the second hit the unique index and
    // updated the existing row to the new absolute value.
    expect(saved.valuesList[0]).toMatchObject({ activeSeconds: 20 });
    expect(saved.setList[0]).toMatchObject({ activeSeconds: 95 });
    // Mastery is recorded only on the call that created the row.
    expect(recordAnswerOutcome).toHaveBeenCalledTimes(1);
  });

  it('defaults activeSeconds to 0 when the client omits it', async () => {
    const { db, saved } = answerDb();
    const service = new ExamsService(db);
    stubAttempt(service);

    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1);

    expect(saved.valuesList[0]).toMatchObject({ activeSeconds: 0 });
  });

  it('exposes activeSeconds in the attempt report', async () => {
    const rows = [
      {
        questionId: QUESTION_ID,
        selectedOption: 1,
        textAnswer: null,
        activeSeconds: 7,
        isCorrect: true,
        answeredAt: new Date(),
      },
    ];
    const selectedFields: Record<string, unknown>[] = [];
    const select = jest.fn((fields: Record<string, unknown>) => {
      selectedFields.push(fields);
      return {
        from: jest.fn(() => ({ where: jest.fn(() => Promise.resolve(rows)) })),
      };
    });
    const service = new ExamsService({ select } as unknown as Db);
    stubAttempt(service);

    const attempt = await service.getExamAttempt(ATTEMPT_ID, USER_ID);

    expect(attempt.responses).toHaveLength(1);
    expect(attempt.responses[0].activeSeconds).toBe(7);
    expect(Object.keys(selectedFields[0])).toContain('activeSeconds');
  });

  it('passes activeSeconds from the request body to the service', async () => {
    const submitAnswer = jest.fn().mockResolvedValue(undefined);
    const controller = new ExamsController({
      submitAnswer,
    } as unknown as ExamsService);

    await controller.submitAnswer(
      ATTEMPT_ID,
      { userId: USER_ID } as AuthenticatedUser,
      { questionIndex: 0, answer: 1, activeSeconds: 33 },
    );

    expect(submitAnswer.mock.calls[0]).toEqual([ATTEMPT_ID, USER_ID, 0, 1, 33]);
  });
});

describe('ExamsService — question_mastery is idempotent per (attempt, question)', () => {
  it('a) first submit inserts the row and records the outcome once with the correct isCorrect', async () => {
    const { db, saved } = answerDb();
    const service = new ExamsService(db);
    const { recordAnswerOutcome } = stubAttempt(service);

    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1, 42);

    expect(saved.valuesList).toHaveLength(1);
    expect(saved.setList).toHaveLength(0);
    expect(recordAnswerOutcome).toHaveBeenCalledTimes(1);
    const args = recordAnswerOutcome.mock.calls[0] as unknown[];
    expect(args[2]).toBe(QUESTION_ID);
    // selectedOption 1 === correctOptionIndex 1 (from the answer-key select).
    expect(args[3]).toBe(true);
  });

  it('b) an identical repeat submit takes the conflict path and never records again', async () => {
    const { db, saved } = answerDb();
    const service = new ExamsService(db);
    const { recordAnswerOutcome } = stubAttempt(service);

    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1, 20);
    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1, 20);

    // Both calls attempted an insert; the second conflicted and updated.
    expect(saved.valuesList).toHaveLength(2);
    expect(saved.setList).toHaveLength(1);
    // Mastery was recorded exactly once (by the first, created the row).
    expect(recordAnswerOutcome).toHaveBeenCalledTimes(1);
  });

  it('c) a changed-answer repeat overwrites the response and never records again', async () => {
    const { db, saved } = answerDb();
    const service = new ExamsService(db);
    const { recordAnswerOutcome } = stubAttempt(service);

    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 2, 20);
    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 3, 55);

    expect(saved.valuesList[0]).toMatchObject({
      selectedOption: 2,
      activeSeconds: 20,
    });
    // The overwrite carries the new answer/time but never the creation-only
    // fields (attemptNumber, questionVersion).
    expect(saved.setList[0]).toMatchObject({
      selectedOption: 3,
      activeSeconds: 55,
    });
    expect(saved.setList[0]).not.toHaveProperty('attemptNumber');
    expect(saved.setList[0]).not.toHaveProperty('questionVersion');
    expect(recordAnswerOutcome).toHaveBeenCalledTimes(1);
  });

  it('d) an already-existing row only updates — mastery is untouched', async () => {
    const { db, saved } = answerDb({ alwaysConflict: true });
    const service = new ExamsService(db);
    const { recordAnswerOutcome } = stubAttempt(service);

    await service.submitAnswer(ATTEMPT_ID, USER_ID, 0, 1, 33);

    expect(saved.valuesList).toHaveLength(1);
    expect(saved.setList).toHaveLength(1);
    expect(saved.setList[0]).toMatchObject({
      selectedOption: 1,
      activeSeconds: 33,
    });
    expect(recordAnswerOutcome).not.toHaveBeenCalled();
  });
});
