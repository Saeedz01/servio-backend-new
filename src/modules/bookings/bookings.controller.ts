import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { BookingsService } from './bookings.service.js';
import { createBookingSchema, type CreateBookingDto } from './dto/create-booking.dto.js';
import {
  getBookingSchema,
  listBookingsSchema,
  type GetBookingQuery,
  type ListBookingsQuery,
} from './dto/list-bookings.dto.js';
import { updateBookingSchema, type UpdateBookingDto } from './dto/update-booking.dto.js';
import { bookingActionSchema, type BookingActionDto } from './dto/booking-action.dto.js';

// The caller's seekerId / providerId (which also decide whose phones
// unmask) come from the token, never from the client.
const PARTY_QUERY = {
  seekerId: { seeker: 'userId', admin: 'keep' },
  providerId: { provider: 'providerId', admin: 'keep' },
} as const;

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  /** A direct request to one provider. Free for the seeker. */
  @Post()
  @RequireRole('seeker')
  @Identity({ body: { seekerId: 'userId' } })
  create(@Body({ schema: createBookingSchema }) dto: CreateBookingDto) {
    return this.bookingsService.create(dto);
  }

  @Get()
  @Identity({ query: PARTY_QUERY })
  findAll(@Query({ schema: listBookingsSchema }) query: ListBookingsQuery, @CurrentUser() user: AuthUser) {
    return this.bookingsService.findAll({ ...query, asAdmin: user.role === 'admin' });
  }

  @Get(':id')
  @Identity({ query: PARTY_QUERY })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Query({ schema: getBookingSchema }) query: GetBookingQuery,
    @CurrentUser() user: AuthUser,
  ) {
    return this.bookingsService.findOne(id, query, user);
  }

  @Patch(':id')
  @RequireRole('seeker', 'admin')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: updateBookingSchema }) dto: UpdateBookingDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.bookingsService.update(id, dto, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequireRole('seeker', 'admin')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.bookingsService.cancel(id, user);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequireRole('seeker', 'admin')
  complete(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.bookingsService.complete(id, user);
  }

  /** Costs the booking's lead fee (402 INSUFFICIENT_COINS when short). */
  @Post(':id/accept')
  @HttpCode(200)
  @RequireRole('provider')
  @Identity({ body: { providerId: 'providerId' } })
  accept(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: bookingActionSchema }) dto: BookingActionDto) {
    return this.bookingsService.accept(id, dto);
  }

  @Post(':id/decline')
  @HttpCode(200)
  @RequireRole('provider')
  @Identity({ body: { providerId: 'providerId' } })
  decline(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: bookingActionSchema }) dto: BookingActionDto) {
    return this.bookingsService.decline(id, dto);
  }
}
