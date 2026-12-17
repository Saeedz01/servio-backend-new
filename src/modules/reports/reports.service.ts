import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { SuspensionService } from '../users/suspension.service.js';
import type { CreateReportDto } from './dto/create-report.dto.js';
import type { ListReportsQuery } from './dto/list-reports.dto.js';
import type { ReviewReportDto } from './dto/review-report.dto.js';
import {
  reportDetailInclude,
  toReportDetail,
  toReportEntity,
  toReportListItem,
  type ReportDetail,
  type ReportDetailRow,
  type ReportEntity,
  type ReportListItem,
  type StrikeContext,
} from './entities/report.entity.js';

@Injectable()
export class ReportsService {
  private readonly suspension: SuspensionService;
  private readonly settings: SettingsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() suspension?: SuspensionService,
    @Optional() settings?: SettingsService,
  ) {
    // Optional so unit tests can construct the service with only
    // the Prisma mock; in the app the module always provides the
    // shared SuspensionService and SettingsService. The fallbacks
    // use the same Prisma client, so the strike logic and the
    // settings read are still the single shared ones.
    this.settings = settings ?? new SettingsService(prisma);
    this.suspension = suspension ?? new SuspensionService(prisma, this.settings);
  }

  // File a report. The checks run in this order, before any write:
  // reporter provider exists, reported user exists and is a
  // seeker, the reporter is not reporting themselves, and — for a
  // SERVICE_REQUEST report — the booking exists and belongs to
  // the reported seeker. Filing never suspends anyone and never
  // moves coins: only an admin approval does (see review()).
  //
  // CAVEAT — id-based identity, NOT authentication: there is no
  // auth layer (no JWT, no guard) anywhere in this backend, so
  // `reporterId` is whatever the caller claims. Anyone who knows
  // a provider row id can file a report in that provider's name.
  // Real ownership needs an auth layer that derives the caller
  // from a verified token; until then this only stops casual /
  // accidental misuse. The same caveat covers `adminId` below.
  async create(dto: CreateReportDto): Promise<ReportEntity> {
    // The Zod schema defaults targetType to SEEKER, but the
    // service must not depend on the pipe: callers (and tests)
    // that reach the service directly may omit it.
    const targetType = dto.targetType ?? 'SEEKER';
    if (targetType === 'SERVICE_REQUEST' && !dto.serviceRequestId) {
      throw new BadRequestException(
        'serviceRequestId is required when targetType is SERVICE_REQUEST.',
      );
    }
    if (targetType === 'SEEKER' && dto.serviceRequestId) {
      throw new BadRequestException(
        'serviceRequestId must be omitted when targetType is SEEKER.',
      );
    }
    const reporter = await this.prisma.provider.findUnique({
      where: { id: dto.reporterId },
      include: { user: { select: { id: true } } },
    });
    if (!reporter) {
      throw new NotFoundException(`Provider "${dto.reporterId}" was not found.`);
    }
    const reportedUser = await this.prisma.user.findUnique({
      where: { id: dto.reportedUserId },
      include: { role: true },
    });
    if (!reportedUser) {
      throw new NotFoundException(`User "${dto.reportedUserId}" was not found.`);
    }
    if (reportedUser.role.role !== 'seeker') {
      throw new BadRequestException('Only seekers can be reported.');
    }
    if (reporter.user.id === dto.reportedUserId) {
      throw new BadRequestException('A provider cannot report themselves.');
    }
    if (targetType === 'SERVICE_REQUEST') {
      const booking = await this.prisma.booking.findUnique({
        where: { id: dto.serviceRequestId as string },
      });
      if (!booking) {
        throw new NotFoundException(`Booking "${dto.serviceRequestId}" was not found.`);
      }
      if (booking.seekerId !== dto.reportedUserId) {
        throw new BadRequestException(
          'The service request does not belong to the reported user.',
        );
      }
    }
    const row = await this.prisma.userReport.create({
      data: {
        reporterId: dto.reporterId,
        reportedUserId: dto.reportedUserId,
        reason: dto.reason,
        description: dto.description,
        evidenceUrl: dto.evidenceUrl ?? null,
        targetType,
        serviceRequestId: dto.serviceRequestId ?? null,
      },
    });
    return toReportEntity(row);
  }

  // List, newest first, with reporter / reported summaries,
  // booking details for SERVICE_REQUEST reports, and the strike
  // context of each reported seeker. Two paths, same shape:
  //  - Admin (adminId): the full list, as before, with the
  //    reported seeker's real phone.
  //  - Reporter (reporterId): ONLY that reporter's own reports,
  //    filtered strictly by the resolved provider row, with the
  //    reported seeker's phone masked — a report must not hand
  //    the seeker's number to the reporter outside the unlock.
  //    reporterId may be the provider-row id OR that provider's
  //    user id (the seeker "My reports" screen passes its user
  //    id); a known user with no provider row (a seeker/admin)
  //    cannot have filed reports, so they get an empty list,
  //    not an error. Only a wholly unknown id 404s. Detail and
  //    review stay admin-gated. Filing alone never
  //    suspends or approves anything — the 3-strike path in
  //    review() is untouched.
  //
  // CAVEAT — id-based identity, NOT authentication: see create().
  // A caller who knows another provider's row id can list that
  // provider's reports, exactly as they could file in their name.
  async findAll(query: ListReportsQuery): Promise<ReportListItem[]> {
    if (query.reporterId) {
      if (query.adminId) {
        throw new BadRequestException('Supply exactly one of adminId or reporterId.');
      }
      const reporter =
        (await this.prisma.provider.findUnique({ where: { id: query.reporterId } })) ??
        (await this.prisma.provider.findUnique({ where: { userId: query.reporterId } }));
      if (!reporter) {
        const user = await this.prisma.user.findUnique({ where: { id: query.reporterId } });
        if (user) {
          return [];
        }
        throw new NotFoundException(`Provider "${query.reporterId}" was not found.`);
      }
      const rows = await this.prisma.userReport.findMany({
        where: { reporterId: reporter.id, status: query.status },
        include: reportDetailInclude,
        orderBy: { createdAt: 'desc' },
      });
      return this.toListItems(rows, true);
    }
    if (!query.adminId) {
      throw new ForbiddenException('Only admins can access reports.');
    }
    await this.requireAdmin(query.adminId);
    const rows = await this.prisma.userReport.findMany({
      where: { status: query.status },
      include: reportDetailInclude,
      orderBy: { createdAt: 'desc' },
    });
    return this.toListItems(rows, false);
  }

  // Strike contexts are computed once per reported seeker, for
  // both list paths alike. maskReportedUserPhone is true only
  // on the reporter path (see findAll).
  private async toListItems(
    rows: ReportDetailRow[],
    maskReportedUserPhone: boolean,
  ): Promise<ReportListItem[]> {
    const contexts = new Map<string, StrikeContext>();
    for (const row of rows) {
      if (!contexts.has(row.reportedUserId)) {
        contexts.set(row.reportedUserId, await this.strikeContext(row.reportedUserId));
      }
    }
    return rows.map((row) =>
      toReportListItem(row, contexts.get(row.reportedUserId) as StrikeContext, maskReportedUserPhone),
    );
  }

  // One report for an admin, with the reported seeker's other
  // reports (all statuses, newest first) for context.
  async findOne(id: string, adminId: string): Promise<ReportDetail> {
    const row = await this.prisma.userReport.findUnique({
      where: { id },
      include: reportDetailInclude,
    });
    if (!row) {
      throw new NotFoundException(`Report "${id}" was not found.`);
    }
    await this.requireAdmin(adminId);
    const previous = await this.prisma.userReport.findMany({
      where: { reportedUserId: row.reportedUserId, id: { not: id } },
      orderBy: { createdAt: 'desc' },
    });
    return toReportDetail(
      row,
      await this.strikeContext(row.reportedUserId),
      previous.map(toReportEntity),
    );
  }

  // Decide a report. Only a PENDING report can be reviewed: a
  // second decision is a 409, so a report is counted at most
  // once. The fast-path checks outside the transaction (404,
  // admin 403, non-PENDING 409) run first, but they do not
  // decide alone: inside the SAME transaction the report is
  // CLAIMED atomically (updateMany on status PENDING — a
  // concurrent review that already decided it claims 0 rows
  // and gets a 409), the reported user's row is locked, and the
  // strike / suspension evaluation runs with the status update,
  // so a failed review leaves no strike behind and a successful
  // one cannot lose its suspension. On REJECTED only the status
  // changes. The row lock and claim are exercised with mocks
  // only — no live database is reachable here, so concurrent
  // review behaviour still needs a real-database check on
  // Saeed's machine.
  async review(id: string, dto: ReviewReportDto): Promise<ReportEntity> {
    const existing = await this.prisma.userReport.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Report "${id}" was not found.`);
    }
    await this.requireAdmin(dto.adminId);
    if (existing.status !== 'PENDING') {
      throw new ConflictException('Only a pending report can be reviewed.');
    }
    const reviewedAt = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.userReport.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: dto.decision, reviewedBy: dto.adminId, reviewedAt },
      });
      if (claimed.count === 0) {
        throw new ConflictException('Only a pending report can be reviewed.');
      }
      if (dto.decision === 'APPROVED') {
        await this.suspension.evaluateAfterApproval(existing.reportedUserId, tx, dto.adminId);
      }
      return { ...existing, status: dto.decision, reviewedBy: dto.adminId, reviewedAt };
    });
    return toReportEntity(updated);
  }

  // The admin check shared by the list, detail and review paths:
  // the caller-supplied adminId must name an existing user whose
  // role is admin. Anything else is a 403. See the caveat on
  // create(): without an auth layer this is id-based, not proof.
  private async requireAdmin(adminId: string): Promise<void> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      include: { role: true },
    });
    if (!admin || admin.role.role !== 'admin') {
      throw new ForbiddenException('Only admins can access reports.');
    }
  }

  private async strikeContext(userId: string): Promise<StrikeContext> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const settings = await this.settings.getSettings();
    return {
      approvedStrikes: await this.suspension.countStrikes(userId),
      suspendedUntil: user?.suspendedUntil ?? null,
      suspensionDurationDays: settings.suspensionDurationDays,
    };
  }
}
