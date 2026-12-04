import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

@Module({
  // UsersModule exports the shared SuspensionService, so report
  // review and the enforcement gates use the one implementation.
  imports: [UsersModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
