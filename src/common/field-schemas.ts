import { z } from 'zod';

// Shared field schemas for values that arrive in request bodies.
//
// Dates: `z.coerce.date()` is deliberately NOT used anywhere. It
// delegates to JavaScript's Date parser, which silently rolls
// impossible calendar dates forward instead of rejecting them —
// new Date('2026-11-31T10:00:00Z') is 1 December, not an error —
// and it coerces null/true/0 to the epoch. A booking submitted
// for "31 November" was therefore stored for a different day than
// the seeker picked, with no error anywhere.
//
// The schema below accepts only an ISO 8601 calendar date with an
// optional time and offset:
//   2026-12-14
//   2026-12-14T10:00
//   2026-12-14T10:00:00.000Z
//   2026-12-14T15:00:00+05:00
// Every component is range-checked against the real calendar
// (including leap years), so 2026-11-31, 2026-02-29 and
// 2026-12-14T24:00 are rejected with a 400, never shifted. An
// offset or Z is honoured and the result is the equivalent UTC
// instant (that is what Prisma/PostgreSQL stores). A value with
// no offset is read as UTC — the same reading the old coercion
// gave it on a UTC host — so clients should send an offset or Z
// (Date.toISOString() does). A Date instance is also accepted for
// internal callers; numbers, null and booleans are not.
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?\s*([Zz]|[+-]\d{2}:?\d{2})?)?$/;

function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one; this is
  // exact for leap years and never rolls a valid date forward.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseIsoDateTime(value: string): Date | null {
  const match = ISO_DATE_TIME.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s, ms, offset] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = h === undefined ? 0 : Number(h);
  const minute = mi === undefined ? 0 : Number(mi);
  const second = s === undefined ? 0 : Number(s);
  const millisecond = ms === undefined ? 0 : Number(ms.padEnd(3, '0'));
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (offset && offset.toUpperCase() !== 'Z') {
    const sign = offset.startsWith('-') ? -1 : 1;
    const digits = offset.slice(1).replace(':', '');
    const offsetHour = Number(digits.slice(0, 2));
    const offsetMinute = Number(digits.slice(2, 4));
    if (offsetHour > 14 || offsetMinute > 59) return null;
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
  }
  const utcMs =
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond) -
    offsetMinutes * 60_000;
  const date = new Date(utcMs);
  return Number.isNaN(date.getTime()) ? null : date;
}

// An ISO date-time field. `field` names the field in the error
// message so the client can point at the right input.
export function isoDateTimeSchema(field: string) {
  return z
    .union([z.string(), z.date()])
    .transform((value, ctx) => {
      const date = value instanceof Date ? value : parseIsoDateTime(value);
      if (!date || Number.isNaN(date.getTime())) {
        ctx.addIssue({
          code: 'custom',
          message: `${field} must be a valid date and time.`,
        });
        return z.NEVER;
      }
      return date;
    });
}

// An ISO date-time that must not be in the past: exactly now is
// accepted, anything earlier is a 400 with a field message —
// never a 500/503. The comparison is against the server clock at
// validation time, on the UTC instant the offset resolves to.
export function futureIsoDateTimeSchema(field: string) {
  return isoDateTimeSchema(field).pipe(
    z.date().refine((date) => date.getTime() >= Date.now(), {
      message: `${field} must be in the future.`,
    }),
  );
}

// Coordinates. Range-checked so a swapped or mistyped value
// (lat 999) is a 400 at the boundary instead of a stored row
// that breaks every distance/map computation downstream. The
// stored default for "no location given" stays 0: the pair
// (0, 0) means MISSING everywhere in this API, and clients must
// not compute a distance or place a map pin from it.
export const latitudeSchema = z
  .number()
  .min(-90, 'Latitude must be between -90 and 90.')
  .max(90, 'Latitude must be between -90 and 90.');

export const longitudeSchema = z
  .number()
  .min(-180, 'Longitude must be between -180 and 180.')
  .max(180, 'Longitude must be between -180 and 180.');

// A real, usable coordinate pair: both values present, finite, in
// range, and not (0, 0) — (0, 0) is the stored "missing" sentinel,
// never a place a seeker or provider actually picked. Write paths
// that carry a location (booking/job create, provider signup and
// profile location) require this; the DTO schemas enforce it at
// the boundary and the services re-check it so direct callers get
// the same clear 400 instead of a stored (0, 0) row.
export const REAL_COORDINATES_MESSAGE =
  'A real location is required: latitude and longitude must be sent and must not be 0, 0.';

export function isRealCoordinatePair(
  lat: number | undefined | null,
  lng: number | undefined | null,
): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

// For partial updates: coordinates may be omitted entirely, but a
// half-pair or (0, 0) is never accepted.
export function isValidOptionalCoordinatePair(
  lat: number | undefined | null,
  lng: number | undefined | null,
): boolean {
  if (lat === undefined && lng === undefined) return true;
  return isRealCoordinatePair(lat, lng);
}

// The reverse-geocoded readable name saved beside the primary
// coordinates ("" when unresolved). Optional on every write: the
// coordinates are the source of truth, the name is display text.
export const locationNameSchema = z.string().trim().max(200).optional();
