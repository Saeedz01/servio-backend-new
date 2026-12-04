import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { MessagesController } from './messages.controller.js';
import { MessagesService } from './messages.service.js';

@Module({
  // UsersModule exports the shared SuspensionService used by the
  // strike-suspension gate in MessagesService.createMessage.
  imports: [UsersModule],
  controllers: [MessagesController],
  providers: [MessagesService],
})
export class MessagesModule {}
