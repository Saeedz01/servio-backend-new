import { ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { RefreshTokenError, TokenService } from '@nestjs/authentication';
import { PrismaService } from '../../prisma/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import type { UserEntity } from '../users/entities/user.entity.js';
import { OtpService } from './otp.service.js';
import type {
  OtpLoginDto,
  PasswordLoginDto,
  RefreshDto,
  RequestOtpDto,
  ResetPasswordDto,
  SignupDto,
} from './dto/auth.dto.js';

export interface AuthSession {
  user: UserEntity;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
  ) {}

  // SIGNUP needs a new number; LOGIN and RESET need a registered one.
  // The answer is the same shape either way except for that 404/409,
  // which the signup screen needs to guide the user.
  async requestOtp(dto: RequestOtpDto) {
    const existing = await this.prisma.user.findUnique({ where: { phone: dto.phone }, select: { id: true } });
    if (dto.purpose === 'SIGNUP' && existing) {
      throw new ConflictException({ message: 'This number already has an account. Please log in.', code: 'PHONE_TAKEN' });
    }
    if (dto.purpose !== 'SIGNUP' && !existing) {
      throw new NotFoundException({ message: 'No account with this number. Please sign up.', code: 'PHONE_UNKNOWN' });
    }
    return this.otp.request(dto.phone, dto.purpose);
  }

  async signup(dto: SignupDto): Promise<AuthSession> {
    await this.otp.verify(dto.phone, 'SIGNUP', dto.otp);
    const { otp: _otp, ...registration } = dto;
    const created = await this.users.register({ ...registration, role: dto.role });
    await this.prisma.user.update({ where: { id: created.id }, data: { phoneVerifiedAt: new Date() } });
    return this.session(created.id, 'otp');
  }

  async loginWithPassword(dto: PasswordLoginDto): Promise<AuthSession> {
    const user = await this.users.login(dto);
    return this.session(user.id, 'pwd');
  }

  async loginWithOtp(dto: OtpLoginDto): Promise<AuthSession> {
    const user = await this.prisma.user.findUnique({ where: { phone: dto.phone }, select: { id: true } });
    if (!user) {
      throw new UnauthorizedException('Invalid phone number or code.');
    }
    await this.otp.verify(dto.phone, 'LOGIN', dto.otp);
    return this.session(user.id, 'otp');
  }

  async resetPassword(dto: ResetPasswordDto): Promise<AuthSession> {
    const user = await this.prisma.user.findUnique({ where: { phone: dto.phone }, select: { id: true } });
    if (!user) {
      throw new UnauthorizedException('Invalid phone number or code.');
    }
    await this.otp.verify(dto.phone, 'RESET', dto.otp);
    await this.users.setPassword(user.id, dto.password);
    // A reset signs every other device out.
    await this.tokens.revokeAll(user.id);
    return this.session(user.id, 'otp');
  }

  async refresh(dto: RefreshDto) {
    try {
      return await this.tokens.refresh(dto.refreshToken);
    } catch (error) {
      if (error instanceof RefreshTokenError) {
        throw new UnauthorizedException({ message: 'Session expired. Please log in again.', code: 'SESSION_EXPIRED' });
      }
      throw error;
    }
  }

  async logout(dto: RefreshDto): Promise<{ ok: true }> {
    try {
      await this.tokens.revoke(dto.refreshToken);
    } catch {
      // Logging out with an already-invalid token is still a logout.
    }
    return { ok: true };
  }

  me(userId: string): Promise<UserEntity> {
    return this.users.signInEntity(userId);
  }

  // Suspension checks run in signInEntity before any token exists.
  private async session(userId: string, method: 'pwd' | 'otp'): Promise<AuthSession> {
    const user = await this.users.signInEntity(userId);
    // `method` records how the user signed in; the library owns `amr`.
    const issued = await this.tokens.issue(userId, { method });
    return {
      user,
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      expiresIn: issued.expiresIn,
    };
  }
}
