import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PermissionService } from '../../common/permissions/permission.service';
import { writeAuditLog } from '../../common/utils/audit-log';
import { buildPagination, pageArgs } from '../../common/utils/pagination';
import { uniqueCompanySlug } from '../../common/utils/slug';
import type { ListQuery } from '../../common/dto/pagination.dto';
import type { CreateCompanyDto, UpdateCompanyDto, UpdateMemberRoleDto } from './companies.dto';

@Injectable()
export class CompaniesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
  ) {}

  async create(userId: string, dto: CreateCompanyDto) {
    const slug = await uniqueCompanySlug(this.prisma, dto.name);
    const company = await this.prisma.$transaction(async (tx) => {
      const created = await tx.company.create({
        data: { name: dto.name, slug, ownerId: userId },
      });
      await tx.membership.create({
        data: { userId, companyId: created.id, role: 'owner' },
      });
      return created;
    });
    void writeAuditLog(this.prisma, {
      companyId: company.id,
      actorId: userId,
      entityType: 'company',
      entityId: company.id,
      action: 'created',
      after: { name: company.name, slug: company.slug },
    });
    return { ...company, role: 'owner' as const };
  }

  async list(userId: string) {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      include: { company: true },
      orderBy: { joinedAt: 'desc' },
    });
    return memberships.map((m) => ({ ...m.company, role: m.role, joinedAt: m.joinedAt }));
  }

  async getOne(userId: string, companyId: string) {
    const membership = await this.requireMembership(companyId, userId);
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) {
      throw new NotFoundException({ code: 'COMPANY_NOT_FOUND', message: 'Company not found' });
    }
    return { ...company, role: membership.role };
  }

  async update(userId: string, companyId: string, dto: UpdateCompanyDto) {
    await this.permissions.requireCompanyPermission(companyId, userId, 'company.update');
    const before = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!before) {
      throw new NotFoundException({ code: 'COMPANY_NOT_FOUND', message: 'Company not found' });
    }
    const data: { name?: string; slug?: string } = {};
    if (dto.name !== undefined) {
      data.name = dto.name;
      data.slug = await uniqueCompanySlug(this.prisma, dto.name, companyId);
    }
    const company = await this.prisma.company.update({ where: { id: companyId }, data });
    void writeAuditLog(this.prisma, {
      companyId,
      actorId: userId,
      entityType: 'company',
      entityId: companyId,
      action: 'updated',
      before: { name: before.name, slug: before.slug },
      after: { name: company.name, slug: company.slug },
    });
    return company;
  }

  async remove(userId: string, companyId: string) {
    await this.permissions.requireRole(companyId, userId, ['owner']);
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) {
      throw new NotFoundException({ code: 'COMPANY_NOT_FOUND', message: 'Company not found' });
    }
    await this.prisma.company.delete({ where: { id: companyId } });
    void writeAuditLog(this.prisma, {
      companyId: null,
      actorId: userId,
      entityType: 'company',
      entityId: companyId,
      action: 'deleted',
      before: { name: company.name, slug: company.slug },
    });
    return { ok: true };
  }

  async me(userId: string, companyId: string) {
    const membership = await this.requireMembership(companyId, userId);
    const permissions = await this.permissions.permissionsForCompany(companyId, userId);
    return { companyId, role: membership.role, permissions, joinedAt: membership.joinedAt };
  }

  async listMembers(companyId: string, userId: string, query: ListQuery) {
    await this.requireMembership(companyId, userId);
    const where = {
      companyId,
      ...(query.search
        ? {
            user: {
              OR: [
                { name: { contains: query.search, mode: 'insensitive' as const } },
                { email: { contains: query.search, mode: 'insensitive' as const } },
              ],
            },
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.membership.count({ where }),
      this.prisma.membership.findMany({
        where,
        ...pageArgs(query.page, query.pageSize),
        orderBy: { joinedAt: 'desc' },
        include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } },
      }),
    ]);
    return {
      data: rows.map((m) => ({
        id: m.id,
        userId: m.userId,
        role: m.role,
        joinedAt: m.joinedAt,
        user: m.user,
      })),
      pagination: buildPagination(query.page, query.pageSize, total),
    };
  }

  async updateMemberRole(
    actorId: string,
    companyId: string,
    targetUserId: string,
    dto: UpdateMemberRoleDto,
  ) {
    await this.permissions.requireCompanyPermission(companyId, actorId, 'company.manage');
    const target = await this.prisma.membership.findUnique({
      where: { userId_companyId: { userId: targetUserId, companyId } },
    });
    if (!target) {
      throw new NotFoundException({ code: 'MEMBERSHIP_NOT_FOUND', message: 'Member not found' });
    }
    if (target.role === 'owner') {
      throw new ForbiddenException({
        code: 'CANNOT_CHANGE_OWNER',
        message: 'The company owner role cannot be changed',
      });
    }
    const updated = await this.prisma.membership.update({
      where: { id: target.id },
      data: { role: dto.role },
    });
    void writeAuditLog(this.prisma, {
      companyId,
      actorId,
      entityType: 'membership',
      entityId: target.id,
      action: 'role_changed',
      before: { role: target.role },
      after: { role: updated.role },
    });
    return { id: updated.id, userId: updated.userId, role: updated.role };
  }

  /**
   * Removing a company member also removes their project memberships in that
   * company's projects. Without this they keep project access through a stale
   * `project_members` row, which is a real escalation after offboarding.
   */
  async removeMember(actorId: string, companyId: string, targetUserId: string) {
    await this.permissions.requireCompanyPermission(companyId, actorId, 'company.manage');
    const target = await this.prisma.membership.findUnique({
      where: { userId_companyId: { userId: targetUserId, companyId } },
    });
    if (!target) {
      throw new NotFoundException({ code: 'MEMBERSHIP_NOT_FOUND', message: 'Member not found' });
    }
    if (target.role === 'owner') {
      throw new BadRequestException({
        code: 'CANNOT_REMOVE_OWNER',
        message: 'The company owner cannot be removed',
      });
    }
    await this.prisma.$transaction([
      this.prisma.projectMember.deleteMany({
        where: { userId: targetUserId, project: { companyId } },
      }),
      this.prisma.membership.delete({ where: { id: target.id } }),
    ]);
    void writeAuditLog(this.prisma, {
      companyId,
      actorId,
      entityType: 'membership',
      entityId: target.id,
      action: 'removed',
      before: { userId: targetUserId, role: target.role },
    });
    return { ok: true };
  }

  private async requireMembership(companyId: string, userId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_companyId: { userId, companyId } },
    });
    if (!membership) {
      throw new ForbiddenException({
        code: 'COMPANY_ACCESS_DENIED',
        message: 'You are not a member of this company',
      });
    }
    return membership;
  }
}
