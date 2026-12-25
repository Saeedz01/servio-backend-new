import { Body, Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Throttle } from '../../common/rate-limit.js';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { PushService } from './push.service.js';

const subscribeSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
  lang: z.enum(['ur', 'ro', 'en']).optional(),
  userAgent: z.string().max(300).optional(),
});
const unsubscribeSchema = z.object({ endpoint: z.string().url().max(1000) });

@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  /** The server's public key, needed by the browser to subscribe. */
  @Get('key')
  @Public()
  key() {
    return this.push.publicKey();
  }

  @Post('subscriptions')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  subscribe(@Body({ schema: subscribeSchema }) dto: z.infer<typeof subscribeSchema>, @CurrentUser() user: AuthUser) {
    return this.push.subscribe(user.id, dto);
  }

  @Delete('subscriptions')
  @HttpCode(200)
  unsubscribe(@Body({ schema: unsubscribeSchema }) dto: z.infer<typeof unsubscribeSchema>, @CurrentUser() user: AuthUser) {
    return this.push.unsubscribe(user.id, dto.endpoint);
  }
}
