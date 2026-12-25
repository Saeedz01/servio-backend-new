import { z } from 'zod';
import { isRealCoordinatePair, latitudeSchema, longitudeSchema, REAL_COORDINATES_MESSAGE } from '../../../common/field-schemas.js';
import { MAX_TRAVEL_KM } from '../../matching/geo.js';
import { MAX_WORK_AREAS } from '../../matching/matching.service.js';

// The body for PUT /providers/:providerId/work-areas: the provider's
// whole list of other cities or towns they will travel to for work
// (besides home). An empty list removes them all.
const workAreaSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the city or area.').max(80),
    lat: latitudeSchema,
    lng: longitudeSchema,
    radiusKm: z.coerce.number().int().min(1).max(MAX_TRAVEL_KM, `At most ${MAX_TRAVEL_KM} km.`),
  })
  .refine((a) => isRealCoordinatePair(a.lat, a.lng), { message: REAL_COORDINATES_MESSAGE });

export const replaceWorkAreasSchema = z.object({
  areas: z.array(workAreaSchema).max(MAX_WORK_AREAS, `At most ${MAX_WORK_AREAS} other areas.`),
});

export type ReplaceWorkAreasDto = z.infer<typeof replaceWorkAreasSchema>;
