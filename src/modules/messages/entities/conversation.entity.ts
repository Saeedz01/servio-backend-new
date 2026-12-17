import type { BookingStatus, Conversation, Message } from '@prisma/client';
import { toMessageEntity, type MessageEntity } from './message.entity.js';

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
  options?: { contactActive?: boolean },
): ConversationEntity {
  const entity: ConversationEntity = {
    id: row.id,
    bookingId: row.bookingId,
    jobId: row.jobId,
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
    : options?.contactActive === true;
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
