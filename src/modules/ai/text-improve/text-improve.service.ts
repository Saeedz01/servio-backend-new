import { Inject, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { AiModelError, AiOutputError, AiService } from '@nestjs/ai';
import { z } from 'zod';
import { screenContacts } from '../../../common/contact-screening.js';
import { providerOptionsFor, type ModelSetup } from '../ai-models.js';
import { MODEL_SETUPS } from '../job-understanding/job-understanding.service.js';
import { AiBudgetService } from '../usage/ai-budget.service.js';
import { checkRewrite, type RewriteProblem } from './checks.js';
import { improveInstructions, improvePrompt, type ImproveKind } from './prompt.js';

export interface ImproveInput {
  text: string;
  kind: ImproveKind;
  userId: string;
  categoryName?: string;
  maxLength?: number;
}

export interface ImproveResult {
  text: string;
  /** False when the words were kept as they were (already fine, or a rewrite failed the checks). */
  changed: boolean;
  problem?: RewriteProblem;
}

const answerSchema = z.strictObject({ text: z.string() });
const LIMITS: Record<ImproveKind, number> = { about: 1000, note: 1000 };

// "Behtar karein": the person's own words, polished. The rewrite is
// checked (same script, no new numbers, no contacts, length) before
// it is offered, and the app always lets them undo it.
@Injectable()
export class TextImproveService {
  private readonly logger = new Logger(TextImproveService.name);

  constructor(
    private readonly budget: AiBudgetService,
    @Inject(MODEL_SETUPS) private readonly setups: ModelSetup[],
    @Optional() private readonly ai?: AiService,
  ) {}

  async improve({ text, kind, userId, categoryName, maxLength }: ImproveInput): Promise<ImproveResult> {
    if (!this.ai || !this.setups.length) throw unavailable();
    const limit = Math.min(maxLength ?? LIMITS[kind], LIMITS[kind]);
    // Contact details never leave the server.
    const words = screenContacts(text.trim()).clean.slice(0, limit);
    const paidOk = await this.budget.canSpend();
    const usable = this.setups.filter((s) => paidOk || !s.pricing);
    if (!usable.length) throw unavailable();
    const [first, ...rest] = usable;
    try {
      const result = await this.ai.generateObject({
        model: first.name,
        fallback: rest.map((s) => s.name),
        label: 'text-improve',
        schema: answerSchema,
        schemaName: 'improved_text',
        instructions: improveInstructions(kind, limit),
        prompt: improvePrompt(words, categoryName),
        providerOptions: Object.assign({}, ...usable.map(providerOptionsFor)),
        onUsage: (event) => {
          if (!event.cost) return;
          void this.budget.record({
            kind: 'llm',
            label: 'text-improve',
            model: event.model.modelId,
            inputTokens: event.usage.inputTokens,
            outputTokens: event.usage.outputTokens,
            costUsd: event.cost,
            userId,
          });
        },
      });
      const out = result.object.text.trim();
      const problem = checkRewrite(words, out, {
        maxLength: limit,
        hasContact: (t) => screenContacts(t).flagged,
      });
      if (problem) {
        this.logger.warn(`Rewrite dropped (${problem})`);
        return { text: words, changed: false, problem };
      }
      return { text: out, changed: out !== words };
    } catch (error) {
      if (error instanceof AiOutputError || error instanceof AiModelError) {
        this.logger.warn(`Text improve failed: ${error.message}`);
        throw unavailable();
      }
      throw error;
    }
  }
}

function unavailable() {
  return new ServiceUnavailableException({ message: 'The assistant is not available right now.', code: 'AI_UNAVAILABLE' });
}
