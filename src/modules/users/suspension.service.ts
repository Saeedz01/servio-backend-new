import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { Prisma, type User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  DEFAULT_SUSPENSION_DURATION_DAYS,
  SettingsService,
} from '../settings/settings.service.js';
import {
  SUSPENSION_APPLIED_REASON,
  SUSPENSION_EXPIRED_REASON,
} from './entities/suspension-history.entity.js';

// How many APPROVED reports suspend a seeker. FIXED at 3 by
// decision: it is deliberately NOT admin-configurable, so it
// stays a constant and never appears in PlatformSettings.
// SUSPENSION_DAYS is only the fallback default for the
// configured suspensionDurationDays (used when no settings row
// exists); the live value always comes from SettingsService.
export const STRIKE_LIMIT = 3;
export const SUSPENSION_DAYS = DEFAULT_SUSPENSION_DURATION_DAYS;

// The smallest user shape the strike logic needs. Callers pass the
// user row they already loaded (login, a gate, or the review
// transaction); no extra read is needed to check expiry.
export interface SuspensionUser {
  id: string;
  suspendedUntil: Date | null;
  lastStrikeResetAt: Date | null;
}

// The data a login denial carries, so the client can show why the
// account is closed, when it reopens, and how long the current
// configured suspension lasts. durationDays is the CURRENT
// setting at denial time, not the snapshot applied to this
// suspension; approvedStrikes is the current strike count.
export interface SuspensionDenial {
  reason: 'STRIKE_SUSPENSION';
  suspendedUntil: Date;
  durationDays: number;
  approvedStrikes: number;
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
// same delegates used here.
//
// History: every suspension lifecycle event is recorded in
// suspension_history, in the same client/transaction as the
// change that caused it (see applyExpiryReset and
// evaluateAfterApproval). Manual status toggles are never
// recorded; early removal is recorded by UsersService.
@Injectable()
export class SuspensionService {
  private readonly settings: SettingsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() settings?: SettingsService,
  ) {
    // Optional so unit tests can construct the service with only
    // the Prisma mock; in the app the module always provides the
    // shared SettingsService. The fallback reads the same
    // database row through the same Prisma client, so it can
    // never hold different values from the shared instance.
    this.settings = settings ?? new SettingsService(prisma);
  }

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
  // client/transaction the caller passed in — and an EXPIRED
  // history row is recorded in that same client/transaction,
  // carrying the strike count from BEFORE the reset (counted
  // first, while the old window still applies) and the old
  // suspendedUntil. Idempotent: a second run finds
  // suspendedUntil already null and writes nothing, including
  // no second history row. Returns the (possibly updated) user
  // shape the caller passed.
  async applyExpiryReset(
    user: SuspensionUser,
    tx?: Prisma.TransactionClient,
  ): Promise<SuspensionUser> {
    if (!user.suspendedUntil || user.suspendedUntil.getTime() > Date.now()) {
      return user;
    }
    const expiredUntil = user.suspendedUntil;
    const client = this.client(tx);
    const approvedStrikes = await this.countStrikes(user.id, tx);
    await client.user.update({
      where: { id: user.id },
      data: { suspendedUntil: null, lastStrikeResetAt: expiredUntil },
    });
    await client.suspensionHistory.create({
      data: {
        userId: user.id,
        action: 'EXPIRED',
        reason: SUSPENSION_EXPIRED_REASON,
        durationDays: null,
        approvedStrikes,
        suspendedUntil: expiredUntil,
        adminId: null,
        removedAt: null,
      },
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

  // The denial data for a strike-suspended login: null when the
  // user is not currently strike-suspended, so callers can check
  // without throwing. Short-circuits before any settings or
  // strike read when the user is not suspended, so providers,
  // admins and unsuspended seekers cost no extra reads. The
  // caller runs applyExpiryReset first, so an expired suspension
  // has already been cleared (and recorded) by the time this
  // runs.
  async suspensionDenial(
    user: SuspensionUser,
    roleName: string,
  ): Promise<SuspensionDenial | null> {
    if (!this.isSuspended(user, roleName) || !user.suspendedUntil) {
      return null;
    }
    const settings = await this.settings.getSettings();
    const approvedStrikes = await this.countStrikes(user.id);
    return {
      reason: 'STRIKE_SUSPENSION',
      suspendedUntil: user.suspendedUntil,
      durationDays: settings.suspensionDurationDays,
      approvedStrikes,
    };
  }

  // Run inside the report-review transaction, AFTER the report
  // row has been claimed as APPROVED: lock the reported user's
  // row first (so two concurrent reviews of reports about the
  // same seeker serialise here instead of both counting the
  // same strikes), re-read the user inside the transaction,
  // clear an expired suspension first (so its old strikes do
  // not count), count the strikes, and suspend for the
  // configured suspensionDurationDays when the count reaches
  // the limit, recording an APPLIED history row in the same
  // transaction with the applied duration snapshot, the strike
  // count, the suspension end and the reviewing admin. Further
  // approvals while a suspension is still active do NOT extend
  // it: the write only happens when no active suspension
  // remains. Returns the user row, or null when the user no
  // longer exists.
  //
  // CONCURRENCY LIMIT, stated honestly: the row lock and the
  // in-transaction claim (see ReportsService.review) make
  // concurrent reviews safe at the application level, but this
  // has only been exercised with mocks — no live database is
  // reachable from this environment, so the lock and the claim
  // still need Saeed's machine check against a real database
  // before concurrent-review behaviour is claimed as proven.
  async evaluateAfterApproval(
    userId: string,
    tx: Prisma.TransactionClient,
    adminId?: string | null,
  ): Promise<User | null> {
    // Serialize concurrent reviews about the same seeker: the
    // lock is held until this transaction commits or rolls back.
    await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${userId}::uuid FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) {
      return null;
    }
    const current = await this.applyExpiryReset(user, tx);
    const strikes = await this.countStrikes(userId, tx);
    const activeSuspension =
      current.suspendedUntil !== null && current.suspendedUntil.getTime() > Date.now();
    if (strikes >= STRIKE_LIMIT && !activeSuspension) {
      const settings = await this.settings.getSettings(tx);
      const suspendedUntil = new Date(
        Date.now() + settings.suspensionDurationDays * 24 * 60 * 60 * 1000,
      );
      const updated = await tx.user.update({
        where: { id: userId },
        data: { suspendedUntil },
      });
      await tx.suspensionHistory.create({
        data: {
          userId,
          action: 'APPLIED',
          reason: SUSPENSION_APPLIED_REASON,
          durationDays: settings.suspensionDurationDays,
          approvedStrikes: strikes,
          suspendedUntil,
          adminId: adminId ?? null,
          removedAt: null,
        },
      });
      return updated;
    }
    return user;
  }

  private client(tx?: Prisma.TransactionClient): Prisma.TransactionClient {
    return tx ?? (this.prisma as unknown as Prisma.TransactionClient);
  }
}
