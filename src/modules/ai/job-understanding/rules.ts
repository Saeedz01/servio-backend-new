// Checks the model's answer against the person's own words and turns
// it into the fields the app pre-fills. Pure functions: no I/O.
//
// The model is never trusted blindly: a budget, day or time is kept
// only when the person's words support it (the model must quote
// them), the category must be one of ours, and every text shown to
// people is screened for contact details.

import { screenContacts } from '../../../common/contact-screening.js';
import type { CatalogCategory } from '../knowledge/knowledge.service.js';
import { detectLanguage, normalize, quotedFrom, toLatinDigits, type InputLanguage } from '../knowledge/text.js';
import type { CalendarDay } from './prompt.js';
import { NO_CATEGORY, type ModelAnswer } from './schema.js';

export type Urgency = 'NOW' | 'TODAY' | 'THIS_WEEK' | 'FLEXIBLE';
export type TimeSlot = 'MORNING' | 'AFTERNOON' | 'EVENING';
export type DetectedField = 'category' | 'title' | 'when' | 'time' | 'budget' | 'place';

export interface JobUnderstanding {
  language: InputLanguage;
  isServiceRequest: boolean;
  categoryId: string | null;
  categorySlug: string | null;
  categoryConfidence: number;
  subcategory: string | null;
  title: string;
  summaryEn: string;
  urgency: Urgency | null;
  /** yyyy-mm-dd (Pakistan time) or null. */
  preferredDate: string | null;
  timeSlot: TimeSlot | null;
  budgetMin: number | null;
  budgetMax: number | null;
  /** A place the person named (town, village, area), in their words; the app finds it on the map. */
  place: string | null;
  /** Fields worth marking as "understood from your words". */
  detected: DetectedField[];
  /** One follow-up question, when the service is not clear yet. */
  question: string | null;
  /** Values the model gave that the rules removed (for logs and evals). */
  dropped: string[];
}

/** Category is pre-filled from here, and marked "understood" from SURE. */
const PREFILL_CONFIDENCE = 0.4;
const SURE_CONFIDENCE = 0.6;
const MAX_DAY_OFFSET = 60;
const MIN_BUDGET = 100;
const MAX_BUDGET = 10_000_000;

const URGENT_WORDS = /\b(abhi|abi|foran|fauran|furan|jaldi|jaldee|emergency|urgent|urgently|asap|right now|immediately)\b|ابھی|فوراً|فورا|فورن|جلدی|ایمرجنسی/i;
const SLOT_WORDS: Record<TimeSlot, RegExp> = {
  MORNING: /\b(subah|subha|sobah|morning|savere|sawere)\b|صبح|سبہ|سویرے/i,
  AFTERNOON: /\b(dopahar|dopehar|dupehar|dophar|afternoon|noon|zohar|zuhr)\b|دوپہر|ظہر/i,
  EVENING: /\b(shaam|sham|evening|raat|rat|night|maghrib|asar|asr)\b|شام|رات|مغرب|عصر/i,
};
const NUMBER_WORDS =
  /\b(sau|so|hazar|hazaar|hzar|hajar|lakh|lac|thousand|hundred|k|ek|do|teen|char|chaar|paanch|panch|chay|chhe|saat|aath|nau|das|bees|pachas|dedh|derh|dhai|dhaai|sadhe|saadhe|sawa)\b|سو|ہزار|لاکھ|ڈیڑھ|ڈھائی|ساڑھے|سوا|ایک|دو|تین|چار|پانچ/i;
// An amount is money only next to a money word: "number 42" or "4 camere" is not.
const MONEY_WORDS =
  /\b(rs|rs\.|rupay|rupaye|rupees?|rupay|pkr|budget|hazar|hazaar|hzar|hajar|thousand|sau|hundred|lakh|lac|tak|se|mein|main|up to|upto|around|about|max|maximum|pay|price|cost|charges?|k)\b|\d\s*k\b|روپے|روپیہ|رپیے|رپئے|بجٹ|ہزار|سو|لاکھ|تک|سے|میں/i;
const UNIT_WORDS: { unit: number; word: RegExp }[] = [
  { unit: 100, word: /\b(sau|so|hundred)\b|سو/i },
  { unit: 1000, word: /\b(hazar|hazaar|hzar|hajar|thousand|k)\b|\d\s*k\b|ہزار/i },
  { unit: 100_000, word: /\b(lakh|lac)\b|لاکھ/i },
];

