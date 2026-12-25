import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { ProviderServicesModule } from '../provider-services/provider-services.module.js';
import { WalletsModule } from '../wallets/wallets.module.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';
import { SuspensionService } from './suspension.service.js';

@Module({
  // SettingsModule provides the shared SettingsService that
  // SuspensionService reads the suspension duration from.
  // ProviderServicesModule provides the shared
  // ProviderServicesService that register() uses to create a
  // new provider's profile rows in the registration
  // transaction.
  imports: [SettingsModule, ProviderServicesModule, WalletsModule],
  controllers: [UsersController],
  providers: [UsersService, SuspensionService],
  // SuspensionService is exported so the reports, bookings, jobs,
  // messages and reviews modules all share the one strike /
  // suspension implementation instead of copying it.
  exports: [SuspensionService, UsersService],
})
export class UsersModule {}
