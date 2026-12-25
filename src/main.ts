import './load-env.js';
import { StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { AppModule, ObserveInstrument } from './app.module.js';
import { PrismaExceptionFilter } from './prisma/prisma-exception.filter.js';
import { corsOriginCallback } from './cors-origins.js';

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
  // Voice recordings for /speech/transcribe arrive as raw audio bytes.
  app.useBodyParser('raw', { type: ['audio/*', 'video/webm'], limit: '8mb' });
  // Validates every @Body({ schema }) / @Query({ schema }) against its
  // Zod schema. Invalid bodies get a 400 with readable messages.
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  // Turns known Prisma errors into proper statuses instead of the
  // bare Nest 500 "Internal server error" (missing table/column
  // from an unapplied migration -> 503, unique/FK violations ->
  // 409/404). HttpExceptions pass through untouched.
  app.useGlobalFilters(new PrismaExceptionFilter());
  // One CORS rule for REST and the socket.io gateway (see
  // cors-origins.ts): FRONTEND_URL origin(s), any *.vercel.app
  // preview, localhost:3000 when FRONTEND_URL is unset.
  app.enableCors({ origin: corsOriginCallback, credentials: true });
  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
