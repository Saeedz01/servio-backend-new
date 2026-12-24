import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { WalletsModule } from '../wallets/wallets.module.js';
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';

@Module({
  // UsersModule exports the shared SuspensionService used by the
  // strike-suspension gate in BookingsService.create;
  // SettingsModule provides the shared SettingsService the accept
  // transaction reads the contact visibility duration from.
  imports: [UsersModule, SettingsModule, WalletsModule],
  controllers: [BookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
