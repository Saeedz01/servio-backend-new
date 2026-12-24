import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { RequireRole } from '../../common/auth/identity.decorator.js';
import { JobUnderstandingService } from './job-understanding/job-understanding.service.js';
import { LearningService } from './learning/learning.service.js';

const understandSchema = z.object({
  text: z.string().trim().min(1, 'Tell us the problem first.').max(2000, 'Text must be at most 2000 characters.'),
  uiLang: z.enum(['ur', 'ro', 'en']).optional(),
});

const outcomeSchema = z.object({ jobId: z.string().uuid('jobId must be a UUID.') });

@Controller('ai')
export class AiController {
  constructor(
    private readonly understanding: JobUnderstandingService,
    private readonly learning: LearningService,
  ) {}

  /** Lets the app decide between the assistant and its own keyword hints. */
  @Get('status')
  status() {
    return { available: this.understanding.available };
  }

  /** The seeker's words → pre-filled job details, and a question when needed. */
  @Post('jobs/understand')
  @HttpCode(200)
  @RequireRole('seeker', 'admin')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  understand(@Body({ schema: understandSchema }) body: z.infer<typeof understandSchema>, @CurrentUser() user: AuthUser) {
    return this.understanding.understand({ text: body.text, uiLang: body.uiLang, userId: user.id });
  }

  /** Called once the job is posted: what was kept or changed is what the AI learns from. */
  @Post('turns/:id/outcome')
  @HttpCode(200)
  @RequireRole('seeker')
  outcome(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: outcomeSchema }) body: z.infer<typeof outcomeSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.learning.recordOutcome(id, body.jobId, user);
  }
}
