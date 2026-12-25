import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { PushService } from '../push/push.service.js';
import { CATEGORY_URDU, jobNearby } from '../push/push-messages.js';
import { MatchingService } from './matching.service.js';

// Telling providers about a new job.
//  - In the app (socket): every provider the job reaches, at once.
//  - On the phone (web push), in waves so customers are not flooded
//    and providers are not spammed: the nearest WAVE_SIZE first; if
//    the job still has fewer than ENOUGH_OFFERS after WAVE_GAP, the
//    next WAVE_SIZE; at most MAX_WAVES. Providers who already sent an
//    offer are skipped. Waves are counted on the job (pushWave), so a
//    restart never alerts the same providers twice.

export const WAVE_SIZE = 15;
export const MAX_WAVES = 3;
export const ENOUGH_OFFERS = 2;
const WAVE_GAP_MS = 30 * 60_000;
const SWEEP_MS = 5 * 60_000;

interface AlertJob {
  id: string;
  title: string;
  urgency: string;
  categoryId: string;
  latitude: number;
  longitude: number;
  locationName: string | null;
  category: { name: string; nameRoman: string; slug: string };
}

@Injectable()
export class JobAlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobAlertsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly matching: MatchingService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly gateway?: ServioGateway,
  ) {}

  onModuleInit(): void {
    if (process.env.VITEST || process.env.JOB_ALERT_SWEEP === 'off') return;
    this.timer = setInterval(() => {
      this.sendDueWaves().catch((error) => this.logger.error(`Alert waves failed: ${String(error)}`));
    }, SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** A job was just posted: show it in the app to everyone it reaches, alert the first wave. */
  async jobPosted(jobId: string, entity: unknown): Promise<void> {
    const job = await this.loadJob(jobId);
    if (!job) return;
    const reach = await this.matching.providersInReach(job);
    this.gateway?.emitToUsers(reach.map((r) => r.userId), 'job.posted', entity);
    await this.sendWave(job, reach, 0);
  }

  /** Jobs whose offers are slow: alert the next wave. */
  async sendDueWaves(now = new Date()): Promise<number> {
    const due = await this.prisma.job.findMany({
      where: {
        status: 'PENDING',
        pushWave: { gte: 1, lt: MAX_WAVES },
        pushedAt: { lte: new Date(now.getTime() - WAVE_GAP_MS) },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { id: true, pushWave: true },
      take: 100,
    });
    let sent = 0;
    for (const row of due) {
      const offers = await this.prisma.bid.count({ where: { jobId: row.id, status: { in: ['PENDING', 'ACCEPTED'] } } });
      if (offers >= ENOUGH_OFFERS) {
        await this.prisma.job.update({ where: { id: row.id }, data: { pushWave: MAX_WAVES } });
        continue;
      }
      const job = await this.loadJob(row.id);
      if (!job) continue;
      const bidders = await this.prisma.bid.findMany({ where: { jobId: row.id }, select: { providerId: true } });
      const reach = await this.matching.providersInReach(job, bidders.map((b) => b.providerId));
      sent += await this.sendWave(job, reach, row.pushWave);
    }
    return sent;
  }

  private async sendWave(job: AlertJob, reach: { userId: string; distanceKm: number }[], wave: number): Promise<number> {
    // Ranks are by distance, so wave n is ranks n*WAVE_SIZE.. of the same order.
    const slice = reach.slice(wave * WAVE_SIZE, (wave + 1) * WAVE_SIZE);
    const nextWave = slice.length === 0 ? MAX_WAVES : wave + 1;
    await this.prisma.job.update({ where: { id: job.id }, data: { pushWave: nextWave, pushedAt: new Date() } });
    if (!this.push || slice.length === 0) return 0;
    const category = {
      en: job.category.name,
      ro: job.category.nameRoman || job.category.name,
      ur: CATEGORY_URDU[job.category.slug] ?? job.category.nameRoman,
    };
    const urgent = job.urgency === 'NOW' || job.urgency === 'TODAY';
    // Each provider sees their own distance.
    await Promise.all(
      slice.map((r) =>
        this.push!.sendToUsers(
          [r.userId],
          jobNearby({ id: job.id, title: job.title, urgent, area: job.locationName ?? '' }, category, r.distanceKm),
        ),
      ),
    );
    return slice.length;
  }

  private loadJob(id: string): Promise<AlertJob | null> {
    return this.prisma.job.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        urgency: true,
        categoryId: true,
        latitude: true,
        longitude: true,
        locationName: true,
        category: { select: { name: true, nameRoman: true, slug: true } },
      },
    });
  }
}