// A day name alone ("itwar ko") means the coming one, never the one a
// week later; "agle" / "next" can mean either, so it is left alone.
const WEEKDAY_WORDS =
  /\b(itwar|itwaar|sunday|peer|pir|somwar|monday|mangal|tuesday|budh|wednesday|jumerat|jumeraat|thursday|jumma|jumme|juma|jummay|friday|hafta|haftay|hafte|saturday)\b|اتوار|پیر|منگل|بدھ|جمعرات|جمعہ|جمعے|ہفتہ|ہفتے/i;
const NEXT_WORDS = /\b(agle|aglay|agla|agli|next|coming)\b|اگلے|اگلا|اگلی|آنے والے/i;

const FALLBACK_QUESTION: Record<InputLanguage, string> = {
  ro: 'Kya theek karwana hai? Jaise nalka, bijli, AC ya kuch aur.',
  ur: 'کیا ٹھیک کروانا ہے؟ جیسے نلکا، بجلی، اے سی یا کچھ اور۔',
  en: 'What needs fixing? For example a tap, wiring, an AC, or something else.',
};

export interface RuleContext {
  text: string;
  catalog: readonly CatalogCategory[];
  calendar: readonly CalendarDay[];
}

export function applyRules(answer: ModelAnswer, { text, catalog, calendar }: RuleContext): JobUnderstanding {
  const dropped: string[] = [];
  const language = detectLanguage(text);

  // Category: one of ours, or nothing.
  const category = answer.category === NO_CATEGORY ? null : (catalog.find((c) => c.slug === answer.category) ?? null);
  const confidence = clamp01(answer.categoryConfidence);
  const usable = category && confidence >= PREFILL_CONFIDENCE ? category : null;
  if (category && !usable) dropped.push('category');
  const subcategory =
    usable && answer.subcategory && usable.subcategories.includes(answer.subcategory) ? answer.subcategory : null;

  // When: a day only with the person's words for it.
  const whenQuoted = !!answer.whenEvidence && quotedFrom(answer.whenEvidence, text);
  let dayOffset = answer.dayOffset;
  if (dayOffset !== null && (!whenQuoted || dayOffset < 0 || dayOffset > MAX_DAY_OFFSET)) {
    dropped.push('day');
    dayOffset = null;
  }
  const evidence = answer.whenEvidence ?? '';
  if (dayOffset !== null && dayOffset > 7 && WEEKDAY_WORDS.test(evidence) && !NEXT_WORDS.test(evidence)) {
    dayOffset -= 7 * Math.floor((dayOffset - 1) / 7);
  }
  const urgent = answer.urgent && URGENT_WORDS.test(text);
  if (answer.urgent && !urgent) dropped.push('urgent');
  if (urgent && dayOffset === null) dayOffset = 0;

  let timeSlot: TimeSlot | null = answer.timeSlot;
  if (timeSlot && !SLOT_WORDS[timeSlot].test(text)) {
    dropped.push('time');
    timeSlot = null;
  }

  const urgency: Urgency | null = urgent
    ? 'NOW'
    : dayOffset === null
      ? null
      : dayOffset === 0
        ? 'TODAY'
        : dayOffset <= 6
          ? 'THIS_WEEK'
          : 'FLEXIBLE';
  const preferredDate =
    dayOffset === null || urgent ? null : (calendar.find((c) => c.offset === dayOffset)?.date ?? offsetDate(calendar, dayOffset));

  // Budget: an amount the person said, in a sane range.
  const budget = checkBudget(answer, text);
  if (budget.dropped) dropped.push('budget');

  // Place: only a name the person wrote, with no house number or contact in it.
  const place = checkPlace(answer.placeText, text);
  if (answer.placeText && !place) dropped.push('place');

  // Title: short, screened, never empty.
  const title = cleanTitle(answer.title) || firstSentence(text);

  const isServiceRequest = answer.isServiceRequest && !!usable;
  const needsQuestion = !answer.isServiceRequest || !usable || confidence < SURE_CONFIDENCE;
  const question = needsQuestion ? cleanQuestion(answer.question) || FALLBACK_QUESTION[language] : null;

  const detected: DetectedField[] = ['title'];
  if (usable && confidence >= SURE_CONFIDENCE) detected.push('category');
  if (urgency) detected.push('when');
  if (timeSlot) detected.push('time');
  if (budget.min !== null || budget.max !== null) detected.push('budget');
  if (place) detected.push('place');

  return {
    language,
    isServiceRequest,
    categoryId: usable?.id ?? null,
    categorySlug: usable?.slug ?? null,
    categoryConfidence: usable ? confidence : 0,
    subcategory,
    title,
    summaryEn: answer.summaryEn.trim().slice(0, 300),
    urgency,
    preferredDate,
    timeSlot,
    budgetMin: budget.min,
    budgetMax: budget.max,
    place,
    detected,
    question,
    dropped,
  };
}

