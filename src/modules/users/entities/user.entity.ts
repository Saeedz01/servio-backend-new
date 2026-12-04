import type { Provider, Role, User, UserStatus } from '@prisma/client';

// What the API returns for a user. The password hash is NEVER included.
// lastStrikeResetAt stays internal and is never exposed here.
export interface UserEntity {
  id: string;
  name: string;
  phone: string;
  role: string;
  status: UserStatus;
  profilePic: string | null;
  // Id of the provider row for provider users, so the frontend can
  // create and manage that provider's services. Null otherwise.
  providerId: string | null;
  // Strike suspension window (see SuspensionService). Null when
  // the user is not currently suspended by approved reports.
  suspendedUntil: Date | null;
  // True only for a seeker whose suspendedUntil is still in the
  // future. Providers and admins are always false, even if a
  // suspendedUntil value were somehow present on their row.
  isSuspended: boolean;
  createdAt: Date;
  updatedAt: Date;
}

type UserRow = User & { role: Role; provider: Provider | null };

// Converts a database row (with its role and provider loaded) into the
// shape the API returns.
export function toUserEntity(user: UserRow): UserEntity {
  const suspendedUntil = user.suspendedUntil ?? null;
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    role: user.role.role,
    status: user.status,
    profilePic: user.provider?.profilePic ?? null,
    providerId: user.provider?.id ?? null,
    suspendedUntil,
    isSuspended:
      user.role.role === 'seeker' && suspendedUntil !== null && suspendedUntil.getTime() > Date.now(),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
