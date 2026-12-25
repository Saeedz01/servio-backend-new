import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AppRole, AuthUser } from '../../common/auth/auth-user.js';

// Verifies `Authorization: Bearer <access token>` (and socket.io's
// handshake.auth.token) and loads the caller fresh from the
// database, so deleted users are rejected at once.
@Injectable()
export class JwtAuthProvider extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly prisma: PrismaService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  async validate({ sub }: JwtClaims): Promise<AuthUser | null> {
    if (typeof sub !== 'string' || !sub) return null;
    return loadAuthUser(this.prisma, sub);
  }
}

export async function loadAuthUser(prisma: PrismaService, userId: string): Promise<AuthUser | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      phone: true,
      status: true,
      role: { select: { role: true } },
      provider: { select: { id: true } },
    },
  });
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    status: user.status,
    role: user.role.role as AppRole,
    providerId: user.provider?.id ?? null,
  };
}
