import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { WalletsModule } from '../wallets/wallets.module.js';
import { JobsController } from './jobs.controller.js';
import { BidsController } from './bids.controller.js';
import { JobsService } from './jobs.service.js';
import { BidsService } from './bids.service.js';

@Module({
  // UsersModule exports the shared SuspensionService used by the
  // strike-suspension gate in JobsService.create. SettingsModule
  // provides the shared SettingsService the reveal / award
  // transactions read the contact visibility duration from.
  imports: [UsersModule, SettingsModule, WalletsModule],
  controllers: [JobsController, BidsController],
  providers: [JobsService, BidsService],
  exports: [JobsService],
})
export class JobsModule {}
