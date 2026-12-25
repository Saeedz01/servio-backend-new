import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

// What the client sees for each Prisma error code the app knows how
// to describe. The messages are deliberately generic: the Prisma
// error itself can name tables, columns and constraints, and none
// of that belongs in a response. The code is written to the server
// log instead (see catch below), where it helps diagnose the
// failure without leaking database internals to the client.
//
// P2002 is only the fallback here: the services that expect a
// unique violation (provider profiles, reviews, bids) already
// catch it themselves and throw a 409 with a specific message.
// This filter must never change those — it only catches a P2002
// that no service handled, so it still gets a 409 instead of a
// bare 500.
//
// P2021 (table missing) and P2022 (column missing) mean the
// database schema is behind the code — in practice, a migration
// that has not been applied yet. They get a 503, not a 500:
// the request itself is fine, the service is not ready to
// serve it. P2025 (record not found on write) matches the 404s
// the services already throw for missing records.
const PRISMA_ERROR_RESPONSES: Record<
  string,
  { status: HttpStatus; message: string; error: string }
> = {
  P2002: {
    status: HttpStatus.CONFLICT,
    message: 'A record with the same value already exists.',
    error: 'Conflict',
  },
  P2003: {
    status: HttpStatus.CONFLICT,
    message: 'The request conflicts with a related record.',
    error: 'Conflict',
  },
  P2021: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'A required database migration has not been applied. Please try again later.',
    error: 'Service Unavailable',
  },
  P2022: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'A required database migration has not been applied. Please try again later.',
    error: 'Service Unavailable',
  },
  // Malformed id (e.g. a non-UUID in a uuid column): the client's
  // input, so a 400 instead of a 500.
  P2023: {
    status: HttpStatus.BAD_REQUEST,
    message: 'One of the ids in the request is not valid.',
    error: 'Bad Request',
  },
  P2025: {
    status: HttpStatus.NOT_FOUND,
    message: 'The requested record was not found.',
    error: 'Not Found',
  },
};

// The smallest logger shape the filter needs, so tests can pass a
// fake that records the messages. In the app it is a real Logger.
interface FilterLogger {
  error: (message: string) => void;
  warn: (message: string) => void;
}

// Central Prisma error handling for HTTP requests. Without this,
// ANY Prisma error a service does not catch itself — a missing
// table, a missing column, a foreign-key failure — reaches the
// client as Nest's default bare 500 `{ message: "Internal server
// error" }`, with no clue what went wrong. This filter turns the
// known codes into the statuses above and keeps everything else
// exactly as Nest handles it:
//
// - HttpExceptions (every 400/404/409 the services throw, and
//   the structured 403 ACCOUNT_SUSPENDED denial) never reach
//   this filter: @Catch lists only Prisma error classes, so
//   Nest's default handling answers them unchanged.
// - Prisma errors this filter does not recognise (an unmapped
//   known-request code) still answer 500, with the exact body
//   Nest's default handler would have produced.
// - Other Prisma error classes (validation, unknown request,
//   Rust panic) are not caught here at all, so they also keep
//   Nest's default 500 behaviour.
//
// Registered globally in main.ts, next to the global pipes.
@Catch(Prisma.PrismaClientKnownRequestError, Prisma.PrismaClientInitializationError)
export class PrismaExceptionFilter implements ExceptionFilter {
  constructor(
    private readonly logger: FilterLogger = new Logger(PrismaExceptionFilter.name),
  ) {}

  catch(
    exception: Prisma.PrismaClientKnownRequestError | Prisma.PrismaClientInitializationError,
    host: ArgumentsHost,
  ): void {
    const response = host.switchToHttp().getResponse();
    // Only an HTTP response can be answered this way. If the
    // filter ever runs outside an HTTP request, let the error
    // keep propagating instead of crashing on a missing response.
    if (!response || typeof response.status !== 'function') {
      throw exception;
    }
    if (exception instanceof Prisma.PrismaClientInitializationError) {
      // The client could not even start (bad connection string,
      // unreachable database): the service is unavailable, and
      // the detail stays in the server log.
      this.logger.error(`Prisma initialization error: ${exception.message}`);
      response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        message: 'The database is temporarily unavailable. Please try again later.',
        error: 'Service Unavailable',
      });
      return;
    }
    const mapped = PRISMA_ERROR_RESPONSES[exception.code];
    if (!mapped) {
      // A Prisma error code with no mapping: log the code for
      // diagnosis, then answer exactly as Nest's default handler
      // would for an unhandled error — bare 500, same body.
      this.logger.error(`Unhandled Prisma error ${exception.code}: ${exception.message}`);
      response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Internal server error',
      });
      return;
    }
    if (mapped.status >= 500) {
      this.logger.error(`Prisma error ${exception.code}: ${exception.message}`);
    } else {
      this.logger.warn(`Prisma error ${exception.code}: ${exception.message}`);
    }
    response.status(mapped.status).json({
      statusCode: mapped.status,
      message: mapped.message,
      error: mapped.error,
    });
  }
}
