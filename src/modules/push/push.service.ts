import { Injectable, Logger } from '@nestjs/common';
import webpush, { WebPushError } from 'web-push';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { PushLang, PushText } from './push-messages.js';

// Web push to the browsers and installed apps a user allowed. Rules
// that keep it reliable:
//  - sending never throws to the caller and never delays a request
//    (callers do not await it);
//  - a subscription the push service reports gone (404/410) is deleted
//    at once; one that keeps failing (5 in a row) is deleted too;
//  - every alert has a TTL and an urgency, so a phone that was offline
//    still gets fresh alerts and stale ones expire;
//  - one user's devices are sent to in parallel; a user with no
//    subscription costs one small query.
// Keys: WEB_PUSH_PUBLIC_KEY / WEB_PUSH_PRIVATE_KEY (VAPID) and
// WEB_PUSH_SUBJECT (mailto: or https: contact). Without them push is
// off and sendToUsers does nothing.

const MAX_FAILURES = 5;

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  lang?: PushLang;
  userAgent?: string;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly enabled: boolean;

  constructor(private readonly prisma: PrismaService) {
    const publicKey = process.env.WEB_PUSH_PUBLIC_KEY;
    const privateKey = process.env.WEB_PUSH_PRIVATE_KEY;
    this.enabled = !!publicKey && !!privateKey && !process.env.VITEST;
    if (this.enabled) {
      webpush.setVapidDetails(process.env.WEB_PUSH_SUBJECT || 'https://servio.pk', publicKey!, privateKey!);
    }
  }

  publicKey(): { enabled: boolean; publicKey: string | null } {
    return { enabled: this.enabled, publicKey: this.enabled ? process.env.WEB_PUSH_PUBLIC_KEY! : null };
  }

  /** Save (or move to this user, or refresh) one device's subscription. */
  async subscribe(userId: string, input: PushSubscriptionInput): Promise<{ ok: true }> {
    const data = {
      userId,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      lang: input.lang ?? 'ro',
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      failCount: 0,
    };
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      create: { endpoint: input.endpoint, ...data },
      update: data,
    });
    return { ok: true };
  }

  async unsubscribe(userId: string, endpoint: string): Promise<{ ok: true }> {
    await this.prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
    return { ok: true };
  }

  /** Send in the background; returns at once. */
  notify(userIds: string | string[], text: PushText): void {
    void this.sendToUsers(Array.isArray(userIds) ? userIds : [userIds], text).catch((error: unknown) =>
      this.logger.warn(`Push failed: ${String(error)}`),
    );
  }

  /** Returns how many devices accepted the alert (for tests and logs). */
  async sendToUsers(userIds: string[], text: PushText): Promise<number> {
    if (!this.enabled || userIds.length === 0) return 0;
    const subs = await this.prisma.pushSubscription.findMany({ where: { userId: { in: [...new Set(userIds)] } } });
    const results = await Promise.all(subs.map((sub) => this.sendOne(sub, text)));
    return results.filter(Boolean).length;
  }

  private async sendOne(
    sub: { id: string; endpoint: string; p256dh: string; auth: string; lang: string; failCount: number },
    text: PushText,
  ): Promise<boolean> {
    const lang: PushLang = sub.lang === 'ur' || sub.lang === 'en' ? sub.lang : 'ro';
    const message = text[lang];
    const payload = JSON.stringify({
      title: message.title,
      body: message.body,
      url: message.url,
      tag: message.tag,
      renotify: !!message.renotify,
      lang,
      sentAt: Date.now(),
    });
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
        TTL: message.ttl ?? 60 * 60 * 24,
        urgency: message.urgency ?? 'normal',
        topic: topicFor(message.tag),
        timeout: 10_000,
      });
      await this.prisma.pushSubscription.update({ where: { id: sub.id }, data: { failCount: 0, lastSuccessAt: new Date() } });
      return true;
    } catch (error) {
      const status = error instanceof WebPushError ? error.statusCode : 0;
      if (status === 404 || status === 410 || sub.failCount + 1 >= MAX_FAILURES) {
        await this.prisma.pushSubscription.deleteMany({ where: { id: sub.id } });
      } else {
        await this.prisma.pushSubscription.updateMany({ where: { id: sub.id }, data: { failCount: { increment: 1 } } });
      }
      this.logger.warn(`Push to one device failed (${status || 'network'}): ${String(error).slice(0, 160)}`);
      return false;
    }
  }
}

/**
 * Push services keep only the newest message per topic for a phone
 * that is offline: a chat gives one waiting alert, not twenty. Topics
 * allow only URL-safe base64 characters, up to 32.
 */
function topicFor(tag: string): string {
  return Buffer.from(tag).toString('base64url').slice(0, 32);
}
