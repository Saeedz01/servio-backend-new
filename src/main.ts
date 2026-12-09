import './load-env.js';
import { StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { AppModule, ObserveInstrument } from './app.module.js';
import { PrismaExceptionFilter } from './prisma/prisma-exception.filter.js';

async function bootstrap() {
  const observeKey = process.env.OBSERVE_APP_KEY?.trim();
  const observeSecret = process.env.OBSERVE_APP_SECRET?.trim();
  const observeEnabled =
    !!observeKey &&
    !!observeSecret &&
    observeKey !== 'YOUR_APP_KEY' &&
    observeSecret !== 'YOUR_APP_SECRET';

  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    observeEnabled ? { instrument: ObserveInstrument } : undefined,
  );
  // Socket.io adapter for the realtime gateway (ServioGateway).
  app.useWebSocketAdapter(new IoAdapter(app));
  // Service photos are sent as base64 data URLs in JSON; the default
  // ~100kb body limit rejects phone-camera images. 10mb covers a few
  // compressed JPEGs without opening the door to unbounded payloads.
  app.useBodyParser('json', { limit: '10mb' });
  app.useBodyParser('urlencoded', { limit: '10mb', extended: true });
  // Validates every @Body({ schema }) / @Query({ schema }) against its
  // Zod schema. Invalid bodies get a 400 with readable messages.
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  // Turns known Prisma errors into proper statuses instead of the
  // bare Nest 500 "Internal server error" (missing table/column
  // from an unapplied migration -> 503, unique/FK violations ->
  // 409/404). HttpExceptions pass through untouched.
  app.useGlobalFilters(new PrismaExceptionFilter());
  // FRONTEND_URL = live frontend origin(s), comma-separated.
  // Also allow any *.vercel.app preview so CORS does not block deploys.
  const corsOrigins = (process.env.FRONTEND_URL || 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (corsOrigins.includes(origin)) return callback(null, true);
      if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  });
  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
