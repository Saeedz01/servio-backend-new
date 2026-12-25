import {
  DIGIT_WORDS,
  MULTIPLIER_WORDS,
  SCALE_WORDS,
  TENS_WORDS,
  normaliseForScreening,
} from './contact-screening-words.js';

// Contact-detail screening for free text.
//
// Business rule: seekers and providers may only exchange contact details
// after the provider pays coins, so any phone number, email, link or
// social handle typed into free text (job descriptions, bid notes,
// booking notes, profile "about", names, pre-unlock chat) is masked here,
// server-side, before it is stored or shown.
//
// Pipeline:
//  1. Normalise (NFKC, lower-case, Urdu/Arabic-Indic digits -> ASCII,
//     zero-width chars dropped) while keeping a map back to the original.
//  2. Number runs: digit groups and spoken digits ("zero", "sifar", "تین",
//     "double five", "teen sau") joined only by short runs of [space . - /
//     ( ) _ + * ~]. A comma, colon, newline or ordinary word ends a run, so
//     "House 12, Street 5" never merges. Dates (24/12/2026) are fenced off.
//  3. Inside each run, find Pakistani mobile/landline shapes; anything left
//     over is masked only if it is long (>= 7 digits in one group, or >= 10
//     in total and not a "15000-25000" style range) and not next to a
//     currency word.
//  4. Emails (plain and "name at gmail dot com"), URLs, bare domains with a
//     known TLD, wa.me / t.me, and @handles.
//
// Trade-offs (deliberate):
//  - CNIC-like 13-digit numbers ARE masked (kind 'phone'): an ID number in
//    free text is never needed before unlock and is contact-ish anyway.
//  - Any stand-alone group of 7+ digits is masked (old 7-digit landlines,
//    foreign numbers), except next to Rs/PKR/rupay/lakh. A bare "2500000"
//    price without a currency word is masked.
//  - Spoken numbers need >= 10 digits, or >= 7 with an 03 / 92 start, so
//    "do din", "char ghantay", "no problem" are left alone.
//  - Tens words are read ("pachas" 50, "fifty five" 55); Urdu's own
//    words for 21-99 ("pachpan") are not.
//  - Not handled: letter-for-digit swaps
//    other than O-for-0 next to digits, digits split by commas, numbers
//    spread across several messages, handles without "@" ("insta: ali_k").

export type ContactKind = 'phone' | 'email' | 'handle' | 'link';

export interface ScreenResult {
  /** Text with every detected contact replaced by MASK. Unchanged if nothing found. */
  clean: string;
  /** True when at least one contact was found. */
  flagged: boolean;
  /** What was found, in order of appearance (original substrings). */
  found: { kind: ContactKind; value: string }[];
}

export const CONTACT_MASK = '[contact hidden]';

interface Span {
  start: number;
  end: number;
  kind: ContactKind;
}

interface Unit {
  start: number;
  end: number;
  digits: string;
  word: boolean;
  mult?: number;
  scale?: string;
  tens?: boolean;
}

const MAX_GAP = 3; // separator chars allowed between two parts of a number
const MAX_WINDOW_DIGITS = 16;

const MOBILE = /^(?:(?:0092|92)0?|0)3\d{9}$/;
const BARE_MOBILE = /^3[0-6]\d{8}$/;
const LANDLINE = /^(?:(?:0092|92)0?|0)[1-9]\d{7,10}$/;
const PREFIXED = /^(?:03\d{5,}|(?:0092|92)0?3\d{4,})$/;
const PHONE_START = /^(?:0|3|92)/;

const DATE_RE =
  /(?<!\d)(?:(\d{1,2})[/.-](\d{1,2})[/.-](?:\d{4}|\d{2})|\d{4}[/.-](\d{1,2})[/.-](\d{1,2}))(?!\d)/g;
const CURRENCY_BEFORE = /(?:rs|pkr|rupees?|rupay|rupaye|price|budget)\.?\s*[:=]?\s*$/;
const CURRENCY_AFTER = /^\s*(?:rs\b|pkr|rupees?|rupay|rupaye|lakh|lac|\/-)/;

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isLetter = (c: string): boolean => /[\p{L}\p{M}]/u.test(c);
const isSep = (c: string): boolean =>
  c !== '\n' && c !== '\r' && (/\s/.test(c) || '.-/()_+*~'.includes(c));

function dateMask(norm: string): Uint8Array {
  const blocked = new Uint8Array(norm.length);
  for (const m of norm.matchAll(DATE_RE)) {
    const a = Number(m[1] ?? m[3]);
    const b = Number(m[2] ?? m[4]);
    const plausible = m[1] !== undefined ? (a <= 31 && b <= 12) || (a <= 12 && b <= 31) : a <= 12 && b <= 31;
    if (plausible) blocked.fill(1, m.index, m.index + m[0].length);
  }
  return blocked;
}

