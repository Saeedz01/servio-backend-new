import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { createBidSchema, type CreateBidDto } from './dto/create-bid.dto.js';
import { updateBidSchema, type UpdateBidDto } from './dto/update-bid.dto.js';
import { listBidsSchema, type ListBidsQuery } from './dto/list-bids.dto.js';
import { BidsService } from './bids.service.js';

@Controller('bids')
export class BidsController {
  constructor(private readonly bidsService: BidsService) {}

  /** Costs the job's leadFeeCoins (402 INSUFFICIENT_COINS when short). */
  @Post()
  @RequireRole('provider')
  @Identity({ body: { providerId: 'providerId' } })
  create(@Body({ schema: createBidSchema }) dto: CreateBidDto) {
    return this.bidsService.create(dto);
  }

  @Get()
  findAll(@Query({ schema: listBidsSchema }) query: ListBidsQuery, @CurrentUser() user: AuthUser) {
    return this.bidsService.findAll(query, user);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.bidsService.findOne(id, user);
  }

  @Patch(':id')
  @RequireRole('provider')
  @Identity({ body: { providerId: 'providerId' } })
  update(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: updateBidSchema }) dto: UpdateBidDto) {
    return this.bidsService.update(id, dto);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequireRole('provider')
  withdraw(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.bidsService.withdraw(id, user.providerId!);
  }

  /** Kept for old clients: same as withdraw (paid offers stay on record). */
  @Delete(':id')
  @RequireRole('provider')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.bidsService.withdraw(id, user.providerId!);
  }
}
