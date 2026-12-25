import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../../../common/auth/auth-user.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { JobsService } from '../../jobs/jobs.service.js';
import type { ExampleExpectation } from '../knowledge/examples.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import { BUILT_IN_LEXICON } from '../knowledge/lexicon.js';
import { normalize, similarity } from '../knowledge/text.js';
import type { DetectedField, JobUnderstanding } from '../job-understanding/rules.js';

/** Two corrections this alike, by different people, approve each other. */
const AGREEMENT_SIMILARITY = 0.55;

// Common words that say nothing about the service, never learned as vocabulary.
const STOPWORDS = new Set(
  (
    'hai hain nahi nai ka ki ke ko mein main mai se aur kar karna karwana karwani raha rahi rahe chahiye hua gaya gayi ho koi kal aaj ' +
    'abhi kya kuch bhai ghar theek thik wala dein do tak pe par mera meri mere hamara apna yeh ye woh wo the is it my a an and to of in on ' +
    'for need please kindly fix repair ho raha hy hogaya hogya bhi jaldi bas sirf ek please plz sir ji hy he hain'
  ).split(' '),
);

type Outcome = {
  categorySlug: string;
  urgency: string;
  preferredDate: string | null;
  timeSlot: string | null;
  budgetMin: number | null;
  budgetMax: number | null;
};

// The learning loop. When a job made from an AI understanding is
// posted, the app reports it here. What the person changed on the
// review card is recorded on the turn (correctedFields): the weekly
// numbers in the admin overview come from it. A changed category also
// becomes a suggested example (and suggested words) for an admin to
// approve; when two different people make the same correction, it is
// approved on its own.
@Injectable()
export class LearningService {
  private readonly logger = new Logger(LearningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly knowledge: KnowledgeService,
  ) {}

  async recordOutcome(turnId: string, jobId: string, user: AuthUser): Promise<{ correctedFields: string[] }> {
    const turn = await this.prisma.aiTurn.findUnique({ where: { id: turnId } });
    if (!turn) throw new NotFoundException('Not found.');
    if (turn.userId !== user.id) throw new ForbiddenException('You do not have access to this action.');
    if (turn.jobId) return { correctedFields: turn.correctedFields };

    // Read through JobsService, so the usual access rules apply.
    const job = await this.jobs.findOne(jobId, user);
    const outcome: Outcome = {
      categorySlug: job.category.slug,
      urgency: job.urgency,
      preferredDate: job.preferredDate ? karachiDate(job.preferredDate) : null,
      timeSlot: job.timeSlot,
      budgetMin: job.budgetMin,
      budgetMax: job.budgetMax,
    };
    const understood = turn.output as unknown as JobUnderstanding;
    const correctedFields = diff(understood, outcome);
    await this.prisma.aiTurn.update({
      where: { id: turn.id },
      data: { jobId, outcome: JSON.parse(JSON.stringify(outcome)), correctedFields },
    });
    if (correctedFields.includes('category')) {
      await this.learnCategory(turn.id, turn.userId, turn.inputText, understood, outcome.categorySlug).catch((error) =>
        this.logger.warn(`Could not learn from turn ${turn.id}: ${String(error)}`),
      );
    }
    return { correctedFields };
  }

  private async learnCategory(
    turnId: string,
    userId: string | null,
    text: string,
    understood: JobUnderstanding,
    categorySlug: string,
  ): Promise<void> {
    // Only the category changes: day, time and budget the person
    // chose on the form may not be in their words at all, and an
    // example must never teach the model to invent them.
    // The model's own day offset is kept in the turn's raw answer.
    const raw = (understood as JobUnderstanding & { raw?: { dayOffset?: number | null } }).raw;
    const dayOffset = understood.preferredDate ? (raw?.dayOffset ?? null) : null;
    const expected: ExampleExpectation = {
      category: categorySlug,
      dayOffset,
      timeSlot: understood.timeSlot,
      urgent: understood.urgency === 'NOW',
      budgetMin: understood.budgetMin,
      budgetMax: understood.budgetMax,
    };
    const created = await this.prisma.aiExample.create({
      data: { text, expected: JSON.parse(JSON.stringify(expected)), status: 'SUGGESTED', source: 'LEARNED', turnId },
    });

    // Agreement: the same correction by someone else approves both.
    const others = await this.prisma.aiExample.findMany({
      where: { status: 'SUGGESTED', source: 'LEARNED', id: { not: created.id } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const agreeing = others.filter(
      (o) => (o.expected as unknown as ExampleExpectation).category === categorySlug && similarity(o.text, text) >= AGREEMENT_SIMILARITY,
    );
    if (agreeing.length) {
      const owners = await this.prisma.aiTurn.findMany({
        where: { id: { in: agreeing.map((a) => a.turnId).filter((id): id is string => !!id) } },
        select: { id: true, userId: true },
      });
      const fromOthers = agreeing.filter((a) => owners.some((o) => o.id === a.turnId && o.userId !== userId));
      if (fromOthers.length) {
        await this.prisma.aiExample.updateMany({
          where: { id: { in: [created.id, ...fromOthers.map((a) => a.id)] } },
          data: { status: 'APPROVED' },
        });
        this.knowledge.invalidate();
      }
    }

    // Suggested vocabulary: the words of the request we do not know yet.
    const known = new Set(
      BUILT_IN_LEXICON.flatMap((w) => w.term.split('/').map((t) => normalize(t))).flatMap((t) => [t, ...t.split(' ')]),
    );
    const candidates = [...new Set(normalize(text).split(' '))].filter(
      (w) => w.length >= 3 && !/^\d+$/.test(w) && !STOPWORDS.has(w) && !known.has(w),
    );
    for (const term of candidates.slice(0, 8)) {
      const existing = await this.prisma.aiLexiconEntry.findUnique({ where: { term } });
      if (!existing) {
        await this.prisma.aiLexiconEntry.create({
          data: { term, meaning: `word used in ${categorySlug} requests`, categorySlug, status: 'SUGGESTED', source: 'LEARNED' },
        });
      } else if (existing.categorySlug === categorySlug && existing.source === 'LEARNED') {
        await this.prisma.aiLexiconEntry.update({ where: { term }, data: { hits: { increment: 1 } } });
      }
    }
  }
}

function diff(understood: JobUnderstanding, outcome: Outcome): DetectedField[] {
  const changed: DetectedField[] = [];
  if (understood.categorySlug !== outcome.categorySlug) changed.push('category');
  const understoodWhen = understood.urgency ?? 'FLEXIBLE';
  if (understoodWhen !== outcome.urgency || (understood.preferredDate ?? null) !== outcome.preferredDate) changed.push('when');
  if ((understood.timeSlot ?? null) !== outcome.timeSlot) changed.push('time');
  if ((understood.budgetMin ?? null) !== outcome.budgetMin || (understood.budgetMax ?? null) !== outcome.budgetMax) {
    changed.push('budget');
  }
  return changed;
}

function karachiDate(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

