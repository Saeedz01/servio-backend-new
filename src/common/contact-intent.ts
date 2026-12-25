// Is someone trying to share or ask for contact details where that is
// not allowed (chat before hire, job text, offer notes)?
//
// screenContacts finds the details themselves (numbers, emails, links,
// @handles). This adds what a person does instead when those are
// masked: naming an app ("whatsapp karo", "insta pe"), asking for the
// number ("number dein", "call karo"), giving a house or street address
// ("gali 5, makan 12"), and spreading a number over commas or several
// messages ("0300", "1234", "567").
//
// Deliberately NOT flagged: prices and times ("1500 lagenge", "kal 5
// bje"), areas and towns ("DHA phase 5", "Dharmewala"), and talk about
// phones as repair work ("mobile ki screen", "phone charge nahi hota").

import { CONTACT_MASK, screenContacts, type ContactKind } from './contact-screening.js';
import { DIGIT_WORDS, TENS_WORDS, normaliseForScreening } from './contact-screening-words.js';

export type ContactReason = ContactKind | 'app' | 'ask' | 'address' | 'split';

export interface ContactIntent {
  blocked: boolean;
  reasons: ContactReason[];
  /** The text with what was found masked (for the admin log). */
  masked: string;
}

// Messaging and social apps, in Latin and Urdu script.
const APP_RE =
  /\b(whats\s?app|whatsap|watsapp|watsap|wtsapp|whtsapp|telegram|insta(?:gram)?|facebook|fb|snap\s?chat|imo|signal|viber|tiktok|gmail|e-?mail)\b|واٹس\s?ایپ|وٹس\s?ایپ|واٹساپ|ٹیلی\s?گرام|انسٹا|فیس\s?بک|ای\s?میل/i;

// Asking for, or offering, a number or a call.
const ASK_RE = new RegExp(
  [
    // "number dein", "apna number bhejo", "contact share karo", "rabta number"
    String.raw`\b(number|numbr|nmbr|nambar|nomber|no\.|contact|rabta|raabta)\s+(do|de|dein|dain|dijiye|dedo|de\s?do|bhejo|bhejein|bhej|send|share|likho|likh|chahiye|batao|bata|dena)\b`,
    String.raw`\b(apna|mera|my|your|aap\s?ka|tumhara)\s+(number|numbr|nmbr|nambar|contact)\b`,
    // "call karo", "mujhe call", "phone karein", "miss call", "ring me"
    String.raw`\b(call|phone|fone)\s+(karo|karein|karen|kar\s?lena|kar\s?dena|kijiye|me|mujhe|kr|kro)\b`,
    String.raw`\b(mujhe|muje|mujhy|me|us\s?pe|is\s?pe)\s+(call|phone|ring|message|msg|text)\b`,
    String.raw`\bmiss(ed)?\s?call\b`,
    // Urdu script: نمبر دیں، کال کریں، فون کریں، رابطہ کریں
    String.raw`(نمبر|رابطہ)\s*(دیں|دو|بھیجیں|بھیجو|دے\s?دیں|چاہیے|بتائیں|لکھیں)`,
    String.raw`(اپنا|میرا|آپ\s?کا)\s*(نمبر|رابطہ)`,
    String.raw`(کال|فون|رابطہ)\s*(کریں|کرو|کر\s?لیں|کیجیے)`,
    String.raw`مس\s?کال`,
  ].join('|'),
  'i',
);

// A house-level address: a street/house word next to a number. Areas
// (block, sector, phase, town names) are fine: they say where, not who.
const NUMBER = String.raw`(\d+|[a-z]?\d+[a-z]?|one|two|three|four|five|six|seven|eight|nine|ten|ek|aik|do|teen|char|chaar|panch|paanch|che|chay|saat|aath|nau|das|ایک|دو|تین|چار|پانچ|چھ|سات|آٹھ|نو|دس)`;
const ADDRESS_RE = new RegExp(
  [
    String.raw`\b(gali|galli|street|st\.?|house|h\.?\s?no\.?|h#|makan|makaan|mkan|plot|flat|apartment|apt\.?|lane|kothi)\s*(no\.?|number|nmbr|#)?\s*${NUMBER}\b`,
    String.raw`\b${NUMBER}\s*(number|no\.?)?\s*(gali|galli|street|makan|makaan|house)\b`,
    String.raw`(گلی|مکان|پلاٹ|فلیٹ|کوٹھی|سٹریٹ|ہاؤس)\s*(نمبر|نمبرز)?\s*${NUMBER}`,
    String.raw`\b(address|adress|addres|ghar\s?ka\s?pata)\s+(ye|yeh|hai|is|bhejo|send|do|dein|likho|note)\b`,
    String.raw`(ایڈریس|ایڈرس)\s*(یہ|ہے|بھیجیں|دیں|لکھیں)`,
  ].join('|'),
  'i',
);

const PHONE_IN_STREAM = /(?:03\d{9}|923\d{9}|00923\d{9})/;

/** Every digit said or written, in order, ignoring everything between. */
function digitStream(text: string): string {
  const { norm } = normaliseForScreening(text);
  let out = '';
  for (const token of norm.split(/[^\p{L}\p{N}]+/u)) {
    if (!token) continue;
    if (/^\d+$/.test(token)) out += token;
    else out += DIGIT_WORDS.get(token) ?? TENS_WORDS.get(token) ?? '';
  }
  return out;
}

/**
 * @param recent the same sender's last few messages in this chat (oldest
 *   first), so a number sent in pieces is still caught.
 */
export function detectContactIntent(text: string, recent: string[] = []): ContactIntent {
  const reasons = new Set<ContactReason>();
  const screened = screenContacts(text);
  for (const f of screened.found) reasons.add(f.kind);
  let masked = screened.clean;
  for (const [re, reason] of [
    [APP_RE, 'app'],
    [ASK_RE, 'ask'],
    [ADDRESS_RE, 'address'],
  ] as const) {
    const global = new RegExp(re.source, 'gi');
    if (global.test(masked)) {
      reasons.add(reason);
      masked = masked.replace(new RegExp(re.source, 'gi'), CONTACT_MASK);
    }
  }
  if (!reasons.has('phone')) {
    const own = digitStream(text);
    const before = recent.map(digitStream).join('');
    // Only when this message adds digits to a phone shape across the pieces.
    if (own.length > 0 && !PHONE_IN_STREAM.test(before) && PHONE_IN_STREAM.test(before + own)) {
      reasons.add('split');
      masked = masked.replace(/\d/g, '•');
    }
  }
  return { blocked: reasons.size > 0, reasons: [...reasons], masked };
}
