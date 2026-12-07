import { z } from 'zod';
import { serviceProfileAssignmentsSchema } from './service-profile-assignment.dto.js';

// The body for PUT /providers/:providerId/service-profile: the
// provider's whole new set of category assignments. Rows
// present here are upserted; rows absent here are deleted only
// when no service links to them (linked rows are kept — see
// ProviderServicesService.replaceServiceProfile).
export const replaceServiceProfileSchema = z.object({
  assignments: serviceProfileAssignmentsSchema,
});

export type ReplaceServiceProfileDto = z.infer<typeof replaceServiceProfileSchema>;
