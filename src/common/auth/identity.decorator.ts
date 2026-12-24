import { SetMetadata } from '@nestjs/common';
import type { AppRole } from './auth-user.js';

// Identity comes from the access token, never from the request.
//
// Many request bodies and queries carry the acting user's id
// (seekerId, providerId, adminId, senderId, …) because the API
// predates authentication. Instead of trusting those values, a route
// declares which fields are the caller's identity and the global
// IdentityInterceptor overwrites them from the token BEFORE
// validation runs. Whatever the client sent for those fields is
// discarded, so a caller can never act as someone else.
//
// A rule is either one source for every role, or a per-role map:
//   'userId'      → the caller's users.id
//   'providerId'  → the caller's providers.id (403 if not a provider)
//   'keep'        → leave the client's value (e.g. an admin filtering
//                   by any user); a role missing from the map gets the
//                   field removed.
export type IdentitySource = 'userId' | 'providerId';
export type IdentityRule = IdentitySource | Partial<Record<AppRole, IdentitySource | 'keep'>>;

export interface IdentityOptions {
  body?: Record<string, IdentityRule>;
  query?: Record<string, IdentityRule>;
}

export const IDENTITY_KEY = 'servio:identity';
export const ROLES_KEY = 'servio:roles';

export const Identity = (options: IdentityOptions) => SetMetadata(IDENTITY_KEY, options);

/** Only callers with one of these roles may use the route (403 otherwise). */
export const RequireRole = (...roles: AppRole[]) => SetMetadata(ROLES_KEY, roles);
