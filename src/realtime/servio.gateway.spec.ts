import { SERVIO_GATEWAY_OPTIONS, ServioGateway } from './servio.gateway.js';

// A fake socket.io server: records every emit so the test can check
// the event name, the room, and the payload. No real socket is used.
function makeServerMock() {
  const calls: { room: string | null; event: string; payload: unknown }[] = [];
  const to = vi.fn((room: string) => ({
    emit: (event: string, payload: unknown) => {
      calls.push({ room, event, payload });
    },
  }));
  const emit = vi.fn((event: string, payload: unknown) => {
    calls.push({ room: null, event, payload });
  });
  return { calls, to, emit };
}

function makeClient(query: Record<string, unknown>, auth?: Record<string, unknown>) {
  return {
    handshake: { query, ...(auth === undefined ? {} : { auth }) },
    request: { headers: {} },
    join: vi.fn(),
    disconnect: vi.fn(),
  };
}

// The authenticator resolves the access token to a user (or null).
function makeGateway(user: Record<string, unknown> | null) {
  const wsAuth = { authenticateConnection: vi.fn().mockResolvedValue(user ? { user } : null) };
  const prisma = { providerService: { findMany: vi.fn().mockResolvedValue([]) } };
  const gateway = new ServioGateway(wsAuth as never, prisma as never);
  return { gateway, wsAuth, prisma };
}