function checkBudget(answer: ModelAnswer, text: string): { min: number | null; max: number | null; dropped: boolean } {
  let min = validAmount(answer.budgetMin);
  let max = validAmount(answer.budgetMax);
  const said = answer.budgetMin !== null || answer.budgetMax !== null;
  if (!said) return { min: null, max: null, dropped: false };
  const evidence = answer.budgetEvidence ?? '';
  const supported =
    !!evidence &&
    quotedFrom(evidence, text) &&
    (/\d/.test(toLatinDigits(evidence)) || NUMBER_WORDS.test(evidence)) &&
    MONEY_WORDS.test(evidence) &&
    [min, max].every((v) => v === null || amountMatchesDigits(v, evidence));
  if (!supported) return { min: null, max: null, dropped: true };
  if (min !== null && max !== null && min > max) [min, max] = [max, min];
  if (min !== null && min === max) min = null;
  if (min !== null && max === null) [min, max] = [null, min];
  return { min, max, dropped: min === null && max === null };
}

// "gali 4", "house 12", "makan no 7": too exact before hire, and never a place to search.
const HOUSE_WORDS = /\b(house|h\.?\s?no|makan|ghar|gali|street|st|plot|flat|kothi|lane)\b\s*(no\.?|number|#)?\s*\d|گلی|مکان|پلاٹ|فلیٹ/i;

function checkPlace(placeText: string | null, text: string): string | null {
  const place = (placeText ?? '').replace(/\s+/g, ' ').trim();
  if (place.length < 2 || place.length > 60 || !quotedFrom(place, text)) return null;
  if (HOUSE_WORDS.test(place) || screenContacts(place).clean !== place) return null;
  // A place is a name, not a number.
  if (!/\p{L}{2}/u.test(place)) return null;
  return place;
}

/** An amount must come from a number the person said, with a unit only when its word was said:
 *  1500 → 1,500; "3 hazar" / "3k" → 3,000; "5 sau" → 500; "2.5 lakh" → 250,000. */
function amountMatchesDigits(value: number, evidence: string): boolean {
  const numbers = (toLatinDigits(evidence).replace(/,(?=\d{3})/g, '').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (!numbers.length) return true; // said in words ("do hazar"): the model converts those
  const units = [1, ...UNIT_WORDS.filter((u) => u.word.test(evidence)).map((u) => u.unit)];
  return numbers.some((n) => units.some((unit) => Math.round(n * unit) === value));
}

function validAmount(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const v = Math.round(value);
  return v >= MIN_BUDGET && v <= MAX_BUDGET ? v : null;
}

function cleanTitle(title: string): string {
  const clean = screenContacts(title.replace(/\s+/g, ' ').trim()).clean;
  if (clean.length <= 80) return clean;
  return clean.slice(0, 80).replace(/\s+\S*$/, '').trim();
}

function cleanQuestion(question: string | null): string {
  if (!question) return '';
  const clean = screenContacts(question.replace(/\s+/g, ' ').trim()).clean;
  return clean.length > 200 ? '' : clean;
}

function firstSentence(text: string): string {
  const first = text.replace(/\s+/g, ' ').trim().split(/[.!?۔\n]/)[0]?.trim() ?? '';
  return cleanTitle(first) || normalize(text).slice(0, 60);
}

function offsetDate(calendar: readonly CalendarDay[], offset: number): string {
  const [y, m, d] = calendar[0].date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
