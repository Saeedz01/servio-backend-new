import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { GetSettingsQuery } from './dto/get-settings.dto.js';
import type { UpdateSettingsDto } from './dto/update-settings.dto.js';
import {
  toPlatformSettingsEntity,
  type PlatformSettingsEntity,
} from './entities/platform-settings.entity.js';

// The single settings row's key, and the defaults used when no row
// exists yet (and seeded by prisma/seed.ts). The strike threshold
// is NOT here: it is fixed at 3 (SuspensionService.STRIKE_LIMIT)
// and is deliberately not admin-configurable.
export const PLATFORM_SETTINGS_KEY = 'platform';
export const DEFAULT_SUSPENSION_DURATION_DAYS = 7;
export const DEFAULT_CONTACT_VISIBILITY_DAYS = 30;

export interface PlatformSettingsValues {
  suspensionDurationDays: number;
  contactVisibilityDays: number;
  updatedAt: Date | null;
  updatedBy: string | null;
}

const DEFAULTS = {
  suspensionDurationDays: DEFAULT_SUSPENSION_DURATION_DAYS,
  contactVisibilityDays: DEFAULT_CONTACT_VISIBILITY_DAYS,
};

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  // Read the single settings row. If no row exists, the in-code
  // defaults are returned WITHOUT creating a row: callers inside
  // a request transaction must never write settings as a side
  // effect of reading them, and a missing row is a normal state
  // before the seed has run. Accepts an optional transaction
  // client so unlock / review transactions read the settings in
  // the same snapshot as the rest of their work.
  async getSettings(tx?: Prisma.TransactionClient): Promise<PlatformSettingsValues> {
    const row = await this.client(tx).platformSettings.findUnique({
      where: { key: PLATFORM_SETTINGS_KEY },
    });
    return toPlatformSettingsEntity(row, DEFAULTS);
  }

  // Admin read of the settings, for GET /platform-settings.
  async getForAdmin(query: GetSettingsQuery): Promise<PlatformSettingsEntity> {
    await this.requireAdmin(query.adminId);
    return this.getSettings();
  }

  // Admin update, for PATCH /platform-settings. Only the keys
  // present in the body are updated; absent keys are untouched,
  // and a body with neither settings key is a 400. When no row
  // exists yet, the row is created with the supplied values and
  // the defaults for any key not supplied. The durations are
  // validated here as well as in the Zod schema, so direct
  // service callers (and tests) get the same rejection.
  async updateSettings(dto: UpdateSettingsDto): Promise<PlatformSettingsEntity> {
    if (dto.suspensionDurationDays === undefined && dto.contactVisibilityDays === undefined) {
      throw new BadRequestException(
        'At least one of suspensionDurationDays and contactVisibilityDays is required.',
      );
    }
    this.assertValidDuration(dto.suspensionDurationDays, 'suspensionDurationDays');
    this.assertValidDuration(dto.contactVisibilityDays, 'contactVisibilityDays');
    await this.requireAdmin(dto.adminId);
    const data: Record<string, number | string> = { updatedBy: dto.adminId };
    if (dto.suspensionDurationDays !== undefined) {
      data.suspensionDurationDays = dto.suspensionDurationDays;
    }
    if (dto.contactVisibilityDays !== undefined) {
      data.contactVisibilityDays = dto.contactVisibilityDays;
    }
    const row = await this.prisma.platformSettings.upsert({
      where: { key: PLATFORM_SETTINGS_KEY },
      update: data,
      create: {
        key: PLATFORM_SETTINGS_KEY,
        suspensionDurationDays: dto.suspensionDurationDays ?? DEFAULT_SUSPENSION_DURATION_DAYS,
        contactVisibilityDays: dto.contactVisibilityDays ?? DEFAULT_CONTACT_VISIBILITY_DAYS,
        updatedBy: dto.adminId,
      },
    });
    return toPlatformSettingsEntity(row, DEFAULTS);
  }

  // A duration must be a positive safe integer, with no upper cap.
  // Anything else — empty, zero, negative, decimal, non-numeric,
  // unsafe — is a 400. `undefined` means "not supplied" and is
  // allowed here; the caller checks that at least one key came in.
  private assertValidDuration(value: unknown, field: string): void {
    if (value === undefined) {
      return;
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw new BadRequestException(`${field} must be a positive whole number of days.`);
    }
  }

  // The admin check shared by the read and update paths: the
  // caller-supplied adminId must name an existing user whose role
  // is admin. Anything else is a 403.
  //
  // CAVEAT — id-based identity, NOT authentication: there is no
  // auth layer (no JWT, no guard) anywhere in this backend, so
  // `adminId` is whatever the caller claims. Anyone who knows an
  // admin's id can pass this check. Real ownership needs an auth
  // layer that derives the caller from a verified token instead
  // of trusting a body field; until then this only stops casual /
  // accidental misuse. The same caveat covers the other modules'
  // admin checks.
  private async requireAdmin(adminId: string): Promise<void> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      include: { role: true },
    });
    if (!admin || admin.role.role !== 'admin') {
      throw new ForbiddenException('Only admins can access platform settings.');
    }
  }

  private client(tx?: Prisma.TransactionClient): Prisma.TransactionClient {
    return tx ?? (this.prisma as unknown as Prisma.TransactionClient);
  }
}
