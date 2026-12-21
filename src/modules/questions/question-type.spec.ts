import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { Db } from '../../db/db.module';
import {
  QuestionType,
  SUPPORTED_QUESTION_TYPES,
  isSupportedQuestionType,
} from './enums/question-type.enum';
import { CreateQuestionDto, UpdateQuestionDto } from './dto/question.dto';
import { QuestionsService } from './questions.service';

const UNSUPPORTED = [
  QuestionType.TRUE_FALSE,
  QuestionType.FILL_BLANK,
  QuestionType.MULTI_PART,
];

async function validateDto<T extends object>(
  cls: new () => T,
  raw: object,
): Promise<unknown[]> {
  const instance = plainToInstance(cls, raw);
  return validate(instance);
}

/** DB stub whose methods throw on any touch — proves no DB work happened. */
function throwingDb(): { db: Db; transaction: jest.Mock } {
  const boom = jest.fn(() => {
    throw new Error('DB should not have been touched');
  });
  const db = {
    select: boom,
    insert: boom,
    update: boom,
    delete: boom,
    transaction: boom,
  } as unknown as Db;
  return { db, transaction: boom as jest.Mock };
}

describe('question-type contract — shared source of truth', () => {
  it('SUPPORTED_QUESTION_TYPES lists exactly multiple_choice and descriptive', () => {
    expect(SUPPORTED_QUESTION_TYPES).toEqual([
      QuestionType.MULTIPLE_CHOICE,
      QuestionType.DESCRIPTIVE,
    ]);
  });

  it.each([QuestionType.MULTIPLE_CHOICE, QuestionType.DESCRIPTIVE])(
    'isSupportedQuestionType(%s) is true',
    (type) => {
      expect(isSupportedQuestionType(type)).toBe(true);
    },
  );

  it.each(UNSUPPORTED)(
    'isSupportedQuestionType(%s) is false for legacy types',
    (type) => {
      expect(isSupportedQuestionType(type)).toBe(false);
    },
  );

  it('isSupportedQuestionType rejects arbitrary values', () => {
    expect(isSupportedQuestionType(undefined)).toBe(false);
    expect(isSupportedQuestionType('essay')).toBe(false);
  });

  it('the enum still exposes all five members (legacy rows stay readable)', () => {
    expect(Object.values(QuestionType)).toHaveLength(5);
  });
});

describe('question-type contract — CreateQuestionDto validation', () => {
  const base = { text: 'q', subject: 's', topic: 't', difficulty: 3 };

  it.each([QuestionType.MULTIPLE_CHOICE, QuestionType.DESCRIPTIVE])(
    'accepts %s',
    async (questionType) => {
      const errors = await validateDto(CreateQuestionDto, {
        ...base,
        questionType,
      });
      expect(errors).toEqual([]);
    },
  );

  it.each(UNSUPPORTED)('rejects %s', async (questionType) => {
    const errors = await validateDto(CreateQuestionDto, {
      ...base,
      questionType,
    });
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('question-type contract — UpdateQuestionDto validation', () => {
  it.each([QuestionType.MULTIPLE_CHOICE, QuestionType.DESCRIPTIVE])(
    'accepts %s when supplied',
    async (questionType) => {
      const errors = await validateDto(UpdateQuestionDto, {
        text: 'new text',
        questionType,
      });
      expect(errors).toEqual([]);
    },
  );

  it.each(UNSUPPORTED)('rejects %s when supplied', async (questionType) => {
    const errors = await validateDto(UpdateQuestionDto, {
      text: 'new text',
      questionType,
    });
    expect(errors.length).toBeGreaterThan(0);
  });

  it('accepts an omitted questionType (unrelated fields editable)', async () => {
    const errors = await validateDto(UpdateQuestionDto, { text: 'new text' });
    expect(errors).toEqual([]);
  });
});

describe('question-type contract — QuestionsService runtime guards', () => {
  it('createQuestion rejects an unsupported type with no DB work', async () => {
    const { db, transaction } = throwingDb();
    const service = new QuestionsService(db);

    await expect(
      service.createQuestion({
        text: 'q',
        subject: 's',
        topic: 't',
        difficulty: 3,
        questionType: QuestionType.TRUE_FALSE,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(transaction).not.toHaveBeenCalled();
  });

  it('createQuestion error names the type and the supported set', async () => {
    const service = new QuestionsService(throwingDb().db);

    await expect(
      service.createQuestion({
        text: 'q',
        subject: 's',
        topic: 't',
        difficulty: 3,
        questionType: QuestionType.FILL_BLANK,
      }),
    ).rejects.toThrow(
      `Unsupported questionType: fill_blank. Supported types are: multiple_choice, descriptive`,
    );
  });

  it('updateQuestion rejects an unsupported questionType before any DB read', async () => {
    const service = new QuestionsService(throwingDb().db);

    await expect(
      service.updateQuestion('some-question-id', {
        questionType: QuestionType.MULTI_PART,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updateQuestion ignores an omitted questionType (no guard, keeps going to DB)', async () => {
    const { db } = throwingDb();
    const service = new QuestionsService(db);

    // Guard passes (omitted) and the flow proceeds to the DB read, so the
    // throwing stub surfaces here — proving the guard did not short-circuit.
    await expect(
      service.updateQuestion('some-question-id', { text: 'edited' }),
    ).rejects.toThrow('DB should not have been touched');
  });
});
