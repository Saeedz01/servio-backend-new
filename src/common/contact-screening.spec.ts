import { describe, it, expect } from 'vitest';
import { CONTACT_MASK, maskContacts, screenContacts } from './contact-screening.js';

const M = CONTACT_MASK;

function expectMasked(text: string, kind = 'phone'): void {
  const result = screenContacts(text);
  expect(result.flagged, text).toBe(true);
  expect(result.found.map((f) => f.kind)).toContain(kind);
  expect(result.clean).toContain(M);
}

function expectClean(text: string): void {
  const result = screenContacts(text);
  expect(result.found, text).toEqual([]);
  expect(result.flagged).toBe(false);
  expect(result.clean).toBe(text);
}

// The coin-unlock rule: a phone number typed into a job description or
// bid note must never reach the other side before the provider pays.
describe('screenContacts: Pakistani mobile numbers', () => {
  it.each([
    '03001234567',
    '0300-1234567',
    '0300 1234567',
    '0300 123 4567',
    '0 3 0 0 1 2 3 4 5 6 7',
    '0300.123.4567',
    '0300/1234567',
    '+923001234567',
    '+92 300 1234567',
    '+92-300-1234567',
    '923001234567',
    '00923001234567',
    '3001234567',
    '(0300) 1234567',
    '+92 (0)300 1234567',
    '0300 - 123 - 4567',
  ])('masks %s completely', (value) => {
    const result = screenContacts(`call me on ${value} please`);
    expect(result.clean).toBe(`call me on ${M} please`);
    expect(result.found).toEqual([{ kind: 'phone', value }]);
  });

  it('masks a number glued to words', () => {
    expect(maskContacts('number03001234567hai')).toBe(`number${M}hai`);
  });

  it('masks a number hidden with zero-width spaces', () => {
    expect(maskContacts('0300​123​4567')).toBe(M);
  });

  it('masks letter O used for zero next to digits', () => {
    expect(maskContacts('03OO1234567')).toBe(M);
  });

  it('masks full-width digits (NFKC)', () => {
    expect(maskContacts('０３００１２３４５６７')).toBe(M);
  });

  it('masks a partial number with an explicit 03 prefix (>= 7 digits)', () => {
    expectMasked('mera number 0300 12345 hai');
  });

  it('keeps a neighbouring short number outside the mask', () => {
    expect(maskContacts('Budget 5000 03001234567')).toBe(`Budget 5000 ${M}`);
  });

  it('masks two numbers separately and reports them in order', () => {
    const result = screenContacts('0300-1234567 ya 0321-7654321');
    expect(result.clean).toBe(`${M} ya ${M}`);
    expect(result.found.map((f) => f.value)).toEqual(['0300-1234567', '0321-7654321']);
  });
});

describe('screenContacts: Urdu and Arabic-Indic digits', () => {
  it('masks Urdu digits and keeps the Urdu text exactly as typed', () => {
    const result = screenContacts('میرا نمبر ۰۳۰۰۱۲۳۴۵۶۷ ہے');
    expect(result.clean).toBe(`میرا نمبر ${M} ہے`);
    expect(result.found).toEqual([{ kind: 'phone', value: '۰۳۰۰۱۲۳۴۵۶۷' }]);
  });

  it('masks Arabic-Indic digits with separators', () => {
    expect(maskContacts('رابطہ ٠٣٠٠-١٢٣٤٥٦٧')).toBe(`رابطہ ${M}`);
  });

  it('masks a mix of Urdu, Arabic-Indic and Latin digits', () => {
    expect(maskContacts('۰۳۰۰ 123 ٤٥٦٧')).toBe(M);
  });

  it('masks +92 written in Urdu digits', () => {
    expect(maskContacts('+۹۲ ۳۰۰ ۱۲۳۴۵۶۷')).toBe(M);
  });
});

describe('screenContacts: numbers written as words', () => {
  it.each([
    'zero three hundred one two three four five six seven',
    'zero three zero zero 1234567',
    'sifar teen sifar sifar ek do teen char panch che saat',
    'zero teen sau ek do teen char panch che saat',
    '0300 double five triple seven',
    'Zero Three Zero Zero One Two Three Four Five Six Seven',
    'aik do teen chaar paanch chay saat aath nau sifar',
    'oh 0300 double 1 double 2 triple 3',
  ])('masks "%s"', (text) => {
    expectMasked(text);
  });

  it('masks Urdu-script digit words', () => {
    const text = 'نمبر صفر تین صفر صفر ایک دو تین چار پانچ چھ سات';
    expect(maskContacts(text)).toBe(`نمبر ${M}`);
  });

  it('masks Urdu words written with Arabic yeh/kaf variants', () => {
    expect(maskContacts('صفر تین صفر صفر ايك دو تین چار پانچ چھ سات')).toBe(M);
  });

  it('does not swallow a leading "no" into the mask', () => {
    expect(maskContacts('no 0300 1234567')).toBe(`no ${M}`);
  });

  it.each([
    'do din mein aa jaun ga',
    'char ghantay lagein ge',
    'teen kamre ka ghar hai',
    'no problem, kal aa jaun ga',
    'teen sau rupay extra',
    'ek do teen char din',
    'I sat there for one or two hours',
    'double bed aur triple sofa',
    'do teen sau ka kaam hai',
  ])('leaves "%s" alone', (text) => {
    expectClean(text);
  });
});

