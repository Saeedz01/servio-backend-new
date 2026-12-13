import {
  futureIsoDateTimeSchema,
  isoDateTimeSchema,
  latitudeSchema,
  longitudeSchema,
  parseIsoDateTime,
} from './field-schemas.js';

// The date boundary the booking/job forms submit through. The
// regression these pin: JavaScript's Date parser rolls impossible
// dates forward (2026-11-31 -> 1 Dec), so the old z.coerce.date()
// stored a different day than the seeker picked, silently.
describe('isoDateTimeSchema', () => {
  const schema = isoDateTimeSchema('neededAt');

  it('accepts a valid future ISO date-time with Z, as the form sends', () => {
    const parsed = schema.parse('2026-12-14T10:00:00.000Z');
    expect(parsed.toISOString()).toBe('2026-12-14T10:00:00.000Z');
  });

  it('honours an offset and resolves to the UTC instant', () => {
    // 15:00 in Pakistan (+05:00) is 10:00 UTC.
    const parsed = schema.parse('2026-12-14T15:00:00+05:00');
    expect(parsed.toISOString()).toBe('2026-12-14T10:00:00.000Z');
  });

  it('reads a value with no offset as UTC (documented behaviour)', () => {
    expect(schema.parse('2026-12-14T10:00').toISOString()).toBe(
      '2026-12-14T10:00:00.000Z',
    );
    expect(schema.parse('2026-12-14').toISOString()).toBe('2026-12-14T00:00:00.000Z');
  });

  it('rejects impossible calendar dates instead of rolling them forward', () => {
    for (const value of [
      '2026-11-31T10:00:00.000Z', // November has 30 days
      '2026-11-31',
      '2026-02-29T10:00:00Z', // 2026 is not a leap year
      '2026-04-31T10:00:00Z',
      '2026-13-01T10:00:00Z',
      '2026-00-10T10:00:00Z',
      '2026-12-00T10:00:00Z',
      '2026-12-14T24:00:00Z',
      '2026-12-14T10:60:00Z',
      '2026-12-14T10:00:60Z',
    ]) {
      const result = schema.safeParse(value);
      expect(result.success, value).toBe(false);
      if (!result.success) {
        expect(result.error.issues.map((issue) => issue.message)).toContain(
          'neededAt must be a valid date and time.',
        );
      }
    }
    // The leap day that does exist is accepted.
    expect(schema.safeParse('2028-02-29T10:00:00Z').success).toBe(true);
  });

  it('rejects malformed and non-string values the old coercion accepted', () => {
    for (const value of [
      '11/31/2026',
      'garbage',
      '',
      '2026/12/14',
      null,
      true,
      0,
      1765706400000,
      undefined,
    ]) {
      expect(schema.safeParse(value).success, String(value)).toBe(false);
    }
    expect(parseIsoDateTime('2026-11-31')).toBeNull();
  });
});

describe('futureIsoDateTimeSchema', () => {
  const schema = futureIsoDateTimeSchema('neededAt');

  it('accepts a valid future date-time and rejects a past one with a field message', () => {
    expect(schema.safeParse(new Date(Date.now() + 3600_000).toISOString()).success).toBe(
      true,
    );
    const past = schema.safeParse(new Date(Date.now() - 3600_000).toISOString());
    expect(past.success).toBe(false);
    if (!past.success) {
      expect(past.error.issues.map((issue) => issue.message)).toContain(
        'neededAt must be in the future.',
      );
    }
  });

  it('boundary: exactly now is accepted, 1ms before now is rejected', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-14T10:00:00.000Z'));
      expect(schema.safeParse('2026-12-14T10:00:00.000Z').success).toBe(true);
      // The same instant expressed with a +05:00 offset.
      expect(schema.safeParse('2026-12-14T15:00:00+05:00').success).toBe(true);
      expect(schema.safeParse('2026-12-14T09:59:59.999Z').success).toBe(false);
      // An offset value that looks later on the clock but is
      // already past in UTC is rejected on the instant, not the text.
      expect(schema.safeParse('2026-12-14T14:59:59+05:00').success).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('coordinate schemas', () => {
  it('accept in-range coordinates including the edges and 0', () => {
    for (const value of [-90, 0, 30.66, 90]) {
      expect(latitudeSchema.safeParse(value).success).toBe(true);
    }
    for (const value of [-180, 0, 73.65, 180]) {
      expect(longitudeSchema.safeParse(value).success).toBe(true);
    }
  });

  it('reject out-of-range and non-numeric coordinates', () => {
    for (const value of [-90.1, 90.1, 999, Number.NaN, '30.66', null]) {
      expect(latitudeSchema.safeParse(value).success, String(value)).toBe(false);
    }
    for (const value of [-180.1, 180.1, 999, Number.NaN, '73.65', null]) {
      expect(longitudeSchema.safeParse(value).success, String(value)).toBe(false);
    }
  });
});
