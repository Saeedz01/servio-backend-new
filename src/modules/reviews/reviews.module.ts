import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

@Module({
  // UsersModule exports the shared SuspensionService used by the
  // strike-suspension gate in ReviewsService.create.
  imports: [UsersModule],
  controllers: [ReviewsController],
  providers: [ReviewsService],
})
export class ReviewsModule {}
