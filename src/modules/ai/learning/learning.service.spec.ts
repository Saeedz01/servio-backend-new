import type { AuthUser } from '../../../common/auth/auth-user.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import type { JobsService } from '../../jobs/jobs.service.js';
import type { KnowledgeService } from '../knowledge/knowledge.service.js';
import { LearningService } from './learning.service.js';

const seeker: AuthUser = { id: 'user-1', role: 'seeker', providerId: null, name: 'A', phone: '+923001111111', status: 'ACTIVE' };

const understood = {
  categorySlug: 'plumber',
  urgency: 'THIS_WEEK',
  preferredDate: '2026-12-25',
  timeSlot: 'MORNING',
  budgetMin: null,
  budgetMax: 2000,
  raw: { dayOffset: 1 },
};

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    category: { id: 'c', slug: 'plumber', name: 'Plumber' },
    urgency: 'THIS_WEEK',
    // 10:00 on the 25th in Pakistan.
    preferredDate: new Date('2026-12-25T05:00:00Z'),
    timeSlot: 'MORNING',
    budgetMin: null,
    budgetMax: 2000,
    ...overrides,
  };
}

function setup(turnOverrides: Record<string, unknown> = {}) {
  const turn = { id: 'turn-1', userId: 'user-1', jobId: null, inputText: 'pani ki motor kharab', output: understood, correctedFields: [], ...turnOverrides };
  const prisma = {
    aiTurn: {
      findUnique: vi.fn().mockResolvedValue(turn),
      update: vi.fn().mockResolvedValue(turn),
      findMany: vi.fn().mockResolvedValue([]),
    },
    aiExample: {
      create: vi.fn().mockResolvedValue({ id: 'ex-new' }),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn(),
    },
    aiLexiconEntry: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn() },
  };
  const jobs = { findOne: vi.fn().mockResolvedValue(job()) };
  const knowledge = { invalidate: vi.fn() };
  const service = new LearningService(
    prisma as unknown as PrismaService,
    jobs as unknown as JobsService,
    knowledge as unknown as KnowledgeService,
  );
  return { service, prisma, jobs, knowledge };
}

describe('LearningService', () => {
  it('records a job posted as understood, with nothing corrected and nothing learned', async () => {
    const { service, prisma } = setup();
    await expect(service.recordOutcome('turn-1', 'job-1', seeker)).resolves.toEqual({ correctedFields: [] });
    expect(prisma.aiTurn.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ jobId: 'job-1', correctedFields: [] }) }),
    );
    expect(prisma.aiExample.create).not.toHaveBeenCalled();
  });

  it('learns a corrected category as a suggested example, plus new words', async () => {
    const { service, prisma, jobs } = setup();
    jobs.findOne.mockResolvedValue(job({ category: { id: 'e', slug: 'electrician', name: 'Electrician' }, budgetMax: 3000 }));
    const result = await service.recordOutcome('turn-1', 'job-1', seeker);
    expect(result.correctedFields).toEqual(['category', 'budget']);
    // Only the category is taken from the form; the budget the person
    // typed is not in their words and must not be taught.
    expect(prisma.aiExample.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        text: 'pani ki motor kharab',
        status: 'SUGGESTED',
        expected: expect.objectContaining({ category: 'electrician', budgetMax: 2000, dayOffset: 1 }),
      }),
    });
    const learned = prisma.aiLexiconEntry.create.mock.calls.map(([arg]) => arg.data.term);
    expect(learned).toEqual(expect.arrayContaining(['kharab']));
    expect(learned).not.toContain('ki');
  });

  it('approves a correction once someone else made the same one', async () => {
    const { service, prisma, jobs, knowledge } = setup();
    jobs.findOne.mockResolvedValue(job({ category: { id: 'e', slug: 'electrician', name: 'Electrician' } }));
    prisma.aiExample.findMany.mockResolvedValue([
      { id: 'ex-old', text: 'pani ki motor kharab hai', expected: { category: 'electrician' }, turnId: 'turn-0' },
    ]);
    prisma.aiTurn.findMany.mockResolvedValue([{ id: 'turn-0', userId: 'user-2' }]);
    await service.recordOutcome('turn-1', 'job-1', seeker);
    expect(prisma.aiExample.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['ex-new', 'ex-old'] } },
      data: { status: 'APPROVED' },
    });
    expect(knowledge.invalidate).toHaveBeenCalled();
  });

  it('does not let one person approve their own corrections', async () => {
    const { service, prisma, jobs } = setup();
    jobs.findOne.mockResolvedValue(job({ category: { id: 'e', slug: 'electrician', name: 'Electrician' } }));
    prisma.aiExample.findMany.mockResolvedValue([
      { id: 'ex-old', text: 'pani ki motor kharab hai', expected: { category: 'electrician' }, turnId: 'turn-0' },
    ]);
    prisma.aiTurn.findMany.mockResolvedValue([{ id: 'turn-0', userId: 'user-1' }]);
    await service.recordOutcome('turn-1', 'job-1', seeker);
    expect(prisma.aiExample.updateMany).not.toHaveBeenCalled();
  });

  it('refuses another person’s turn and records a turn only once', async () => {
    const { service } = setup({ userId: 'user-9' });
    await expect(service.recordOutcome('turn-1', 'job-1', seeker)).rejects.toMatchObject({ status: 403 });
    const again = setup({ jobId: 'job-1', correctedFields: ['time'] });
    await expect(again.service.recordOutcome('turn-1', 'job-1', seeker)).resolves.toEqual({ correctedFields: ['time'] });
    expect(again.jobs.findOne).not.toHaveBeenCalled();
  });
});
