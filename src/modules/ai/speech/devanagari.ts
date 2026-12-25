// Hindi (Devanagari) script → Urdu script, letter by letter.
//
// Speech-to-text often writes spoken Urdu in Hindi script, which our
// users cannot read. The speech service first tries another engine;
// this is the last resort, so a transcript is never shown in Hindi
// script. Spoken Hindi and Urdu are the same words, so a letter map
// gives readable Urdu ("नलका टपक रहा है" → "نلکا ٹپک رہا ہے"), though
// not always the standard spelling of Arabic-origin words
// ("सुबह" → "سبہ", not "صبح").

export const DEVANAGARI = /[ऀ-ॿ]/;

const NUKTA = '़';
const VIRAMA = '्';
const ANUSVARA = 'ं';
const CHANDRABINDU = 'ँ';

const CONSONANTS: Record<string, string> = {
  क: 'ک', ख: 'کھ', ग: 'گ', घ: 'گھ', ङ: 'ن', च: 'چ', छ: 'چھ', ज: 'ج', झ: 'جھ', ञ: 'ن',
  ट: 'ٹ', ठ: 'ٹھ', ड: 'ڈ', ढ: 'ڈھ', ण: 'ن', त: 'ت', थ: 'تھ', द: 'د', ध: 'دھ', न: 'ن',
  प: 'پ', फ: 'پھ', ब: 'ب', भ: 'بھ', म: 'م', य: 'ی', र: 'ر', ल: 'ل', व: 'و', श: 'ش',
  ष: 'ش', स: 'س', ह: 'ہ',
};
const WITH_NUKTA: Record<string, string> = { क: 'ق', ख: 'خ', ग: 'غ', ज: 'ز', फ: 'ف', ड: 'ڑ', ढ: 'ڑھ', य: 'ی' };
// Precomposed nukta letters.
const PRECOMPOSED: Record<string, string> = { 'क़': 'ق', 'ख़': 'خ', 'ग़': 'غ', 'ज़': 'ز', 'ड़': 'ڑ', 'ढ़': 'ڑھ', 'फ़': 'ف', 'य़': 'ی' };

const INITIAL_VOWELS: Record<string, string> = {
  अ: 'ا', आ: 'آ', इ: 'ا', ई: 'ای', उ: 'ا', ऊ: 'او', ए: 'اے', ऐ: 'اے', ओ: 'او', औ: 'او', ऋ: 'ر',
};
const MATRAS: Record<string, string> = { 'ा': 'ا', 'ि': '', 'ी': 'ی', 'ु': '', 'ू': 'و', 'ृ': 'ر', 'ो': 'و', 'ौ': 'و' };
const DIGITS = '०१२३४५६७८९';

const isDevanagariMark = (ch: string | undefined) => !!ch && /[ऀ-ःऺ-ॏॢॣ]/.test(ch);
const isDevanagariLetter = (ch: string | undefined) => !!ch && /[ऄ-हक़-य़ॲ-ॿ]/.test(ch);

export function devanagariToUrdu(text: string): string {
  const chars = [...text.normalize('NFC')];
  let out = '';
  const wordEndsAfter = (i: number) => !isDevanagariLetter(chars[i + 1]) && !isDevanagariMark(chars[i + 1]);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (PRECOMPOSED[ch]) {
      out += PRECOMPOSED[ch];
    } else if (CONSONANTS[ch]) {
      if (next === NUKTA) {
        out += WITH_NUKTA[ch] ?? CONSONANTS[ch];
        i++;
      } else {
        out += CONSONANTS[ch];
      }
    } else if (INITIAL_VOWELS[ch]) {
      out += INITIAL_VOWELS[ch];
    } else if (ch === 'े' || ch === 'ै') {
      // ے at the very end of a word, ی inside one or before a final
      // nasal ("है" → "ہے", "भेजें" → "بھیجیں").
      out += wordEndsAfter(i) ? 'ے' : 'ی';
    } else if (ch in MATRAS) {
      out += MATRAS[ch];
    } else if (ch === ANUSVARA || ch === CHANDRABINDU) {
      out += wordEndsAfter(i) ? 'ں' : 'ن';
    } else if (ch === 'ः') {
      out += 'ہ';
    } else if (ch === VIRAMA || ch === NUKTA) {
      // no letter of its own
    } else if (ch === '।' || ch === '॥') {
      out += '۔';
    } else if (DIGITS.includes(ch)) {
      out += String(DIGITS.indexOf(ch));
    } else {
      out += ch;
    }
  }
  return out.replace(/\?/g, '؟').replace(/,/g, '،');
}
