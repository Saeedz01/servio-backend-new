import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';

@Module({
  // UsersModule exports the shared SuspensionService used by the
  // strike-suspension gate in BookingsService.create.
  imports: [UsersModule],
  controllers: [BookingsController],
  providers: [BookingsService],
  exports: [BookingsService],
})
export class BookingsModule {}
