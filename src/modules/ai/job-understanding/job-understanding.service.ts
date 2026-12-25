import { Inject, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { AiModelError, AiOutputError, AiService } from '@nestjs/ai';
import { screenContacts } from '../../../common/contact-screening.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { providerOptionsFor, type ModelSetup } from '../ai-models.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import { AiBudgetService } from '../usage/ai-budget.service.js';
import { buildInstructions, buildRequestMessage, karachiCalendar } from './prompt.js';
import { applyRules, type JobUnderstanding } from './rules.js';
import { modelAnswerSchema } from './schema.js';

export const MODEL_SETUPS = Symbol('MODEL_SETUPS');

export interface UnderstandInput {
  text: string;
  userId: string | null;
  /** False for evaluations: the turn is not logged for learning (spend is still recorded). */
  log?: boolean;
  /** The app language the person uses: ur, ro or en. */
  uiLang?: string;
}

export type UnderstandResult = JobUnderstanding & { turnId: string | null; engine: string };

const MAX_TEXT = 2000;

// Reads a person's own words (typed, or transcribed from voice) and
// fills in the job form: category, title, day, time and budget, with
// a follow-up question when the service is not clear. The answer is
// checked against the words by the rules in rules.ts, and every turn
// is logged in ai_turns for the learning loop.
@Injectable()
export class JobUnderstandingService {
  private readonly logger = new Logger(JobUnderstandingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly knowledge: KnowledgeService,
    private readonly budget: AiBudgetService,
    @Inject(MODEL_SETUPS) private readonly setups: ModelSetup[],
    @Optional() private readonly ai?: AiService,
  ) {}

  get available(): boolean {
    return !!this.ai && this.setups.length > 0;
  }

  async understand({ text, userId, uiLang, log = true }: UnderstandInput, now = new Date()): Promise<UnderstandResult> {
    if (!this.available) throw unavailable();
    // Contact details never leave the server.
    const words = screenContacts(text.trim().slice(0, MAX_TEXT)).clean;
    const started = Date.now();

    // Over the monthly cap, only free models may answer.
    const paidOk = await this.budget.canSpend();
    const usable = this.setups.filter((s) => paidOk || !s.pricing);
    if (!usable.length) throw unavailable();
    const [first, ...rest] = usable;

    const [catalog, lexicon, examples] = await Promise.all([
      this.knowledge.catalog(),
      this.knowledge.lexicon(),
      this.knowledge.similarExamples(words),
    ]);
    const calendar = karachiCalendar(now);
    let cost = 0;
    try {
      const result = await this.ai!.generateObject({
        model: first.name,
        fallback: rest.map((s) => s.name),
        label: 'job-understand',
        schema: modelAnswerSchema(catalog.map((c) => c.slug)),
        schemaName: 'job_request',
        instructions: buildInstructions(catalog, lexicon),
        prompt: buildRequestMessage(words, calendar, examples),
        providerOptions: Object.assign({}, ...usable.map(providerOptionsFor)),
        onUsage: (event) => {
          cost += event.cost ?? 0;
          if (event.cost) {
            void this.budget.record({
              kind: 'llm',
              label: 'job-understand',
              model: event.model.modelId,
              inputTokens: event.usage.inputTokens,
              outputTokens: event.usage.outputTokens,
              costUsd: event.cost,
              userId,
            });
          }
        },
      });
      const understanding = applyRules(result.object, { text: words, catalog, calendar });
      const engine = result.model.modelId;
      const turnId = !log ? null : await this.logTurn({
        userId,
        uiLang,
        text: words,
        engine,
        output: { ...understanding, raw: result.object },
        latencyMs: Date.now() - started,
        costUsd: cost,
      });
      return { ...understanding, turnId, engine };
    } catch (error) {
      if (error instanceof AiOutputError || error instanceof AiModelError) {
        this.logger.warn(`Job understanding failed: ${error.message}`);
        throw unavailable();
      }
      throw error;
    }
  }

  private async logTurn(turn: {
    userId: string | null;
    uiLang?: string;
    text: string;
    engine: string;
    output: JobUnderstanding & { raw: unknown };
    latencyMs: number;
    costUsd: number;
  }): Promise<string | null> {
    try {
      const row = await this.prisma.aiTurn.create({
        data: {
          userId: turn.userId,
          kind: 'job-understand',
          inputText: turn.text,
          inputLang: turn.output.language,
          uiLang: turn.uiLang ?? null,
          engine: turn.engine,
          output: JSON.parse(JSON.stringify(turn.output)),
          latencyMs: turn.latencyMs,
          costUsd: turn.costUsd,
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      // Logging must never cost the person their answer.
      this.logger.warn(`Could not log AI turn: ${String(error)}`);
      return null;
    }
  }
}

function unavailable() {
  return new ServiceUnavailableException({
    message: 'The assistant is not available right now. Please fill in the details yourself.',
    code: 'AI_UNAVAILABLE',
  });
}
