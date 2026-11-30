import type { BookingStatus, Conversation, Message } from '@prisma/client';
import { toMessageEntity, type MessageEntity } from './message.entity.js';

// What the API returns for a conversation: the database row, plus
// the linked booking's status, the other party's name (for the
// viewer who asked), and the last message when one was loaded.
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
  booking?: { id: string; status: BookingStatus; contactUnlocked: boolean };
  otherParty?: { id: string; name: string };
  lastMessage?: MessageEntity | null;
}

type ConversationRow = Conversation & {
  // NULL for a job conversation, whose bookingId is NULL.
  booking?: { id: string; status: BookingStatus; contactUnlocked: boolean } | null;
  seeker?: { id: string; name: string };
  provider?: {
    id: string;
    userId: string;
    user: { id: string; name: string };
  };
  messages?: (Message & { sender?: { id: string; name: string } })[];
};

// Converts a database row (with its booking, seeker, provider, and
// optionally its last message loaded) into the shape the API returns.
// viewerUserId decides who the "other party" is.
export function toConversationEntity(
  row: ConversationRow,
  viewerUserId?: string,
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
    };
  }
  if (viewerUserId && row.seeker && row.provider?.user) {
    if (viewerUserId === row.seekerId) {
      entity.otherParty = { id: row.provider.user.id, name: row.provider.user.name };
    } else if (viewerUserId === row.provider.userId) {
      entity.otherParty = { id: row.seeker.id, name: row.seeker.name };
    }
  }
  if (row.messages) {
    entity.lastMessage = row.messages.length > 0 ? toMessageEntity(row.messages[0]) : null;
  }
  return entity;
}
