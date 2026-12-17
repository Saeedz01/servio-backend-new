import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { GetDashboardQuery } from './dto/get-dashboard.dto.js';

// Real database counts for the admin dashboard. Every figure is
// a live COUNT over its table — never a seeded/demo constant —
// so the dashboard cannot drift from the data. There are no
// top-up/refund tables (no money flow), so paid-provider and
// refund-rate figures deliberately do not exist here.
export interface AdminDashboardCounts {
  totalUsers: number;
  providers: number;
  seekers: number;
  admins: number;
  jobs: number;
  pendingJobs: number;
  bookings: number;
  // ContactReveal rows: one per seeker–provider pair that has
  // unlocked a contact (booking accept does not create one;
  // job reveal and bid award do).
  reveals: number;
  pendingReports: number;
  services: number;
}

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async getDashboard(query: GetDashboardQuery): Promise<AdminDashboardCounts> {
    await this.requireAdmin(query.adminId);
    const [
      totalUsers,
      providers,
      seekers,
      admins,
      jobs,
      pendingJobs,
      bookings,
      reveals,
      pendingReports,
      services,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { role: { role: 'provider' } } }),
      this.prisma.user.count({ where: { role: { role: 'seeker' } } }),
      this.prisma.user.count({ where: { role: { role: 'admin' } } }),
      this.prisma.job.count(),
      this.prisma.job.count({ where: { status: 'PENDING' } }),
      this.prisma.booking.count(),
      this.prisma.contactReveal.count(),
      this.prisma.userReport.count({ where: { status: 'PENDING' } }),
      this.prisma.service.count(),
    ]);
    return {
      totalUsers,
      providers,
      seekers,
      admins,
      jobs,
      pendingJobs,
      bookings,
      reveals,
      pendingReports,
      services,
    };
  }

  // Same id-based admin check as the settings module.
  // CAVEAT — id-based identity, NOT authentication: there is no
  // auth layer anywhere in this backend yet, so `adminId` is
  // whatever the caller claims; this only stops casual misuse.
  private async requireAdmin(adminId: string): Promise<void> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      include: { role: true },
    });
    if (!admin || admin.role.role !== 'admin') {
      throw new ForbiddenException('Only admins can access the dashboard counts.');
    }
  }
}
