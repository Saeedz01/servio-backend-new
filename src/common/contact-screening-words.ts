// Vocabulary and text normalisation for contact-screening.ts.
//
// Kept separate so the detector stays readable. Everything here is
// pure data or pure functions: no Nest imports, no I/O.

/** Spoken digits in English, Roman Urdu and Urdu script -> one ASCII digit. */
export const DIGIT_WORDS: ReadonlyMap<string, string> = new Map(
  (
    [
      ['0', 'zero sifar sifr صفر'],
      ['1', 'one ek aik ایک'],
      ['2', 'two do دو'],
      ['3', 'three teen tin تین'],
      ['4', 'four char chaar چار'],
      ['5', 'five panch paanch panj پانچ'],
      ['6', 'six che chay chhe cheh chhay chah چھ چھے چھہ'],
      ['7', 'seven saat sat سات'],
      ['8', 'eight aath ath aat آٹھ'],
      ['9', 'nine nau no نو'],
    ] as const
  ).flatMap(([digit, words]) => words.split(' ').map((w) => [w, digit] as const)),
);

/**
 * Tens, spoken: "pachas" -> 50, "fifty" -> 50. "fifty five" folds to 55
 * (contact-screening.ts); Urdu's own words for 21-99 are not listed.
 */
export const TENS_WORDS: ReadonlyMap<string, string> = new Map(
  (
    [
      ['10', 'ten das دس'],
      ['20', 'twenty bees bis بیس'],
      ['30', 'thirty tees tis تیس'],
      ['40', 'forty fourty chalees chalis چالیس'],
      ['50', 'fifty pachas pachaas پچاس'],
      ['60', 'sixty saath sath ساٹھ'],
      ['70', 'seventy sattar ستر'],
      ['80', 'eighty assi assee اسی'],
      ['90', 'ninety nabbe nabbay nawway نوے'],
    ] as const
  ).flatMap(([digits, words]) => words.split(' ').map((w) => [w, digits] as const)),
);

/** "double five" -> 55, "triple seven" -> 777. */
export const MULTIPLIER_WORDS: ReadonlyMap<string, number> = new Map([
  ['double', 2],
  ['dabal', 2],
  ['dubble', 2],
  ['ڈبل', 2],
  ['triple', 3],
  ['tripple', 3],
  ['trible', 3],
  ['ٹرپل', 3],
]);

/** "teen sau" -> 300, "three hundred" -> 300: zeros appended to a single digit. */
export const SCALE_WORDS: ReadonlyMap<string, string> = new Map([
  ['hundred', '00'],
  ['sau', '00'],
  ['سو', '00'],
  ['thousand', '000'],
  ['hazar', '000'],
  ['hazaar', '000'],
  ['ہزار', '000'],
]);

// Arabic-script look-alikes folded to the Urdu letters used above,
// plus Urdu (Extended Arabic-Indic) and Arabic-Indic digits to ASCII.
const CHAR_FOLD: Record<string, string> = {
  'ي': 'ی', // Arabic yeh -> Farsi/Urdu yeh
  'ى': 'ی', // alef maksura -> Urdu yeh
  'ك': 'ک', // Arabic kaf -> keheh
  'ه': 'ہ', // heh -> heh goal
};
for (let d = 0; d < 10; d++) {
  CHAR_FOLD[String.fromCharCode(0x0660 + d)] = String(d);
  CHAR_FOLD[String.fromCharCode(0x06f0 + d)] = String(d);
}
const FOLD_RE = /[٠-٩۰-۹يىكه]/g;

// One base code point plus the combining marks that follow it, so NFKC
// can compose them (e.g. alef + madda -> آ) before the marks are dropped.
const CLUSTER_RE = /[\s\S]\p{M}*/gu;

export interface NormalisedText {
  /** Lower-cased, NFKC, digits folded to ASCII, marks/format chars removed. */
  norm: string;
  /** For each code unit of `norm`: start offset of its source in the original text. */
  starts: number[];
  /** For each code unit of `norm`: end offset (exclusive) of its source. */
  ends: number[];
}

/**
 * Normalises `text` for matching while remembering, for every output code
 * unit, which slice of the original produced it. Detection runs on `norm`;
 * masking maps spans back through starts/ends so the user's own text
 * (Urdu script included) is left byte-for-byte as typed.
 */
export function normaliseForScreening(text: string): NormalisedText {
  let norm = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (const match of text.matchAll(CLUSTER_RE)) {
    const start = match.index;
    const end = start + match[0].length;
    const out = match[0]
      .normalize('NFKC')
      .toLowerCase()
      // Zero-width / format characters (ZWSP, ZWNJ, RLM...) and leftover
      // non-spacing marks (Urdu diacritics) carry no meaning for detection.
      .replace(/[\p{Cf}\p{Mn}]/gu, '')
      .replace(FOLD_RE, (ch) => CHAR_FOLD[ch] ?? ch);
    for (let k = 0; k < out.length; k++) {
      norm += out[k];
      starts.push(start);
      ends.push(end);
    }
  }
  return { norm, starts, ends };
}
