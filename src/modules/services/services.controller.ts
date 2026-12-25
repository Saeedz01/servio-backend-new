import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { Public, CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { NotFoundException, ParseUUIDPipe } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { createServiceSchema, type CreateServiceDto } from './dto/create-service.dto.js';
import { updateServiceSchema, type UpdateServiceDto } from './dto/update-service.dto.js';
import { listServicesSchema, type ListServicesQuery } from './dto/list-services.dto.js';
import { ServicesService } from './services.service.js';

@Controller('services')
export class ServicesController {
  constructor(
    private readonly servicesService: ServicesService,
    private readonly prisma: PrismaService,
  ) {}

  private async assertOwn(id: string, user: AuthUser) {
    if (user.role === 'admin') return;
    const service = await this.prisma.service.findUnique({ where: { id }, select: { providerId: true } });
    if (!service || service.providerId !== user.providerId) throw new NotFoundException('Service not found.');
  }

  @Post()
  @RequireRole('provider')
  @Identity({ body: { providerId: 'providerId' } })
  create(@Body({ schema: createServiceSchema }) dto: CreateServiceDto) {
    return this.servicesService.create(dto);
  }

  @Public()
  @Get()
  findAll(@Query({ schema: listServicesSchema }) query: ListServicesQuery) {
    return this.servicesService.findAll(query);
  }

  @Public()
  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.servicesService.findOne(id);
  }

  @Patch(':id')
  @RequireRole('provider', 'admin')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: updateServiceSchema }) dto: UpdateServiceDto,
    @CurrentUser() user: AuthUser,
  ) {
    await this.assertOwn(id, user);
    return this.servicesService.update(id, dto);
  }

  @Delete(':id')
  @RequireRole('provider', 'admin')
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    await this.assertOwn(id, user);
    return this.servicesService.remove(id);
  }
}
