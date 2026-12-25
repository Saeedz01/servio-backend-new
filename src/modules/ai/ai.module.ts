import { Module } from '@nestjs/common';
import { AiModule } from '@nestjs/ai';
import { JobsModule } from '../jobs/jobs.module.js';
import { AiAdminController } from './ai-admin.controller.js';
import { AiAdminService } from './ai-admin.service.js';
import { AiController } from './ai.controller.js';
import { buildModelSetups, isReasoningModel } from './ai-models.js';
import { JobUnderstandingService, MODEL_SETUPS } from './job-understanding/job-understanding.service.js';
import { KnowledgeService } from './knowledge/knowledge.service.js';
import { LearningService } from './learning/learning.service.js';
import { SpeechController } from './speech/speech.controller.js';
import { SpeechService } from './speech/speech.service.js';
import { TextImproveService } from './text-improve/text-improve.service.js';
import { AiBudgetService } from './usage/ai-budget.service.js';

// The AI layer: hearing (speech-to-text), understanding (the
// person's words → a filled-in job), and learning (corrections →
// examples and vocabulary). Everything AI lives in this folder and
// in its own tables (ai_*), and it reaches the rest of the app only
// through exported services (JobsService), so it can move to a
// service of its own later.
const setups = buildModelSetups();

@Module({
  imports: [
    JobsModule,
    // Only with a key: without one the assistant reports itself
    // unavailable and the app uses its own keyword hints.
    ...(setups.length
      ? [
          AiModule.forRoot({
            models: Object.fromEntries(
              setups.map((s) => [
                s.name,
                {
                  model: s.model,
                  pricing: s.pricing,
                  // Same words, same answer: no sampling where the model allows it.
                  temperature: isReasoningModel(s.modelId) ? undefined : 0,
                },
              ]),
            ),
            defaults: { timeout: '20s', retry: { attempts: 2, backoff: { delay: '300ms' } }, maxOutputTokens: 1_500 },
          }),
        ]
      : []),
  ],
  controllers: [SpeechController, AiController, AiAdminController],
  providers: [
    { provide: MODEL_SETUPS, useValue: setups },
    AiBudgetService,
    KnowledgeService,
    JobUnderstandingService,
    LearningService,
    TextImproveService,
    AiAdminService,
    SpeechService,
  ],
  // Chat voice notes are written out (and screened) with the same speech engines.
  exports: [SpeechService],
})
export class AiLayerModule {}
