import { z } from 'zod';

// What a provider must send to report a seeker. reporterId is the
// PROVIDER row id (providers.id), matching Bid.providerId and
// Review.providerId; reportedUserId is the seeker USER id.
// description is free text; evidenceUrl is one piece of evidence —
// either a compressed image data URL (the services photo pattern)
// or an http(s) link — capped at 2,000,000 characters so a request
// stays well inside the 10mb JSON body limit in main.ts.
// A SERVICE_REQUEST report must name the booking (service request)
// it is about; a SEEKER report must not name one. The service
// enforces the same rules again, since service tests bypass Zod.
const evidenceUrlSchema = z
  .string()
  .max(2_000_000, 'evidenceUrl must be at most 2000000 characters.')
  .refine(
    (value) =>
      (value.startsWith('data:image/') && value.includes(';base64,')) ||
      value.startsWith('http://') ||
      value.startsWith('https://'),
    { message: 'evidenceUrl must be a data:image/*;base64 URL or an http(s) URL.' },
  );

export const createReportSchema = z
  .object({
    reporterId: z.string().uuid('reporterId must be a UUID.'),
    reportedUserId: z.string().uuid('reportedUserId must be a UUID.'),
    reason: z.enum([
      'INAPPROPRIATE_BEHAVIOR',
      'FAKE_INFORMATION',
      'ABUSIVE_LANGUAGE',
      'FRAUD',
      'OTHER',
    ]),
    description: z
      .string()
      .trim()
      .min(1, 'Description is required.')
      .max(1000, 'Description must be at most 1000 characters.'),
    evidenceUrl: evidenceUrlSchema.optional(),
    targetType: z.enum(['SEEKER', 'SERVICE_REQUEST']).default('SEEKER'),
    serviceRequestId: z.string().uuid('serviceRequestId must be a UUID.').optional(),
  })
  .superRefine((dto, ctx) => {
    if (dto.targetType === 'SERVICE_REQUEST' && !dto.serviceRequestId) {
      ctx.addIssue({
        code: 'custom',
        message: 'serviceRequestId is required when targetType is SERVICE_REQUEST.',
      });
    }
    if (dto.targetType === 'SEEKER' && dto.serviceRequestId) {
      ctx.addIssue({
        code: 'custom',
        message: 'serviceRequestId must be omitted when targetType is SEEKER.',
      });
    }
  });

export type CreateReportDto = z.infer<typeof createReportSchema>;
