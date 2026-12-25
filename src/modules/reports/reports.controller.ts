import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { createReportSchema, type CreateReportDto } from './dto/create-report.dto.js';
import {
  listReportsSchema,
  reportAdminSchema,
  type ListReportsQuery,
  type ReportAdminQuery,
} from './dto/list-reports.dto.js';
import { reviewReportSchema, type ReviewReportDto } from './dto/review-report.dto.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Post()
  @RequireRole('provider')
  @Identity({ body: { reporterId: 'providerId' } })
  create(@Body({ schema: createReportSchema }) dto: CreateReportDto) {
    return this.reportsService.create(dto);
  }

  @Get()
  @RequireRole('provider', 'admin')
  @Identity({ query: { adminId: { admin: 'userId' }, reporterId: { provider: 'providerId' } } })
  findAll(@Query({ schema: listReportsSchema }) query: ListReportsQuery) {
    return this.reportsService.findAll(query);
  }

  @Get(':id')
  @RequireRole('admin')
  @Identity({ query: { adminId: 'userId' } })
  findOne(@Param('id') id: string, @Query({ schema: reportAdminSchema }) query: ReportAdminQuery) {
    return this.reportsService.findOne(id, query.adminId);
  }

  @Patch(':id/review')
  @RequireRole('admin')
  @Identity({ body: { adminId: 'userId' } })
  review(@Param('id') id: string, @Body({ schema: reviewReportSchema }) dto: ReviewReportDto) {
    return this.reportsService.review(id, dto);
  }
}
