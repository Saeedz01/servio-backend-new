import { ForbiddenException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { ContactViolationAction } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { detectContactIntent, type ContactReason } from '../../common/contact-intent.js';

// Before hire, the platform is how the two sides talk: the number is
// what a provider pays for when they are hired. Tries at sharing
// contact details anyway are stopped (never sent) and counted:
//
//   1st and 2nd try in 24 hours  -> WARNED: not sent, "1 more try and chat pauses"
//   3rd try in 24 hours          -> PAUSED: chat before hire closed for 24 hours
//   any try within 30 days of a pause or block
//                                -> BLOCKED: closed for 7 days (30 if blocked before),
//                                   and the admin sees it in the violations list
//
// The pause closes chat before hire and new offers. Hired chats, where
// numbers are already shared, never pause.

export const WARN_LIMIT = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const PAUSE_MS = DAY_MS;
const BLOCK_MS = 7 * DAY_MS;
const REPEAT_BLOCK_MS = 30 * DAY_MS;
const MEMORY_MS = 30 * DAY_MS;

export type ContactContext = 'chat' | 'voice' | 'job' | 'offer';

export interface ContactBlockedBody {
  code: 'CONTACT_BLOCKED';
  message: string;
  action: ContactViolationAction;
  reasons: ContactReason[];
  /** Tries left before chat pauses (WARNED only). */
  triesLeft?: number;
  /** When chat before hire opens again (PAUSED / BLOCKED). */
  pausedUntil?: string;
}

export class ContactBlockedException extends HttpException {
  constructor(body: ContactBlockedBody) {
    super(body, HttpStatus.UNPROCESSABLE_ENTITY);
  }
}

@Injectable()
export class ContactGuardService {
  private readonly logger = new Logger(ContactGuardService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 403 CHAT_PAUSED while this user's chat before hire is closed. */
  async assertCanReach(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { chatPausedUntil: true } });
    const until = user?.chatPausedUntil;
    if (until && until.getTime() > Date.now()) {
      throw new ForbiddenException({
        code: 'CHAT_PAUSED',
        message: 'Chat is paused because contact details were shared. It opens again later.',
        pausedUntil: until.toISOString(),
      });
    }
  }

  /**
   * Throws ContactBlockedException (422) if the text shares or asks for
   * contact details, after recording the try. Each text is checked on
   * its own; `recent` is the sender's earlier messages in the same chat.
   */
  async check(
    texts: string | (string | null | undefined)[],
    who: { userId: string; context: ContactContext; conversationId?: string | null; recent?: string[] },
  ): Promise<void> {
    const list = (Array.isArray(texts) ? texts : [texts]).filter((t): t is string => !!t && t.trim().length > 0);
    for (const text of list) {
      const intent = detectContactIntent(text, who.recent ?? []);
      if (intent.blocked) await this.reject(intent.masked, intent.reasons, who);
    }
  }

  private async reject(
    excerpt: string,
    reasons: ContactReason[],
    who: { userId: string; context: ContactContext; conversationId?: string | null },
  ): Promise<never> {
    const now = Date.now();
    const history = await this.prisma.contactViolation.findMany({
      where: { userId: who.userId, createdAt: { gte: new Date(now - MEMORY_MS) } },
      select: { action: true, createdAt: true },
    });
    const pausedBefore = history.some((v) => v.action === 'PAUSED' || v.action === 'BLOCKED');
    const blockedBefore = history.some((v) => v.action === 'BLOCKED');
    const lastDay = history.filter((v) => v.createdAt.getTime() >= now - DAY_MS).length;

    let action: ContactViolationAction = 'WARNED';
    let pauseMs = 0;
    if (pausedBefore) {
      action = 'BLOCKED';
      pauseMs = blockedBefore ? REPEAT_BLOCK_MS : BLOCK_MS;
    } else if (lastDay + 1 >= WARN_LIMIT) {
      action = 'PAUSED';
      pauseMs = PAUSE_MS;
    }
    const pausedUntil = pauseMs ? new Date(now + pauseMs) : null;
    await this.prisma.$transaction([
      this.prisma.contactViolation.create({
        data: {
          userId: who.userId,
          conversationId: who.conversationId ?? null,
          context: who.context,
          excerpt: excerpt.slice(0, 500),
          action,
        },
      }),
      ...(pausedUntil
        ? [this.prisma.user.update({ where: { id: who.userId }, data: { chatPausedUntil: pausedUntil } })]
        : []),
    ]);
    if (action !== 'WARNED') this.logger.warn(`Contact sharing ${action} for user ${who.userId} (${who.context})`);
    throw new ContactBlockedException({
      code: 'CONTACT_BLOCKED',
      message:
        action === 'WARNED'
          ? 'Contact details cannot be shared before hiring. The number is shared after hiring.'
          : 'Chat is paused because contact details were shared again.',
      action,
      reasons,
      ...(action === 'WARNED' ? { triesLeft: WARN_LIMIT - (lastDay + 1) } : {}),
      ...(pausedUntil ? { pausedUntil: pausedUntil.toISOString() } : {}),
    });
  }
}
