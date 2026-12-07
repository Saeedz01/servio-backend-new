import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { ProviderServicesController } from './provider-services.controller.js';
import { ProviderServicesService } from './provider-services.service.js';

@Module({
  // SettingsModule provides the shared SettingsService that
  // reads the subcategory limits from the one settings row.
  imports: [SettingsModule],
  controllers: [ProviderServicesController],
  providers: [ProviderServicesService],
  // Exported so UsersService.register can create a new
  // provider's profile rows in the same transaction as the
  // user, provider row and wallet.
  exports: [ProviderServicesService],
})
export class ProviderServicesModule {}
