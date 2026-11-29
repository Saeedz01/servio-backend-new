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
    const raw = client.handshake.query.userId;
    const userId = Array.isArray(raw) ? raw[0] : raw;
    if (typeof userId === 'string' && userId.length > 0) {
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
