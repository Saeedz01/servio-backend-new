import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { OtpPurpose } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SmsService } from './sms.sender.js';

// One-time SMS codes: 6 digits, valid 5 minutes, 5 wrong tries, at
// most one send per 60 s and 5 per hour per phone+purpose. Only an
// HMAC of the code is stored.
export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_MS = 60_000;
export const OTP_HOURLY_LIMIT = 5;

const MESSAGES: Record<OtpPurpose, string> = {
  SIGNUP: 'Servio code: {code}. Account banane ke liye. Kisi ko na batayein.',
  LOGIN: 'Servio login code: {code}. Kisi ko na batayein.',
  RESET: 'Servio password reset code: {code}. Kisi ko na batayein.',
};

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: SmsService,
  ) {}

  private secret(): string {
    return process.env.OTP_SECRET || process.env.JWT_SECRET || 'dev-only-otp-secret';
  }

  private hash(phone: string, purpose: OtpPurpose, code: string): string {
    return createHmac('sha256', this.secret()).update(`${phone}:${purpose}:${code}`).digest('hex');
  }

  /** Sends a code. Returns the code itself only on the dev console provider. */
  async request(phone: string, purpose: OtpPurpose): Promise<{ expiresInSeconds: number; devCode?: string }> {
    const now = Date.now();
    const recent = await this.prisma.otpChallenge.findMany({
      where: { phone, purpose, createdAt: { gt: new Date(now - 60 * 60_000) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (recent[0] && now - recent[0].createdAt.getTime() < OTP_RESEND_MS) {
      const wait = Math.ceil((OTP_RESEND_MS - (now - recent[0].createdAt.getTime())) / 1000);
      throw new HttpException(
        { message: `Please wait ${wait} seconds before requesting another code.`, code: 'OTP_WAIT', retryAfterSeconds: wait },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (recent.length >= OTP_HOURLY_LIMIT) {
      throw new HttpException(
        { message: 'Too many codes requested. Please try again in an hour.', code: 'OTP_LIMIT' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.prisma.otpChallenge.create({
      data: {
        phone,
        purpose,
        codeHash: this.hash(phone, purpose, code),
        expiresAt: new Date(now + OTP_TTL_MS),
      },
    });
    await this.sms.send(phone, MESSAGES[purpose].replace('{code}', code));
    return {
      expiresInSeconds: OTP_TTL_MS / 1000,
      ...(this.sms.isOnScreen || (this.sms.isConsole && process.env.NODE_ENV !== 'production') ? { devCode: code } : {}),
    };
  }

  /**
   * Consumes the latest live code for phone+purpose. Throws 400 with a
   * stable `code` (OTP_INVALID / OTP_EXPIRED / OTP_LOCKED) on failure.
   */
  async verify(phone: string, purpose: OtpPurpose, code: string): Promise<void> {
    const challenge = await this.prisma.otpChallenge.findFirst({
      where: { phone, purpose, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!challenge || challenge.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException({ message: 'The code has expired. Request a new one.', code: 'OTP_EXPIRED' });
    }
    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      throw new BadRequestException({ message: 'Too many wrong codes. Request a new one.', code: 'OTP_LOCKED' });
    }
    const expected = Buffer.from(challenge.codeHash, 'hex');
    const actual = Buffer.from(this.hash(phone, purpose, code.trim()), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      await this.prisma.otpChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException({ message: 'Wrong code. Please check and try again.', code: 'OTP_INVALID' });
    }
    // Single use, even under concurrent verifies.
    const consumed = await this.prisma.otpChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new BadRequestException({ message: 'The code has already been used.', code: 'OTP_EXPIRED' });
    }
  }
}
