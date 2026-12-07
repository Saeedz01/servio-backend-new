import type { PlatformSettings } from '@prisma/client';

// What the API returns for the platform settings: the two
// admin-configurable durations, the two provider service-profile
// subcategory limits, plus who last changed them and when. When
// no settings row exists yet, the in-code defaults are returned
// with updatedAt / updatedBy null (see
// SettingsService.getSettings) — the API never invents a row.
export interface PlatformSettingsEntity {
  suspensionDurationDays: number;
  contactVisibilityDays: number;
  maxPrimarySubcategories: number;
  maxSecondarySubcategories: number;
  updatedAt: Date | null;
  updatedBy: string | null;
}

// Converts a PlatformSettings row — or null, when no row exists —
// into the shape the API returns. The limit fields fall back to
// the defaults when a row predates them (a row written before
// the limits columns existed, or a test double without them).
export function toPlatformSettingsEntity(
  row: PlatformSettings | null,
  defaults: {
    suspensionDurationDays: number;
    contactVisibilityDays: number;
    maxPrimarySubcategories: number;
    maxSecondarySubcategories: number;
  },
): PlatformSettingsEntity {
  if (!row) {
    return {
      suspensionDurationDays: defaults.suspensionDurationDays,
      contactVisibilityDays: defaults.contactVisibilityDays,
      maxPrimarySubcategories: defaults.maxPrimarySubcategories,
      maxSecondarySubcategories: defaults.maxSecondarySubcategories,
      updatedAt: null,
      updatedBy: null,
    };
  }
  return {
    suspensionDurationDays: row.suspensionDurationDays,
    contactVisibilityDays: row.contactVisibilityDays,
    maxPrimarySubcategories: row.maxPrimarySubcategories ?? defaults.maxPrimarySubcategories,
    maxSecondarySubcategories:
      row.maxSecondarySubcategories ?? defaults.maxSecondarySubcategories,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}
