import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { isSelfOrAdmin, type AuthUser } from '../../common/auth/auth-user.js';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { createUserSchema, type CreateUserDto } from './dto/create-user.dto.js';
import { updateUserSchema, type UpdateUserDto } from './dto/update-user.dto.js';
import { liftSuspensionSchema, type LiftSuspensionDto } from './dto/lift-suspension.dto.js';
import {
  getSuspensionHistorySchema,
  type GetSuspensionHistoryQuery,
} from './dto/get-suspension-history.dto.js';
import { UsersService } from './users.service.js';

// Sign-up and login live in /auth (OTP-verified). POST /users is now
// an admin tool (it is the only way to create another admin).
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @RequireRole('admin')
  register(@Body({ schema: createUserSchema }) dto: CreateUserDto) {
    return this.usersService.register(dto);
  }

  @Get()
  @RequireRole('admin')
  findAll() {
    return this.usersService.findAll();
  }

  @Get(':id/suspension-history')
  @RequireRole('admin')
  @Identity({ query: { adminId: 'userId' } })
  suspensionHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @Query({ schema: getSuspensionHistorySchema }) query: GetSuspensionHistoryQuery,
  ) {
    return this.usersService.suspensionHistory(id, query.adminId);
  }

  /** Public profile (phone masked). */
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.findOne(id);
  }

  @Post(':id/lift-suspension')
  @HttpCode(200)
  @RequireRole('admin')
  @Identity({ body: { adminId: 'userId' } })
  liftSuspension(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: liftSuspensionSchema }) dto: LiftSuspensionDto) {
    return this.usersService.liftSuspension(id, dto);
  }

  /** Own profile, or any profile for an admin. Status and phone changes are admin-only. */
  @Patch(':id')
  @Identity({ body: { actorId: 'userId' } })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: updateUserSchema }) dto: UpdateUserDto,
    @CurrentUser() user: AuthUser,
  ) {
    if (!isSelfOrAdmin(user, id)) throw new ForbiddenException('You can only edit your own profile.');
    if (user.role !== 'admin' && (dto.status !== undefined || dto.phone !== undefined)) {
      throw new ForbiddenException('Changing status or phone number needs an admin.');
    }
    return this.usersService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    if (!isSelfOrAdmin(user, id)) throw new ForbiddenException('You can only delete your own account.');
    return this.usersService.remove(id);
  }
}
