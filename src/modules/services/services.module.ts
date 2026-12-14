import { Module } from '@nestjs/common';
import { ServicesController } from './services.controller.js';
import { ServiceCategoriesController } from './categories.controller.js';
import { ServicesService } from './services.service.js';

// No ServiceAreasController: GET /service-areas is removed with
// the area catalog (areas.controller.ts is left unreferenced for
// the coordinator to delete in the push).
@Module({
  controllers: [ServicesController, ServiceCategoriesController],
  providers: [ServicesService],
})
export class ServicesModule {}
