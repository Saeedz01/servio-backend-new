import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { createUserSchema, type CreateUserDto } from './dto/create-user.dto.js';
import { updateUserSchema, type UpdateUserDto } from './dto/update-user.dto.js';
import { loginSchema, type LoginDto } from './dto/login.dto.js';
import { liftSuspensionSchema, type LiftSuspensionDto } from './dto/lift-suspension.dto.js';
import {
  getSuspensionHistorySchema,
  type GetSuspensionHistoryQuery,
} from './dto/get-suspension-history.dto.js';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  register(@Body({ schema: createUserSchema }) dto: CreateUserDto) {
    return this.usersService.register(dto);
  }

  @Post('login')
  login(@Body({ schema: loginSchema }) dto: LoginDto) {
    return this.usersService.login(dto);
  }

  @Get()
  findAll() {
    return this.usersService.findAll();
  }

  @Get(':id/suspension-history')
  suspensionHistory(
    @Param('id') id: string,
    @Query({ schema: getSuspensionHistorySchema }) query: GetSuspensionHistoryQuery,
  ) {
    return this.usersService.suspensionHistory(id, query.adminId);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.usersService.findOne(id);
  }

  @Post(':id/lift-suspension')
  liftSuspension(@Param('id') id: string, @Body({ schema: liftSuspensionSchema }) dto: LiftSuspensionDto) {
    return this.usersService.liftSuspension(id, dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body({ schema: updateUserSchema }) dto: UpdateUserDto) {
    return this.usersService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.usersService.remove(id);
  }
}
