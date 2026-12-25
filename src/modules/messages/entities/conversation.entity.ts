import type { BidStatus, BookingStatus, Conversation, JobStatus, Message } from '@prisma/client';
import { toMessageEntity, type MessageEntity } from './message.entity.js';
import { chatStage, type ChatAllowance, type ChatStage } from '../chat-rules.js';

// What the API returns for a conversation: the database row, plus
// the linked booking's status, the other party's name and phone
// (for the viewer who asked), and the last message when one was
// loaded. otherParty.phone is the real number ONLY while the
// contact is unlocked for that viewer — an accepted booking
// whose visibility window has not expired, or a job conversation
// whose award reveal is still active. Before unlock, after
// expiry, and for a non-party viewer it is null (or otherParty
// is absent entirely): the number is never exposed early.
export interface ConversationEntity {
  id: string;
  // NULL for a job conversation (created by the award transaction);
  // a booking conversation always carries its booking id.
  bookingId: string | null;
  jobId: string | null;
  /** The offer this chat is about (job chats). */
  bidId: string | null;
  /** The job's title, for the chat list. */
  jobTitle?: string;
  /** pre_hire: capped, no contact details; hired: numbers shown; closed: read only. */
  stage: ChatStage;
  /** Before hire: what the viewer may still send. */
  allowance?: ChatAllowance;
  seekerId: string;
  providerId: string;
  createdAt: Date;
  updatedAt: Date;
  booking?: {
    id: string;
    status: BookingStatus;
    contactUnlocked: boolean;
    contactExpiresAt: Date | null;
  };
  otherParty?: { id: string; name: string; phone: string | null };
  lastMessage?: MessageEntity | null;
}

type ConversationRow = Conversation & {
  // NULL for a job conversation, whose bookingId is NULL.
  booking?: {
    id: string;
    status: BookingStatus;
    contactUnlocked: boolean;
    contactExpiresAt?: Date | null;
  } | null;
  seeker?: { id: string; name: string; phone?: string };
  bid?: { status: BidStatus; job: { status: JobStatus; title: string } } | null;
  provider?: {
    id: string;
    userId: string;
    user: { id: string; name: string; phone?: string };
  };
  messages?: (Message & { sender?: { id: string; name: string } })[];
};

// Converts a database row (with its booking, seeker, provider, and
// optionally its last message loaded) into the shape the API returns.
// viewerUserId decides who the "other party" is. For a job
// conversation the caller passes contactActive (the pair's award
// reveal is still in its visibility window); a booking
// conversation derives it from the booking's unlock flag + expiry.
export function toConversationEntity(
  row: ConversationRow,
  viewerUserId?: string,
  options?: { contactActive?: boolean; allowance?: ChatAllowance },
): ConversationEntity {
  const stage = chatStage({ bookingId: row.bookingId, bid: row.bid ?? null });
  const entity: ConversationEntity = {
    id: row.id,
    bookingId: row.bookingId,
    jobId: row.jobId,
    bidId: row.bidId ?? null,
    ...(row.bid?.job.title ? { jobTitle: row.bid.job.title } : {}),
    stage,
    ...(stage === 'pre_hire' && options?.allowance ? { allowance: options.allowance } : {}),
    seekerId: row.seekerId,
    providerId: row.providerId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (row.booking) {
    entity.booking = {
      id: row.booking.id,
      status: row.booking.status,
      contactUnlocked: row.booking.contactUnlocked,
      contactExpiresAt: row.booking.contactExpiresAt ?? null,
    };
  }
  const contactUnlocked = row.booking
    ? row.booking.contactUnlocked &&
      (row.booking.contactExpiresAt == null ||
        row.booking.contactExpiresAt.getTime() > Date.now())
    : options?.contactActive === true && stage === 'hired';
  if (viewerUserId && row.seeker && row.provider?.user) {
    if (viewerUserId === row.seekerId) {
      entity.otherParty = {
        id: row.provider.user.id,
        name: row.provider.user.name,
        phone: contactUnlocked ? (row.provider.user.phone ?? null) : null,
      };
    } else if (viewerUserId === row.provider.userId) {
      entity.otherParty = {
        id: row.seeker.id,
        name: row.seeker.name,
        phone: contactUnlocked ? (row.seeker.phone ?? null) : null,
      };
    }
  }
  if (row.messages) {
    entity.lastMessage = row.messages.length > 0 ? toMessageEntity(row.messages[0]) : null;
  }
  return entity;
}
