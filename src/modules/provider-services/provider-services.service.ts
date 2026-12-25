import type { ReplaceWorkAreasDto } from './dto/work-areas.dto.js';
import { maskContacts } from '../../common/contact-screening.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, type ProviderService } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { ReplaceServiceProfileDto } from './dto/replace-service-profile.dto.js';
import type { ServiceProfileAssignmentDto } from './dto/service-profile-assignment.dto.js';
import type { UpdateProviderServiceDto } from './dto/update-provider-service.dto.js';
import type { ListSubcategoriesQuery } from './dto/list-subcategories.dto.js';
import {
  toProviderServiceEntity,
  type ProviderServiceEntity,
  type ProviderServiceSubcategorySummary,
  type ServiceProfileEntity,
} from './entities/provider-service.entity.js';
import {
  toServiceSubcategoryEntity,
  type ServiceSubcategoryEntity,
} from './entities/service-subcategory.entity.js';

// One provider_services row per (provider x main category): this
// table IS the category-assignment table, and subcategoryIds
// (an array, not a join table) is the denormalised assignment
// of subcategories under the row's main category. Array
// elements cannot carry a foreign key, so every write below
// validates, in one transaction: the category exists, every
// subcategory id exists, every subcategory belongs to the
// row's main category, no duplicates, at least one
// subcategory per row, 1–3 rows, exactly one primary, and the
// admin subcategory limits read in the same transaction.
// Unique violations (a duplicate category assignment, or a
// second primary winning a race) are the database backstop and
// surface as 409s.
@Injectable()
export class ProviderServicesService {
  private readonly settings: SettingsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() settings?: SettingsService,
  ) {
    // Optional so unit tests can construct the service with only
    // the Prisma mock; in the app the module always provides the
    // shared SettingsService. The fallback uses the same Prisma
    // client, so the limits are still read from the one row.
    this.settings = settings ?? new SettingsService(prisma);
  }

  // Read-only: subcategories are seed-managed, like the main
  // categories. An unknown mainCategoryId matches nothing.
  async listSubcategories(
    query: ListSubcategoriesQuery,
  ): Promise<ServiceSubcategoryEntity[]> {
    const rows = await this.prisma.serviceSubcategory.findMany({
      where: { mainCategoryId: query.mainCategoryId },
      orderBy: { name: 'asc' },
    });
    return rows.map(toServiceSubcategoryEntity);
  }

  async findOneSubcategory(id: string): Promise<ServiceSubcategoryEntity> {
    const row = await this.prisma.serviceSubcategory.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException(`Service subcategory "${id}" was not found.`);
    }
    return toServiceSubcategoryEntity(row);
  }

  // Public limits for the onboarding flow: no adminId is needed
  // (GET /platform-settings stays admin-only). When no settings
  // row exists the in-code defaults (10 / 5) apply.
  async getLimits(): Promise<{
    maxPrimarySubcategories: number;
    maxSecondarySubcategories: number;
  }> {
    const settings = await this.settings.getSettings();
    return {
      maxPrimarySubcategories: settings.maxPrimarySubcategories,
      maxSecondarySubcategories: settings.maxSecondarySubcategories,
    };
  }

  // A provider's whole service profile: every provider_services
  // row, primary first, then in creation order, with the
  // subcategory ids resolved to id + name.
  async getServiceProfile(providerId: string): Promise<ServiceProfileEntity> {
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${providerId}" was not found.`);
    }
    const rows = await this.prisma.providerService.findMany({
      where: { providerId },
      orderBy: { createdAt: 'asc' },
    });
    const assignments = await this.toEntities(rows);
    assignments.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
    return { providerId, assignments };
  }

  // Bulk replace of a provider's profile, in ONE transaction.
  // Rows present in the body are updated in place (keeping
  // their id, so linked services stay linked) or created; rows
  // absent from the body are deleted ONLY when no service links
  // to them — a linked absent row is kept as-is (and, when it
  // was the primary, its services are re-linked to the new
  // primary below). The returned set is the provider's full
  // set afterwards, so it can include a kept absent row.
  async replaceServiceProfile(
    providerId: string,
    dto: ReplaceServiceProfileDto,
  ): Promise<ServiceProfileEntity> {
    const assignments = dto.assignments;
    this.assertAssignmentShape(assignments);
    // Reads/validation BEFORE the interactive transaction: on
    // Vercel serverless + Neon each query is a round trip, and
    // doing them inside the default 5s transaction window
    // expired it mid-write (P2028, live 25 Dec 2026). Only
    // writes stay inside, with a wider window as backstop.
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${providerId}" was not found.`);
    }
    await this.assertAssignmentsExist(this.client(), assignments);
    const settings = await this.settings.getSettings(this.client());
    this.assertSubcategoryLimits(assignments, settings);
    const existing = await this.prisma.providerService.findMany({
      where: { providerId },
      orderBy: { createdAt: 'asc' },
    });
    const oldPrimary = existing.find((row) => row.isPrimary);
    const services = await this.prisma.service.findMany({
      where: { providerId },
      select: { id: true, categoryId: true, providerServiceId: true },
    });
    try {
      await this.prisma.$transaction(async (tx) => {
        const linkedRowIds = new Set(
          services
            .map((service) => service.providerServiceId)
            .filter((id): id is string => id !== null),
        );
        // Demote every primary FIRST: the one-primary-per-
        // provider partial unique index is not deferrable, so
        // promoting before demoting would violate it mid-
        // transaction even though the final state is valid.
        await tx.providerService.updateMany({
          where: { providerId, isPrimary: true },
          data: { isPrimary: false },
        });
        // Delete absent rows with no linked service. Linked
        // absent rows survive (kept as-is); unlinked absent
        // rows are gone.
        const incomingCategoryIds = new Set(assignments.map((a) => a.categoryId));
        const deletable = existing.filter(
          (row) => !incomingCategoryIds.has(row.categoryId) && !linkedRowIds.has(row.id),
        );
        if (deletable.length > 0) {
          await tx.providerService.deleteMany({
            where: { id: { in: deletable.map((row) => row.id) } },
          });
        }
        // Upsert the incoming rows, in the body's order.
        const existingByCategory = new Map(existing.map((row) => [row.categoryId, row]));
        let newPrimary: ProviderService | undefined;
        for (const assignment of assignments) {
          const previous = existingByCategory.get(assignment.categoryId);
          const row = previous
            ? await tx.providerService.update({
                where: { id: previous.id },
                data: {
                  subcategoryIds: assignment.subcategoryIds,
                  isPrimary: assignment.isPrimary,
                  ...(assignment.experience !== undefined
                    ? { experience: assignment.experience }
                    : {}),
                },
              })
            : await tx.providerService.create({
                data: {
                  providerId,
                  categoryId: assignment.categoryId,
                  subcategoryIds: assignment.subcategoryIds,
                  isPrimary: assignment.isPrimary,
                  experience: assignment.experience ?? 0,
                },
              });
          if (row.isPrimary) {
            newPrimary = row;
          }
        }
        // On a primary change, services attached to the old
        // primary profile row move to the new primary row —
        // providerServiceId AND categoryId together, so the
        // service keeps agreeing with its profile row. When the
        // primary row did not change (same row id), nothing
        // moves. When the old primary row was deleted above it
        // had no linked services by construction, so the
        // update matches nothing.
        if (oldPrimary && newPrimary && oldPrimary.id !== newPrimary.id) {
          await tx.service.updateMany({
            where: { providerServiceId: oldPrimary.id },
            data: { providerServiceId: newPrimary.id, categoryId: newPrimary.categoryId },
          });
        }
        if (newPrimary) {
          await this.syncPrimaryBookableService(tx, newPrimary);
        }
      }, { maxWait: 10000, timeout: 20000 });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          'A category assignment already exists for this provider, or another primary row was created at the same time.',
        );
      }
      throw error;
    }
    return this.getServiceProfile(providerId);
  }

  // Change one profile row: its subcategories, its primary
  // flag, or both. Promoting demotes the other rows in the
  // same transaction. Demoting the current primary with
  // isPrimary: false is rejected — a provider must always have
  // exactly one primary, and a demotion is what promoting
  // another row does.
  async updateProviderService(
    id: string,
    dto: UpdateProviderServiceDto,
  ): Promise<ProviderServiceEntity> {
    const row = await this.prisma.providerService.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException(`Provider service "${id}" was not found.`);
    }
    if (dto.subcategoryIds !== undefined) {
      this.assertSubcategoryIds(dto.subcategoryIds);
    }
    if (dto.isPrimary === false && row.isPrimary) {
      throw new BadRequestException(
        'The primary category cannot be demoted directly. Promote another category to primary instead.',
      );
    }
    // Validation reads before the transaction (P2028 guard,
    // same as replaceServiceProfile above).
    if (dto.subcategoryIds !== undefined) {
      await this.assertAssignmentsExist(this.client(), [
        {
          categoryId: row.categoryId,
          subcategoryIds: dto.subcategoryIds,
          isPrimary: false,
        },
      ]);
    }
    const settings = await this.settings.getSettings(this.client());
    const effectiveIsPrimary = dto.isPrimary ?? row.isPrimary;
    const effectiveIds = dto.subcategoryIds ?? row.subcategoryIds;
    const limit = effectiveIsPrimary
      ? settings.maxPrimarySubcategories
      : settings.maxSecondarySubcategories;
    if (effectiveIds.length > limit) {
      throw new BadRequestException(
        effectiveIsPrimary
          ? `The primary category can have at most ${limit} subcategories.`
          : `Each secondary category can have at most ${limit} subcategories.`,
      );
    }
    let updated: ProviderService;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        if (dto.isPrimary === true && !row.isPrimary) {
          await tx.providerService.updateMany({
            where: { providerId: row.providerId, isPrimary: true },
            data: { isPrimary: false },
          });
        }
        const updatedRow = await tx.providerService.update({
          where: { id },
          data: {
            ...(dto.subcategoryIds !== undefined
              ? { subcategoryIds: dto.subcategoryIds }
              : {}),
            ...(dto.isPrimary !== undefined ? { isPrimary: dto.isPrimary } : {}),
            ...(dto.experience !== undefined ? { experience: dto.experience } : {}),
          },
        });
        if (updatedRow.isPrimary) {
          await this.syncPrimaryBookableService(tx, updatedRow);
        }
        return updatedRow;
      }, { maxWait: 10000, timeout: 20000 });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          'Another primary row was created at the same time. Try again.',
        );
      }
      throw error;
    }
    const [entity] = await this.toEntities([updated]);
    return entity;
  }

  // A profile row with a linked service cannot be deleted:
  // delete the service first, or replace the profile (which
  // keeps linked rows). Returns the deleted row, matching the
  // other modules' remove() shape.
  async removeProviderService(id: string): Promise<ProviderServiceEntity> {
    const row = await this.prisma.providerService.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException(`Provider service "${id}" was not found.`);
    }
    const linkedCount = await this.prisma.service.count({ where: { providerServiceId: id } });
    if (linkedCount > 0) {
      throw new ConflictException(
        'This category assignment cannot be deleted while a service is linked to it.',
      );
    }
    await this.prisma.providerService.delete({ where: { id } });
    const [entity] = await this.toEntities([row]);
    return entity;
  }

  // Run profile assignment checks outside an interactive
  // transaction. Register calls this before opening the Neon
  // write TX so findMany/settings work do not burn the short
  // serverless transaction window (P2028 on Vercel).
  async validateAssignments(
    assignments: ServiceProfileAssignmentDto[],
  ): Promise<void> {
    this.assertAssignmentShape(assignments);
    await this.assertAssignmentsExist(this.prisma, assignments);
    const settings = await this.settings.getSettings();
    this.assertSubcategoryLimits(assignments, settings);
  }

  // Create a new provider's profile rows inside the caller's
  // transaction (used by UsersService.register, so a failed
  // profile write rolls the user, provider row and wallet back
  // with it). Validates exactly like the PUT path unless the
  // caller already ran validateAssignments().
  async createProfileRows(
    tx: Prisma.TransactionClient,
    providerId: string,
    assignments: ServiceProfileAssignmentDto[],
    options?: { alreadyValidated?: boolean },
  ): Promise<ProviderService[]> {
    if (!options?.alreadyValidated) {
      this.assertAssignmentShape(assignments);
      await this.assertAssignmentsExist(tx, assignments);
      const settings = await this.settings.getSettings(tx);
      this.assertSubcategoryLimits(assignments, settings);
    }
    try {
      const rows: ProviderService[] = [];
      for (const assignment of assignments) {
        rows.push(
          await tx.providerService.create({
            data: {
              providerId,
              categoryId: assignment.categoryId,
              subcategoryIds: assignment.subcategoryIds,
              isPrimary: assignment.isPrimary,
              experience: assignment.experience ?? 0,
            },
          }),
        );
      }
      const primary = rows.find((row) => row.isPrimary);
      if (primary) {
        await this.syncPrimaryBookableService(tx, primary);
      }
      return rows;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          'A category assignment already exists for this provider.',
        );
      }
      throw error;
    }
  }

  /** Public helper so UsersService can re-sync after provider listing edits. */
  async syncBookableFromProvider(
    tx: Prisma.TransactionClient,
    providerId: string,
  ): Promise<void> {
    const primary = await tx.providerService.findFirst({
      where: { providerId, isPrimary: true },
    });
    if (primary) {
      await this.syncPrimaryBookableService(tx, primary);
    }
  }

  // Pure shape rules: 1–3 assignments, exactly one primary, no
  // category twice, at least one subcategory per assignment, no
  // duplicate subcategory ids. Existence and limits are
  // checked separately, against the database and the settings.
  private assertAssignmentShape(assignments: ServiceProfileAssignmentDto[]): void {
    if (assignments.length < 1 || assignments.length > 3) {
      throw new BadRequestException('A service profile needs 1 to 3 category assignments.');
    }
    if (assignments.filter((a) => a.isPrimary).length !== 1) {
      throw new BadRequestException('Exactly one category assignment must be primary.');
    }
    const categoryIds = assignments.map((a) => a.categoryId);
    if (new Set(categoryIds).size !== categoryIds.length) {
      throw new BadRequestException('Each category may appear only once in a service profile.');
    }
    for (const assignment of assignments) {
      this.assertSubcategoryIds(assignment.subcategoryIds);
    }
  }

  private assertSubcategoryIds(subcategoryIds: string[]): void {
    if (subcategoryIds.length < 1) {
      throw new BadRequestException(
        'At least one subcategory is required for each category.',
      );
    }
    if (new Set(subcategoryIds).size !== subcategoryIds.length) {
      throw new BadRequestException('subcategoryIds must not contain duplicates.');
    }
  }

  // Database rules, inside the caller's transaction: every
  // category exists (404), every subcategory exists (404), and
  // every subcategory belongs to its row's main category (400).
  private async assertAssignmentsExist(
    tx: Prisma.TransactionClient,
    assignments: ServiceProfileAssignmentDto[],
  ): Promise<void> {
    const categoryIds = [...new Set(assignments.map((a) => a.categoryId))];
    const categories = await tx.serviceCategory.findMany({
      where: { id: { in: categoryIds } },
    });
    const foundCategoryIds = new Set(categories.map((category) => category.id));
    for (const categoryId of categoryIds) {
      if (!foundCategoryIds.has(categoryId)) {
        throw new NotFoundException(`Service category "${categoryId}" was not found.`);
      }
    }
    const subcategoryIds = [...new Set(assignments.flatMap((a) => a.subcategoryIds))];
    const subcategories = await tx.serviceSubcategory.findMany({
      where: { id: { in: subcategoryIds } },
    });
    const subcategoryById = new Map(subcategories.map((row) => [row.id, row]));
    for (const subcategoryId of subcategoryIds) {
      if (!subcategoryById.has(subcategoryId)) {
        throw new NotFoundException(`Service subcategory "${subcategoryId}" was not found.`);
      }
    }
    for (const assignment of assignments) {
      for (const subcategoryId of assignment.subcategoryIds) {
        const subcategory = subcategoryById.get(subcategoryId);
        if (subcategory && subcategory.mainCategoryId !== assignment.categoryId) {
          throw new BadRequestException(
            `Service subcategory "${subcategoryId}" does not belong to category "${assignment.categoryId}".`,
          );
        }
      }
    }
  }

  // Limit rules, against the settings read in the same
  // transaction: the primary row may hold up to
  // maxPrimarySubcategories, each secondary row up to
  // maxSecondarySubcategories. Limits are enforced at write
  // time only — changing them never rewrites existing rows.
  private assertSubcategoryLimits(
    assignments: ServiceProfileAssignmentDto[],
    settings: { maxPrimarySubcategories: number; maxSecondarySubcategories: number },
  ): void {
    for (const assignment of assignments) {
      const limit = assignment.isPrimary
        ? settings.maxPrimarySubcategories
        : settings.maxSecondarySubcategories;
      if (assignment.subcategoryIds.length > limit) {
        throw new BadRequestException(
          assignment.isPrimary
            ? `The primary category can have at most ${limit} subcategories.`
            : `Each secondary category can have at most ${limit} subcategories.`,
        );
      }
    }
  }

  // Keep the ONE bookable `services` row in sync with the provider
  // profile listing + primary category assignment.
  private async syncPrimaryBookableService(
    tx: Prisma.TransactionClient,
    primary: ProviderService,
  ): Promise<void> {
    const provider = await tx.provider.findUnique({ where: { id: primary.providerId } });
    if (!provider) return;
    // No area gate: every provider with a primary assignment gets
    // the ONE bookable ACTIVE services row, visible and bookable,
    // whether or not a location name has resolved yet.
    const category = await tx.serviceCategory.findUnique({ where: { id: primary.categoryId } });
    const title = category?.name ?? '';
    const availability =
      provider.availability && typeof provider.availability === 'object'
        ? (provider.availability as Prisma.InputJsonValue)
        : ({} as Prisma.InputJsonValue);
    const existing =
      (await tx.service.findFirst({
        where: { providerServiceId: primary.id },
      })) ??
      (await tx.service.findFirst({
        where: { providerId: primary.providerId },
        orderBy: { createdAt: 'asc' },
      }));
    // Prefer a compact image on the bookable row. Huge data-URL
    // gallery photos stay on provider.photos; embedding them here
    // during register doubles the TX payload and trips Neon P2028
    // on serverless.
    const firstPhoto = provider.photos?.[0] || provider.profilePic || '';
    const imageUrl =
      firstPhoto.startsWith('data:') && firstPhoto.length > 2048 ? '' : firstPhoto;
    const data = {
      title,
      description: provider.about ?? '',
      imageUrl,
      address: provider.address ?? '',
      lat: provider.lat ?? 0,
      lng: provider.lng ?? 0,
      locationName: provider.locationName ?? '',
      radiusKm: provider.travelRadiusKm ?? 15,
      // Bookable row keeps a single amount — use the range floor.
      priceAmount: provider.priceMin ?? 0,
      availability,
      status: 'ACTIVE' as const,
      categoryId: primary.categoryId,
      specialty: [] as string[],
      experience: primary.experience ?? 0,
      visitCharges: provider.visitCharges ?? 0,
      providerServiceId: primary.id,
    };
    if (existing) {
      await tx.service.update({ where: { id: existing.id }, data });
    } else {
      await tx.service.create({
        data: {
          providerId: primary.providerId,
          ...data,
        },
      });
    }
  }

  // Resolve subcategory ids to id + name for a set of rows.
  // Ids whose subcategory row no longer exists are omitted
  // from `subcategories` (the stored ids are untouched).
  private async toEntities(
    rows: ProviderService[],
    tx?: Prisma.TransactionClient,
  ): Promise<ProviderServiceEntity[]> {
    const ids = [...new Set(rows.flatMap((row) => row.subcategoryIds))];
    const subcategories: ProviderServiceSubcategorySummary[] =
      ids.length > 0
        ? await this.client(tx).serviceSubcategory.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true },
          })
        : [];
    const byId = new Map(
      subcategories.map((row) => [row.id, { id: row.id, name: row.name }]),
    );
    return rows.map((row) => toProviderServiceEntity(row, byId));
  }

  private client(tx?: Prisma.TransactionClient): Prisma.TransactionClient {
    return tx ?? (this.prisma as unknown as Prisma.TransactionClient);
  }

  /** Replace the provider's other work areas (cities they travel to). */
  async replaceWorkAreas(providerId: string, dto: ReplaceWorkAreasDto) {
    const exists = await this.prisma.provider.findUnique({ where: { id: providerId }, select: { id: true } });
    if (!exists) throw new NotFoundException('Provider not found.');
    const areas = dto.areas.map((a) => ({ name: maskContacts(a.name).trim(), lat: a.lat, lng: a.lng, radiusKm: a.radiusKm }));
    await this.prisma.$transaction([
      this.prisma.providerArea.deleteMany({ where: { providerId } }),
      this.prisma.providerArea.createMany({ data: areas.map((a) => ({ ...a, providerId })) }),
    ]);
    const rows = await this.prisma.providerArea.findMany({ where: { providerId }, orderBy: { createdAt: 'asc' } });
    return { areas: rows.map((a) => ({ id: a.id, name: a.name, lat: a.lat, lng: a.lng, radiusKm: a.radiusKm })) };
  }
}

// True when the error is a Prisma unique-constraint violation
// (P2002), whether raised by the real client or surfaced as a
// plain { code } object.
function isUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === 'P2002';
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );

}
