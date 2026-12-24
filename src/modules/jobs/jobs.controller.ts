import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { createJobSchema, type CreateJobDto } from './dto/create-job.dto.js';
import { updateJobSchema, type UpdateJobDto } from './dto/update-job.dto.js';
import { listJobsSchema, type ListJobsQuery } from './dto/list-jobs.dto.js';
import { awardJobSchema, type AwardJobDto } from './dto/award-job.dto.js';
import { recommendProvidersSchema, type RecommendProvidersQuery } from './dto/recommend-providers.dto.js';
import { JobsService } from './jobs.service.js';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Post()
  @RequireRole('seeker')
  @Identity({ body: { seekerId: 'userId' } })
  create(@Body({ schema: createJobSchema }) dto: CreateJobDto) {
    return this.jobsService.create(dto);
  }

  /** Seeker: own jobs. Provider: open jobs in their categories + jobs they bid on. Admin: all. */
  @Get()
  findAll(@Query({ schema: listJobsSchema }) query: ListJobsQuery, @CurrentUser() user: AuthUser) {
    return this.jobsService.findAll(query, user);
  }

  /** Up to 3 nearby providers for a direct request (shown next to "post job"). */
  @Get('recommended-providers')
  recommend(@Query({ schema: recommendProvidersSchema }) query: RecommendProvidersQuery) {
    return this.jobsService.recommendProviders(query);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.jobsService.findOne(id, user);
  }

  @Patch(':id')
  @RequireRole('seeker', 'admin')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: updateJobSchema }) dto: UpdateJobDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.update(id, dto, user);
  }

  @Delete(':id')
  @RequireRole('seeker', 'admin')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.jobsService.remove(id, user);
  }

  @Post(':id/award')
  @HttpCode(200)
  @RequireRole('seeker')
  @Identity({ body: { seekerId: 'userId' } })
  award(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: awardJobSchema }) dto: AwardJobDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.award(id, dto, user);
  }

  /** Seeker shares their number with one bidder (free; unlocks both phones). */
  @Post(':id/bids/:bidId/share-contact')
  @HttpCode(200)
  @RequireRole('seeker')
  shareContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('bidId', ParseUUIDPipe) bidId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.shareContact(id, bidId, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequireRole('seeker', 'admin')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.jobsService.cancel(id, user);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequireRole('seeker', 'admin')
  complete(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.jobsService.complete(id, user);
  }
}
