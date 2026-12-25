import { Injectable, Logger } from '@nestjs/common';

import { studyActivity, studyFeeling } from '../../db/schema/study';
import { AIService } from '../ai/ai.service';
// The seven clauses are a single spec text (9.2, «عینا») — imported from the
// chat module's single source, never reworded or duplicated here.
import { SEVEN_CLAUSES } from '../chat/chat-ai.service';

/** Operation label (spec §12; `study_extract` already exists in the enum). */
export const STUDY_EXTRACT_OPERATION = 'study_extract' as const;
/** Prompt revision tag for the study-extraction prompt. */
export const STUDY_EXTRACT_PROMPT_VERSION = 'study-extract-v1';

/** Confidence validation and tier boundaries (0–100, hardcoded per product). */
export const CONFIDENCE_MIN = 0;
export const CONFIDENCE_MAX = 100;
export const CONFIDENCE_IGNORE_MAX = 50;
export const CONFIDENCE_ONE_TAP_MIN = 81;

/** Entry fields the model may name as uncertain. */
export const STUDY_EXTRACT_UNCERTAIN_FIELDS = [
  'lesson',
  'topic',
  'activity',
  'minutes',
  'exerciseCount',
  'feeling',
  'note',
] as const;

/** Field rules of `CreateStudyEntryDto`, restated for the model (spec 3.6). */
const LESSON_MAX = 200;
const TOPIC_MAX = 200;
const NOTE_MAX = 1000;
const MINUTES_MIN = 1;
const MINUTES_MAX = 600;
const EXERCISES_MIN = 0;
const EXERCISES_MAX = 10000;

/** The one-line preview shown to the student before any confirmation. */
export interface StudyExtractPreview {
  lesson: string;
  topic?: string;
  activity: (typeof studyActivity.enumValues)[number];
  minutes: number;
  exerciseCount?: number;
  feeling?: (typeof studyFeeling.enumValues)[number];
  note?: string;
  /** True when the model is unsure; the UI flags it, nothing is auto-saved. */
  uncertain: boolean;
  /** Model-estimated extraction confidence, integer in [0, 100]. */
  confidence: number;
}

/** Validated model output; uncertainFields is stripped from the public preview. */
export interface ParsedStudyExtract extends StudyExtractPreview {
  uncertainFields?: string[];
}

export type StudyExtractAction = 'ignore' | 'confirm' | 'confirm_one_tap';

/** Tiered chat-envelope: ignore, confirm, one-tap confirm, or unavailable. */
export type StudyExtractResult =
  | { preview: null; action: 'ignore' }
  | {
      preview: StudyExtractPreview;
      action: 'confirm';
      uncertainFields: string[];
    }
  | { preview: StudyExtractPreview; action: 'confirm_one_tap' }
  | { preview: null; notice: 'ai_unavailable' };

function isEnumValue(
  value: unknown,
  values: readonly string[],
): value is string {
  return typeof value === 'string' && values.includes(value);
}

/**
 * Server-side validation of the model's raw completion: every field is held
 * to the exact `CreateStudyEntryDto` rules (lesson non-empty ≤ 200, minutes
 * an integer in [1, 600], activity/feeling within their enums, the optional
 * ints and text lengths in range, `uncertain` a boolean). Unknown extra
 * fields are dropped, never forwarded. Any violation throws so
 * `AIService.runJob` retries once and finally raises `BadRequestException`.
 * Exported so the contract is testable without a model call.
 */
