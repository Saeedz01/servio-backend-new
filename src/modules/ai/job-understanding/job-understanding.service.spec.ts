import { AiModule, AiService } from '@nestjs/ai';
import { FakeModel, providerError } from '@nestjs/ai/testing';
import { Test } from '@nestjs/testing';
import type { ModelSetup } from '../ai-models.js';
import type { KnowledgeService } from '../knowledge/knowledge.service.js';
import type { AiBudgetService } from '../usage/ai-budget.service.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { JobUnderstandingService } from './job-understanding.service.js';
import type { ModelAnswer } from './schema.js';

const catalog = [
  { id: 'cat-plumber', slug: 'plumber', name: 'Plumber', nameRoman: 'Plumber', description: 'Taps.', subcategories: [] },
];
const NOW = new Date('2026-12-24T04:00:00Z');

const answer = (overrides: Partial<ModelAnswer> = {}): ModelAnswer => ({
  isServiceRequest: true,
  category: 'plumber',
  categoryConfidence: 0.95,
  categoryEvidence: 'nalka',
  subcategory: null,
  title: 'Nalka tapak raha hai',
  summaryEn: 'Dripping tap',
  urgent: false,
  dayOffset: 1,
  whenEvidence: 'kal',
  timeSlot: null,
  budgetMin: null,
  budgetMax: null,
  budgetEvidence: null,
  placeText: null,
  question: null,
  ...overrides,
});

async function setup(options: { main: FakeModel; backup?: FakeModel; mainPaid?: boolean; canSpend?: boolean }) {
  const models: Record<string, unknown> = {
    main: { model: options.main, pricing: options.mainPaid === false ? undefined : { input: 1, output: 1 } },
  };
  const setups = [
    { name: 'main', provider: 'openai', modelId: 'fake-main', pricing: options.mainPaid === false ? undefined : { input: 1, output: 1, cachedInput: 1 } },
  ] as ModelSetup[];
  if (options.backup) {
    models.backup = options.backup;
    setups.push({ name: 'backup', provider: 'groq', modelId: 'fake-free' } as ModelSetup);
  }
  const moduleRef = await Test.createTestingModule({
    imports: [AiModule.forRoot({ models: models as never, defaults: { timeout: 200, retry: { attempts: 2, backoff: { delay: 0 } } } })],
  }).compile();
  const prisma = { aiTurn: { create: vi.fn().mockResolvedValue({ id: 'turn-1' }) } };
  const knowledge = {
    catalog: vi.fn().mockResolvedValue(catalog),
    lexicon: vi.fn().mockResolvedValue([]),
    similarExamples: vi.fn().mockResolvedValue([]),
  };
  const budget = { canSpend: vi.fn().mockResolvedValue(options.canSpend ?? true), record: vi.fn().mockResolvedValue(undefined) };
  const service = new JobUnderstandingService(
    prisma as unknown as PrismaService,
    knowledge as unknown as KnowledgeService,
    budget as unknown as AiBudgetService,
    setups,
    moduleRef.get(AiService),
  );
  return { service, prisma, budget };
}

describe('JobUnderstandingService', () => {
  it('understands the words, logs the turn and records the spend', async () => {
    const main = new FakeModel([{ object: answer() }]);
    const { service, prisma, budget } = await setup({ main });
    const result = await service.understand({ text: 'nalka tapak raha hai kal aayen', userId: 'user-1', uiLang: 'ro' }, NOW);
    expect(result).toMatchObject({ turnId: 'turn-1', categoryId: 'cat-plumber', preferredDate: '2026-12-25', engine: main.modelId });
    expect(prisma.aiTurn.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: 'user-1', kind: 'job-understand', inputLang: 'ro' }) }),
    );
    expect(budget.record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'llm', userId: 'user-1' }));
    expect(main.lastCall?.options.responseFormat).toMatchObject({ type: 'json' });
  });

  it('never sends a phone number to the model', async () => {
    const main = new FakeModel([{ object: answer() }]);
    const { service } = await setup({ main });
    await service.understand({ text: 'nalka kharab, call 0300 1234567', userId: 'user-1' }, NOW);
    expect(main.lastCall?.lastUserMessage).not.toMatch(/1234567/);
  });

  it('falls back to the free model when the main one fails', async () => {
    const main = new FakeModel([providerError(503), providerError(503)]);
    const backup = new FakeModel([{ object: answer() }]);
    const { service } = await setup({ main, backup });
    const result = await service.understand({ text: 'nalka kal', userId: 'user-1' }, NOW);
    expect(result.engine).toBe(backup.modelId);
    expect(main.calls).toHaveLength(2);
  });

  it('uses only the free model once the monthly budget is spent', async () => {
    const main = new FakeModel([{ object: answer() }]);
    const backup = new FakeModel([{ object: answer() }]);
    const { service } = await setup({ main, backup, canSpend: false });
    await service.understand({ text: 'nalka kal', userId: 'user-1' }, NOW);
    expect(main.calls).toHaveLength(0);
    expect(backup.calls).toHaveLength(1);
  });

  it('answers AI_UNAVAILABLE when over budget with no free model', async () => {
    const { service } = await setup({ main: new FakeModel([]), canSpend: false });
    await expect(service.understand({ text: 'nalka', userId: 'user-1' }, NOW)).rejects.toMatchObject({
      response: { code: 'AI_UNAVAILABLE' },
    });
  });

  it('answers AI_UNAVAILABLE for an answer that breaks the schema', async () => {
    const { service } = await setup({ main: new FakeModel(['Sure! Here it is.']) });
    await expect(service.understand({ text: 'nalka', userId: 'user-1' }, NOW)).rejects.toMatchObject({ status: 503 });
  });

  it('still answers when the turn cannot be logged', async () => {
    const { service, prisma } = await setup({ main: new FakeModel([{ object: answer() }]) });
    prisma.aiTurn.create.mockRejectedValueOnce(new Error('db down'));
    const result = await service.understand({ text: 'nalka kal', userId: 'user-1' }, NOW);
    expect(result).toMatchObject({ turnId: null, categoryId: 'cat-plumber' });
  });

  it('does not log evaluation turns', async () => {
    const { service, prisma } = await setup({ main: new FakeModel([{ object: answer() }]) });
    await service.understand({ text: 'nalka kal', userId: null, log: false }, NOW);
    expect(prisma.aiTurn.create).not.toHaveBeenCalled();
  });
});
