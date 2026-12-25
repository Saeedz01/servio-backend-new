import { MAX_TRAVEL_KM } from '../../matching/geo.js';
import { z } from 'zod';
import {
  REAL_COORDINATES_MESSAGE,
  isRealCoordinatePair,
  isValidOptionalCoordinatePair,
  locationNameSchema,
} from '../../../common/field-schemas.js';

// Category assignment only — listing fields live on `providers`.
export const serviceProfileAssignmentSchema = z.object({
  categoryId: z.string().uuid('categoryId must be a UUID.'),
  subcategoryIds: z
    .array(z.string().uuid('Each subcategory id must be a UUID.'))
    .min(1, 'At least one subcategory is required for each category.')
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'subcategoryIds must not contain duplicates.',
    ),
  isPrimary: z.boolean(),
  experience: z.coerce.number().min(0).max(60).optional(),
});

export type ServiceProfileAssignmentDto = z.infer<typeof serviceProfileAssignmentSchema>;

export const serviceProfileAssignmentsSchema = z
  .array(serviceProfileAssignmentSchema)
  .min(1, 'At least one category assignment is required.')
  .max(3, 'At most 3 category assignments are allowed.')
  .refine(
    (assignments) => new Set(assignments.map((a) => a.categoryId)).size === assignments.length,
    'Each category may appear only once in a service profile.',
  )
  .refine(
    (assignments) => assignments.filter((a) => a.isPrimary).length === 1,
    'Exactly one category assignment must be primary.',
  );

/** Provider profile listing (about, map address, price range, …). */
export const providerListingSchema = z
  .object({
    about: z.string().max(2000).optional(),
    photos: z.array(z.string().max(5_000_000)).max(4).optional(),
    address: z.string().max(500).optional(),
    // Coerced (the profile form may send strings) but range-checked:
    // this is the provider's saved location distances start from.
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    locationName: locationNameSchema,
    visitCharges: z.coerce.number().min(0).optional(),
    // How far the provider travels for work: jobs, offers and alerts
    // stay inside it.
    travelRadiusKm: z.coerce.number().int().min(1).max(MAX_TRAVEL_KM, `At most ${MAX_TRAVEL_KM} km.`).optional(),
    priceMin: z.coerce.number().min(0).optional(),
    priceMax: z.coerce.number().min(0).optional(),
    availability: z
      .object({
        days: z.array(z.string()).optional(),
        hours: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .superRefine((data, ctx) => {
    // A profile location update must carry a real pair: a
    // half-pair or (0, 0) would silently move the provider to
    // the missing-location sentinel.
    if (!isValidOptionalCoordinatePair(data.lat, data.lng)) {
      ctx.addIssue({ code: 'custom', message: REAL_COORDINATES_MESSAGE, path: ['lat'] });
    }
    if (data.priceMin !== undefined && data.priceMax !== undefined && data.priceMax < data.priceMin) {
      ctx.addIssue({
        code: 'custom',
        message: 'priceMax must be greater than or equal to priceMin.',
        path: ['priceMax'],
      });
    }
  });

export type ProviderListingDto = z.infer<typeof providerListingSchema>;

/** Signup requires a usable listing on the provider row. */
export const providerListingRequiredSchema = providerListingSchema.superRefine((data, ctx) => {
  if (!data.about?.trim()) {
    ctx.addIssue({ code: 'custom', message: 'about is required.', path: ['about'] });
  }
  // Signup location is mandatory and real: nearest-first
  // discovery and distance start from these coordinates.
  if (!isRealCoordinatePair(data.lat, data.lng)) {
    ctx.addIssue({ code: 'custom', message: REAL_COORDINATES_MESSAGE, path: ['lat'] });
  }
  if (!data.address?.trim()) {
    ctx.addIssue({ code: 'custom', message: 'address is required.', path: ['address'] });
  }
  if (data.priceMin === undefined || data.priceMax === undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'priceMin and priceMax are required.',
      path: ['priceMin'],
    });
  }
});
