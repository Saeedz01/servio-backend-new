import { z } from 'zod';
import { pkMobileSchema } from '../../../common/phone.js';
import {
  providerListingRequiredSchema,
  serviceProfileAssignmentsSchema,
} from '../../provider-services/dto/service-profile-assignment.dto.js';

const otpCode = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.');
const password = z.string().min(6, 'Password must be at least 6 characters.').max(128);
const name = z.string().trim().min(1, 'Name is required.').max(80, 'Name is too long.');

export const requestOtpSchema = z.object({
  phone: pkMobileSchema,
  purpose: z.enum(['SIGNUP', 'LOGIN', 'RESET']),
});
export type RequestOtpDto = z.infer<typeof requestOtpSchema>;

// Public signup: seekers and providers only. Admins are created by
// an existing admin or the seed, never through this endpoint.
export const signupSchema = z
  .object({
    phone: pkMobileSchema,
    otp: otpCode,
    name,
    password,
    role: z.enum(['seeker', 'provider']).default('seeker'),
    profilePic: z.string().max(400_000).optional(),
    serviceProfile: z.object({ assignments: serviceProfileAssignmentsSchema }).optional(),
    providerListing: providerListingRequiredSchema.optional(),
  })
  .refine((d) => !d.serviceProfile || d.role === 'provider', 'serviceProfile is only allowed for providers.')
  .refine((d) => !d.providerListing || d.role === 'provider', 'providerListing is only allowed for providers.')
  .refine((d) => !d.serviceProfile || !!d.providerListing, 'providerListing is required with serviceProfile.');
export type SignupDto = z.infer<typeof signupSchema>;

export const passwordLoginSchema = z.object({ phone: pkMobileSchema, password: z.string().min(1).max(128) });
export type PasswordLoginDto = z.infer<typeof passwordLoginSchema>;

export const otpLoginSchema = z.object({ phone: pkMobileSchema, otp: otpCode });
export type OtpLoginDto = z.infer<typeof otpLoginSchema>;

export const resetPasswordSchema = z.object({ phone: pkMobileSchema, otp: otpCode, password });
export type ResetPasswordDto = z.infer<typeof resetPasswordSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(10).max(4096) });
export type RefreshDto = z.infer<typeof refreshSchema>;
