import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendNotification = vi.fn();
vi.mock('web-push', () => {
  class WebPushError extends Error {
    constructor(public statusCode: number) {
      super(`push ${statusCode}`);
    }
  }
  return { default: { setVapidDetails: vi.fn(), sendNotification }, WebPushError };
});

const { PushService } = await import('./push.service.js');
const { WebPushError } = (await import('web-push')) as unknown as { WebPushError: new (s: number) => Error };
const { chatMessage, newOffer } = await import('./push-messages.js');

function setup(subs: object[]) {
  const prisma = {
    pushSubscription: {
      findMany: vi.fn().mockResolvedValue(subs),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({}),
      upsert: vi.fn().mockResolvedValue({}),
    },
  };
  return { prisma, push: new PushService(prisma as never) };
}

const sub = (over: object = {}) => ({ id: 's1', endpoint: 'https://push.example/1', p256dh: 'p'.repeat(20), auth: 'aaaa', lang: 'ur', failCount: 0, ...over });

describe('PushService', () => {
  beforeEach(() => {
    vi.stubEnv('VITEST', '');
    vi.stubEnv('WEB_PUSH_PUBLIC_KEY', 'pub');
    vi.stubEnv('WEB_PUSH_PRIVATE_KEY', 'priv');
    sendNotification.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sends in the device's language with a TTL, urgency and a per-chat topic", async () => {
    const { push, prisma } = setup([sub()]);
    sendNotification.mockResolvedValue({});
    expect(await push.sendToUsers(['u1'], chatMessage('conv-1', 'Bilal', 'Kal aa jaun?', 'seeker'))).toBe(1);
    const [, payload, options] = sendNotification.mock.calls[0];
    expect(JSON.parse(payload)).toMatchObject({ title: 'Bilal', body: 'Kal aa jaun?', url: '/seeker?tab=messages&conversation=conv-1', tag: 'chat:conv-1', lang: 'ur' });
    expect(options).toMatchObject({ TTL: 86400, urgency: 'high' });
    expect(options.topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(prisma.pushSubscription.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { failCount: 0, lastSuccessAt: expect.any(Date) } });
  });

  it('deletes a subscription the push service says is gone', async () => {
    const { push, prisma } = setup([sub()]);
    sendNotification.mockRejectedValue(new WebPushError(410));
    expect(await push.sendToUsers(['u1'], newOffer({ id: 'j', title: 'Nalka' }, 'Bilal', 1200, 1))).toBe(0);
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: 's1' } });
  });

  it('counts other failures and deletes after five in a row', async () => {
    const { push, prisma } = setup([sub({ failCount: 1 }), sub({ id: 's2', failCount: 4 })]);
    sendNotification.mockRejectedValue(new WebPushError(500));
    await push.sendToUsers(['u1'], newOffer({ id: 'j', title: 'Nalka' }, 'Bilal', 1200, 2));
    expect(prisma.pushSubscription.updateMany).toHaveBeenCalledWith({ where: { id: 's1' }, data: { failCount: { increment: 1 } } });
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: 's2' } });
  });

  it('does nothing without keys', async () => {
    vi.stubEnv('WEB_PUSH_PRIVATE_KEY', '');
    const { push, prisma } = setup([sub()]);
    expect(push.publicKey()).toEqual({ enabled: false, publicKey: null });
    expect(await push.sendToUsers(['u1'], newOffer({ id: 'j', title: 'x' }, 'B', 1, 1))).toBe(0);
    expect(prisma.pushSubscription.findMany).not.toHaveBeenCalled();
  });
});
