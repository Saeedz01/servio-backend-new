import { detectContactIntent } from './contact-intent.js';

function reasons(text: string, recent: string[] = []) {
  return detectContactIntent(text, recent).reasons;
}

describe('detectContactIntent', () => {
  describe('blocks', () => {
    it.each([
      'whatsapp karo',
      'whats app pe baat karte hain',
      'insta pe message karo',
      'telegram par aa jao',
      'imo pe call',
      'واٹس ایپ پر بات کریں',
      'فیس بک پر میسج کرو',
    ])('an app name: %s', (text) => {
      expect(reasons(text)).toContain('app');
    });

    it.each([
      'number dein',
      'apna number bhejo',
      'contact share karo',
      'call karo',
      'mujhe call kar lena',
      'miss call de dena',
      'نمبر دیں',
      'اپنا نمبر',
      'کال کریں',
    ])('asking for a number or a call: %s', (text) => {
      expect(reasons(text)).toContain('ask');
    });

    it.each([
      'gali 5, makan 12',
      'house no 23',
      'street 7 mein aa jana',
      'h# 45',
      '12 number gali',
      'address ye hai',
      'گلی 5 مکان 12',
      'مکان نمبر 7',
      'ایڈریس یہ ہے',
    ])('a house or street address: %s', (text) => {
      expect(reasons(text)).toContain('address');
    });

    it('a number written outright, with the number masked in the log excerpt', () => {
      const intent = detectContactIntent('mera 03001234567 hai');
      expect(intent.blocked).toBe(true);
      expect(intent.reasons).toContain('phone');
      expect(intent.masked).not.toContain('03001234567');
    });

    it('a number split over the recent messages', () => {
      expect(reasons('567', ['0300', '1234'])).toContain('split');
      const intent = detectContactIntent('4567', ['0300 123']);
      expect(intent.blocked).toBe(true);
      expect(intent.masked).not.toMatch(/\d/);
    });

    it('a number split by commas in one message', () => {
      expect(detectContactIntent('0300, 1234, 567').blocked).toBe(true);
    });
  });

  describe('does not flag', () => {
    it.each([
      '1500 lagenge',
      'Rs 2500 total',
      'kal 5 bje aa jaunga',
      'subah 10 baje',
      '2 ghante ka kaam hai',
      'DHA phase 5',
      'Johar Town block G',
      'sector 7',
      'mobile ki screen toot gayi hai',
      'phone charge nahi hota',
      'fan ki wiring kharab hai',
      'theek hai, kal milte hain',
    ])('%s', (text) => {
      expect(detectContactIntent(text)).toEqual({ blocked: false, reasons: [], masked: text });
    });

    it('a price after earlier small numbers (not a phone shape)', () => {
      expect(detectContactIntent('1500', ['kal 5 bje', '2 ghante']).blocked).toBe(false);
    });

    it('a message once a full number already went out earlier (already counted)', () => {
      // The earlier message carried the whole number; this one adds nothing new.
      expect(reasons('ok', ['03001234567'])).toEqual([]);
    });
  });
});
