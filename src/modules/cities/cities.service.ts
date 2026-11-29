import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { toServiceCityEntity, type ServiceCityEntity } from './entities/service-city.entity.js';

// Read-only: cities are managed by seeding, not by the API.
@Injectable()
export class CitiesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(): Promise<ServiceCityEntity[]> {
    const cities = await this.prisma.serviceCity.findMany({ orderBy: { name: 'asc' } });
    return cities.map(toServiceCityEntity);
  }

  async findOne(id: string): Promise<ServiceCityEntity> {
    const city = await this.prisma.serviceCity.findUnique({ where: { id } });
    if (!city) {
      throw new NotFoundException(`Service city "${id}" was not found.`);
    }
    return toServiceCityEntity(city);
  }
}
