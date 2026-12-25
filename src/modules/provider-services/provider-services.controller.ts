import { Body, Controller, Delete, Get, Param, Patch, Put, Query } from '@nestjs/common';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { Public, CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { ForbiddenException, NotFoundException, ParseUUIDPipe } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProviderServicesService } from './provider-services.service.js';
import { replaceWorkAreasSchema, type ReplaceWorkAreasDto } from './dto/work-areas.dto.js';
import {
  listSubcategoriesSchema,
  type ListSubcategoriesQuery,
} from './dto/list-subcategories.dto.js';
import {
  replaceServiceProfileSchema,
  type ReplaceServiceProfileDto,
} from './dto/replace-service-profile.dto.js';
import {
  updateProviderServiceSchema,
  type UpdateProviderServiceDto,
} from './dto/update-provider-service.dto.js';

// No route prefix: the routes span three prefixes
// (service-subcategories, provider-service-limits, providers,
// provider-services), so each handler carries its full path.
@Controller()
export class ProviderServicesController {
  constructor(
    private readonly providerServicesService: ProviderServicesService,
    private readonly prisma: PrismaService,
  ) {}

  private assertSelf(providerId: string, user: AuthUser) {
    if (user.role !== 'admin' && user.providerId !== providerId) {
      throw new ForbiddenException('You can only change your own services.');
    }
  }

  private async assertOwnRow(id: string, user: AuthUser) {
    if (user.role === 'admin') return;
    const row = await this.prisma.providerService.findUnique({ where: { id }, select: { providerId: true } });
    if (!row || row.providerId !== user.providerId) throw new NotFoundException('Not found.');
  }

  @Public()
  @Get('service-subcategories')
  listSubcategories(@Query({ schema: listSubcategoriesSchema }) query: ListSubcategoriesQuery) {
    return this.providerServicesService.listSubcategories(query);
  }

  @Public()
  @Get('service-subcategories/:id')
  findOneSubcategory(@Param('id') id: string) {
    return this.providerServicesService.findOneSubcategory(id);
  }

  @Public()
  @Get('provider-service-limits')
  getLimits() {
    return this.providerServicesService.getLimits();
  }

  @Public()
  @Get('providers/:providerId/service-profile')
  getServiceProfile(@Param('providerId') providerId: string) {
    return this.providerServicesService.getServiceProfile(providerId);
  }

  @Put('providers/:providerId/service-profile')
  @RequireRole('provider', 'admin')
  replaceServiceProfile(
    @Param('providerId', ParseUUIDPipe) providerId: string,
    @Body({ schema: replaceServiceProfileSchema }) dto: ReplaceServiceProfileDto,
    @CurrentUser() user: AuthUser,
  ) {
    this.assertSelf(providerId, user);
    return this.providerServicesService.replaceServiceProfile(providerId, dto);
  }

  /** Other cities or towns the provider travels to (replaces the list). */
  @Put('providers/:providerId/work-areas')
  @RequireRole('provider', 'admin')
  replaceWorkAreas(
    @Param('providerId', ParseUUIDPipe) providerId: string,
    @Body({ schema: replaceWorkAreasSchema }) dto: ReplaceWorkAreasDto,
    @CurrentUser() user: AuthUser,
  ) {
    this.assertSelf(providerId, user);
    return this.providerServicesService.replaceWorkAreas(providerId, dto);
  }

  @Patch('provider-services/:id')
  @RequireRole('provider', 'admin')
  async updateProviderService(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: updateProviderServiceSchema }) dto: UpdateProviderServiceDto,
    @CurrentUser() user: AuthUser,
  ) {
    await this.assertOwnRow(id, user);
    return this.providerServicesService.updateProviderService(id, dto);
  }

  @Delete('provider-services/:id')
  @RequireRole('provider', 'admin')
  async removeProviderService(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    await this.assertOwnRow(id, user);
    return this.providerServicesService.removeProviderService(id);
  }
}
