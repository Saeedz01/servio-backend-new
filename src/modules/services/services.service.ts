import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { CreateServiceDto } from './dto/create-service.dto.js';
import type { UpdateServiceDto } from './dto/update-service.dto.js';
import type { ListServicesQuery } from './dto/list-services.dto.js';
import {
  toServiceEntity,
  type ServiceCategoryAssignment,
  type ServiceEntity,
} from './entities/service.entity.js';

// A provider has ONE service row: the service is the single
// profile row for the provider's primary category (the 1–3
// categories live on provider_services). This replaces the old
// 3-service cap for new creates. Providers created before this
// rule, who may hold 2–3 rows, keep them — they simply cannot
// add another one, since they already have at least one row.
const MAX_SERVICES_PER_PROVIDER = 1;

@Injectable()
export class ServicesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateServiceDto): Promise<ServiceEntity> {
    const provider = await this.prisma.provider.findUnique({ where: { id: dto.providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${dto.providerId}" was not found.`);
    }
    const category = await this.prisma.serviceCategory.findUnique({
      where: { id: dto.categoryId },
    });
    if (!category) {
      throw new NotFoundException(`Service category "${dto.categoryId}" was not found.`);
    }
    const area = await this.prisma.serviceArea.findUnique({ where: { id: dto.serviceAreaId } });
    if (!area) {
      throw new NotFoundException(`Service area "${dto.serviceAreaId}" was not found.`);
    }
    // When a profile link is given, the linked row must exist
    // and must agree with this service: same provider, same
    // category. A mismatched link is a 400; an unknown link
    // id is a 404, like the other reference checks above.
    if (dto.providerServiceId) {
      await this.assertProviderServiceLink(dto.providerServiceId, dto.providerId, dto.categoryId);
    }
    const existingCount = await this.prisma.service.count({
      where: { providerId: dto.providerId },
    });
    if (existingCount >= MAX_SERVICES_PER_PROVIDER) {
      throw new ConflictException('A provider can have only one service.');
    }
    const service = await this.prisma.service.create({
      data: {
        providerId: dto.providerId,
        title: await this.resolveTitle(dto.title, dto.categoryId),
        description: dto.description ?? '',
        imageUrl: dto.imageUrl ?? '',
        address: dto.address ?? '',
        lat: dto.lat ?? 0,
        lng: dto.lng ?? 0,
        radiusKm: dto.radiusKm ?? 10,
        priceAmount: dto.priceAmount ?? 0,
        priceUnit: dto.priceUnit ?? 'PER_VISIT',
        availability: (dto.availability ?? {}) as Prisma.InputJsonValue,
        status: dto.status ?? 'DRAFT',
        categoryId: dto.categoryId,
        providerServiceId: dto.providerServiceId ?? null,
        specialty: dto.specialty ?? [],
        serviceAreaId: dto.serviceAreaId,
        experience: dto.experience ?? 0,
        visitCharges: dto.visitCharges ?? 0,
      },
    });
    return toServiceEntity(service);
  }

  // Seeker-facing list: services of suspended providers are
  // invisible here. The relation filter excludes every service
  // whose provider's linked user is not ACTIVE, on top of the
  // caller's own filters — the provider phone in the joined
  // provider summary is left exactly as it is (masking it is an
  // open decision for Saeed; see the batch report). Each row
  // also carries the provider's full category assignments from
  // provider_services (primary + secondaries), so discovery
  // counts and the request dropdown can offer secondary
  // categories from this one response; the service row itself
  // stays the single primary-category row.
  async findAll(query: ListServicesQuery): Promise<ServiceEntity[]> {
    const services = await this.prisma.service.findMany({
      where: {
        providerId: query.providerId,
        categoryId: query.categoryId,
        providerServiceId: query.providerServiceId,
        serviceAreaId: query.serviceAreaId,
        status: query.status,
        provider: { is: { user: { is: { status: 'ACTIVE' } } } },
      },
      include: {
        provider: {
          include: {
            user: { select: { id: true, name: true, phone: true, status: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const assignments = await this.assignmentsByProvider([
      ...new Set(services.map((service) => service.providerId)),
    ]);
    return services.map((service) =>
      toServiceEntity(service, assignments.get(service.providerId) ?? []),
    );
  }

  // The provider_services assignments for a set of providers,
  // grouped by provider: primary first, then category id, so the
  // order is deterministic. Providers with no profile rows get
  // no entry (callers default to an empty list).
  private async assignmentsByProvider(
    providerIds: string[],
  ): Promise<Map<string, ServiceCategoryAssignment[]>> {
    const grouped = new Map<string, ServiceCategoryAssignment[]>();
    if (providerIds.length === 0) {
      return grouped;
    }
    const rows = await this.prisma.providerService.findMany({
      where: { providerId: { in: providerIds } },
      select: {
        providerId: true,
        categoryId: true,
        isPrimary: true,
        subcategoryIds: true,
      },
      orderBy: [{ isPrimary: 'desc' }, { categoryId: 'asc' }],
    });
    for (const row of rows) {
      const list = grouped.get(row.providerId) ?? [];
      list.push({
        categoryId: row.categoryId,
        isPrimary: row.isPrimary,
        subcategoryIds: [...row.subcategoryIds],
      });
      grouped.set(row.providerId, list);
    }
    return grouped;
  }

  // Seeker-facing read: a service whose provider's linked user is
  // not ACTIVE reads as not found (the same 404 shape as a missing
  // service). The provider user is joined for the status check
  // only and is stripped before the entity is built, so the
  // returned shape is unchanged from before (no provider summary
  // is added here, and the phone handling is untouched). The
  // provider's category assignments are attached, as on the list.
  async findOne(id: string): Promise<ServiceEntity> {
    const service = await this.prisma.service.findUnique({
      where: { id },
      include: { provider: { include: { user: { select: { status: true } } } } },
    });
    if (!service || service.provider.user.status !== 'ACTIVE') {
      throw new NotFoundException(`Service "${id}" was not found.`);
    }
    const assignments = await this.assignmentsByProvider([service.providerId]);
    const { provider: _provider, ...row } = service;
    return toServiceEntity(row, assignments.get(service.providerId) ?? []);
  }

  // Existence check for update/remove, without the seeker-visibility
  // rule in findOne: suspending a provider hides their services
  // from seekers, it must not lock the provider (or an admin) out
  // of editing or deleting them.
  private async findExisting(id: string): Promise<ServiceEntity> {
    const service = await this.prisma.service.findUnique({ where: { id } });
    if (!service) {
      throw new NotFoundException(`Service "${id}" was not found.`);
    }
    return toServiceEntity(service);
  }

  async update(id: string, dto: UpdateServiceDto): Promise<ServiceEntity> {
    const existing = await this.findExisting(id);
    if (dto.categoryId) {
      const category = await this.prisma.serviceCategory.findUnique({
        where: { id: dto.categoryId },
      });
      if (!category) {
        throw new NotFoundException(`Service category "${dto.categoryId}" was not found.`);
      }
    }
    if (dto.serviceAreaId) {
      const area = await this.prisma.serviceArea.findUnique({ where: { id: dto.serviceAreaId } });
      if (!area) {
        throw new NotFoundException(`Service area "${dto.serviceAreaId}" was not found.`);
      }
    }
    // The final link and category must still agree: changing
    // the category while a profile link exists, or changing
    // the link to a row of another provider or category, is
    // rejected rather than left inconsistent.
    const finalLinkId = dto.providerServiceId ?? existing.providerServiceId;
    const finalCategoryId = dto.categoryId ?? existing.categoryId;
    if (finalLinkId) {
      await this.assertProviderServiceLink(finalLinkId, existing.providerId, finalCategoryId);
    }
    const { availability, title, providerServiceId, ...rest } = dto;
    const data: Prisma.ServiceUpdateInput = { ...rest };
    if (availability !== undefined) {
      data.availability = availability as Prisma.InputJsonValue;
    }
    if (title !== undefined) {
      data.title = await this.resolveTitle(title, finalCategoryId);
    }
    if (providerServiceId !== undefined) {
      // The update input takes the relation, not the scalar:
      // connect the validated profile row.
      data.providerService = { connect: { id: providerServiceId } };
    }
    const service = await this.prisma.service.update({ where: { id }, data });
    return toServiceEntity(service);
  }

  // A profile link must name an existing provider_services row
  // whose provider and category match the service's. Unknown
  // id: 404. Mismatch: 400.
  private async assertProviderServiceLink(
    providerServiceId: string,
    providerId: string,
    categoryId: string,
  ): Promise<void> {
    const link = await this.prisma.providerService.findUnique({
      where: { id: providerServiceId },
    });
    if (!link) {
      throw new NotFoundException(`Provider service "${providerServiceId}" was not found.`);
    }
    if (link.providerId !== providerId || link.categoryId !== categoryId) {
      throw new BadRequestException(
        'providerServiceId must belong to the same provider and category as the service.',
      );
    }
  }

  // The service title: a non-empty title is used as given
  // (trimmed); an absent or blank title is derived from the
  // category's name, so a service created from the onboarding
  // flow (which no longer asks for a title) is never nameless.
  private async resolveTitle(title: string | undefined, categoryId: string): Promise<string> {
    const trimmed = title?.trim();
    if (trimmed) {
      return trimmed;
    }
    const category = await this.prisma.serviceCategory.findUnique({
      where: { id: categoryId },
    });
    if (!category) {
      throw new NotFoundException(`Service category "${categoryId}" was not found.`);
    }
    return category.name;
  }

  async remove(id: string): Promise<ServiceEntity> {
    const service = await this.findExisting(id);
    await this.prisma.service.delete({ where: { id } });
    return service;
  }

  // Read-only catalog data. Categories and areas have no module of
  // their own; they are served from here.
  async findAllCategories() {
    return this.prisma.serviceCategory.findMany({ orderBy: { name: 'asc' } });
  }

  async findOneCategory(id: string) {
    const category = await this.prisma.serviceCategory.findUnique({ where: { id } });
    if (!category) {
      throw new NotFoundException(`Service category "${id}" was not found.`);
    }
    return category;
  }

  async findAllAreas() {
    return this.prisma.serviceArea.findMany({ orderBy: { name: 'asc' } });
  }

  async findOneArea(id: string) {
    const area = await this.prisma.serviceArea.findUnique({ where: { id } });
    if (!area) {
      throw new NotFoundException(`Service area "${id}" was not found.`);
    }
    return area;
  }
}
