import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';
import { OtpService } from './otp.service.js';
import { PrismaRefreshTokenStore } from './prisma-refresh-token.store.js';
import { SmsService } from './sms.sender.js';

@Module({
  imports: [UsersModule],
  controllers: [AuthController],
  providers: [AuthService, OtpService, SmsService, JwtAuthProvider, PrismaRefreshTokenStore],
  exports: [JwtAuthProvider],
})
export class AuthModule {}
