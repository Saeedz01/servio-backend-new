import { Module } from '@nestjs/common';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';
import { SuspensionService } from './suspension.service.js';

@Module({
  controllers: [UsersController],
  providers: [UsersService, SuspensionService],
  // SuspensionService is exported so the reports, bookings, jobs,
  // messages and reviews modules all share the one strike /
  // suspension implementation instead of copying it.
  exports: [SuspensionService],
})
export class UsersModule {}
