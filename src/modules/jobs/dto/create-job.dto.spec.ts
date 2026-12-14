import { createJobSchema, stripHtmlTags } from './create-job.dto.js';
import { updateJobSchema } from './update-job.dto.js';

// The DTO boundary is where markup is stripped, so every caller
// (create and update, through the controller's Zod pipe) stores
// plain text. No database is touched here.
const SEEKER_ID = '11111111-1111-4111-8111-111111111111';
const CATEGORY_ID = '22222222-2222-4222-8222-222222222222';

function validJob(overrides: Record<string, unknown> = {}) {
  return {
    seekerId: SEEKER_ID,
    categoryId: CATEGORY_ID,
    title: 'Fix the fan',
    latitude: 30.66,
    longitude: 73.65,
    locationName: 'Depalpur',
    ...overrides,
  };
}

describe('createJobSchema markup stripping', () => {
  it('stores "<b>bold</b>" as plain "bold" in the title', () => {
    const parsed = createJobSchema.parse(validJob({ title: '<b>bold</b>' }));
    expect(parsed.title).toBe('bold');
  });

  it('strips tags from the description but keeps the text content', () => {
    const parsed = createJobSchema.parse(
      validJob({ description: 'Please <b>fix</b> the <i>fan</i> today.' }),
    );
    expect(parsed.description).toBe('Please fix the fan today.');
  });

  it('rejects a title made only of tags instead of storing it blank', () => {
    expect(createJobSchema.safeParse(validJob({ title: '<b></b>' })).success).toBe(false);
    expect(createJobSchema.safeParse(validJob({ title: '   <br/>  ' })).success).toBe(false);
  });

  it('leaves plain text without tags untouched', () => {
    const parsed = createJobSchema.parse(validJob({ title: 'Fix the fan, urgently' }));
    expect(parsed.title).toBe('Fix the fan, urgently');
    expect(stripHtmlTags('a < b')).toBe('a < b');
  });

  it('strips tags on update too, through the derived update schema', () => {
    const parsed = updateJobSchema.parse({ title: '<b>bold</b>', description: '<p>New text</p>' });
    expect(parsed.title).toBe('bold');
    expect(parsed.description).toBe('New text');
  });
});

describe('createJobSchema requestedAt and coordinates', () => {
  it('rejects an impossible requestedAt instead of rolling it forward', () => {
    expect(
      createJobSchema.safeParse(validJob({ requestedAt: '2026-11-31T10:00:00.000Z' }))
        .success,
    ).toBe(false);
    expect(createJobSchema.safeParse(validJob({ requestedAt: 'garbage' })).success).toBe(
      false,
    );
  });

  it('accepts a valid requestedAt, including right now (no future rule for jobs)', () => {
    const now = new Date();
    const parsed = createJobSchema.parse(validJob({ requestedAt: now.toISOString() }));
    expect(parsed.requestedAt?.getTime()).toBe(now.getTime());
  });

  it('range-checks latitude/longitude and requires a real pair', () => {
    expect(createJobSchema.safeParse(validJob({ latitude: 999 })).success).toBe(false);
    expect(createJobSchema.safeParse(validJob({ longitude: -999 })).success).toBe(false);
    expect(
      createJobSchema.safeParse(validJob({ latitude: 30.66, longitude: 73.65 })).success,
    ).toBe(true);
    // Missing, half, or 0,0 coordinates are rejected.
    const { latitude: _lat, longitude: _lng, ...noCoords } = validJob();
    expect(createJobSchema.safeParse(noCoords).success).toBe(false);
    expect(createJobSchema.safeParse({ ...noCoords, latitude: 30.66 }).success).toBe(false);
    expect(
      createJobSchema.safeParse(validJob({ latitude: 0, longitude: 0 })).success,
    ).toBe(false);
    // Update: omitted pair is fine, a half/0,0 pair is not.
    expect(updateJobSchema.safeParse({ title: 'New' }).success).toBe(true);
    expect(updateJobSchema.safeParse({ latitude: 30.66 }).success).toBe(false);
    expect(updateJobSchema.safeParse({ latitude: 0, longitude: 0 }).success).toBe(false);
    expect(
      updateJobSchema.safeParse({ latitude: 30.66, longitude: 73.65, locationName: 'Depalpur' })
        .success,
    ).toBe(true);
  });
});
