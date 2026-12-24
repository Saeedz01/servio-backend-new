import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service.js';

export interface UsageRecord {
  kind: 'llm' | 'stt';
  label: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  audioSeconds?: number;
  costUsd: number;
  userId?: string | null;
}

const DEFAULT_MONTHLY_BUDGET_USD = 15;
const REFRESH_MS = 60_000;

// The monthly spending cap for paid AI calls (AI_MONTHLY_BUDGET_USD,
// default $15). Every paid call is recorded in ai_usage; once this
// calendar month's total reaches the cap, paid models are skipped
// and the app uses free engines or its own rules until the month
// ends. The total is read from the database once a minute and kept
// up to date in memory between reads.
@Injectable()
export class AiBudgetService {
  private readonly logger = new Logger(AiBudgetService.name);
  private spent: { month: string; usd: number; at: number } | null = null;
  private warned = false;

  constructor(private readonly prisma: PrismaService) {}

  get monthlyBudgetUsd(): number {
    const raw = Number(process.env.AI_MONTHLY_BUDGET_USD);
    return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_MONTHLY_BUDGET_USD;
  }

  /** Forget the cached total, so the next read comes from the database. */
  invalidateCache(): void {
    this.spent = null;
  }

  /** What this calendar month (UTC) has cost so far, in US dollars. */
  async monthSpendUsd(now = new Date()): Promise<number> {
    const month = now.toISOString().slice(0, 7);
    if (this.spent && this.spent.month === month && now.getTime() - this.spent.at < REFRESH_MS) return this.spent.usd;
    const start = new Date(`${month}-01T00:00:00.000Z`);
    const sum = await this.prisma.aiUsage.aggregate({ _sum: { costUsd: true }, where: { createdAt: { gte: start } } });
    this.spent = { month, usd: sum._sum.costUsd ?? 0, at: now.getTime() };
    return this.spent.usd;
  }

  /** False once this month's paid calls have reached the cap. */
  async canSpend(): Promise<boolean> {
    try {
      const ok = (await this.monthSpendUsd()) < this.monthlyBudgetUsd;
      if (!ok && !this.warned) {
        this.warned = true;
        this.logger.warn(`AI monthly budget of $${this.monthlyBudgetUsd} reached: paid models are off until next month.`);
      }
      return ok;
    } catch (error) {
      // No ledger (e.g. an unapplied migration) must not stop the app;
      // spending is still capped by the provider's own limit.
      this.logger.warn(`Could not read AI spend: ${String(error)}`);
      return true;
    }
  }

  async record(usage: UsageRecord): Promise<void> {
    if (this.spent) this.spent.usd += usage.costUsd;
    try {
      await this.prisma.aiUsage.create({
        data: {
          kind: usage.kind,
          label: usage.label,
          model: usage.model,
          inputTokens: usage.inputTokens ?? 0,
          outputTokens: usage.outputTokens ?? 0,
          audioSeconds: usage.audioSeconds ?? 0,
          costUsd: usage.costUsd,
          userId: usage.userId ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(`Could not record AI usage: ${String(error)}`);
    }
  }
}
