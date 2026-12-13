// The one CORS origin rule, shared by the HTTP app (main.ts) and
// the socket.io gateway (realtime/servio.gateway.ts). They used
// to disagree: REST allowed FRONTEND_URL and any *.vercel.app
// preview, while the gateway allowed only http://localhost:3000,
// so every production socket handshake — polling and websocket —
// was refused by CORS even where the host could have served it.
//
// FRONTEND_URL holds the live frontend origin(s), comma-separated;
// with it unset the only named origin is the local dev frontend.
// Any https://<name>.vercel.app preview origin is also allowed,
// matching the REST rule. A request with no Origin header (curl,
// server-to-server) is allowed, as before.
export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const configured = (process.env.FRONTEND_URL || 'http://localhost:3000')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return true;
  return /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
}

// The (origin, callback) shape both Express CORS and socket.io
// expect. Reads FRONTEND_URL on every call, so the rule always
// reflects the environment the process was started with.
export function corsOriginCallback(
  origin: string | undefined,
  callback: (error: Error | null, allow?: boolean) => void,
): void {
  callback(null, isAllowedCorsOrigin(origin));
}
