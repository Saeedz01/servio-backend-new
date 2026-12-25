import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Throttle } from '../../common/rate-limit.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuthService } from './auth.service.js';
import {
  otpLoginSchema,
  passwordLoginSchema,
  refreshSchema,
  requestOtpSchema,
  resetPasswordSchema,
  signupSchema,
  type OtpLoginDto,
  type PasswordLoginDto,
  type RefreshDto,
  type RequestOtpDto,
  type ResetPasswordDto,
  type SignupDto,
} from './dto/auth.dto.js';

// Credential endpoints get a much tighter per-IP limit than the
// global default, on top of the per-phone OTP limits.
const STRICT = { default: { limit: 10, ttl: 60_000 } };

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle(STRICT)
  @Post('otp')
  @HttpCode(200)
  requestOtp(@Body({ schema: requestOtpSchema }) dto: RequestOtpDto) {
    return this.auth.requestOtp(dto);
  }

  @Public()
  @Throttle(STRICT)
  @Post('signup')
  signup(@Body({ schema: signupSchema }) dto: SignupDto) {
    return this.auth.signup(dto);
  }

  @Public()
  @Throttle(STRICT)
  @Post('login')
  @HttpCode(200)
  login(@Body({ schema: passwordLoginSchema }) dto: PasswordLoginDto) {
    return this.auth.loginWithPassword(dto);
  }

  @Public()
  @Throttle(STRICT)
  @Post('login/otp')
  @HttpCode(200)
  loginWithOtp(@Body({ schema: otpLoginSchema }) dto: OtpLoginDto) {
    return this.auth.loginWithOtp(dto);
  }

  @Public()
  @Throttle(STRICT)
  @Post('password/reset')
  @HttpCode(200)
  resetPassword(@Body({ schema: resetPasswordSchema }) dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body({ schema: refreshSchema }) dto: RefreshDto) {
    return this.auth.refresh(dto);
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Body({ schema: refreshSchema }) dto: RefreshDto) {
    return this.auth.logout(dto);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }
}