export function parseStudyExtract(raw: string): ParsedStudyExtract {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('study extract output is not valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('study extract output must be a JSON object');
  }
  const o = value as Record<string, unknown>;

  if (typeof o.lesson !== 'string' || o.lesson.trim().length === 0) {
    throw new Error('lesson must be a non-empty string');
  }
  const lesson = o.lesson.trim();
  if (lesson.length > LESSON_MAX) {
    throw new Error(`lesson must be at most ${LESSON_MAX} characters`);
  }

  let topic: string | undefined;
  if (o.topic !== undefined && o.topic !== null) {
    if (typeof o.topic !== 'string') {
      throw new Error('topic must be a string');
    }
    topic = o.topic.trim();
    if (topic.length > TOPIC_MAX) {
      throw new Error(`topic must be at most ${TOPIC_MAX} characters`);
    }
  }

  if (!isEnumValue(o.activity, studyActivity.enumValues)) {
    throw new Error(
      `activity must be one of ${studyActivity.enumValues.join(' | ')}`,
    );
  }
  const activity = o.activity as StudyExtractPreview['activity'];

  if (
    typeof o.minutes !== 'number' ||
    !Number.isInteger(o.minutes) ||
    o.minutes < MINUTES_MIN ||
    o.minutes > MINUTES_MAX
  ) {
    throw new Error(
      `minutes must be an integer in [${MINUTES_MIN}, ${MINUTES_MAX}]`,
    );
  }
  const minutes = o.minutes;

  let exerciseCount: number | undefined;
  if (o.exerciseCount !== undefined && o.exerciseCount !== null) {
    if (
      typeof o.exerciseCount !== 'number' ||
      !Number.isInteger(o.exerciseCount) ||
      o.exerciseCount < EXERCISES_MIN ||
      o.exerciseCount > EXERCISES_MAX
    ) {
      throw new Error(
        `exerciseCount must be an integer in [${EXERCISES_MIN}, ${EXERCISES_MAX}]`,
      );
    }
    exerciseCount = o.exerciseCount;
  }

  let feeling: StudyExtractPreview['feeling'];
  if (o.feeling !== undefined && o.feeling !== null) {
    if (!isEnumValue(o.feeling, studyFeeling.enumValues)) {
      throw new Error(
        `feeling must be one of ${studyFeeling.enumValues.join(' | ')}`,
      );
    }
    feeling = o.feeling as StudyExtractPreview['feeling'];
  }

  let note: string | undefined;
  if (o.note !== undefined && o.note !== null) {
    if (typeof o.note !== 'string') {
      throw new Error('note must be a string');
    }
    note = o.note.trim();
    if (note.length > NOTE_MAX) {
      throw new Error(`note must be at most ${NOTE_MAX} characters`);
    }
  }

  if (typeof o.uncertain !== 'boolean') {
    throw new Error('uncertain must be a boolean');
  }
  const uncertain = o.uncertain;

  if (
    typeof o.confidence !== 'number' ||
    !Number.isInteger(o.confidence) ||
    o.confidence < CONFIDENCE_MIN ||
    o.confidence > CONFIDENCE_MAX
  ) {
    throw new Error(
      `confidence must be an integer in [${CONFIDENCE_MIN}, ${CONFIDENCE_MAX}]`,
    );
  }
  const confidence = o.confidence;

  let uncertainFields: string[] | undefined;
  if (o.uncertainFields !== undefined) {
    if (!Array.isArray(o.uncertainFields)) {
      throw new Error('uncertainFields must be an array');
    }
    const allowed = new Set<string>(STUDY_EXTRACT_UNCERTAIN_FIELDS);
    const seen = new Set<string>();
    for (const field of o.uncertainFields) {
      if (typeof field !== 'string' || !allowed.has(field)) {
        throw new Error(
          `uncertainFields entries must be one of ${STUDY_EXTRACT_UNCERTAIN_FIELDS.join(' | ')}`,
        );
      }
      seen.add(field);
    }
    uncertainFields = [...seen];
  }

  const preview: ParsedStudyExtract = {
    lesson,
    activity,
    minutes,
    uncertain,
    confidence,
  };
  if (topic) preview.topic = topic;
  if (exerciseCount !== undefined) preview.exerciseCount = exerciseCount;
  if (feeling !== undefined) preview.feeling = feeling;
  if (note) preview.note = note;
  if (uncertainFields !== undefined) preview.uncertainFields = uncertainFields;
  return preview;
}

/**
 * Build the study-extraction prompt (spec 3.6 path 1): the seven clauses
 * verbatim, the valid enum values, the exact field rules, and the student's
 * free text. The model outputs STRICT JSON only — never a total, never
 * invented fields. Pure and exported so the assembled prompt is testable
 * without a model call.
 */
