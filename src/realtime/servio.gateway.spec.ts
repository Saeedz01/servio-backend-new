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
  return { handshake: { query, ...(auth === undefined ? {} : { auth }) }, join: vi.fn() };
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

  it('handleConnection: joins the user room from the handshake query', () => {
    const gateway = new ServioGateway();
    const client = makeClient({ userId: 'user-1' });

    gateway.handleConnection(client as never);

    expect(client.join).toHaveBeenCalledWith('user:user-1');
  });

  it('handleConnection: joins the user room from handshake auth when query is absent', () => {
    const gateway = new ServioGateway();
    const client = makeClient({}, { userId: 'user-2' });

    gateway.handleConnection(client as never);

    expect(client.join).toHaveBeenCalledWith('user:user-2');
  });

  it('handleConnection: auth wins over query, and empty ids join nothing', () => {
    const gateway = new ServioGateway();
    const both = makeClient({ userId: 'query-id' }, { userId: 'auth-id' });

    gateway.handleConnection(both as never);

    expect(both.join).toHaveBeenCalledWith('user:auth-id');

    const emptyAuth = makeClient({ userId: 'query-id' }, { userId: '  ' });
    gateway.handleConnection(emptyAuth as never);
    expect(emptyAuth.join).toHaveBeenCalledWith('user:query-id');

    const emptyBoth = makeClient({}, { userId: '' });
    gateway.handleConnection(emptyBoth as never);
    expect(emptyBoth.join).not.toHaveBeenCalled();
  });

  it('handleConnection: joins nothing without a userId', () => {
    const gateway = new ServioGateway();
    const client = makeClient({});

    gateway.handleConnection(client as never);

    expect(client.join).not.toHaveBeenCalled();
  });

  it('emitJobPosted: broadcasts to every connected client', () => {
    const gateway = new ServioGateway();
    const server = makeServerMock();
    gateway.server = server as never;
    const job = { id: 'job-1' };

    gateway.emitJobPosted(job);

    expect(server.emit).toHaveBeenCalledWith('job.posted', job);
  });

  it('booking events: go to both parties rooms', () => {
    const gateway = new ServioGateway();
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
    const gateway = new ServioGateway();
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
    const gateway = new ServioGateway();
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
    const gateway = new ServioGateway();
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
    const gateway = new ServioGateway();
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
    const gateway = new ServioGateway();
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
