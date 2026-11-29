import { ServioGateway } from './servio.gateway.js';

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

function makeClient(query: Record<string, unknown>) {
  return { handshake: { query }, join: vi.fn() };
}

describe('ServioGateway', () => {
  it('handleConnection: joins the user room from the handshake query', () => {
    const gateway = new ServioGateway();
    const client = makeClient({ userId: 'user-1' });

    gateway.handleConnection(client as never);

    expect(client.join).toHaveBeenCalledWith('user:user-1');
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