export function buildStudyExtractPrompt(input: { text: string }): string {
  return [
    'تو دستیار ثبت مطالعه هستی؛ متن آزاد دانش‌آموز را به یک رکورد ثبت مطالعه تبدیل کن.',
    '',
    'قواعد زیر را عینا در همه پاسخ‌ها رعایت کن:',
    SEVEN_CLAUSES,
    '',
    'فقط و فقط یک JSON معتبر برگردان، بدون هیچ متن اضافه:',
    '{"lesson":"<نام درس/موضوع>","topic":"<اختیاری>","activity":"<یکی از مقادیر زیر>","minutes":<عدد صحیح>,"exerciseCount":<اختیاری؛ عدد صحیح>,"feeling":"<اختیاری؛ یکی از مقادیر زیر>","note":"<اختیاری>","uncertain":false,"confidence":<عدد صحیح 0 تا 100>,"uncertainFields":[]}',
    '',
    'قواعد فیلدها:',
    `- lesson: غیرخالی، حداکثر ${LESSON_MAX} نویسه.`,
    `- topic: اختیاری، حداکثر ${TOPIC_MAX} نویسه.`,
    `- activity: فقط یکی از ${studyActivity.enumValues.join(' | ')}.`,
    `- minutes: عدد صحیح بین ${MINUTES_MIN} تا ${MINUTES_MAX}.`,
    `- exerciseCount: اختیاری، عدد صحیح بین ${EXERCISES_MIN} تا ${EXERCISES_MAX}.`,
    `- feeling: اختیاری، فقط یکی از ${studyFeeling.enumValues.join(' | ')}.`,
    `- note: اختیاری، حداکثر ${NOTE_MAX} نویسه.`,
    '- uncertain: اگر در استخراج مطمئن نیستی true بگذار.',
    `- confidence: عدد صحیح بین ${CONFIDENCE_MIN} تا ${CONFIDENCE_MAX}؛ میزان اطمینان استخراج (0 = حدس محض، 100 = کاملاً مطمئن).`,
    `- uncertainFields: آرایه‌ای از نام فیلدهایی که در استخراجشان مطمئن نیستی؛ فقط از میان ${STUDY_EXTRACT_UNCERTAIN_FIELDS.join(' | ')}.`,
    '- هیچ فیلدی غیر از فیلدهای بالا نساز و هیچ جمع یا عدد دیگری (مثل مجموع دقیقه‌ها) برنگردان.',
    '',
    'متن دانش‌آموز:',
    input.text,
  ].join('\n');
}

/**
 * AI study-entry extraction (spec 3.6 path 1, step 1): «کاربر می‌نویسد، AI
 * استخراج می‌کند، پیش‌نمایش یک‌خطی نشان داده می‌شود». This service is PURE —
 * it never touches the database; nothing is persisted until the student
 * confirms via POST /study/entries/from-chat («بدون تأیید چیزی ثبت
 * نمی‌شود»). No user-facing quota (§10 names only coach + floating chat).
 */
@Injectable()
export class StudyExtractService {
  private readonly logger = new Logger(StudyExtractService.name);

  constructor(private readonly aiService: AIService) {}

  /**
   * Extract the preview from the student's free text. On any model failure
   * the envelope returns `{ preview: null, notice: 'ai_unavailable' }` with
   * HTTP 200 — the chat pattern; extraction never becomes a 500.
   */
  async extractPreview(
    userId: string,
    text: string,
  ): Promise<StudyExtractResult> {
    try {
      const parsed = await this.aiService.runJob<ParsedStudyExtract>({
        operation: STUDY_EXTRACT_OPERATION,
        promptVersion: STUDY_EXTRACT_PROMPT_VERSION,
        prompt: buildStudyExtractPrompt({ text }),
        parse: parseStudyExtract,
      });
      const { uncertainFields = [], ...preview } = parsed;

      if (preview.confidence <= CONFIDENCE_IGNORE_MAX) {
        return { preview: null, action: 'ignore' };
      }
      if (preview.confidence < CONFIDENCE_ONE_TAP_MIN) {
        return { preview, action: 'confirm', uncertainFields };
      }
      return { preview, action: 'confirm_one_tap' };
    } catch (err: unknown) {
      this.logger.warn(
        `[${userId}] study extract failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { preview: null, notice: 'ai_unavailable' };
    }
  }
}
