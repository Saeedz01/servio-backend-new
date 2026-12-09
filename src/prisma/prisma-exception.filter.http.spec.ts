import {
  Controller,
  ForbiddenException,
  Get,
  INestApplication,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { PrismaExceptionFilter } from './prisma-exception.filter.js';

// A tiny throw-everything controller, so the filter can be proven
// through the real Nest pipeline exactly as main.ts registers it
// (useGlobalFilters): a Prisma error gets the mapped status, an
// HttpException keeps Nest's default body, and a plain error
// keeps the bare default 500. No database is touched.
@Controller('filter-probe')
class FilterProbeController {
  @Get('missing-table')
  missingTable(): never {
    throw new Prisma.PrismaClientKnownRequestError(
      'The table `provider_services` does not exist in the current database.',
      { code: 'P2021', clientVersion: '6.19.3' },
    );
  }

  @Get('suspended')
  suspended(): never {
    // The structured 403 denial shape login uses (see users.service.ts).
    throw new ForbiddenException({
      message: 'This account is suspended because of approved reports.',
      code: 'ACCOUNT_SUSPENDED',
      reason: 'STRIKE_SUSPENSION',
      suspendedUntil: '2026-12-16T00:00:00.000Z',
      suspensionDurationDays: 7,
      approvedStrikes: 3,
    });
  }

  @Get('not-found')
  notFound(): never {
    throw new NotFoundException('Service category "cat-1" was not found.');
  }

  @Get('boom')
  boom(): never {
    throw new Error('something unexpected');
  }
}

describe('PrismaExceptionFilter (HTTP pipeline)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FilterProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new PrismaExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('missing table -> 503 with the migration message', async () => {
    const res = await request(app.getHttpServer()).get('/filter-probe/missing-table');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      statusCode: 503,
      message: 'A required database migration has not been applied. Please try again later.',
      error: 'Service Unavailable',
    });
  });

  it('structured 403 suspension denial -> unchanged', async () => {
    const res = await request(app.getHttpServer()).get('/filter-probe/suspended');
    expect(res.status).toBe(403);
    // Nest answers an object-constructed HttpException with the object
    // itself — no statusCode/error wrapper. That exact shape is what
    // the frontend suspension parser reads; it must stay untouched.
    expect(res.body).toEqual({
      message: 'This account is suspended because of approved reports.',
      code: 'ACCOUNT_SUSPENDED',
      reason: 'STRIKE_SUSPENSION',
      suspendedUntil: '2026-12-16T00:00:00.000Z',
      suspensionDurationDays: 7,
      approvedStrikes: 3,
    });
  });

  it('a service 404 -> unchanged', async () => {
    const res = await request(app.getHttpServer()).get('/filter-probe/not-found');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      statusCode: 404,
      message: 'Service category "cat-1" was not found.',
      error: 'Not Found',
    });
  });

  it('an unexpected error -> the bare Nest default 500', async () => {
    const res = await request(app.getHttpServer()).get('/filter-probe/boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ statusCode: 500, message: 'Internal server error' });
  });
});
