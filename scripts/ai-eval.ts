// Scores job understanding on the gold set (test/ai/job-understanding.gold.ts)
// with the real prompt, schema and rules, against one or more models.
//
//   pnpm ai:eval                                  # the configured model
//   pnpm ai:eval --models gpt-6-luna,gpt-4.1-mini,groq:openai/gpt-oss-120b
//   pnpm ai:eval --verbose                        # every miss, with the answer
//
// Needs the database (for the categories) and the API keys in .env.
// Paid calls count towards the monthly AI budget; turns are not logged.
import '../src/load-env.js';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AiModule, AiService } from '@nestjs/ai';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DEFAULT_OPENAI_MODEL, OPENAI_PRICING, isReasoningModel, type ModelSetup } from '../src/modules/ai/ai-models.js';
import { KnowledgeService } from '../src/modules/ai/knowledge/knowledge.service.js';
import { AiBudgetService } from '../src/modules/ai/usage/ai-budget.service.js';
import { JobUnderstandingService, type UnderstandResult } from '../src/modules/ai/job-understanding/job-understanding.service.js';
import { GOLD_NOW, GOLD_SET, type GoldCase } from '../test/ai/job-understanding.gold.js';
import { FIELDS, scoreCase, type Field } from '../test/ai/score.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? '') : undefined;
};
const verbose = args.includes('--verbose');
const modelIds = (flag('models') ?? process.env.AI_MODEL ?? DEFAULT_OPENAI_MODEL).split(',').map((m) => m.trim()).filter(Boolean);
const concurrency = Number(flag('concurrency') ?? 6);
// --limit N: N cases spread over the set (a quick check on a slow or rate-limited model).
const limit = Number(flag('limit') ?? 0);
const CASES = limit > 0 ? GOLD_SET.filter((_, i) => i % Math.ceil(GOLD_SET.length / limit) === 0).slice(0, limit) : GOLD_SET;

function setupFor(id: string): ModelSetup {
  if (id.startsWith('groq:')) {
    const modelId = id.slice(5);
    const groq = createOpenAICompatible({
      name: 'groq',
      baseURL: 'https://api.groq.com/openai/v1',
      apiKey: process.env.GROQ_API_KEY ?? '',
      supportsStructuredOutputs: true,
    });
    return { name: 'main', provider: 'groq', modelId, model: groq(modelId) };
  }
  return {
    name: 'main',
    provider: 'openai',
    modelId: id,
    model: createOpenAI({ apiKey: process.env.OPENAI_API_KEY ?? '' })(id),
    pricing: OPENAI_PRICING[id],
  };
}

async function runModel(id: string, prisma: PrismaService) {
  const setup = setupFor(id);
  @Module({
    imports: [
      AiModule.forRoot({
        models: { main: { model: setup.model, pricing: setup.pricing, temperature: isReasoningModel(setup.modelId) ? undefined : 0 } },
        defaults: { timeout: '40s', retry: { attempts: 2, backoff: { delay: '1s' } }, maxOutputTokens: 1_500 },
      }),
    ],
  })
  class EvalModule {}
  const app = await NestFactory.createApplicationContext(EvalModule, { logger: ['error', 'warn'] });
  const ai = app.get(AiService);
  const knowledge = new KnowledgeService(prisma);
  const budget = new AiBudgetService(prisma);
  const service = new JobUnderstandingService(prisma, knowledge, budget, [setup], ai);
  const spentBefore = await budget.monthSpendUsd();

  const results: { g: GoldCase; r?: UnderstandResult; error?: string; ms: number }[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < CASES.length) {
        const g = CASES[next++];
        const started = Date.now();
        try {
          const r = await service.understand({ text: g.text, userId: null, log: false }, GOLD_NOW);
          results.push({ g, r, ms: Date.now() - started });
        } catch (error) {
          results.push({ g, error: (error as Error).message, ms: Date.now() - started });
        }
      }
    }),
  );
  await app.close();
  budget.invalidateCache();
  const spent = (await budget.monthSpendUsd()) - spentBefore;

  const misses = Object.fromEntries(FIELDS.map((f) => [f, 0])) as Record<Field, number>;
  let critical = 0;
  let allRight = 0;
  const lines: string[] = [];
  for (const { g, r, error } of results) {
    if (!r) {
      lines.push(`  ERROR  ${g.text}\n         ${error}`);
      critical++;
      continue;
    }
    const s = scoreCase(g, r);
    s.misses.forEach((f) => misses[f]++);
    critical += s.critical.length;
    if (!s.misses.length) allRight++;
    if (s.misses.length && (verbose || s.critical.length)) {
      lines.push(
        `  ${s.critical.length ? 'CRIT ' : 'miss '}  ${g.text}\n         ${s.misses.join(', ')}${s.critical.length ? ` | ${s.critical.join('; ')}` : ''}\n` +
          `         got ${r.categorySlug ?? '-'} (${r.categoryConfidence.toFixed(2)}) ${r.urgency ?? '-'} ${r.preferredDate ?? '-'} ${r.timeSlot ?? '-'} ` +
          `budget ${r.budgetMin ?? '-'}..${r.budgetMax ?? '-'} q=${r.question ? JSON.stringify(r.question) : '-'} dropped=${r.dropped.join(',') || '-'}`,
      );
    }
  }
  const ms = results.map((x) => x.ms).sort((a, b) => a - b);
  const pct = (n: number) => `${Math.round((100 * n) / CASES.length)}%`;
  console.log(`\n=== ${id} ===`);
  console.log(
    `all fields right ${pct(allRight)} | category ${pct(CASES.length - misses.category)} | day ${pct(CASES.length - misses.day)} | ` +
      `time ${pct(CASES.length - misses.time)} | budget ${pct(CASES.length - misses.budget)} | urgent ${pct(CASES.length - misses.urgent)} | ` +
      `request ${pct(CASES.length - misses.request)} | CRITICAL ${critical}`,
  );
  console.log(
    `latency p50 ${ms[Math.floor(ms.length / 2)]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms | cost $${spent.toFixed(4)} for ${CASES.length} (≈ $${((spent / CASES.length) * 1000).toFixed(2)} per 1,000 requests)`,
  );
  if (lines.length) console.log(lines.join('\n'));
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  for (const id of modelIds) await runModel(id, prisma);
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