describe('screenContacts: landlines and long numbers', () => {
  it.each(['042-35761234', '021 34567890', '051-2345678', '+92 42 35761234'])(
    'masks landline %s',
    (value) => {
      expect(maskContacts(`office ${value}`)).toBe(`office ${M}`);
    },
  );

  it('masks a CNIC-like number (documented choice)', () => {
    expect(maskContacts('CNIC 35202-1234567-1')).toBe(`CNIC ${M}`);
  });

  it('masks a foreign number with 10+ digits', () => {
    expectMasked('+1 415 555 2671 pe call karo');
  });
});

describe('screenContacts: emails', () => {
  it.each([
    'ali.khan@gmail.com',
    'ali at gmail dot com',
    'ali[at]gmail.com',
    'ali (at) gmail (dot) com',
    'ali @ gmail.com',
    'ali@gmail dot com',
    'ali at gmail',
    'ALI.KHAN@GMAIL.COM',
  ])('masks %s', (value) => {
    const result = screenContacts(`email: ${value} thanks`);
    expect(result.clean).toBe(`email: ${M} thanks`);
    expect(result.found).toEqual([{ kind: 'email', value }]);
  });

  it('reports an email once, not also as a handle or link', () => {
    expect(screenContacts('ali@servio.pk').found).toEqual([
      { kind: 'email', value: 'ali@servio.pk' },
    ]);
  });
});

describe('screenContacts: links and handles', () => {
  it.each([
    'https://example.com/profile',
    'http://foo.bar/x?y=1',
    'www.rival-app.pk',
    'wa.me/923001234567',
    'https://wa.me/923001234567',
    'https://api.whatsapp.com/send?phone=923001234567',
    'chat.whatsapp.com/AbCdEf',
    't.me/alikhan',
    'instagram.com/ali.khan',
    'facebook.com/ali.k',
    'example.com',
    'bit.ly/abc',
  ])('masks link %s', (value) => {
    const result = screenContacts(`dekho ${value} yahan`);
    expect(result.clean).toBe(`dekho ${M} yahan`);
    expect(result.found).toHaveLength(1);
    expect(result.found[0].kind).toBe('link');
    expect(result.found[0].value).toBe(value);
  });

  it('does not include trailing sentence punctuation in a link', () => {
    expect(maskContacts('visit example.com.')).toBe(`visit ${M}.`);
  });

  it.each(['@ali_khan', '@ali.k', '@plumber123'])('masks handle %s', (value) => {
    const result = screenContacts(`insta pe ${value} follow karo`);
    expect(result.clean).toBe(`insta pe ${M} follow karo`);
    expect(result.found).toEqual([{ kind: 'handle', value }]);
  });

  it('does not treat "work at yahoo" as an obfuscated email', () => {
    expectClean('I work at yahoo');
  });

  it.each(['milte hain @5pm', 'meet @ 5', '@ab', 'e.g. kal aa jana', 'Mr. Ali, theek hai.main aaunga'])(
    'leaves "%s" alone',
    (text) => {
      expectClean(text);
    },
  );
});

describe('screenContacts: ordinary marketplace text is untouched', () => {
  it.each([
    'PKR 2,500',
    'Rs. 15000',
    'Rs 2500000 final',
    '2500000 rupay',
    'budget 3000-5000',
    'budget 15000-25000',
    'budget 30000-35000',
    '1500 rupay',
    'kal subah 10 baje',
    '24/12/2026',
    '05/12/2026 3:30 pm',
    '2026-12-24 ko aana',
    '3:30 pm',
    'House 12, Street 5, Gulberg III',
    'F-10/2',
    'Block C 45',
    '1.5 ton AC',
    '2 ton',
    '20 feet pipe',
    '12345',
    '5 marla, 2 bath, 10x12 kamra',
    'AC service 1.5 ton x 2 units, 3500 each',
    'Mujhe kal tak plumber chahiye, pani ki tanki leak ho rahi hai.',
    'نل ٹھیک کرنا ہے، کل صبح ۱۰ بجے آئیں',
  ])('leaves "%s" alone', (text) => {
    expectClean(text);
  });
});

describe('screenContacts: result shape', () => {
  it('returns the input string unchanged when nothing is found', () => {
    const text = 'Need an electrician tomorrow';
    expect(screenContacts(text)).toEqual({ clean: text, flagged: false, found: [] });
  });

  it('handles the empty string', () => {
    expect(screenContacts('')).toEqual({ clean: '', flagged: false, found: [] });
  });

  it('reports mixed contact kinds in order of appearance', () => {
    const result = screenContacts('mail ali@x.com, call 03001234567, insta @ali_k');
    expect(result.found.map((f) => f.kind)).toEqual(['email', 'phone', 'handle']);
    expect(result.clean).toBe(`mail ${M}, call ${M}, insta ${M}`);
  });

  it('is deterministic', () => {
    const text = 'zero three zero zero 1234567 or ali at gmail dot com';
    expect(screenContacts(text)).toEqual(screenContacts(text));
  });

  it('screens 5,000 characters quickly', () => {
    const chunk = 'Pani ki motor 1.5 hp, budget Rs 3000, ek do din mein. 0 3 0 0 ';
    const text = chunk.repeat(Math.ceil(5000 / chunk.length)).slice(0, 5000);
    const started = performance.now();
    screenContacts(text);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('maskContacts', () => {
  it('returns an empty string for null and undefined', () => {
    expect(maskContacts(null)).toBe('');
    expect(maskContacts(undefined)).toBe('');
  });

  it('returns the clean text', () => {
    expect(maskContacts('call 0300-1234567')).toBe(`call ${M}`);
  });
});
