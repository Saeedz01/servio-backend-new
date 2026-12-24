import { Global, Module } from '@nestjs/common';
import { ContactGuardService } from './contact-guard.service.js';
import { ContactGuardController } from './contact-guard.controller.js';

// Global: jobs, offers and chat all check text with the same rule.
@Global()
@Module({
  controllers: [ContactGuardController],
  providers: [ContactGuardService],
  exports: [ContactGuardService],
})
export class ContactGuardModule {}
