import { Body, Controller, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '../../../common/rate-limit.js';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../../../common/auth/auth-user.js';
import { z } from 'zod';
import { SpeechService } from './speech.service.js';

const transcribeQuerySchema = z.object({
  lang: z.enum(['ur', 'en', 'auto']).default('ur'),
});

@Controller('speech')
export class SpeechController {
  constructor(private readonly speech: SpeechService) {}

  /** Lets the app decide between server dictation and the on-device fallback. */
  @Get('status')
  status() {
    return this.speech.status();
  }

  /**
   * Body: the raw recording (Content-Type audio/webm, audio/mp4, …),
   * at most 8 MB. Signed-in users only; 20 per minute.
   */
  @Post('transcribe')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  transcribe(
    @Body() audio: unknown,
    @Headers('content-type') contentType: string | undefined,
    @Query({ schema: transcribeQuerySchema }) query: z.infer<typeof transcribeQuerySchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.speech.transcribe(audio, contentType, query.lang === 'auto' ? undefined : query.lang, user.id);
  }
}
