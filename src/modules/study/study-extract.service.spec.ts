import { AIService } from '../ai/ai.service';
import { SEVEN_CLAUSES } from '../chat/chat-ai.service';
import {
  buildStudyExtractPrompt,
  parseStudyExtract,
  STUDY_EXTRACT_OPERATION,
  STUDY_EXTRACT_PROMPT_VERSION,
  StudyExtractService,
} from './study-extract.service';

const USER_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const STUDENT_TEXT = 'امروز ۴۵ دقیقه مشتق خوندم و ۱۰ تمرین زدم، بعضی‌هاش سختی';

/** Model stub whose happy path runs the REAL parse (like runJob). */
function makeAi(raw?: string | Error) {
  const runJob = jest.fn(
    (input: {
      parse?: (raw: string) => unknown;
      operation?: string;
      promptVersion?: string;
      prompt?: string;
    }) => {
      if (raw instanceof Error) return Promise.reject(raw);
      if (!input.parse) {
        return Promise.reject(new Error('parse required in this test'));
      }
      try {
        return Promise.resolve(input.parse(raw as string));
      } catch (err: unknown) {
        return Promise.reject(
          err instanceof Error ? err : new Error(String(err)),
        );
      }
    },
  );
  return { service: { runJob } as unknown as AIService, runJob };
}

describe('parseStudyExtract — DTO-exact validation', () => {
  const GOOD =
    '{"lesson":"ریاضی — مشتق","topic":"قاعده زنجیره‌ای","activity":"learning","minutes":45,"exerciseCount":10,"feeling":"vague","note":"تمرین ۳ را نتوانستم","uncertain":true,"confidence":60,"uncertainFields":["minutes","note"]}';

  it('accepts a full record, trims text, and keeps uncertain/confidence/fields', () => {
    expect(
      parseStudyExtract(
        '{"lesson":"  ریاضی — مشتق  ","activity":"learning","minutes":45,"topic":"  قاعده زنجیره‌ای  ","exerciseCount":10,"feeling":"vague","note":"  تمری ن  ","uncertain":true,"confidence":60,"uncertainFields":["minutes","note"]}',
      ),
    ).toEqual({
      lesson: 'ریاضی — مشتق',
      topic: 'قاعده زنجیره‌ای',
      activity: 'learning',
      minutes: 45,
      exerciseCount: 10,
      feeling: 'vague',
      note: 'تمری ن',
      uncertain: true,
      confidence: 60,
      uncertainFields: ['minutes', 'note'],
    });
  });

  it('omits absent optionals instead of writing nulls', () => {
    expect(
      parseStudyExtract(
        '{"lesson":"زیست","activity":"review","minutes":20,"uncertain":false,"confidence":90}',
      ),
    ).toEqual({
      lesson: 'زیست',
      activity: 'review',
      minutes: 20,
      uncertain: false,
      confidence: 90,
    });
  });

  it('the full record parses (fixture sanity)', () => {
    expect(parseStudyExtract(GOOD).lesson).toBe('ریاضی — مشتق');
  });

  it.each([0, 50, 51, 80, 81, 100])(
    'accepts valid confidence %i',
    (confidence) => {
      const raw = `{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":false,"confidence":${confidence}}`;
      expect(parseStudyExtract(raw).confidence).toBe(confidence);
    },
  );

  it.each([
    [
      'missing confidence',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":false}',
    ],
    [
      'fractional confidence',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":false,"confidence":50.5}',
    ],
    [
      'string confidence',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":false,"confidence":"50"}',
    ],
    [
      'negative confidence',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":false,"confidence":-1}',
    ],
    [
      'confidence above 100',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":false,"confidence":101}',
    ],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseStudyExtract(raw)).toThrow();
  });

  it.each([
    [
      'non-array uncertainFields',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":true,"confidence":60,"uncertainFields":"minutes"}',
    ],
    [
      'unknown uncertainFields entry',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":true,"confidence":60,"uncertainFields":["total"]}',
    ],
    [
      'non-string uncertainFields entry',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":true,"confidence":60,"uncertainFields":[3]}',
    ],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseStudyExtract(raw)).toThrow();
  });

  it.each([
    ['non-JSON', 'یک رکورد'],
    ['non-object JSON', '[]'],
    [
      'empty lesson',
      '{"lesson":"   ","activity":"learning","minutes":45,"uncertain":false,"confidence":90}',
    ],
    [
      'missing lesson',
      '{"activity":"learning","minutes":45,"uncertain":false,"confidence":90}',
    ],
    [
      'oversized lesson',
      `{"lesson":"${'ل'.repeat(201)}","activity":"learning","minutes":45,"uncertain":false,"confidence":90}`,
    ],
    [
      'unknown activity',
      '{"lesson":"ریاضی","activity":"gym","minutes":45,"uncertain":false,"confidence":90}',
    ],
    [
      'minutes 0',
      '{"lesson":"ریاضی","activity":"learning","minutes":0,"uncertain":false,"confidence":90}',
    ],
    [
      'minutes 601',
      '{"lesson":"ریاضی","activity":"learning","minutes":601,"uncertain":false,"confidence":90}',
    ],
    [
      'fractional minutes',
      '{"lesson":"ریاضی","activity":"learning","minutes":30.5,"uncertain":false,"confidence":90}',
    ],
    [
      'string minutes',
      '{"lesson":"ریاضی","activity":"learning","minutes":"45","uncertain":false,"confidence":90}',
    ],
    [
      'exerciseCount above 10000',
      '{"lesson":"ریاضی","activity":"exercise","minutes":45,"exerciseCount":10001,"uncertain":false,"confidence":90}',
    ],
    [
      'unknown feeling',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"feeling":"tired","uncertain":false,"confidence":90}',
    ],
    [
      'oversized note',
      `{"lesson":"ریاضی","activity":"learning","minutes":45,"note":"${'ن'.repeat(1001)}","uncertain":false,"confidence":90}`,
    ],
    [
      'missing uncertain',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"confidence":90}',
    ],
    [
      'non-boolean uncertain',
      '{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":"no","confidence":90}',
    ],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseStudyExtract(raw)).toThrow();
  });
});

