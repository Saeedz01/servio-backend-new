import { ForbiddenException } from '@nestjs/common';
import { AdminService } from './admin.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

const ADMIN_ID = '44444444-4444-4444-8444-444444444444';

function makePrismaMock() {
  return {
    user: { findUnique: vi.fn(), count: vi.fn() },
    job: { count: vi.fn() },
    booking: { count: vi.fn() },
    contactReveal: { count: vi.fn() },
    userReport: { count: vi.fn() },
    service: { count: vi.fn() },
  };
}

describe('AdminService', () => {
  it('getDashboard: returns real counts from the database tables', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ id: ADMIN_ID, role: { role: 'admin' } });
    prisma.user.count
      .mockResolvedValueOnce(12) // totalUsers
      .mockResolvedValueOnce(5) // providers
      .mockResolvedValueOnce(6) // seekers
      .mockResolvedValueOnce(1); // admins
    prisma.job.count.mockResolvedValueOnce(9).mockResolvedValueOnce(4);
    prisma.booking.count.mockResolvedValue(7);
    prisma.contactReveal.count.mockResolvedValue(3);
    prisma.userReport.count.mockResolvedValue(2);
    prisma.service.count.mockResolvedValue(11);
    const service = new AdminService(prisma as unknown as PrismaService);

    await expect(service.getDashboard({ adminId: ADMIN_ID })).resolves.toEqual({
      totalUsers: 12,
      providers: 5,
      seekers: 6,
      admins: 1,
      jobs: 9,
      pendingJobs: 4,
      bookings: 7,
      reveals: 3,
      pendingReports: 2,
      services: 11,
    });
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: { role: { role: 'provider' } },
    });
    expect(prisma.userReport.count).toHaveBeenCalledWith({ where: { status: 'PENDING' } });
  });

  it('getDashboard: a non-admin (or unknown id) is refused and no counts run', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', role: { role: 'seeker' } });
    const service = new AdminService(prisma as unknown as PrismaService);

    await expect(service.getDashboard({ adminId: ADMIN_ID })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.getDashboard({ adminId: ADMIN_ID })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.user.count).not.toHaveBeenCalled();
  });
});
