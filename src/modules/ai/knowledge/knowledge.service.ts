import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { BUILT_IN_EXAMPLES, type ExampleExpectation, type WorkedExample } from './examples.js';
import { BUILT_IN_LEXICON, sttHintWords, type LexiconEntry } from './lexicon.js';
import { similarity } from './text.js';

export interface CatalogCategory {
  id: string;
  slug: string;
  name: string;
  nameRoman: string;
  description: string;
  subcategories: string[];
}

const CACHE_MS = 5 * 60_000;

// What the AI knows: the service catalogue from the database, the
// built-in vocabulary and examples, and the approved words and
// examples learned from corrections. Everything is cached for a few
// minutes, so understanding a request costs no database round trip.
@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);
  private cache: {
    at: number;
    catalog: CatalogCategory[];
    lexicon: LexiconEntry[];
    examples: WorkedExample[];
  } | null = null;
  private loading: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Drop the cache, e.g. after an admin approves a word or an example. */
  invalidate(): void {
    this.cache = null;
  }

  async catalog(): Promise<CatalogCategory[]> {
    return (await this.load()).catalog;
  }

  async lexicon(): Promise<LexiconEntry[]> {
    return (await this.load()).lexicon;
  }

  /** The `limit` examples whose words are closest to `text`, most similar first. */
  async similarExamples(text: string, limit = 6): Promise<WorkedExample[]> {
    const { examples } = await this.load();
    return examples
      .map((example) => ({ example, score: similarity(text, example.text) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((s) => s.example);
  }

  /** Spelling hints for speech-to-text: local service words. */
  async sttHints(): Promise<string[]> {
    try {
      return sttHintWords(await this.lexicon());
    } catch {
      return sttHintWords(BUILT_IN_LEXICON);
    }
  }

  private async load() {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache;
    this.loading ??= this.refresh().finally(() => {
      this.loading = null;
    });
    await this.loading;
    return this.cache!;
  }

  private async refresh(): Promise<void> {
    const [categories, words, examples] = await Promise.all([
      this.prisma.serviceCategory.findMany({
        where: { isActive: true },
        include: { subcategories: { orderBy: { name: 'asc' } } },
        orderBy: { name: 'asc' },
      }),
      this.prisma.aiLexiconEntry.findMany({ where: { status: 'APPROVED' }, orderBy: { hits: 'desc' }, take: 300 }),
      this.prisma.aiExample.findMany({ where: { status: 'APPROVED' }, orderBy: { updatedAt: 'desc' }, take: 500 }),
    ]);
    const catalog = categories.map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      nameRoman: c.nameRoman,
      description: c.description,
      subcategories: c.subcategories.map((s) => s.name),
    }));
    const lexicon: LexiconEntry[] = [
      ...BUILT_IN_LEXICON,
      ...words.map((w) => ({ term: w.term, meaning: w.meaning, categorySlug: w.categorySlug ?? undefined })),
    ];
    const learned: WorkedExample[] = examples.map((row) => ({
      text: row.text,
      expected: row.expected as unknown as ExampleExpectation,
      note: 'confirmed by a customer',
    }));
    this.cache = { at: Date.now(), catalog, lexicon, examples: [...learned, ...BUILT_IN_EXAMPLES] };
    this.logger.debug(`Knowledge loaded: ${catalog.length} categories, ${lexicon.length} words, ${this.cache.examples.length} examples`);
  }
}
