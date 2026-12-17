import { Controller, Get, Query } from '@nestjs/common';
import { getDashboardSchema, type GetDashboardQuery } from './dto/get-dashboard.dto.js';
import { AdminService } from './admin.service.js';

@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('dashboard')
  dashboard(@Query({ schema: getDashboardSchema }) query: GetDashboardQuery) {
    return this.adminService.getDashboard(query);
  }
}
