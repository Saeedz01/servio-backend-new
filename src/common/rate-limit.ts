import {
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

// In-house replacement for @nestjs/throttler.
//
// Why not the package: @nestjs/throttler@6 is CommonJS and require()s
// @nestjs/common, which is ESM-only in Nest 12. That combination
// crashed every route on Vercel with ERR_REQUIRE_ESM, on both the
// Node 22 and Node 24 runtimes. This guard keeps the same behaviour
// the app relied on, with no extra dependency:
//
//   - every route: 300 requests per minute per IP by default;
//   - a route (or controller) can declare a tighter budget with
//     @Throttle({ default: { limit, ttl } }), ttl in milliseconds;
//   - @SkipThrottle() exempts a route;
//   - exceeding the budget answers 429 with Retry-After.
//
// Like the package it replaces, the budget is counted per route: a
// route with its own @Throttle is governed by that limit alone, and
// hits on one route do not consume another route's budget.
//
// Counts live in memory, so on Vercel each warm instance counts
// separately and a cold start resets the window. That matches what
// the package's default in-memory storage did; it is a brake on
// abuse, not an exact global quota.

export interface RateLimitOptions {
  limit: number;
  /** Window length in milliseconds. */
  ttl: number;
}

export type ThrottleOptions = Record<string, RateLimitOptions>;

export const THROTTLE_KEY = 'servio:throttle';
export const SKIP_THROTTLE_KEY = 'servio:skip-throttle';

export const DEFAULT_RATE_LIMIT: RateLimitOptions = { limit: 300, ttl: 60_000 };

/** Tighter per-IP budget for this route, e.g. @Throttle({ default: { limit: 10, ttl: 60_000 } }). */
export const Throttle = (options: ThrottleOptions) => SetMetadata(THROTTLE_KEY, options);

/** Exempt this route from rate limiting. */
export const SkipThrottle = (skip = true) => SetMetadata(SKIP_THROTTLE_KEY, skip);

interface RateLimitRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

interface RateLimitResponse {
  setHeader?: (name: string, value: string) => void;
}

interface Bucket {
  count: number;
  resetAt: number;
}

// Behind Vercel's proxy the socket address is the proxy, not the
// caller, so the forwarded client address is the per-IP key. The
// first entry of x-forwarded-for is the original client.
function clientIp(request: RateLimitRequest): string {
  const forwarded = request.headers?.['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  if (first) return first;
  const realIp = request.headers?.['x-real-ip'];
  const real = (Array.isArray(realIp) ? realIp[0] : realIp)?.trim();
  if (real) return real;
  return request.ip ?? request.socket?.remoteAddress ?? 'unknown';
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;

    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(SKIP_THROTTLE_KEY, targets)) {
      return true;
    }
    const declared = this.reflector.getAllAndOverride<ThrottleOptions | undefined>(
      THROTTLE_KEY,
      targets,
    );
    const { limit, ttl } = declared?.default ?? DEFAULT_RATE_LIMIT;

    const http = context.switchToHttp();
    const request = http.getRequest<RateLimitRequest>();
    const response = http.getResponse<RateLimitResponse>();

    const now = Date.now();
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    const key = `${route}:${clientIp(request)}`;

    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + ttl };
      this.buckets.set(key, bucket);
      this.prune(now);
    }
    bucket.count += 1;

    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    response.setHeader?.('X-RateLimit-Limit', String(limit));
    response.setHeader?.('X-RateLimit-Remaining', String(Math.max(0, limit - bucket.count)));
    response.setHeader?.('X-RateLimit-Reset', String(retryAfterSeconds));

    if (bucket.count > limit) {
      response.setHeader?.('Retry-After', String(retryAfterSeconds));
      throw new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }

  // Keep the map from growing without bound on a long-lived instance.
  private prune(now: number): void {
    if (this.buckets.size < 10_000) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}