function classifyWord(norm: string, start: number, end: number): Unit | null {
  const w = norm.slice(start, end);
  const digit = DIGIT_WORDS.get(w);
  if (digit !== undefined) return { start, end, digits: digit, word: true };
  const tens = TENS_WORDS.get(w);
  if (tens !== undefined) return { start, end, digits: tens, word: true, tens: true };
  const mult = MULTIPLIER_WORDS.get(w);
  if (mult !== undefined) return { start, end, digits: '', word: true, mult };
  const scale = SCALE_WORDS.get(w);
  if (scale !== undefined) return { start, end, digits: '', word: true, scale };
  // "03OO1234567": letter O standing in for zero, glued to real digits.
  if (/^o+$/.test(w) && (isDigit(norm[start - 1] ?? '') || isDigit(norm[end] ?? ''))) {
    return { start, end, digits: '0'.repeat(w.length), word: false };
  }
  return null;
}

/** Folds "double"/"triple" and "sau"/"hundred" into the neighbouring digits. */
function compact(run: Unit[]): Unit[] {
  const out: Unit[] = [];
  let pending: Unit | null = null;
  for (const u of run) {
    if (u.mult) {
      pending = u;
    } else if (u.scale) {
      const prev = out[out.length - 1];
      if (prev && prev.digits.length === 1 && !pending) {
        out[out.length - 1] = { ...prev, digits: prev.digits + u.scale, end: u.end, word: true };
      } else {
        out.push({ start: u.start, end: u.end, digits: '1' + u.scale, word: true });
      }
      pending = null;
    } else if (out[out.length - 1]?.tens && u.word && u.digits.length === 1 && u.digits !== '0' && !pending) {
      // "fifty five" -> 55
      const prev = out[out.length - 1];
      out[out.length - 1] = { start: prev.start, end: u.end, digits: prev.digits[0] + u.digits, word: true };
    } else if (pending) {
      const repeated = u.digits[0].repeat(pending.mult! - 1);
      out.push({ start: pending.start, end: u.end, digits: repeated + u.digits, word: true });
      pending = null;
    } else {
      out.push(u);
    }
  }
  return out;
}

function findRuns(norm: string): Unit[][] {
  const blocked = dateMask(norm);
  const runs: Unit[][] = [];
  let run: Unit[] = [];
  let gap = 0;
  const flush = (): void => {
    if (run.length) runs.push(compact(run));
    run = [];
    gap = 0;
  };
  const push = (u: Unit): void => {
    run.push(u);
    gap = 0;
  };
  let i = 0;
  while (i < norm.length) {
    const c = norm[i];
    let j = i + 1;
    if (blocked[i]) {
      flush();
    } else if (isDigit(c)) {
      while (j < norm.length && isDigit(norm[j]) && !blocked[j]) j++;
      push({ start: i, end: j, digits: norm.slice(i, j), word: false });
    } else if (isLetter(c)) {
      while (j < norm.length && isLetter(norm[j])) j++;
      const unit = classifyWord(norm, i, j);
      if (unit) push(unit);
      else flush();
    } else if (isSep(c)) {
      if (++gap > MAX_GAP) flush();
    } else {
      flush();
    }
    i = j;
  }
  flush();
  return runs;
}

function isRange(units: Unit[]): boolean {
  return units.length === 2 && units.every((u) => u.digits.length <= 6);
}

function strongMatch(units: Unit[], digits: string, word: boolean): boolean {
  if (MOBILE.test(digits)) return true;
  if (BARE_MOBILE.test(digits)) return !isRange(units);
  return !word && LANDLINE.test(digits);
}

function weakMatch(digits: string, word: boolean): boolean {
  return PREFIXED.test(digits) || (word && digits.length >= 10 && PHONE_START.test(digits));
}

/** Largest window starting at `i` that looks like a phone number, or -1. */
function bestWindow(units: Unit[], i: number): number {
  let digits = '';
  let word = false;
  let strong = -1;
  let weak = -1;
  for (let j = i; j < units.length; j++) {
    digits += units[j].digits;
    word ||= units[j].word;
    if (digits.length > MAX_WINDOW_DIGITS) break;
    const window = units.slice(i, j + 1);
    if (strongMatch(window, digits, word)) strong = j;
    else if (weakMatch(digits, word)) weak = j;
  }
  return strong >= 0 ? strong : weak;
}

function nearCurrency(norm: string, start: number, end: number): boolean {
  return (
    CURRENCY_BEFORE.test(norm.slice(Math.max(0, start - 12), start)) ||
    CURRENCY_AFTER.test(norm.slice(end, end + 10))
  );
}

function genericLong(norm: string, units: Unit[]): boolean {
  if (!units.length) return false;
  const total = units.reduce((n, u) => n + u.digits.length, 0);
  const word = units.some((u) => u.word);
  const long = word
    ? total >= 10
    : units.some((u) => u.digits.length >= 7) || (total >= 10 && !isRange(units));
  return long && !nearCurrency(norm, units[0].start, units[units.length - 1].end);
}

