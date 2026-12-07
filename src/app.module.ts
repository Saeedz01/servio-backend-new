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
import { CitiesModule } from './modules/cities/cities.module.js';
import { MessagesModule } from './modules/messages/messages.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { ReviewsModule } from './modules/reviews/reviews.module.js';
import { ProviderServicesModule } from './modules/provider-services/provider-services.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'servio-backend',
    }),
    PrismaModule,
    RealtimeModule,
    UsersModule,
    ServicesModule,
    JobsModule,
    WalletsModule,
    BookingsModule,
    CitiesModule,
    MessagesModule,
    ReportsModule,
    ReviewsModule,
    SettingsModule,
    ProviderServicesModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
