import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';
import { SuspensionService } from './suspension.service.js';

@Module({
  // SettingsModule provides the shared SettingsService that
  // SuspensionService reads the suspension duration from.
  imports: [SettingsModule],
  controllers: [UsersController],
  providers: [UsersService, SuspensionService],
  // SuspensionService is exported so the reports, bookings, jobs,
  // messages and reviews modules all share the one strike /
  // suspension implementation instead of copying it.
  exports: [SuspensionService],
})
export class UsersModule {}