function phoneSpan(norm: string, first: Unit, last: Unit): Span {
  let start = first.start;
  let end = last.end;
  while (start > 0 && '+('.includes(norm[start - 1]) && first.start - start < 2) start--;
  const body = norm.slice(start, end);
  if (norm[end] === ')' && body.split('(').length > body.split(')').length) end++;
  return { start, end, kind: 'phone' };
}

function findPhones(norm: string): Span[] {
  const spans: Span[] = [];
  for (const units of findRuns(norm)) {
    let leftover = 0;
    const flushLeftover = (upTo: number): void => {
      const rest = units.slice(leftover, upTo);
      if (genericLong(norm, rest)) spans.push(phoneSpan(norm, rest[0], rest[rest.length - 1]));
    };
    for (let i = 0; i < units.length; ) {
      const j = bestWindow(units, i);
      if (j < 0) {
        i++;
        continue;
      }
      flushLeftover(i);
      spans.push(phoneSpan(norm, units[i], units[j]));
      i = j + 1;
      leftover = i;
    }
    flushLeftover(units.length);
  }
  return spans;
}

const LOCAL = '[a-z0-9._%+\\-]+';
const AT = '(?:\\s*@\\s*|\\s*[\\[({<]\\s*at\\s*[\\])}>]\\s*|\\s+at\\s+)';
const DOT = '(?:\\.|\\s*[\\[({<]\\s*dot\\s*[\\])}>]\\s*|\\s+dot\\s+)';
const TLD = '(?:com|net|org|pk|co|io|me|info|edu|gov)';
const MAILBOX = '(?:gmail|yahoo|hotmail|outlook|icloud|live|proton(?:mail)?)';
const BARE_TLD = '(?:com|net|org|pk|io|info|biz|xyz|app|ly|gl|online|site|store|shop)';

const NOT_A_MAILBOX_OWNER = new RegExp(
  `^(?:i|we|me|us|am|is|are|was|were|work|works|worked|working|job|jobs|kaam)\\s+at\\s+${MAILBOX}$`,
);

const REGEX_DETECTORS: { kind: ContactKind; re: RegExp }[] = [
  {
    kind: 'email',
    re: new RegExp(
      `${LOCAL}${AT}[a-z0-9\\-]+(?:${DOT}[a-z0-9\\-]+)*?${DOT}${TLD}\\b|${LOCAL}${AT}${MAILBOX}\\b`,
      'g',
    ),
  },
  { kind: 'link', re: /\b(?:https?:\/\/|www\.)[^\s<>"'،]+/g },
  {
    kind: 'link',
    re: new RegExp(
      `(?<![a-z0-9@.\\-])(?:(?:wa|t|fb|m)\\.me|[a-z0-9](?:[a-z0-9\\-]*[a-z0-9])?(?:\\.[a-z0-9\\-]+)*\\.${BARE_TLD})\\b(?:\\/[^\\s<>"'،]*)?`,
      'g',
    ),
  },
  { kind: 'handle', re: /(?<![\p{L}\p{N}._%+\-@])@[a-z0-9_](?:[a-z0-9_.]*[a-z0-9_])?/gu },
];

function findRegexContacts(norm: string): Span[] {
  const spans: Span[] = [];
  for (const { kind, re } of REGEX_DETECTORS) {
    for (const m of norm.matchAll(re)) {
      let value = m[0];
      if (kind === 'link') value = value.replace(/[.,!?)\]]+$/, '');
      // "ali at gmail" (no TLD) is masked, "I work at yahoo" is not.
      if (kind === 'email' && NOT_A_MAILBOX_OWNER.test(value)) continue;
      if (kind === 'handle') {
        const name = value.slice(1);
        if (name.length < 3 || !/[a-z]/.test(name) || /^\d{1,2}(?:am|pm)$/.test(name)) continue;
      }
      spans.push({ start: m.index, end: m.index + value.length, kind });
    }
  }
  return spans;
}

/** Sorts spans and unions overlapping ones (the earliest span's kind wins). */
function mergeSpans(spans: Span[]): Span[] {
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Span[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start < last.end) last.end = Math.max(last.end, s.end);
    else merged.push({ ...s });
  }
  return merged;
}

export function screenContacts(text: string): ScreenResult {
  const { norm, starts, ends } = normaliseForScreening(text);
  const spans = mergeSpans([...findPhones(norm), ...findRegexContacts(norm)]);
  if (!spans.length) return { clean: text, flagged: false, found: [] };

  const found: ScreenResult['found'] = [];
  let clean = '';
  let cursor = 0;
  for (const span of spans) {
    const start = starts[span.start];
    const end = ends[span.end - 1];
    if (start < cursor) continue; // two norm spans from one original cluster
    found.push({ kind: span.kind, value: text.slice(start, end) });
    clean += text.slice(cursor, start) + CONTACT_MASK;
    cursor = end;
  }
  clean += text.slice(cursor);
  return { clean, flagged: true, found };
}

/** Convenience: screenContacts(text).clean, and '' for null/undefined. */
export function maskContacts(text: string | null | undefined): string {
  if (text === null || text === undefined) return '';
  return screenContacts(text).clean;
}
