import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { listConversationsSchema, type ListConversationsQuery } from './dto/list-conversations.dto.js';
import { listMessagesSchema, type ListMessagesQuery } from './dto/list-messages.dto.js';
import { createMessageSchema, type CreateMessageDto } from './dto/create-message.dto.js';
import { markReadSchema, type MarkReadDto } from './dto/mark-read.dto.js';
import { MessagesService } from './messages.service.js';

@Controller('conversations')
export class MessagesController {
  constructor(private readonly messagesService: MessagesService) {}

  @Get()
  findAll(@Query({ schema: listConversationsSchema }) query: ListConversationsQuery) {
    return this.messagesService.findAll(query);
  }

  @Get(':id/messages')
  findMessages(@Param('id') id: string, @Query({ schema: listMessagesSchema }) query: ListMessagesQuery) {
    return this.messagesService.findMessages(id, query);
  }

  @Post(':id/messages')
  createMessage(@Param('id') id: string, @Body({ schema: createMessageSchema }) dto: CreateMessageDto) {
    return this.messagesService.createMessage(id, dto);
  }

  @Post(':id/read')
  markRead(@Param('id') id: string, @Body({ schema: markReadSchema }) dto: MarkReadDto) {
    return this.messagesService.markRead(id, dto);
  }
}
