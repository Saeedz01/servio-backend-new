import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Identity } from '../../common/auth/identity.decorator.js';
import { listConversationsSchema, type ListConversationsQuery } from './dto/list-conversations.dto.js';
import { listMessagesSchema, type ListMessagesQuery } from './dto/list-messages.dto.js';
import { createMessageSchema, type CreateMessageDto } from './dto/create-message.dto.js';
import { markReadSchema, type MarkReadDto } from './dto/mark-read.dto.js';
import { MessagesService } from './messages.service.js';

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

  @Post(':id/read')
  @HttpCode(200)
  @Identity({ body: { userId: 'userId' } })
  markRead(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: markReadSchema }) dto: MarkReadDto) {
    return this.messagesService.markRead(id, dto);
  }
}
