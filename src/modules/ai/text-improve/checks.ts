// What a rewrite must keep: the writer's facts, their language and
// script, and no contact details. A rewrite that breaks any of these
// is thrown away and the person keeps their own words.

const URDU_DIGITS = /[۰-۹٠-٩]/g;

function asciiDigits(text: string): string {
  return text.replace(URDU_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10));
}

/** Every number in the text ("10", "۵"), as plain digits. */
export function numbersIn(text: string): Set<string> {
  return new Set(asciiDigits(text).match(/\d+/g) ?? []);
}

/** Share of letters that are Arabic script (Urdu), 0..1. */
export function urduShare(text: string): number {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (!letters.length) return 0;
  return letters.filter((c) => /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(c)).length / letters.length;
}

export type RewriteProblem = 'empty' | 'too_long' | 'new_number' | 'script_changed' | 'contact';

export function checkRewrite(
  original: string,
  rewrite: string,
  opts: { maxLength: number; hasContact: (text: string) => boolean },
): RewriteProblem | null {
  const out = rewrite.trim();
  if (!out) return 'empty';
  if (out.length > opts.maxLength) return 'too_long';
  const known = numbersIn(original);
  for (const n of numbersIn(out)) if (!known.has(n)) return 'new_number';
  const before = urduShare(original);
  const after = urduShare(out);
  if ((before >= 0.5) !== (after >= 0.5)) return 'script_changed';
  if (opts.hasContact(out)) return 'contact';
  return null;
}
