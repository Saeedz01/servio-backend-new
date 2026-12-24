import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { AiLayerModule } from '../ai/ai.module.js';
import { MessagesController } from './messages.controller.js';
import { MessagesService } from './messages.service.js';

@Module({
  // UsersModule exports the shared SuspensionService used by the
  // strike-suspension gate in MessagesService.createMessage.
  // AiLayerModule exports SpeechService: voice notes are written out
  // and screened before they reach the other side.
  imports: [UsersModule, AiLayerModule],
  controllers: [MessagesController],
  providers: [MessagesService],
})
export class MessagesModule {}
