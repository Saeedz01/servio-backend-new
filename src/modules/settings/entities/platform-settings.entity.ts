import type { PlatformSettings } from '@prisma/client';

// What the API returns for the platform settings: the two
// admin-configurable durations, plus who last changed them and
// when. When no settings row exists yet, the in-code defaults
// are returned with updatedAt / updatedBy null (see
// SettingsService.getSettings) — the API never invents a row.
export interface PlatformSettingsEntity {
  suspensionDurationDays: number;
  contactVisibilityDays: number;
  updatedAt: Date | null;
  updatedBy: string | null;
}

// Converts a PlatformSettings row — or null, when no row exists —
// into the shape the API returns.
export function toPlatformSettingsEntity(
  row: PlatformSettings | null,
  defaults: { suspensionDurationDays: number; contactVisibilityDays: number },
): PlatformSettingsEntity {
  if (!row) {
    return {
      suspensionDurationDays: defaults.suspensionDurationDays,
      contactVisibilityDays: defaults.contactVisibilityDays,
      updatedAt: null,
      updatedBy: null,
    };
  }
  return {
    suspensionDurationDays: row.suspensionDurationDays,
    contactVisibilityDays: row.contactVisibilityDays,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}
