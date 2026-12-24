import type { Message, MessageKind } from '@prisma/client';

// What the API returns for a message: the database row, plus the
// sender's name when it was loaded. No phone numbers, ever.
export interface MessageEntity {
  id: string;
  conversationId: string;
  senderId: string;
  /** For a voice note: what was said, written out. */
  body: string;
  kind: MessageKind;
  /** Voice note length; play it from GET /conversations/messages/:id/audio. */
  audioSeconds: number | null;
  isRead: boolean;
  createdAt: Date;
  updatedAt: Date;
  sender?: { id: string; name: string };
}

type MessageRow = Message & {
  sender?: { id: string; name: string };
};

// Converts a database row into the shape the API returns.
export function toMessageEntity(row: MessageRow): MessageEntity {
  const entity: MessageEntity = {
    id: row.id,
    conversationId: row.conversationId,
    senderId: row.senderId,
    body: row.body,
    kind: row.kind ?? 'TEXT',
    audioSeconds: row.audioSeconds ?? null,
    isRead: row.isRead,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (row.sender) {
    entity.sender = { id: row.sender.id, name: row.sender.name };
  }
  return entity;
}
