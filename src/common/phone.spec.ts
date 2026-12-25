import { describe, expect, it } from 'vitest';
import { formatPkMobileLocal, normalizePkMobile, pkMobileSchema } from './phone.js';

describe('normalizePkMobile', () => {
  it.each([
    '03001234567',
    '0300-1234567',
    '0300 1234567',
    '0300 123 4567',
    '(0300) 1234567',
    '+923001234567',
    '+92 300 1234567',
    '+92-300-1234567',
    '923001234567',
    '00923001234567',
    '3001234567',
    '۰۳۰۰۱۲۳۴۵۶۷',
    '٠٣٠٠-١٢٣٤٥٦٧',
    '  0300-1234567  ',
  ])('normalises %s', (input) => {
    expect(normalizePkMobile(input)).toBe('+923001234567');
  });

  it.each([
    '',
    'abcdefgh',
    '1234567',
    '+1 (555) 000',
    '042-35761234', // landline: not an SMS-able login number
    '0300-123456', // one digit short
    '030012345678', // one digit long
    '+44 7700 900123',
    '0300 12345a7',
  ])('rejects %s', (input) => {
    expect(normalizePkMobile(input)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(normalizePkMobile(undefined)).toBeNull();
    expect(normalizePkMobile(null)).toBeNull();
  });
});

describe('formatPkMobileLocal', () => {
  it('shows the local form', () => {
    expect(formatPkMobileLocal('+923001234567')).toBe('0300-1234567');
  });
  it('leaves unknown values alone', () => {
    expect(formatPkMobileLocal('legacy')).toBe('legacy');
  });
});

describe('pkMobileSchema', () => {
  it('outputs the canonical form', () => {
    expect(pkMobileSchema.parse('0300 1234567')).toBe('+923001234567');
  });
  it('fails with a helpful message', () => {
    const result = pkMobileSchema.safeParse('12345');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toMatch(/0300-1234567/);
  });
});