describe('StudyExtractService.extractPreview (spec 3.6 path 1)', () => {
  const GOOD =
    '{"lesson":"ریاضی — مشتق","activity":"learning","minutes":45,"exerciseCount":10,"feeling":"vague","note":"تمرین ۳ را نتوانستم","uncertain":false,"confidence":90,"uncertainFields":[]}';

  it('returns the one-tap preview and the prompt carries clauses, enums, rules, and the text', async () => {
    const { service: aiService, runJob } = makeAi(GOOD);
    const service = new StudyExtractService(aiService);

    const result = await service.extractPreview(USER_ID, STUDENT_TEXT);

    expect(result).toEqual({
      preview: {
        lesson: 'ریاضی — مشتق',
        activity: 'learning',
        minutes: 45,
        exerciseCount: 10,
        feeling: 'vague',
        note: 'تمرین ۳ را نتوانستم',
        uncertain: false,
        confidence: 90,
      },
      action: 'confirm_one_tap',
    });

    expect(runJob).toHaveBeenCalledTimes(1);
    const input = runJob.mock.calls[0][0] as {
      operation: string;
      promptVersion: string;
      prompt: string;
    };
    expect(input.operation).toBe(STUDY_EXTRACT_OPERATION);
    expect(input.operation).toBe('study_extract');
    expect(input.promptVersion).toBe(STUDY_EXTRACT_PROMPT_VERSION);
    expect(input.promptVersion).toBe('study-extract-v1');
    expect(input.prompt).toContain(SEVEN_CLAUSES);
    expect(input.prompt).toContain(
      'learning | exercise | test | review | teaching',
    );
    expect(input.prompt).toContain('clear | vague');
    expect(input.prompt).toContain('حداکثر 200 نویسه');
    expect(input.prompt).toContain('حداکثر 1000 نویسه');
    expect(input.prompt).toContain('بین 1 تا 600');
    expect(input.prompt).toContain('confidence');
    expect(input.prompt).toContain('uncertainFields');
    expect(input.prompt).toContain('میزان اطمینان استخراج');
    expect(input.prompt).toContain(STUDENT_TEXT);
  });

  it.each([
    { confidence: 0, action: 'ignore' },
    { confidence: 50, action: 'ignore' },
    { confidence: 51, action: 'confirm' },
    { confidence: 80, action: 'confirm' },
    { confidence: 81, action: 'confirm_one_tap' },
    { confidence: 100, action: 'confirm_one_tap' },
  ])(
    'maps confidence $confidence to action $action without saving',
    async ({ confidence, action }) => {
      const raw = `{"lesson":"ریاضی","activity":"learning","minutes":45,"uncertain":${confidence <= 80},"confidence":${confidence},"uncertainFields":["minutes"]}`;
      const { service: aiService, runJob } = makeAi(raw);
      const service = new StudyExtractService(aiService);

      const result = await service.extractPreview(USER_ID, STUDENT_TEXT);

      expect(runJob).toHaveBeenCalledTimes(1);
      if ('notice' in result) {
        throw new Error('unexpected ai_unavailable result');
      }
      expect(result.action).toBe(action);
      if (action === 'ignore') {
        expect(result).toEqual({ preview: null, action: 'ignore' });
      } else {
        expect(result.preview).not.toBeNull();
        expect(result.preview).toMatchObject({
          lesson: 'ریاضی',
          minutes: 45,
          confidence,
        });
        if (action === 'confirm') {
          expect(result).toMatchObject({
            action: 'confirm',
            uncertainFields: ['minutes'],
          });
        } else {
          expect(result).toEqual({
            preview: expect.objectContaining({ confidence }),
            action: 'confirm_one_tap',
          });
          expect('uncertainFields' in result).toBe(false);
        }
      }
    },
  );

  it('persists nothing — the extract service has no database dependency', () => {
    // The class cannot write: its constructor takes only AIService and no
    // executor, so the preview path has no insert to call (spec 3.6:
    // «بدون تأیید چیزی ثبت نمی‌شود»).
    const { service: aiService } = makeAi();
    const service = new StudyExtractService(aiService);
    expect((service as unknown as Record<string, unknown>).db).toBeUndefined();
    expect((StudyExtractService as unknown as { length: number }).length).toBe(
      1,
    );
  });

  it('a model failure becomes the ai_unavailable notice envelope, never a 500', async () => {
    const { service: aiService, runJob } = makeAi(
      new Error('AI request failed: boom'),
    );
    const service = new StudyExtractService(aiService);

    await expect(
      service.extractPreview(USER_ID, STUDENT_TEXT),
    ).resolves.toEqual({ preview: null, notice: 'ai_unavailable' });
    expect(runJob).toHaveBeenCalledTimes(1);
  });
});

describe('buildStudyExtractPrompt — pure contract', () => {
  it('carries the clauses verbatim and forbids invented fields and totals', () => {
    const prompt = buildStudyExtractPrompt({ text: STUDENT_TEXT });

    expect(prompt).toContain(SEVEN_CLAUSES);
    expect(prompt).toContain('هیچ فیلدی غیر از فیلدهای بالا نساز');
    expect(prompt).toContain('مجموع دقیقه‌ها');
    expect(prompt).toContain('"uncertain":false');
    expect(prompt).toContain('"confidence"');
    expect(prompt).toContain('"uncertainFields"');
    expect(prompt).toContain('0 = حدس محض، 100 = کاملاً مطمئن');
    expect(prompt).toContain('متن دانش‌آموز:');
    expect(prompt).toContain(STUDENT_TEXT);
  });
});