describe('ServioGateway', () => {
  it('options: polling transport is allowed alongside websocket, CORS is not localhost-only', () => {
    // Polling is socket.io's fallback: without it, a host that
    // cannot hold a websocket gets no realtime at all.
    expect(SERVIO_GATEWAY_OPTIONS.transports).toEqual(['polling', 'websocket']);
    const origin = SERVIO_GATEWAY_OPTIONS.cors.origin;
    const verdict = (value: string) => {
      let allowed: boolean | undefined;
      origin(value, (_error, allow) => {
        allowed = allow;
      });
      return allowed;
    };
    expect(verdict('https://servio-frontend-new.vercel.app')).toBe(true);
    expect(verdict('https://evil.example.com')).toBe(false);
  });

  it('handleConnection: authenticates the token, and a client with no user is disconnected', async () => {
    const { gateway, wsAuth, prisma } = makeGateway(null);
    const client = makeClient({ userId: 'user-1' }, { userId: 'user-1' });

    await gateway.handleConnection(client as never);

    expect(wsAuth.authenticateConnection).toHaveBeenCalledWith(client, client.request, { required: true });
    expect(client.disconnect).toHaveBeenCalledWith(true);
    // A userId in the handshake is ignored: it was spoofable.
    expect(client.join).not.toHaveBeenCalled();
    expect(prisma.providerService.findMany).not.toHaveBeenCalled();
  });

  it('handleConnection: an authentication error disconnects the client', async () => {
    const { gateway, wsAuth } = makeGateway(null);
    wsAuth.authenticateConnection.mockRejectedValue(new Error('bad token'));
    const client = makeClient({});

    await gateway.handleConnection(client as never);

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('handleConnection: a seeker joins only its own user room, whatever the handshake claims', async () => {
    const { gateway, prisma } = makeGateway({ id: 'seeker-1', role: 'seeker', providerId: null });
    const client = makeClient({ userId: 'someone-else' }, { userId: 'someone-else' });

    await gateway.handleConnection(client as never);

    expect(client.join.mock.calls).toEqual([['user:seeker-1']]);
    expect(client.disconnect).not.toHaveBeenCalled();
    expect(prisma.providerService.findMany).not.toHaveBeenCalled();
  });

  it('handleConnection: a provider also joins one room per category it offers', async () => {
    const { gateway, prisma } = makeGateway({ id: 'user-p', role: 'provider', providerId: 'provider-1' });
    prisma.providerService.findMany.mockResolvedValue([
      { categoryId: 'cat-a' },
      { categoryId: 'cat-b' },
      { categoryId: 'cat-a' },
    ]);
    const client = makeClient({});

    await gateway.handleConnection(client as never);

    expect(prisma.providerService.findMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1' },
      select: { categoryId: true },
    });
    expect(client.join.mock.calls).toEqual([['user:user-p'], [['category:cat-a', 'category:cat-b']]]);
  });

  it('emitJobPosted: goes only to the category room, not to every client', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const job = { id: 'job-1' };

    gateway.emitJobPosted('cat-a', job);

    expect(server.calls).toEqual([{ room: 'category:cat-a', event: 'job.posted', payload: job }]);
    expect(server.emit).not.toHaveBeenCalled();
  });

  it('emitContactShared: goes only to the provider user room', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const payload = { jobId: 'job-1', bidId: 'bid-1' };

    gateway.emitContactShared('provider-user-1', payload);

    expect(server.calls).toEqual([{ room: 'user:provider-user-1', event: 'contact.shared', payload }]);
  });

  it('booking events: go to both parties rooms', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const booking = { id: 'booking-1' };

    gateway.emitBookingAccepted('seeker-1', 'provider-user-1', booking);

    expect(server.calls).toEqual([
      { room: 'user:seeker-1', event: 'booking.accepted', payload: booking },
      { room: 'user:provider-user-1', event: 'booking.accepted', payload: booking },
    ]);

    server.calls.length = 0;
    gateway.emitBookingRequested('seeker-1', 'provider-user-1', booking);
    gateway.emitBookingDeclined('seeker-1', 'provider-user-1', booking);

    expect(server.calls).toEqual([
      { room: 'user:seeker-1', event: 'booking.requested', payload: booking },
      { room: 'user:provider-user-1', event: 'booking.requested', payload: booking },
      { room: 'user:seeker-1', event: 'booking.declined', payload: booking },
      { room: 'user:provider-user-1', event: 'booking.declined', payload: booking },
    ]);
  });

  it('emitBidPlaced: goes only to the seeker room, carrying the job id to refresh by', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const bid = { id: 'bid-1', jobId: 'job-1', providerId: 'provider-1', status: 'PENDING' };

    gateway.emitBidPlaced('seeker-1', bid);

    expect(server.calls).toEqual([
      { room: 'user:seeker-1', event: 'bid.placed', payload: bid },
    ]);
    expect(server.emit).not.toHaveBeenCalled();
  });

  it('emitBidUpdated: goes only to the seeker room, as bid.updated, not bid.placed', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const bid = { id: 'bid-1', bidId: 'bid-1', jobId: 'job-1', providerId: 'provider-1', status: 'PENDING' };

    gateway.emitBidUpdated('seeker-1', bid);

    expect(server.calls).toEqual([
      { room: 'user:seeker-1', event: 'bid.updated', payload: bid },
    ]);
    expect(server.emit).not.toHaveBeenCalled();
  });

  it('emitJobAwarded: goes to both parties rooms as job.awarded', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const job = { id: 'job-1', status: 'AWARDED' };

    gateway.emitJobAwarded('seeker-1', 'provider-user-1', job);

    expect(server.calls).toEqual([
      { room: 'user:seeker-1', event: 'job.awarded', payload: job },
      { room: 'user:provider-user-1', event: 'job.awarded', payload: job },
    ]);
    expect(server.emit).not.toHaveBeenCalled();
  });

  it('emitJobDeleted: goes only to the seeker room, as job.deleted, not job.awarded', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const job = { id: 'job-1', status: 'PENDING' };

    gateway.emitJobDeleted('seeker-1', job);

    expect(server.calls).toEqual([
      { room: 'user:seeker-1', event: 'job.deleted', payload: job },
    ]);
    expect(server.emit).not.toHaveBeenCalled();
  });

  it('emitMessageCreated: goes only to the other party room', () => {
    const { gateway } = makeGateway(null);
    const server = makeServerMock();
    gateway.server = server as never;
    const message = { id: 'message-1' };

    gateway.emitMessageCreated('other-1', message);
    gateway.emitBidPlaced('seeker-1', { id: 'bid-1' });

    expect(server.calls).toEqual([
      { room: 'user:other-1', event: 'message.created', payload: message },
      { room: 'user:seeker-1', event: 'bid.placed', payload: { id: 'bid-1' } },
    ]);
  });
});
