// The words of every phone alert, in the three app languages. Short:
// a lock screen shows about 40 characters of title and two lines of
// body. Polite form throughout ("aap"). Each alert carries:
//  - url: where tapping it opens the app;
//  - tag: alerts with the same tag replace each other (one line per
//    chat or per job instead of a pile), renotify makes the phone
//    sound again for the replacement.

export type PushLang = 'ur' | 'ro' | 'en';

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
  /** Sound/vibrate again when replacing an alert with the same tag. */
  renotify?: boolean;
  /** How long the push service keeps trying, seconds. */
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
}

export type PushText = Record<PushLang, PushMessage>;

/** Urdu-script category names for alerts (the database keeps English and Roman). */
export const CATEGORY_URDU: Record<string, string> = {
  'ac-technician': 'اے سی والا',
  carpenter: 'بڑھئی',
  'cctv-installation': 'سی سی ٹی وی لگوانا',
  'computer-laptop-repair': 'کمپیوٹر / لیپ ٹاپ',
  electrician: 'بجلی والا',
  'geyser-appliance-repair': 'گیزر / اپلائنس',
  handyman: 'ہر کام والا',
  'mobile-repair': 'موبائل ریپیئر',
  painter: 'پینٹر',
  plumber: 'پلمبر',
};

const km = (n: number | null) => (n === null ? '' : `${Math.round(n * 10) / 10} km`);
const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-PK')}`;
const short = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A new job near a provider. */
export function jobNearby(job: { id: string; title: string; urgent: boolean; area: string }, category: { en: string; ro: string; ur: string }, distanceKm: number | null): PushText {
  const url = `/provider?tab=leads&job=${job.id}`;
  const base = { url, tag: `job:${job.id}`, ttl: 60 * 60 * 6, urgency: job.urgent ? ('high' as const) : ('normal' as const) };
  const where = (sep: string) => [km(distanceKm), job.area].filter(Boolean).join(sep);
  return {
    ro: { ...base, title: `${job.urgent ? 'Fori kaam' : 'Naya kaam'}: ${category.ro}`, body: `${short(job.title)}\n${where(' door · ')}` },
    en: { ...base, title: `${job.urgent ? 'Urgent job' : 'New job'}: ${category.en}`, body: `${short(job.title)}\n${where(' away · ')}` },
    ur: { ...base, title: `${job.urgent ? 'فوری کام' : 'نیا کام'}: ${category.ur}`, body: `${short(job.title)}\n${where(' دور · ')}` },
  };
}

/** A provider sent an offer on the customer's job. */
export function newOffer(job: { id: string; title: string }, provider: string, price: number, offers: number): PushText {
  const base = { url: `/seeker?tab=job&job=${job.id}`, tag: `offers:${job.id}`, renotify: true, ttl: 60 * 60 * 24, urgency: 'high' as const };
  const more = offers > 1;
  return {
    ro: { ...base, title: more ? `${offers} offers aa gayi hain` : 'Nayi offer aayi hai', body: `${provider}: ${rs(price)} · ${short(job.title, 40)}` },
    en: { ...base, title: more ? `You have ${offers} offers` : 'You have a new offer', body: `${provider}: ${rs(price)} · ${short(job.title, 40)}` },
    ur: { ...base, title: more ? `${offers} آفرز آ گئی ہیں` : 'نئی آفر آئی ہے', body: `${provider}: ${rs(price)} · ${short(job.title, 40)}` },
  };
}

/** A chat message. The text is already screened (no contact details). */
export function chatMessage(conversationId: string, from: string, text: string | null, forRole: 'seeker' | 'provider'): PushText {
  const base = {
    url: `/${forRole}?tab=messages&conversation=${conversationId}`,
    tag: `chat:${conversationId}`,
    renotify: true,
    ttl: 60 * 60 * 24,
    urgency: 'high' as const,
  };
  return {
    ro: { ...base, title: from, body: text ? short(text, 120) : '🎤 Voice note' },
    en: { ...base, title: from, body: text ? short(text, 120) : '🎤 Voice note' },
    ur: { ...base, title: from, body: text ? short(text, 120) : '🎤 وائس نوٹ' },
  };
}

/** The customer hired this provider. */
export function hired(job: { id: string; title: string }, seeker: string): PushText {
  const base = { url: `/provider?tab=jobs&job=${job.id}`, tag: `hired:${job.id}`, ttl: 60 * 60 * 24 * 2, urgency: 'high' as const };
  return {
    ro: { ...base, title: 'Mubarak ho! Aap ko kaam mil gaya', body: `${seeker} ne aap ko "${short(job.title, 40)}" ke liye chuna. Ab number dekh sakte hain.` },
    en: { ...base, title: 'You got the job!', body: `${seeker} hired you for "${short(job.title, 40)}". You can now see their number.` },
    ur: { ...base, title: 'مبارک ہو! آپ کو کام مل گیا', body: `${seeker} نے آپ کو "${short(job.title, 40)}" کے لیے چنا۔ اب نمبر دیکھ سکتے ہیں۔` },
  };
}
