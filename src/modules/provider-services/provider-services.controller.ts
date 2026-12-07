import { Body, Controller, Delete, Get, Param, Patch, Put, Query } from '@nestjs/common';
import { ProviderServicesService } from './provider-services.service.js';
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
  constructor(private readonly providerServicesService: ProviderServicesService) {}

  @Get('service-subcategories')
  listSubcategories(@Query({ schema: listSubcategoriesSchema }) query: ListSubcategoriesQuery) {
    return this.providerServicesService.listSubcategories(query);
  }

  @Get('service-subcategories/:id')
  findOneSubcategory(@Param('id') id: string) {
    return this.providerServicesService.findOneSubcategory(id);
  }

  @Get('provider-service-limits')
  getLimits() {
    return this.providerServicesService.getLimits();
  }

  @Get('providers/:providerId/service-profile')
  getServiceProfile(@Param('providerId') providerId: string) {
    return this.providerServicesService.getServiceProfile(providerId);
  }

  @Put('providers/:providerId/service-profile')
  replaceServiceProfile(
    @Param('providerId') providerId: string,
    @Body({ schema: replaceServiceProfileSchema }) dto: ReplaceServiceProfileDto,
  ) {
    return this.providerServicesService.replaceServiceProfile(providerId, dto);
  }

  @Patch('provider-services/:id')
  updateProviderService(
    @Param('id') id: string,
    @Body({ schema: updateProviderServiceSchema }) dto: UpdateProviderServiceDto,
  ) {
    return this.providerServicesService.updateProviderService(id, dto);
  }

  @Delete('provider-services/:id')
  removeProviderService(@Param('id') id: string) {
    return this.providerServicesService.removeProviderService(id);
  }
}
