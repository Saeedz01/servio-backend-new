import type { ArgumentsHost } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaExceptionFilter } from './prisma-exception.filter.js';

// A fake HTTP response + host: records the status and body the
// filter answers with. No real HTTP server is involved.
function makeHost() {
  const json = vi.fn();
  const response = { status: vi.fn(() => ({ json })) };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;
  return { host, response, json };
}

function makeLogger() {
  return { error: vi.fn(), warn: vi.fn() };
}

function knownError(code: string, message: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '6.19.3',
  });
}

describe('PrismaExceptionFilter', () => {
  it('P2021 (missing table) -> 503 naming the unapplied migration, without leaking internals', () => {
    const { host, response, json } = makeHost();
    const logger = makeLogger();
    const filter = new PrismaExceptionFilter(logger);
    // The Prisma message names the missing table; the response must not.
    const error = knownError(
      'P2021',
      'The table `provider_services` does not exist in the current database.',
    );

    filter.catch(error, host);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      statusCode: 503,
      message: 'A required database migration has not been applied. Please try again later.',
      error: 'Service Unavailable',
    });
    expect(JSON.stringify(json.mock.calls[0][0])).not.toContain('provider_services');
    expect(logger.error.mock.calls[0][0]).toContain('P2021');
  });

  it('P2022 (missing column) -> 503 with the same migration message', () => {
    const { host, response, json } = makeHost();
    const logger = makeLogger();
    const filter = new PrismaExceptionFilter(logger);
    const error = knownError(
      'P2022',
      'The column `providers.about` does not exist in the current database.',
    );

    filter.catch(error, host);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      statusCode: 503,
      message: 'A required database migration has not been applied. Please try again later.',
      error: 'Service Unavailable',
    });
    expect(JSON.stringify(json.mock.calls[0][0])).not.toContain('providers.about');
    expect(logger.error.mock.calls[0][0]).toContain('P2022');
  });

  it('P2002 (unique violation) -> 409', () => {
    const { host, response, json } = makeHost();
    const logger = makeLogger();
    const filter = new PrismaExceptionFilter(logger);

    filter.catch(knownError('P2002', 'Unique constraint failed on the fields: (`phone`)'), host);

    expect(response.status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith({
      statusCode: 409,
      message: 'A record with the same value already exists.',
      error: 'Conflict',
    });
    expect(logger.warn.mock.calls[0][0]).toContain('P2002');
  });

  it('P2003 (foreign-key violation) -> 409', () => {
    const { host, response, json } = makeHost();
    const logger = makeLogger();
    const filter = new PrismaExceptionFilter(logger);

    filter.catch(knownError('P2003', 'Foreign key constraint failed on the field: `provider_id`'), host);

    expect(response.status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith({
      statusCode: 409,
      message: 'The request conflicts with a related record.',
      error: 'Conflict',
    });
    expect(logger.warn.mock.calls[0][0]).toContain('P2003');
  });

  it('P2025 (record not found on write) -> 404', () => {
    const { host, response, json } = makeHost();
    const logger = makeLogger();
    const filter = new PrismaExceptionFilter(logger);

    filter.catch(
      knownError('P2025', 'An operation failed because it depends on one or more records that were required but not found.'),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith({
      statusCode: 404,
      message: 'The requested record was not found.',
      error: 'Not Found',
    });
    expect(logger.warn.mock.calls[0][0]).toContain('P2025');
  });

  it('an unmapped Prisma code -> the exact Nest default 500 body, with the code logged', () => {
    const { host, response, json } = makeHost();
    const logger = makeLogger();
    const filter = new PrismaExceptionFilter(logger);

    filter.catch(knownError('P2014', 'The change you are trying to make would violate the required relation.'), host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(logger.error.mock.calls[0][0]).toContain('P2014');
  });

  it('an initialization error (database unreachable) -> 503, detail only in the log', () => {
    const { host, response, json } = makeHost();
    const logger = makeLogger();
    const filter = new PrismaExceptionFilter(logger);
    const error = new Prisma.PrismaClientInitializationError(
      'Error opening a TLS connection to neon.example.internal:5432',
      { clientVersion: '6.19.3' },
    );

    filter.catch(error, host);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      statusCode: 503,
      message: 'The database is temporarily unavailable. Please try again later.',
      error: 'Service Unavailable',
    });
    expect(JSON.stringify(json.mock.calls[0][0])).not.toContain('neon.example.internal');
    expect(logger.error.mock.calls[0][0]).toContain('Prisma initialization error');
  });

  it('a non-HTTP host -> rethrows instead of answering', () => {
    const filter = new PrismaExceptionFilter(makeLogger());
    const host = {
      switchToHttp: () => ({ getResponse: () => ({}) }),
    } as unknown as ArgumentsHost;
    const error = knownError('P2021', 'The table `provider_services` does not exist.');

    expect(() => filter.catch(error, host)).toThrow(error);
  });
});
