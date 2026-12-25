import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AiReviewStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { KnowledgeService } from './knowledge/knowledge.service.js';
import { normalize } from './knowledge/text.js';
import { AiBudgetService } from './usage/ai-budget.service.js';

const FIELDS = ['category', 'when', 'time', 'budget'] as const;

// What the admin screen shows and changes: spending against the cap,
// how often people correct each field, and the learned examples and
// words waiting for review.
@Injectable()
export class AiAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly budget: AiBudgetService,
    private readonly knowledge: KnowledgeService,
  ) {}

  async overview(now = new Date()) {
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const [spentUsd, turns, posted, pendingExamples, pendingWords, byEngine, recent] = await Promise.all([
      this.budget.monthSpendUsd(now),
      this.prisma.aiTurn.count({ where: { createdAt: { gte: since } } }),
      this.prisma.aiTurn.findMany({
        where: { createdAt: { gte: since }, jobId: { not: null } },
        select: { correctedFields: true },
      }),
      this.prisma.aiExample.count({ where: { status: 'SUGGESTED' } }),
      this.prisma.aiLexiconEntry.count({ where: { status: 'SUGGESTED' } }),
      this.prisma.aiTurn.groupBy({
        by: ['engine'],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
        _avg: { latencyMs: true },
      }),
      this.prisma.aiTurn.findMany({
        where: { jobId: { not: null }, NOT: { correctedFields: { isEmpty: true } } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, inputText: true, correctedFields: true, output: true, outcome: true, createdAt: true },
      }),
    ]);
    const correctionRate = Object.fromEntries(
      FIELDS.map((f) => [f, posted.length ? posted.filter((p) => p.correctedFields.includes(f)).length / posted.length : null]),
    );
    return {
      budget: { monthlyUsd: this.budget.monthlyBudgetUsd, spentUsd: round(spentUsd, 4) },
      last30Days: {
        turns,
        posted: posted.length,
        keptAsUnderstood: posted.length ? posted.filter((p) => !p.correctedFields.length).length / posted.length : null,
        correctionRate,
        engines: byEngine.map((e) => ({ engine: e.engine, turns: e._count._all, avgLatencyMs: Math.round(e._avg.latencyMs ?? 0) })),
      },
      waitingForReview: { examples: pendingExamples, words: pendingWords },
      recentCorrections: recent.map((r) => ({
        id: r.id,
        text: r.inputText,
        correctedFields: r.correctedFields,
        understoodCategory: (r.output as { categorySlug?: string | null }).categorySlug ?? null,
        postedCategory: (r.outcome as { categorySlug?: string } | null)?.categorySlug ?? null,
        createdAt: r.createdAt,
      })),
    };
  }

  listExamples(status: AiReviewStatus) {
    return this.prisma.aiExample.findMany({ where: { status }, orderBy: { createdAt: 'desc' }, take: 200 });
  }

  async reviewExample(id: string, status: AiReviewStatus) {
    const found = await this.prisma.aiExample.findUnique({ where: { id } });
    if (!found) throw new NotFoundException('Not found.');
    const row = await this.prisma.aiExample.update({ where: { id }, data: { status } });
    this.knowledge.invalidate();
    return row;
  }

  listWords(status: AiReviewStatus) {
    return this.prisma.aiLexiconEntry.findMany({ where: { status }, orderBy: [{ hits: 'desc' }, { createdAt: 'desc' }], take: 300 });
  }

  async addWord(input: { term: string; meaning: string; categorySlug?: string | null }) {
    const term = normalize(input.term);
    if (!term) throw new ConflictException('Write the word first.');
    if (input.categorySlug) {
      const category = await this.prisma.serviceCategory.findUnique({ where: { slug: input.categorySlug } });
      if (!category) throw new NotFoundException('Unknown service.');
    }
    const row = await this.prisma.aiLexiconEntry.upsert({
      where: { term },
      create: { term, meaning: input.meaning.trim(), categorySlug: input.categorySlug ?? null, status: 'APPROVED', source: 'ADMIN' },
      update: { meaning: input.meaning.trim(), categorySlug: input.categorySlug ?? null, status: 'APPROVED', source: 'ADMIN' },
    });
    this.knowledge.invalidate();
    return row;
  }

  async reviewWord(id: string, patch: { status: AiReviewStatus; meaning?: string; categorySlug?: string | null }) {
    const found = await this.prisma.aiLexiconEntry.findUnique({ where: { id } });
    if (!found) throw new NotFoundException('Not found.');
    const row = await this.prisma.aiLexiconEntry.update({
      where: { id },
      data: {
        status: patch.status,
        ...(patch.meaning !== undefined ? { meaning: patch.meaning.trim() } : {}),
        ...(patch.categorySlug !== undefined ? { categorySlug: patch.categorySlug } : {}),
      },
    });
    this.knowledge.invalidate();
    return row;
  }
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
