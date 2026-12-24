import { z } from 'zod';

export const createTopUpSchema = z.object({
  // Injected from the access token.
  providerId: z.string().uuid(),
  packId: z.string().trim().min(1).max(30),
  method: z.enum(['JAZZCASH', 'EASYPAISA', 'BANK_TRANSFER']),
  // The transaction ID (TID) from the JazzCash/Easypaisa SMS or bank slip.
  reference: z
    .string()
    .trim()
    .min(6, 'Enter the transaction ID from your payment SMS.')
    .max(40)
    .regex(/^[A-Za-z0-9-]+$/, 'Transaction ID may only contain letters, digits and dashes.')
    .transform((v) => v.toUpperCase()),
});
export type CreateTopUpDto = z.infer<typeof createTopUpSchema>;

export const reviewTopUpSchema = z.object({
  adminId: z.string().uuid(),
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().max(500).optional(),
});
export type ReviewTopUpDto = z.infer<typeof reviewTopUpSchema>;

export const listTopUpsSchema = z.object({
  providerId: z.string().uuid().optional(),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type ListTopUpsQuery = z.infer<typeof listTopUpsSchema>;

export const adjustCoinsSchema = z.object({
  adminId: z.string().uuid(),
  delta: z
    .number()
    .int()
    .refine((v) => v !== 0, 'delta cannot be 0.')
    .refine((v) => Math.abs(v) <= 100_000, 'delta is too large.'),
  note: z.string().trim().min(3, 'Say why (min 3 characters).').max(500),
});
export type AdjustCoinsDto = z.infer<typeof adjustCoinsSchema>;

export const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type HistoryQuery = z.infer<typeof historyQuerySchema>;
