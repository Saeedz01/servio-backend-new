import { Controller, Get, NotFoundException } from '@nestjs/common';
import { Public } from '@nestjs/authentication';

// DEAD FILE — not registered in ServicesModule, so no route is
// served. The service-area catalog is removed (location is now
// coordinates + locationName); this file is left unreferenced
// for the coordinator to delete in the push.
@Public()
@Controller('service-areas')
export class ServiceAreasController {
  @Get()
  findAll(): never {
    throw new NotFoundException('Service areas no longer exist.');
  }
}
