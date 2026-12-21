import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { Db } from '../../db/db.module';
import { QuestionType } from '../questions/enums/question-type.enum';
import { StartExamDto } from './dto/start-exam.dto';
import { ExamsService } from './exams.service';

const UNSUPPORTED = [
  QuestionType.TRUE_FALSE,
  QuestionType.FILL_BLANK,
  QuestionType.MULTI_PART,
];

async function validateStartExamDto(raw: object): Promise<unknown[]> {
  return validate(plainToInstance(StartExamDto, raw));
}

/** DB stub whose methods throw on any touch — proves no DB work happened. */
function throwingDb(): {
  db: Db;
  select: jest.Mock;
  insert: jest.Mock;
  transaction: jest.Mock;
} {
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
  return {
    db,
    select: boom as jest.Mock,
    insert: boom as jest.Mock,
    transaction: boom as jest.Mock,
  };
}

describe('question-type contract — StartExamDto validation', () => {
  it.each([QuestionType.MULTIPLE_CHOICE, QuestionType.DESCRIPTIVE])(
    'accepts %s with kind general_prep',
    async (questionType) => {
      const errors = await validateStartExamDto({
        questionType,
        kind: 'general_prep',
      });
      expect(errors).toEqual([]);
    },
  );

  it.each(UNSUPPORTED)('rejects %s', async (questionType) => {
    const errors = await validateStartExamDto({
      questionType,
      kind: 'general_prep',
    });
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('question-type contract — ExamsService.startExam runtime guard', () => {
  it('rejects an unsupported questionType before any DB/student lookup', async () => {
    const { db, select, insert, transaction } = throwingDb();
    const service = new ExamsService(db);

    await expect(
      service.startExam(
        'some-user-id',
        { questionType: QuestionType.TRUE_FALSE, kind: 'general_prep' },
        'client-key',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(select).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('error names the type and the supported set', async () => {
    const service = new ExamsService(throwingDb().db);

    await expect(
      service.startExam(
        'some-user-id',
        { questionType: QuestionType.FILL_BLANK, kind: 'general_prep' },
        'client-key',
      ),
    ).rejects.toThrow(
      `Unsupported questionType: fill_blank. Supported types are: multiple_choice, descriptive`,
    );
  });
});
