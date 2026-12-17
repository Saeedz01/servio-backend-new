import { Module } from '@nestjs/common';
import { createObserveModule } from '@nestjs/observe';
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
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
