import {
  Prisma,
  type BookingStatus,
  type ReportReason,
  type ReportStatus,
  type ReportTargetType,
  type UserReport,
} from '@prisma/client';

// The value a reported seeker's phone takes on the reporter list
// path: reporters never learn the seeker's number from a report
// (phones stay behind the 1-token unlock / reveal). The admin
// list and detail keep the real number. Same sentinel as the
// bookings and jobs mappers.
export const MASKED_PHONE = 'masked';

// What the API returns for a report: the database row, with the
// Prisma enum values as plain strings. No internal fields exist
// beyond these; lastStrikeResetAt is a User field and is never
// part of a report response.
export interface ReportEntity {
  id: string;
  reporterId: string;
  reportedUserId: string;
  reason: ReportReason;
  description: string;
  evidenceUrl: string | null;
  status: ReportStatus;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  targetType: ReportTargetType;
  serviceRequestId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReportReporterSummary {
  providerId: string;
  name: string | null;
}

export interface ReportedUserSummary {
  id: string;
  name: string;
  phone: string;
  role: string;
}

// The booking (service request) a SERVICE_REQUEST report is
// about. A booking has no title of its own, so title and
// description come from its service.
export interface ReportBookingSummary {
  id: string;
  title: string;
  description: string;
  status: BookingStatus;
  seekerId: string;
  seekerName: string;
}

export interface StrikeContext {
  approvedStrikes: number;
  suspendedUntil: Date | null;
  // The CURRENT configured suspension duration in days, from
  // PlatformSettings — not the snapshot applied to any one
  // suspension. The strike threshold itself is fixed at 3 and
  // is deliberately not part of this context.
  suspensionDurationDays: number;
}

export interface ReportListItem extends ReportEntity {
  reporter: ReportReporterSummary;
  reportedUser: ReportedUserSummary;
  booking: ReportBookingSummary | null;
  strikeContext: StrikeContext;
}

export interface ReportDetail extends ReportListItem {
  // The reported seeker's other reports, all statuses, newest
  // first. The report itself is not included.
  previousReports: ReportEntity[];
}

// Always load the reporter (provider → user name), the reported
// user, and the booking context together with a report, so list
// and detail responses can show who filed it, who it is about,
// and which service request it concerns.
export const reportDetailInclude = {
  reporter: { include: { user: { select: { name: true } } } },
  reportedUser: {
    select: { id: true, name: true, phone: true, role: { select: { role: true } } },
  },
  serviceRequest: {
    include: {
      seeker: { select: { id: true, name: true } },
      service: { select: { title: true, description: true } },
    },
  },
} as const;

export type ReportDetailRow = Prisma.UserReportGetPayload<{
  include: typeof reportDetailInclude;
}>;

// Converts a bare database row into the shape the API returns.
export function toReportEntity(report: UserReport): ReportEntity {
  return {
    id: report.id,
    reporterId: report.reporterId,
    reportedUserId: report.reportedUserId,
    reason: report.reason,
    description: report.description,
    evidenceUrl: report.evidenceUrl,
    status: report.status,
    reviewedBy: report.reviewedBy,
    reviewedAt: report.reviewedAt,
    targetType: report.targetType,
    serviceRequestId: report.serviceRequestId,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
  };
}

export function toReportListItem(
  row: ReportDetailRow,
  strikeContext: StrikeContext,
  maskReportedUserPhone = false,
): ReportListItem {
  const booking = row.serviceRequest
    ? {
        id: row.serviceRequest.id,
        title: row.serviceRequest.service.title,
        description: row.serviceRequest.service.description,
        status: row.serviceRequest.status,
        seekerId: row.serviceRequest.seekerId,
        seekerName: row.serviceRequest.seeker.name,
      }
    : null;
  return {
    ...toReportEntity(row),
    reporter: { providerId: row.reporter.id, name: row.reporter.user.name },
    reportedUser: {
      id: row.reportedUser.id,
      name: row.reportedUser.name,
      phone: maskReportedUserPhone ? MASKED_PHONE : row.reportedUser.phone,
      role: row.reportedUser.role.role,
    },
    booking,
    strikeContext,
  };
}

export function toReportDetail(
  row: ReportDetailRow,
  strikeContext: StrikeContext,
  previousReports: ReportEntity[],
): ReportDetail {
  return { ...toReportListItem(row, strikeContext), previousReports };
}
