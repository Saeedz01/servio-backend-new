import { corsOriginCallback, isAllowedCorsOrigin } from './cors-origins.js';

// The shared REST + socket.io origin rule. The regression: the
// gateway used to allow only localhost, refusing production
// socket handshakes that REST would have accepted.
describe('isAllowedCorsOrigin', () => {
  const original = process.env.FRONTEND_URL;

  afterEach(() => {
    if (original === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = original;
  });

  it('allows the configured frontend origin and vercel previews', () => {
    process.env.FRONTEND_URL = 'https://servio.example.com, https://app.example.com';
    expect(isAllowedCorsOrigin('https://servio.example.com')).toBe(true);
    expect(isAllowedCorsOrigin('https://app.example.com')).toBe(true);
    expect(isAllowedCorsOrigin('https://servio-frontend-new.vercel.app')).toBe(true);
    expect(isAllowedCorsOrigin('https://evil.example.com')).toBe(false);
    expect(isAllowedCorsOrigin('http://localhost:3000')).toBe(false);
  });

  it('falls back to localhost:3000 when FRONTEND_URL is unset', () => {
    delete process.env.FRONTEND_URL;
    expect(isAllowedCorsOrigin('http://localhost:3000')).toBe(true);
    expect(isAllowedCorsOrigin('https://servio-frontend-new.vercel.app')).toBe(true);
    expect(isAllowedCorsOrigin('https://evil.example.com')).toBe(false);
  });

  it('allows requests with no Origin header, and the callback reports the verdict', () => {
    delete process.env.FRONTEND_URL;
    expect(isAllowedCorsOrigin(undefined)).toBe(true);
    const callback = vi.fn();
    corsOriginCallback('https://evil.example.com', callback);
    expect(callback).toHaveBeenCalledWith(null, false);
    corsOriginCallback('http://localhost:3000', callback);
    expect(callback).toHaveBeenCalledWith(null, true);
  });
});
