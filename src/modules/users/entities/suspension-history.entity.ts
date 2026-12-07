import type { SuspensionHistory, SuspensionHistoryAction } from '@prisma/client';

// Reason strings recorded on suspension history rows. They are
// fixed strings, not free text, so history can be filtered on them.
export const SUSPENSION_APPLIED_REASON = 'AUTOMATIC_SUSPENSION_3_STRIKES';
export const SUSPENSION_EXPIRED_REASON = 'SUSPENSION_EXPIRED';
export const SUSPENSION_REMOVED_EARLY_REASON = 'SUSPENSION_REMOVED_EARLY';

// What the API returns for one suspension history row. Only
// strike suspensions are recorded here — manual UserStatus
// toggles never appear. durationDays is the snapshot applied at
// the time; later settings changes never alter existing rows.
export interface SuspensionHistoryEntity {
  id: string;
  userId: string;
  action: SuspensionHistoryAction;
  reason: string;
  durationDays: number | null;
  approvedStrikes: number | null;
  suspendedUntil: Date | null;
  adminId: string | null;
  removedAt: Date | null;
  createdAt: Date;
}

export function toSuspensionHistoryEntity(row: SuspensionHistory): SuspensionHistoryEntity {
  return {
    id: row.id,
    userId: row.userId,
    action: row.action,
    reason: row.reason,
    durationDays: row.durationDays,
    approvedStrikes: row.approvedStrikes,
    suspendedUntil: row.suspendedUntil,
    adminId: row.adminId,
    removedAt: row.removedAt,
    createdAt: row.createdAt,
  };
}
