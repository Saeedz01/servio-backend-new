import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { Throttle } from '../../common/rate-limit.js';
import { CurrentUser } from '@nestjs/authentication';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { listConversationsSchema, type ListConversationsQuery } from './dto/list-conversations.dto.js';
import { listMessagesSchema, type ListMessagesQuery } from './dto/list-messages.dto.js';
import { createMessageSchema, type CreateMessageDto } from './dto/create-message.dto.js';
import { markReadSchema, type MarkReadDto } from './dto/mark-read.dto.js';
import { MessagesService } from './messages.service.js';

const voiceQuerySchema = z.object({ seconds: z.coerce.number().min(0.5).max(120) });

@Controller('conversations')
export class MessagesController {
  constructor(private readonly messagesService: MessagesService) {}

  @Get()
  @Identity({ query: { userId: 'userId' } })
  findAll(@Query({ schema: listConversationsSchema }) query: ListConversationsQuery) {
    return this.messagesService.findAll(query);
  }

  @Get(':id/messages')
  @Identity({ query: { userId: 'userId' } })
  findMessages(@Param('id', ParseUUIDPipe) id: string, @Query({ schema: listMessagesSchema }) query: ListMessagesQuery) {
    return this.messagesService.findMessages(id, query);
  }

  @Post(':id/messages')
  @Identity({ body: { senderId: 'userId' } })
  createMessage(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: createMessageSchema }) dto: CreateMessageDto) {
    return this.messagesService.createMessage(id, dto);
  }

  /** The customer opens the chat about one offer (before or after hiring). */
  @Post('offer/:bidId')
  @HttpCode(200)
  @RequireRole('seeker')
  startOfferChat(@Param('bidId', ParseUUIDPipe) bidId: string, @CurrentUser() user: AuthUser) {
    return this.messagesService.startOfferChat(bidId, user);
  }

  /**
   * A voice note. Body: the raw recording (Content-Type audio/webm, …);
   * ?seconds= its length. Written out and screened before it is sent.
   */
  @Post(':id/voice')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createVoice(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() audio: unknown,
    @Headers('content-type') contentType: string | undefined,
    @Query({ schema: voiceQuerySchema }) query: z.infer<typeof voiceQuerySchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.messagesService.createVoice(id, user.id, audio, contentType, query.seconds);
  }

  @Get('messages/:messageId/audio')
  @Header('Cache-Control', 'private, max-age=86400')
  async voiceAudio(@Param('messageId', ParseUUIDPipe) messageId: string, @CurrentUser() user: AuthUser) {
    const clip = await this.messagesService.voiceAudio(messageId, user.id);
    return new StreamableFile(clip.data, { type: clip.mimeType, length: clip.data.length });
  }

  @Post(':id/read')
  @HttpCode(200)
  @Identity({ body: { userId: 'userId' } })
  markRead(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: markReadSchema }) dto: MarkReadDto) {
    return this.messagesService.markRead(id, dto);
  }
}
