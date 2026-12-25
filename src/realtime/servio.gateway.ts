import { Logger } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { WsAuthenticator } from '@nestjs/authentication';
import type { Server, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../common/auth/auth-user.js';
import { corsOriginCallback } from '../cors-origins.js';

// Gateway options, exported so specs can pin them. Transports:
// BOTH polling and websocket, explicitly — polling is socket.io's
// fallback and must stay allowed; a websocket-only gateway cannot
// be reached at all where the upgrade is blocked. CORS follows
// the same rule as REST (FRONTEND_URL + *.vercel.app previews);
// it previously allowed only http://localhost:3000, which refused
// every production handshake before transport even mattered.
//
// Hosting limit, stated plainly: on Vercel serverless there is no
// long-lived process, so a websocket cannot be held open and
// polling sessions can land on different instances (unknown-sid
// errors). This config makes polling work wherever the process
// lives long enough to answer; true, reliable WebSocket needs a
// persistent host (a long-running Node process — e.g. a small
// VM/container PaaS) for this backend. That is the owner's
// hosting decision, not a code change. REST stays the source of
// truth either way: every emit below happens after its REST
// write has already succeeded, and clients refetch over REST.
export const SERVIO_GATEWAY_OPTIONS = {
  cors: { origin: corsOriginCallback, credentials: true },
  transports: ['polling', 'websocket'] as ('polling' | 'websocket')[],
};

// Push-only gateway: REST stays the source of truth, sockets only
// notify clients after a database write has succeeded.
//
// Identity comes from the access token only:
// `io(url, { auth: { token: accessToken } })`. A connection without a
// valid token is closed. The client joins `user:<its id>`, and a
// provider also joins `category:<id>` for each category it offers, so
// new jobs reach only providers who can bid on them. A userId sent by
// the client is ignored (it was spoofable).
@WebSocketGateway(SERVIO_GATEWAY_OPTIONS)
export class ServioGateway implements OnGatewayConnection {
  private readonly logger = new Logger('ServioGateway');

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly wsAuth: WsAuthenticator,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      const result = await this.wsAuth.authenticateConnection(client, client.request, { required: true });
      const user = result?.user as AuthUser | undefined;
      if (!user) {
        client.disconnect(true);
        return;
      }
      await client.join(`user:${user.id}`);
      if (user.role === 'provider' && user.providerId) {
        const rows = await this.prisma.providerService.findMany({
          where: { providerId: user.providerId },
          select: { categoryId: true },
        });
        const categories = [...new Set(rows.map((r) => r.categoryId))];
        if (categories.length) await client.join(categories.map((id) => `category:${id}`));
      }
    } catch (error) {
      this.logger.warn(`Socket handshake failed: ${String(error)}`);
      client.disconnect(true);
    }
  }

  /** One event to several users (their own rooms), e.g. a job to the providers it reaches. */
  emitToUsers(userIds: string[], event: string, payload: unknown): void {
    if (!this.server || userIds.length === 0) return;
    this.server.to(userIds.map((id) => `user:${id}`)).emit(event, payload);
  }

  /** New job: only providers offering its category. Prefer emitToUsers with the providers it reaches. */
  emitJobPosted(categoryId: string, job: unknown): void {
    this.server?.to(`category:${categoryId}`).emit('job.posted', job);
  }

  emitBidPlaced(seekerUserId: string, bid: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('bid.placed', bid);
  }

  emitBidUpdated(seekerUserId: string, bid: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('bid.updated', bid);
  }

  emitJobAwarded(seekerUserId: string, providerUserId: string, job: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('job.awarded', job);
    this.server?.to(`user:${providerUserId}`).emit('job.awarded', job);
  }

  emitJobDeleted(seekerUserId: string, job: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('job.deleted', job);
  }

  /** The seeker shared their number with this provider. */
  emitContactShared(providerUserId: string, payload: { jobId: string; bidId: string }): void {
    this.server?.to(`user:${providerUserId}`).emit('contact.shared', payload);
  }

  emitBookingRequested(seekerUserId: string, providerUserId: string, booking: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('booking.requested', booking);
    this.server?.to(`user:${providerUserId}`).emit('booking.requested', booking);
  }

  emitBookingAccepted(seekerUserId: string, providerUserId: string, booking: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('booking.accepted', booking);
    this.server?.to(`user:${providerUserId}`).emit('booking.accepted', booking);
  }

  emitBookingDeclined(seekerUserId: string, providerUserId: string, booking: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('booking.declined', booking);
    this.server?.to(`user:${providerUserId}`).emit('booking.declined', booking);
  }

  emitMessageCreated(otherUserId: string, message: unknown): void {
    this.server?.to(`user:${otherUserId}`).emit('message.created', message);
  }
}
