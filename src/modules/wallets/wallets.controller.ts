import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { WalletsService } from './wallets.service.js';
import {
  adjustCoinsSchema,
  createTopUpSchema,
  historyQuerySchema,
  listTopUpsSchema,
  reviewTopUpSchema,
  type AdjustCoinsDto,
  type CreateTopUpDto,
  type HistoryQuery,
  type ListTopUpsQuery,
  type ReviewTopUpDto,
} from './dto/wallet.dto.js';

// The old public "spend" and "refill-monthly" endpoints are gone:
// coins only move as a side effect of a bid, a booking accept, a
// refund, an approved top-up or an admin adjustment.
@Controller('provider-token-wallets')
export class WalletsController {
  constructor(private readonly walletsService: WalletsService) {}

  @Get()
  @RequireRole('admin')
  findAll() {
    return this.walletsService.findAll();
  }

  /** The signed-in provider's own wallet. */
  @Get('me')
  @RequireRole('provider')
  mine(@CurrentUser() user: AuthUser) {
    return this.walletsService.getForProvider(user.providerId!);
  }

  @Get('me/history')
  @RequireRole('provider')
  myHistory(@CurrentUser() user: AuthUser, @Query({ schema: historyQuerySchema }) query: HistoryQuery) {
    return this.walletsService.historyForProvider(user.providerId!, query.limit);
  }

  @Get('provider/:providerId')
  getForProvider(@Param('providerId', ParseUUIDPipe) providerId: string, @CurrentUser() user: AuthUser) {
    assertOwnWalletOrAdmin(user, providerId);
    return this.walletsService.getForProvider(providerId);
  }

  @Get('provider/:providerId/history')
  history(
    @Param('providerId', ParseUUIDPipe) providerId: string,
    @CurrentUser() user: AuthUser,
    @Query({ schema: historyQuerySchema }) query: HistoryQuery,
  ) {
    assertOwnWalletOrAdmin(user, providerId);
    return this.walletsService.historyForProvider(providerId, query.limit);
  }

  /** Admin correction, always with a reason; recorded in the ledger. */
  @Post('provider/:providerId/adjust')
  @RequireRole('admin')
  @Identity({ body: { adminId: 'userId' } })
  adjust(@Param('providerId', ParseUUIDPipe) providerId: string, @Body({ schema: adjustCoinsSchema }) dto: AdjustCoinsDto) {
    return this.walletsService.adjust(providerId, dto);
  }

  /** Provider: "I paid PKR X by JazzCash, TID ..." */
  @Post('top-ups')
  @RequireRole('provider')
  @Identity({ body: { providerId: 'providerId' } })
  createTopUp(@Body({ schema: createTopUpSchema }) dto: CreateTopUpDto) {
    return this.walletsService.createTopUp(dto);
  }

  /** Providers see their own; admins see all (filterable). */
  @Get('top-ups')
  @RequireRole('provider', 'admin')
  @Identity({ query: { providerId: { provider: 'providerId', admin: 'keep' } } })
  listTopUps(@Query({ schema: listTopUpsSchema }) query: ListTopUpsQuery) {
    return this.walletsService.listTopUps(query);
  }

  @Patch('top-ups/:id')
  @RequireRole('admin')
  @Identity({ body: { adminId: 'userId' } })
  reviewTopUp(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: reviewTopUpSchema }) dto: ReviewTopUpDto) {
    return this.walletsService.reviewTopUp(id, dto);
  }
}

function assertOwnWalletOrAdmin(user: AuthUser, providerId: string) {
  if (user.role !== 'admin' && user.providerId !== providerId) {
    throw new ForbiddenException('You can only see your own wallet.');
  }
}
