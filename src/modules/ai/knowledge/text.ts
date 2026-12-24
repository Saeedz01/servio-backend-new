// Small text helpers for Urdu, Roman Urdu and English.

const URDU_SCRIPT = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/g;
const URDU_DIGITS = /[۰-۹٠-٩]/g;

// Words that mark a Latin-script sentence as Roman Urdu, not English.
const ROMAN_URDU_MARKERS = new Set([
  'hai', 'hain', 'nahi', 'nai', 'nahin', 'ka', 'ki', 'ke', 'ko', 'mein', 'main', 'mai', 'se', 'aur', 'kar', 'karna',
  'karwana', 'karwani', 'raha', 'rahi', 'rahe', 'chahiye', 'chahye', 'hua', 'gaya', 'gayi', 'ho', 'koi', 'kal', 'aaj',
  'abhi', 'kya', 'kuch', 'bhai', 'ghar', 'theek', 'thik', 'wala', 'bhejein', 'bhejo', 'dein', 'do', 'tak', 'pe', 'par',
]);

export type InputLanguage = 'ur' | 'ro' | 'en';

/** ur = Urdu script, ro = Roman Urdu, en = English. */
export function detectLanguage(text: string): InputLanguage {
  const letters = text.replace(/[\s\d\p{P}\p{S}]/gu, '');
  if (!letters) return 'ro';
  const urdu = (text.match(URDU_SCRIPT) ?? []).length;
  if (urdu / letters.length > 0.3) return 'ur';
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const marked = words.filter((w) => ROMAN_URDU_MARKERS.has(w)).length;
  return marked >= 1 && marked / Math.max(words.length, 1) >= 0.12 ? 'ro' : 'en';
}

export function toLatinDigits(text: string): string {
  return text.replace(URDU_DIGITS, (d) => {
    const persian = '۰۱۲۳۴۵۶۷۸۹'.indexOf(d);
    return String(persian >= 0 ? persian : '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
  });
}

/** Lower case, Latin digits, no punctuation, single spaces. */
export function normalize(text: string): string {
  return toLatinDigits(text)
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[ً-ٰٟ]/g, '') // Urdu diacritics (zer, zabar, …)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trigrams(text: string): Set<string> {
  const grams = new Set<string>();
  for (const word of normalize(text).split(' ')) {
    if (!word) continue;
    const padded = ` ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) grams.add(padded.slice(i, i + 3));
  }
  return grams;
}

/** 0..1, how much two texts share in spelling (tolerant of typos and mis-hearing). */
export function similarity(a: string, b: string): number {
  const ga = trigrams(a);
  const gb = trigrams(b);
  if (!ga.size || !gb.size) return 0;
  let shared = 0;
  for (const g of ga) if (gb.has(g)) shared++;
  return shared / (ga.size + gb.size - shared);
}

/** True when every word of `quote` appears (nearly) in `text`. */
export function quotedFrom(quote: string, text: string): boolean {
  const words = normalize(quote).split(' ').filter(Boolean);
  if (!words.length) return false;
  const have = normalize(text).split(' ');
  return words.every((w) => have.some((h) => h === w || (w.length >= 4 && (h.startsWith(w) || w.startsWith(h)))));
}
