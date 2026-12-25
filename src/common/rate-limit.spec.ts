import { HttpException, type ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { RateLimitGuard, SKIP_THROTTLE_KEY, THROTTLE_KEY } from './rate-limit.js';

function makeGuard(metadata: Record<string, unknown>) {
  const reflector = {
    getAllAndOverride: (key: string) => metadata[key],
  };
  return new RateLimitGuard(reflector as never);
}

function makeContext(ip: string, headers: Record<string, string> = {}) {
  const responseHeaders: Record<string, string> = {};
  class AuthController {}
  function login() {}
  const context = {
    getType: () => 'http',
    getHandler: () => login,
    getClass: () => AuthController,
    switchToHttp: () => ({
      getRequest: () => ({ ip, headers }),
      getResponse: () => ({
        setHeader: (name: string, value: string) => {
          responseHeaders[name] = value;
        },
      }),
    }),
  };
  return { context: context as unknown as ExecutionContext, responseHeaders };
}

describe('RateLimitGuard', () => {
  it('allows requests up to the declared limit, then answers 429', () => {
    const guard = makeGuard({ [THROTTLE_KEY]: { default: { limit: 2, ttl: 60_000 } } });
    const { context, responseHeaders } = makeContext('203.0.113.1');

    expect(guard.canActivate(context)).toBe(true);
    expect(guard.canActivate(context)).toBe(true);
    expect(responseHeaders['X-RateLimit-Limit']).toBe('2');
    expect(responseHeaders['X-RateLimit-Remaining']).toBe('0');

    try {
      guard.canActivate(context);
      expect.unreachable('third request should be rate limited');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
    }
    expect(responseHeaders['Retry-After']).toBeDefined();
  });

  it('counts each IP separately, preferring x-forwarded-for', () => {
    const guard = makeGuard({ [THROTTLE_KEY]: { default: { limit: 1, ttl: 60_000 } } });
    const first = makeContext('10.0.0.1', { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' });
    const second = makeContext('10.0.0.2', { 'x-forwarded-for': '198.51.100.8' });

    expect(guard.canActivate(first.context)).toBe(true);
    expect(guard.canActivate(second.context)).toBe(true);
    expect(() => guard.canActivate(first.context)).toThrow(HttpException);
  });

  it('exempts routes marked @SkipThrottle()', () => {
    const guard = makeGuard({
      [SKIP_THROTTLE_KEY]: true,
      [THROTTLE_KEY]: { default: { limit: 1, ttl: 60_000 } },
    });
    const { context } = makeContext('203.0.113.2');

    expect(guard.canActivate(context)).toBe(true);
    expect(guard.canActivate(context)).toBe(true);
  });

  it('falls back to the global 300/minute budget without @Throttle', () => {
    const guard = makeGuard({});
    const { context, responseHeaders } = makeContext('203.0.113.3');

    expect(guard.canActivate(context)).toBe(true);
    expect(responseHeaders['X-RateLimit-Limit']).toBe('300');
    expect(responseHeaders['X-RateLimit-Remaining']).toBe('299');
  });
});
