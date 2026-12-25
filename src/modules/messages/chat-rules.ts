import type { BidStatus, JobStatus } from '@prisma/client';

// Chat before hire: the customer and a bidder can talk about the work
// in the app, but not without limit, and never with contact details
// (contact-guard). Once hired the same chat carries on with numbers
// shown and no caps.

export const PRE_HIRE_LIMITS = {
  /** Messages each side may send before hire (text and voice together). */
  messagesPerSide: 15,
  /** Voice notes each side may send before hire. */
  voicePerSide: 5,
  /** Longest voice note before hire, in seconds. */
  voiceMaxSeconds: 30,
} as const;

/** Longest voice note after hire, in seconds. */
export const HIRED_VOICE_MAX_SECONDS = 60;

/** Earlier messages looked at to catch a number sent in pieces. */
export const SPLIT_WINDOW = { messages: 5, minutes: 15 } as const;

/**
 * - pre_hire: an open offer on an open job; capped, no contact details.
 * - hired: the offer was hired (or a booking chat); numbers shown.
 * - closed: the offer lost, was withdrawn, or the job closed; read only.
 */
export type ChatStage = 'pre_hire' | 'hired' | 'closed';

export function chatStage(conversation: {
  bookingId: string | null;
  bid?: { status: BidStatus; job: { status: JobStatus } } | null;
}): ChatStage {
  if (conversation.bookingId || !conversation.bid) return 'hired';
  const { bid } = conversation;
  if (bid.status === 'ACCEPTED') return 'hired';
  if (bid.status === 'PENDING' && bid.job.status === 'PENDING') return 'pre_hire';
  return 'closed';
}

export interface ChatAllowance {
  messagesLeft: number;
  voiceLeft: number;
  voiceMaxSeconds: number;
}

export function allowance(sent: { total: number; voice: number }): ChatAllowance {
  return {
    messagesLeft: Math.max(0, PRE_HIRE_LIMITS.messagesPerSide - sent.total),
    voiceLeft: Math.max(0, Math.min(PRE_HIRE_LIMITS.voicePerSide - sent.voice, PRE_HIRE_LIMITS.messagesPerSide - sent.total)),
    voiceMaxSeconds: PRE_HIRE_LIMITS.voiceMaxSeconds,
  };
}
