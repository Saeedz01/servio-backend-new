import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { UsersService } from './users.service.js';
import { updateUserSchema } from './dto/update-user.dto.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    user: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    role: { findUnique: vi.fn() },
    provider: { findUnique: vi.fn(), update: vi.fn() },
  };
}

const roleRow = { id: 'role-provider', role: 'provider', status: 'ACTIVE' };

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    name: 'Rafiq Ahmed',
    phone: '0300-2222222',
    password: 'hashed',
    roleId: 'role-provider',
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
    role: roleRow,
    provider: { id: 'provider-1', userId: 'user-1', profilePic: '' },
    ...overrides,
  };
}

describe('UsersService', () => {
  it('register: rejects a phone number that is already taken', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(userRow());
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.register({ name: 'New', phone: '0300-2222222', password: 'secret1', role: 'seeker' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('register: creates the user and a provider row, without the password in the result', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.role.findUnique.mockResolvedValue(roleRow);
    prisma.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      userRow({ name: data.name, phone: data.phone, password: data.password }),
    );
    const service = new UsersService(prisma as unknown as PrismaService);

    const created = await service.register({
      name: 'Rafiq Ahmed',
      phone: '0300-2222222',
      password: 'secret1',
      role: 'provider',
    });

    expect(created).not.toHaveProperty('password');
    expect(created.role).toBe('provider');
    expect(prisma.user.create).toHaveBeenCalledOnce();
    const createArg = prisma.user.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(createArg.data.provider).toBeDefined();
  });

  it('login: rejects a wrong password', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    prisma.user.findUnique.mockResolvedValue(userRow({ password: hash }));
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.login({ phone: '0300-2222222', password: 'wrong-password' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('login: returns the user for the right password', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    prisma.user.findUnique.mockResolvedValue(userRow({ password: hash }));
    const service = new UsersService(prisma as unknown as PrismaService);

    const loggedIn = await service.login({ phone: '0300-2222222', password: 'correct-password' });

    expect(loggedIn.name).toBe('Rafiq Ahmed');
    expect(loggedIn).not.toHaveProperty('password');
    expect(loggedIn.providerId).toBe('provider-1');
  });

  it('login: returns a null providerId for a seeker with no provider row', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    prisma.user.findUnique.mockResolvedValue(
      userRow({ password: hash, role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' }, provider: null }),
    );
    const service = new UsersService(prisma as unknown as PrismaService);

    const loggedIn = await service.login({ phone: '0300-1111111', password: 'correct-password' });

    expect(loggedIn.providerId).toBeNull();
  });

  it('login: a suspended seeker still logs in, with isSuspended and suspendedUntil in the response', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    const until = new Date(Date.now() + 60_000);
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        password: hash,
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        suspendedUntil: until,
        lastStrikeResetAt: null,
      }),
    );
    const service = new UsersService(prisma as unknown as PrismaService);

    const loggedIn = await service.login({ phone: '0300-1111111', password: 'correct-password' });

    expect(loggedIn.isSuspended).toBe(true);
    expect(loggedIn.suspendedUntil).toEqual(until);
    expect(loggedIn).not.toHaveProperty('lastStrikeResetAt');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('login: an expired suspension is cleared at login, and a provider is never reported suspended', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    const expiredUntil = new Date(Date.now() - 1000);
    prisma.user.update.mockResolvedValue({});
    const service = new UsersService(prisma as unknown as PrismaService);

    prisma.user.findUnique.mockResolvedValue(
      userRow({
        password: hash,
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        suspendedUntil: expiredUntil,
        lastStrikeResetAt: null,
      }),
    );
    const seeker = await service.login({ phone: '0300-1111111', password: 'correct-password' });
    expect(seeker.isSuspended).toBe(false);
    expect(seeker.suspendedUntil).toBeNull();
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { suspendedUntil: null, lastStrikeResetAt: expiredUntil },
    });

    prisma.user.findUnique.mockResolvedValue(
      userRow({ password: hash, suspendedUntil: new Date(Date.now() + 60_000) }),
    );
    const provider = await service.login({ phone: '0300-2222222', password: 'correct-password' });
    expect(provider.isSuspended).toBe(false);
  });

  it('update: rejects an unknown user and a phone taken by someone else', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(service.update('missing', { name: 'New' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.user.findUnique
      .mockResolvedValueOnce(userRow())
      .mockResolvedValueOnce(userRow({ id: 'user-2', phone: '0300-3333333' }));
    await expect(service.update('user-1', { phone: '0300-3333333' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  // Status-change guard: `actorId` is the caller-supplied identity
  // (there is no auth layer yet). The lookup below answers by id,
  // so the guard's presence / existence / authorisation checks can
  // be exercised without sequencing mockResolvedValueOnce calls:
  // target, actor and final re-read all go through findUnique.
  function guardPrismaMock() {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id?: string; phone?: string } }) => {
        if (where.id === 'admin-1') {
          return userRow({
            id: 'admin-1',
            role: { id: 'role-admin', role: 'admin', status: 'ACTIVE' },
          });
        }
        if (where.id === 'user-1') return userRow();
        if (where.id === 'user-2') return userRow({ id: 'user-2' });
        return null;
      },
    );
    prisma.user.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => userRow({ ...data }),
    );
    return prisma;
  }

  it('update: self-toggling ACTIVE to SUSPENDED succeeds and writes the status', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { status: 'SUSPENDED', actorId: 'user-1' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.status).toBe('SUSPENDED');
    expect(updateArg.data).not.toHaveProperty('actorId');
  });

  it('update: self-toggling SUSPENDED back to ACTIVE succeeds', async () => {
    const prisma = guardPrismaMock();
    prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id?: string; phone?: string } }) => {
        if (where.id === 'user-1') return userRow({ status: 'SUSPENDED' });
        return null;
      },
    );
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { status: 'ACTIVE', actorId: 'user-1' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.status).toBe('ACTIVE');
  });

  it('update: an admin toggling anyone else succeeds', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { status: 'SUSPENDED', actorId: 'admin-1' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.status).toBe('SUSPENDED');
  });

  it('update: another non-admin user toggling someone else is forbidden and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.update('user-1', { status: 'SUSPENDED', actorId: 'user-2' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a status change without actorId is forbidden and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(service.update('user-1', { status: 'SUSPENDED' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a status change naming an unknown actor is a 404 and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.update('user-1', { status: 'SUSPENDED', actorId: 'missing-actor' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a status change for an unknown target is a 404 and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.update('missing', { status: 'SUSPENDED', actorId: 'admin-1' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a non-status update without actorId still works and never writes actorId', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { name: 'New Name' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.name).toBe('New Name');
    expect(updateArg.data).not.toHaveProperty('status');
    expect(updateArg.data).not.toHaveProperty('actorId');
  });

  it('updateUserSchema: an invalid status is rejected, actorId must be a UUID when present', () => {
    expect(updateUserSchema.safeParse({ status: 'BANNED' }).success).toBe(false);
    expect(updateUserSchema.safeParse({ status: 'SUSPENDED', actorId: 'not-a-uuid' }).success).toBe(
      false,
    );
    expect(
      updateUserSchema.safeParse({
        status: 'SUSPENDED',
        actorId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(true);
    expect(updateUserSchema.safeParse({ name: 'New Name' }).success).toBe(true);
  });
});
