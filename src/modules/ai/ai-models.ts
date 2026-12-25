// Which language models the AI layer uses, built from the
// environment. Read once at startup (the .env file is loaded by
// src/load-env.ts before any module is evaluated).
//
//   OPENAI_API_KEY            paid, main model
//   AI_MODEL                  OpenAI model id (default below)
//   GROQ_API_KEY              free tier: fallback model, or the main
//                             one when there is no OpenAI key
//   AI_FALLBACK_MODEL         Groq model id (default below)
//   AI_MONTHLY_BUDGET_USD     spending cap, see AiBudgetService

import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

export const DEFAULT_OPENAI_MODEL = 'gpt-6-luna';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';

/** US dollars per million tokens (developers.openai.com/api/docs/pricing, Dec 2026). */
export const OPENAI_PRICING: Record<string, { input: number; output: number; cachedInput: number }> = {
  'gpt-6-luna': { input: 0.1, output: 0.5, cachedInput: 0.01 },
  'gpt-5.6-luna': { input: 0.2, output: 1.2, cachedInput: 0.02 },
  'gpt-5.4-nano': { input: 0.2, output: 1.25, cachedInput: 0.02 },
  'gpt-5.4-mini': { input: 0.75, output: 4.5, cachedInput: 0.075 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6, cachedInput: 0.1 },
  'gpt-4o-mini': { input: 0.15, output: 0.6, cachedInput: 0.075 },
};

/** Models that think before answering: asked to think briefly, for speed. */
export function isReasoningModel(modelId: string): boolean {
  return /^(gpt-5|gpt-6|o\d)|luna|gpt-oss/.test(modelId);
}

export interface ModelSetup {
  name: 'main' | 'backup';
  provider: 'openai' | 'groq';
  modelId: string;
  model: LanguageModel;
  pricing?: { input: number; output: number; cachedInput: number };
}

export function buildModelSetups(env: NodeJS.ProcessEnv = process.env): ModelSetup[] {
  const openaiKey = env.OPENAI_API_KEY?.trim();
  const groqKey = env.GROQ_API_KEY?.trim();
  const setups: Omit<ModelSetup, 'name'>[] = [];
  if (openaiKey) {
    const modelId = env.AI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
    setups.push({
      provider: 'openai',
      modelId,
      model: createOpenAI({ apiKey: openaiKey })(modelId),
      pricing: OPENAI_PRICING[modelId],
    });
  }
  if (groqKey) {
    const modelId = env.AI_FALLBACK_MODEL?.trim() || DEFAULT_GROQ_MODEL;
    const groq = createOpenAICompatible({
      name: 'groq',
      baseURL: 'https://api.groq.com/openai/v1',
      apiKey: groqKey,
      supportsStructuredOutputs: true,
    });
    // Free tier: no pricing, so it counts as free in the spending cap.
    setups.push({ provider: 'groq', modelId, model: groq(modelId) });
  }
  return setups.slice(0, 2).map((setup, i) => ({ ...setup, name: i === 0 ? 'main' : 'backup' }));
}

/** Provider options that keep a call fast and its answer strict. */
export function providerOptionsFor(setup: Pick<ModelSetup, 'provider' | 'modelId'>) {
  if (setup.provider === 'openai') {
    return {
      openai: {
        strictJsonSchema: true,
        ...(isReasoningModel(setup.modelId) ? { reasoningEffort: 'low' } : {}),
      },
    };
  }
  return { groq: { reasoning_effort: 'low' } };
}
