import { Controller, Get, Param } from '@nestjs/common';
import { CitiesService } from './cities.service.js';

// Read-only: cities are managed by seeding, not by the API.
@Controller('service-cities')
export class CitiesController {
  constructor(private readonly citiesService: CitiesService) {}

  @Get()
  findAll() {
    return this.citiesService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.citiesService.findOne(id);
  }
}
