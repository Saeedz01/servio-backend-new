// The signed-in caller, as every guarded route sees it. Built by
// JwtAuthProvider from the database on each request, so a role
// change, suspension or deletion takes effect at once instead of
// waiting for the access token to expire.
export type AppRole = 'admin' | 'seeker' | 'provider';

export interface AuthUser {
  id: string;
  role: AppRole;
  /** providers.id for a provider, else null. */
  providerId: string | null;
  name: string;
  phone: string;
  status: 'ACTIVE' | 'SUSPENDED';
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}

/** True for an admin, or for the user who owns the record. */
export function isSelfOrAdmin(actor: AuthUser, ownerUserId: string): boolean {
  return actor.role === 'admin' || actor.id === ownerUserId;
}
