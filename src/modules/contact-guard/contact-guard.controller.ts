import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RequireRole } from '../../common/auth/identity.decorator.js';

const listSchema = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

/** Admin: tries at sharing contact details, and lifting a pause. */
@Controller('admin/contact-violations')
@RequireRole('admin')
export class ContactGuardController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query({ schema: listSchema }) query: z.infer<typeof listSchema>) {
    const rows = await this.prisma.contactViolation.findMany({
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      include: { user: { select: { id: true, name: true, chatPausedUntil: true, role: { select: { role: true } } } } },
    });
    return rows.map((r) => ({
      id: r.id,
      context: r.context,
      excerpt: r.excerpt,
      action: r.action,
      createdAt: r.createdAt,
      user: { id: r.user.id, name: r.user.name, role: r.user.role.role, chatPausedUntil: r.user.chatPausedUntil },
    }));
  }

  @Post('users/:userId/unpause')
  @HttpCode(200)
  async unpause(@Param('userId', ParseUUIDPipe) userId: string) {
    await this.prisma.user.update({ where: { id: userId }, data: { chatPausedUntil: null } });
    return { ok: true };
  }
}
