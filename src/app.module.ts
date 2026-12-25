import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthenticationModule } from '@nestjs/authentication';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { createObserveModule } from '@nestjs/observe';
import { IdentityInterceptor } from './common/auth/identity.interceptor.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { AiLayerModule } from './modules/ai/ai.module.js';
import { PushModule } from './modules/push/push.module.js';
import { MatchingModule } from './modules/matching/matching.module.js';
import { ContactGuardModule } from './modules/contact-guard/contact-guard.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { ServicesModule } from './modules/services/services.module.js';
import { JobsModule } from './modules/jobs/jobs.module.js';
import { WalletsModule } from './modules/wallets/wallets.module.js';
import { BookingsModule } from './modules/bookings/bookings.module.js';
import { MessagesModule } from './modules/messages/messages.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { ReviewsModule } from './modules/reviews/reviews.module.js';
import { ProviderServicesModule } from './modules/provider-services/provider-services.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';

const observeKey = process.env.OBSERVE_APP_KEY?.trim();
const observeSecret = process.env.OBSERVE_APP_SECRET?.trim();
const observeEnabled =
  !!observeKey &&
  !!observeSecret &&
  observeKey !== 'YOUR_APP_KEY' &&
  observeSecret !== 'YOUR_APP_SECRET';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

// Secrets must be set; a missing JWT secret is a startup error, never
// a silent fallback.
function requiredSecret(name: string): string {
  const value = process.env[name]?.trim();
  if (!value || value.length < 32) {
    throw new Error(`${name} must be set to at least 32 characters (openssl rand -base64 48).`);
  }
  return value;
}

@Module({
  imports: [
    // Distributed tracing — only when real Observe keys are set (skip placeholders on Vercel).
    ...(observeEnabled
      ? [
          ObserveModule.forRoot({
            appKey: observeKey!,
            appSecret: observeSecret!,
            serviceId: 'servio-backend',
          }),
        ]
      : []),
    PrismaModule,
    // Global guard: every route needs a valid access token unless it
    // is marked @Public(). Tokens are short-lived; the app refreshes
    // them with the rotating refresh token (stored in Postgres).
    AuthenticationModule.forRoot({
      accessToken: {
        key: requiredSecret('JWT_SECRET'),
        issuer: 'servio-api',
        audience: 'servio-app',
        ttl: '15m',
      },
      refreshToken: { ttl: '30d', absoluteTtl: '90d' },
    }),
    // Per-IP request budget for every route (credential routes use a
    // tighter @Throttle of their own).
    ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 300 }] }),
    AuthModule,
    RealtimeModule,
    UsersModule,
    ServicesModule,
    JobsModule,
    WalletsModule,
    BookingsModule,
    MessagesModule,
    ReportsModule,
    ReviewsModule,
    SettingsModule,
    ProviderServicesModule,
    AdminModule,
    ContactGuardModule,
    PushModule,
    MatchingModule,
    AiLayerModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: IdentityInterceptor },
  ],
})
export class AppModule {}
