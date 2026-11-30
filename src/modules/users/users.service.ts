import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { writeAuditLog } from '../../common/utils/audit-log';
import type { UpdateUserDto } from './users.dto';

const PUBLIC_USER = { id: true, name: true, email: true, avatarUrl: true, createdAt: true } as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        avatarUrl: true,
        provider: true,
        emailVerifiedAt: true,
        isSuperAdmin: true,
        twoFactorEnabled: true,
        plan: true,
        createdAt: true,
        memberships: {
          select: {
            id: true,
            companyId: true,
            role: true,
            joinedAt: true,
            company: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return user;
  }

  async getOne(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: PUBLIC_USER });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return user;
  }

  /** Lightweight picker search (name or email), capped at 10. */
  async search(term: string) {
    if (!term.trim()) return [];
    return this.prisma.user.findMany({
      where: {
        OR: [
          { name: { contains: term, mode: 'insensitive' } },
          { email: { contains: term, mode: 'insensitive' } },
        ],
      },
      select: PUBLIC_USER,
      take: 10,
      orderBy: { name: 'asc' },
    });
  }

  async update(userId: string, dto: UpdateUserDto) {
    const before = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, avatarUrl: true },
    });
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.avatarUrl !== undefined ? { avatarUrl: dto.avatarUrl } : {}),
      },
      select: PUBLIC_USER,
    });
    void writeAuditLog(this.prisma, {
      actorId: userId,
      entityType: 'user',
      entityId: userId,
      action: 'updated',
      before,
      after: { name: user.name, avatarUrl: user.avatarUrl },
    });
    return user;
  }
}
