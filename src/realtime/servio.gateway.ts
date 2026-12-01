import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';

// Push-only gateway: REST stays the source of truth, sockets only
// notify clients after a database write has succeeded. Identity is
// the same id-based identity as REST — the client connects with
// `query: { userId }` and joins its own `user:<userId>` room.
@WebSocketGateway({ cors: { origin: 'http://localhost:3000' } })
export class ServioGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  handleConnection(client: Socket): void {
    const userId = extractUserId(client);
    if (userId) {
      void client.join(`user:${userId}`);
    }
  }

  // New jobs go to every connected client; the client filters by
  // category (the relevance query is the REST filter's job).
  emitJobPosted(job: unknown): void {
    this.server?.emit('job.posted', job);
  }

  emitBidPlaced(seekerUserId: string, bid: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('bid.placed', bid);
  }

  // An edited bid goes to the same seeker room as a new bid, under
  // its own event name so the client can tell an update from a
  // placement. The payload is the updated bid, as for bid.placed.
  emitBidUpdated(seekerUserId: string, bid: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('bid.updated', bid);
  }

  // An awarded job goes to both parties' rooms, under its own
  // event name so list views can refresh on it, in the same shape
  // as booking.accepted: both rooms, the awarded job as payload.
  // It fires only after the award transaction has succeeded.
  emitJobAwarded(seekerUserId: string, providerUserId: string, job: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('job.awarded', job);
    this.server?.to(`user:${providerUserId}`).emit('job.awarded', job);
  }

  // A deleted job goes only to the seeker who posted it, under its
  // own event name so list views can drop it without a refresh.
  // The payload is the pre-delete snapshot, as returned by
  // DELETE /jobs/:id. It fires only after the delete has succeeded.
  emitJobDeleted(seekerUserId: string, job: unknown): void {
    this.server?.to(`user:${seekerUserId}`).emit('job.deleted', job);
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

// The user id a client connected with. Socket.io clients send it
// either as handshake `auth` (the current socket.io-client pattern:
// `io(url, { auth: { userId } })`) or as a handshake `query` string
// (`io(url, { query: { userId } })`). Only `query` was read before,
// so a client connecting with `auth` joined no room and every
// targeted emit — bid.placed, booking.*, message.created — was
// silently dropped for it, while the REST write still succeeded.
// `auth` wins when both are present; an empty value joins nothing.
function extractUserId(client: Socket): string | null {
  const fromAuth = firstString((client.handshake.auth as Record<string, unknown> | undefined)?.userId);
  if (fromAuth) return fromAuth;
  const fromQuery = firstString(client.handshake.query.userId);
  return fromQuery;
}

function firstString(raw: unknown): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
