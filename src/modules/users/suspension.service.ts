import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, type User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';

// How many APPROVED reports suspend a seeker, and for how long.
// Named constants, not magic numbers: the report-review flow and
// the tests both read these.
export const STRIKE_LIMIT = 3;
export const SUSPENSION_DAYS = 7;

// The smallest user shape the strike logic needs. Callers pass the
// user row they already loaded (login, a gate, or the review
// transaction); no extra read is needed to check expiry.
export interface SuspensionUser {
  id: string;
  suspendedUntil: Date | null;
  lastStrikeResetAt: Date | null;
}

// The one place strike / suspension logic lives. Login, report
// review and every enforcement gate call these methods — no other
// code path may write suspendedUntil / lastStrikeResetAt, and no
// gate may copy this logic inline.
//
// There is NO cron job: expiry is applied lazily, the first time
// the user is seen after suspendedUntil passes (login, a gated
// write, or the next report approval). Until then the stored
// suspendedUntil stays in the past and every check treats it as
// expired, so nothing can slip through between cron runs —
// because there are no runs to miss.
//
// Methods take an optional transaction client. Inside the report
// review transaction the caller passes `tx`, so the re-read, the
// reset, the count and the suspension write all see the same
// snapshot. Outside a transaction the shared PrismaService is
// used instead. The cast below is the only place the two client
// shapes meet: PrismaService and a transaction client expose the
// same user / userReport delegates used here.
@Injectable()
export class SuspensionService {
  constructor(private readonly prisma: PrismaService) {}

  // How many strikes the user currently has: APPROVED reports
  // reviewed after the last reset. PENDING and REJECTED reports
  // never count, and reports approved before lastStrikeResetAt
  // (the end of a previous, expired suspension) never count
  // again. A null lastStrikeResetAt means "count them all".
  async countStrikes(userId: string, tx?: Prisma.TransactionClient): Promise<number> {
    const client = this.client(tx);
    const user = await client.user.findUnique({
      where: { id: userId },
      select: { lastStrikeResetAt: true },
    });
    const resetAt = user?.lastStrikeResetAt ?? null;
    return client.userReport.count({
      where: {
        reportedUserId: userId,
        status: 'APPROVED',
        ...(resetAt ? { reviewedAt: { gt: resetAt } } : {}),
      },
    });
  }

  // Clear an expired suspension. If suspendedUntil is set and in
  // the past, the counting window restarts at the old
  // suspendedUntil and the suspension is cleared, in the same
  // client/transaction the caller passed in. Idempotent: a second
  // run finds suspendedUntil already null and writes nothing.
  // Returns the (possibly updated) user shape the caller passed.
  async applyExpiryReset(
    user: SuspensionUser,
    tx?: Prisma.TransactionClient,
  ): Promise<SuspensionUser> {
    if (!user.suspendedUntil || user.suspendedUntil.getTime() > Date.now()) {
      return user;
    }
    const expiredUntil = user.suspendedUntil;
    await this.client(tx).user.update({
      where: { id: user.id },
      data: { suspendedUntil: null, lastStrikeResetAt: expiredUntil },
    });
    return { ...user, suspendedUntil: null, lastStrikeResetAt: expiredUntil };
  }

  // Pure check: only seekers are ever strike-suspended. A
  // provider or admin is never suspended by this system, even if
  // a suspendedUntil value were somehow present on their row.
  isSuspended(user: SuspensionUser, roleName: string): boolean {
    return (
      roleName === 'seeker' &&
      user.suspendedUntil !== null &&
      user.suspendedUntil.getTime() > Date.now()
    );
  }

  // The gate every seeker write runs: throw a 403 carrying the
  // suspension end time, so the client can show when the account
  // opens again. The caller runs applyExpiryReset first.
  assertNotSuspended(user: SuspensionUser, roleName: string): void {
    if (this.isSuspended(user, roleName)) {
      throw new ForbiddenException({
        message: 'This account is suspended because of approved reports.',
        suspendedUntil: user.suspendedUntil?.toISOString() ?? null,
      });
    }
  }

  // Run inside the report-review transaction, AFTER the report
  // row has been updated to APPROVED: re-read the user inside the
  // transaction, clear an expired suspension first (so its old
  // strikes do not count), count the strikes, and suspend for 7
  // days when the count reaches the limit. Further approvals
  // while a suspension is still active do NOT extend it: the
  // write only happens when no active suspension remains.
  // Returns the user row, or null when the user no longer exists.
  async evaluateAfterApproval(
    userId: string,
    tx: Prisma.TransactionClient,
  ): Promise<User | null> {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) {
      return null;
    }
    const current = await this.applyExpiryReset(user, tx);
    const strikes = await this.countStrikes(userId, tx);
    const activeSuspension =
      current.suspendedUntil !== null && current.suspendedUntil.getTime() > Date.now();
    if (strikes >= STRIKE_LIMIT && !activeSuspension) {
      return tx.user.update({
        where: { id: userId },
        data: { suspendedUntil: new Date(Date.now() + SUSPENSION_DAYS * 24 * 60 * 60 * 1000) },
      });
    }
    return user;
  }

  private client(tx?: Prisma.TransactionClient): Prisma.TransactionClient {
    return tx ?? (this.prisma as unknown as Prisma.TransactionClient);
  }
}
