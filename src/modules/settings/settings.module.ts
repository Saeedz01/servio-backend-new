import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';

@Module({
  controllers: [SettingsController],
  providers: [SettingsService],
  // SettingsService is exported so the users, bookings, jobs and
  // reports modules all read the one settings implementation —
  // and the one row — instead of each keeping its own copy.
  exports: [SettingsService],
})
export class SettingsModule {}
