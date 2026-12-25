import { z } from 'zod';

// Pakistani mobile numbers, stored in one canonical form:
// +923XXXXXXXXX (E.164). Users type them every way imaginable —
// 0300-1234567, 0300 1234567, 03001234567, +92 300 1234567,
// 923001234567, 00923001234567, 3001234567, with Urdu or
// Arabic-Indic digits — and all of those must reach the same
// account, so every phone that enters the API goes through
// normalizePkMobile() first. Only mobile numbers (3XX after the
// country code) are accepted: login and signup are verified by SMS.

const URDU_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** Maps Urdu/Persian and Arabic-Indic digits to ASCII 0-9. */
export function toAsciiDigits(value: string): string {
  let out = '';
  for (const ch of value) {
    const u = URDU_DIGITS.indexOf(ch);
    const a = ARABIC_DIGITS.indexOf(ch);
    out += u >= 0 ? String(u) : a >= 0 ? String(a) : ch;
  }
  return out;
}

/** The +923XXXXXXXXX form of a Pakistani mobile number, or null. */
export function normalizePkMobile(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null;
  const ascii = toAsciiDigits(input.normalize('NFKC')).trim();
  // Only digits, spaces and the usual separators may appear: a
  // value with letters in it is not a phone number.
  if (!/^\+?[\d\s\-().]+$/.test(ascii)) return null;
  const digits = ascii.replace(/\D/g, '');
  let national: string | null = null;
  if (/^00923\d{9}$/.test(digits)) national = digits.slice(4);
  else if (/^923\d{9}$/.test(digits)) national = digits.slice(2);
  else if (/^03\d{9}$/.test(digits)) national = digits.slice(1);
  else if (/^3\d{9}$/.test(digits)) national = digits;
  return national ? `+92${national}` : null;
}

/** 0300-1234567: the familiar local way to show a stored number. */
export function formatPkMobileLocal(e164: string): string {
  const m = /^\+92(3\d{2})(\d{7})$/.exec(e164);
  return m ? `0${m[1]}-${m[2]}` : e164;
}

export const PK_MOBILE_MESSAGE =
  'Enter a Pakistani mobile number, e.g. 0300-1234567.';

/** Zod field: accepts any common spelling, outputs +923XXXXXXXXX. */
export const pkMobileSchema = z
  .string()
  .trim()
  .max(32, PK_MOBILE_MESSAGE)
  .transform((value, ctx) => {
    const normalized = normalizePkMobile(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: PK_MOBILE_MESSAGE });
      return z.NEVER;
    }
    return normalized;
  });
