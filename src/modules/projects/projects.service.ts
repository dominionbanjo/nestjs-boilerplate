import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { CompanyRole, Prisma, ProjectRole } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PermissionService } from '../../common/permissions/permission.service';
import { writeAuditLog } from '../../common/utils/audit-log';
import { buildPagination, orderByFrom, pageArgs } from '../../common/utils/pagination';
import { assertProjectAccess } from '../../common/utils/project-access';
import type {
  AddProjectMemberDto,
  CreateProjectDto,
  ListProjectsQuery,
  UpdateProjectDto,
  UpdateProjectMemberDto,
} from './projects.dto';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
  ) {}

  async create(userId: string, dto: CreateProjectDto) {
    if (dto.companyId) {
      await this.permissions.requireCompanyPermission(dto.companyId, userId, 'project.create');
      const company = await this.prisma.company.findUnique({ where: { id: dto.companyId } });
      if (!company) {
        throw new NotFoundException({ code: 'COMPANY_NOT_FOUND', message: 'Company not found' });
      }
    }

    const project = await this.prisma.$transaction(async (tx) => {
      const created = await tx.project.create({
        data: {
          name: dto.name,
          key: dto.key ?? null,
          description: dto.description ?? null,
          companyId: dto.companyId ?? null,
          createdBy: userId,
        },
      });
      await tx.projectMember.create({
        data: {
          projectId: created.id,
          userId,
          // Company projects have no owner: the creator is a manager.
          role: dto.companyId ? 'manager' : 'owner',
        },
      });
      return created;
    });

    void writeAuditLog(this.prisma, {
      companyId: project.companyId,
      projectId: project.id,
      actorId: userId,
      entityType: 'project',
      entityId: project.id,
      action: 'created',
      after: { name: project.name, companyId: project.companyId },
    });

    return { ...project, role: (dto.companyId ? 'manager' : 'owner') as ProjectRole };
  }

  async list(userId: string, query: ListProjectsQuery) {
    let companyRole: CompanyRole | null = null;
    if (query.companyId) {
      await this.permissions.requireCompanyPermission(query.companyId, userId, 'project.list');
      const membership = await this.prisma.membership.findUnique({
        where: { userId_companyId: { userId, companyId: query.companyId } },
        select: { role: true },
      });
      companyRole = membership?.role ?? null;
    }

    const where: Prisma.ProjectWhereInput = query.companyId
      ? { companyId: query.companyId }
      : { companyId: null, OR: [{ createdBy: userId }, { members: { some: { userId } } }] };
    if (!query.includeArchived) where.archivedAt = null;
    if (query.search) where.name = { contains: query.search, mode: 'insensitive' };

    const orderBy = orderByFrom<Prisma.ProjectOrderByWithRelationInput>(
      query.sortBy,
      query.sortOrder,
      {
        name: { name: query.sortOrder },
        createdAt: { createdAt: query.sortOrder },
        updatedAt: { updatedAt: query.sortOrder },
      },
      { createdAt: query.sortOrder },
    );

    const [total, rows] = await Promise.all([
      this.prisma.project.count({ where }),
      this.prisma.project.findMany({
        where,
        ...pageArgs(query.page, query.pageSize),
        orderBy,
        include: {
          members: { where: { userId }, select: { role: true } },
          _count: { select: { tasks: true, members: true } },
        },
      }),
    ]);

    const data = rows.map((project) => {
      const memberRole = project.members[0]?.role;
      let role: ProjectRole = memberRole ?? 'member';
      if (project.companyId) {
        if (companyRole === 'owner' || companyRole === 'admin') role = 'manager';
        else if (companyRole === 'viewer' && !memberRole) role = 'viewer';
      } else if (project.createdBy === userId) {
        role = 'owner';
      }
      return {
        id: project.id,
        name: project.name,
        key: project.key,
        description: project.description,
        companyId: project.companyId,
        createdBy: project.createdBy,
        archivedAt: project.archivedAt,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        role,
        taskCount: project._count.tasks,
        memberCount: project._count.members,
      };
    });

    return { data, pagination: buildPagination(query.page, query.pageSize, total) };
  }

  async getOne(userId: string, projectId: string) {
    const access = await assertProjectAccess(this.prisma, userId, projectId, 'viewer');
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { _count: { select: { members: true, tasks: true } } },
    });
    if (!project) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found' });
    }
    return {
      ...project,
      role: access.role,
      companyRole: access.companyRole,
      permissions: [...access.permissions],
      memberCount: project._count.members,
      taskCount: project._count.tasks,
      _count: undefined,
    };
  }

  async update(userId: string, projectId: string, dto: UpdateProjectDto) {
    const access = await assertProjectAccess(this.prisma, userId, projectId, 'viewer');
    if (!access.elevated) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PROJECT_ROLE',
        message: 'Requires project manager access',
      });
    }
    const before = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!before) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found' });
    }
    const project = await this.prisma.project.update({
      where: { id: projectId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.key !== undefined ? { key: dto.key } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.archived !== undefined
          ? { archivedAt: dto.archived ? (before.archivedAt ?? new Date()) : null }
          : {}),
      },
    });
    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId,
      actorId: userId,
      entityType: 'project',
      entityId: projectId,
      action: 'updated',
      before: { name: before.name, key: before.key, archivedAt: before.archivedAt },
      after: { name: project.name, key: project.key, archivedAt: project.archivedAt },
    });
    return project;
  }

  async remove(userId: string, projectId: string) {
    const access = await assertProjectAccess(this.prisma, userId, projectId, 'viewer');
    if (!access.elevated) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PROJECT_ROLE',
        message: 'Requires project manager access',
      });
    }
    const project = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!project) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found' });
    }
    await this.prisma.project.delete({ where: { id: projectId } });
    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId: null,
      actorId: userId,
      entityType: 'project',
      entityId: projectId,
      action: 'deleted',
      before: { name: project.name },
    });
    return { ok: true };
  }

  async listMembers(userId: string, projectId: string, page: number, pageSize: number, search?: string) {
    await assertProjectAccess(this.prisma, userId, projectId, 'viewer');
    const where: Prisma.ProjectMemberWhereInput = {
      projectId,
      ...(search
        ? {
            user: {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
              ],
            },
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.projectMember.count({ where }),
      this.prisma.projectMember.findMany({
        where,
        ...pageArgs(page, pageSize),
        orderBy: { createdAt: 'asc' },
        include: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } },
      }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        role: row.role,
        createdAt: row.createdAt,
        user: row.user,
      })),
      pagination: buildPagination(page, pageSize, total),
    };
  }

  async addMember(userId: string, projectId: string, dto: AddProjectMemberDto) {
    const access = await assertProjectAccess(this.prisma, userId, projectId, 'viewer');
    if (!access.elevated) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PROJECT_ROLE',
        message: 'Requires project manager access',
      });
    }
    const target = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: { id: true, name: true },
    });
    if (!target) {
      throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    }
    if (access.companyId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_companyId: { userId: dto.userId, companyId: access.companyId } },
      });
      if (!membership) {
        throw new BadRequestException({
          code: 'TARGET_NOT_COMPANY_MEMBER',
          message: 'Add the person to the company before adding them to a project',
        });
      }
    }
    const member = await this.prisma.projectMember.upsert({
      where: { projectId_userId: { projectId, userId: dto.userId } },
      create: { projectId, userId: dto.userId, role: dto.role },
      update: { role: dto.role },
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId,
      actorId: userId,
      entityType: 'project_member',
      entityId: member.id,
      action: 'added',
      after: { userId: dto.userId, role: dto.role },
    });
    return { id: member.id, userId: member.userId, role: member.role, user: member.user };
  }

  async updateMemberRole(
    userId: string,
    projectId: string,
    targetUserId: string,
    dto: UpdateProjectMemberDto,
  ) {
    const access = await assertProjectAccess(this.prisma, userId, projectId, 'viewer');
    if (!access.elevated) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PROJECT_ROLE',
        message: 'Requires project manager access',
      });
    }
    const target = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: targetUserId } },
    });
    if (!target) {
      throw new NotFoundException({ code: 'PROJECT_MEMBER_NOT_FOUND', message: 'Project member not found' });
    }
    if (target.role === 'owner') {
      throw new BadRequestException({
        code: 'CANNOT_CHANGE_PROJECT_OWNER',
        message: 'The project owner role cannot be changed',
      });
    }
    const updated = await this.prisma.projectMember.update({
      where: { id: target.id },
      data: { role: dto.role },
    });
    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId,
      actorId: userId,
      entityType: 'project_member',
      entityId: target.id,
      action: 'role_changed',
      before: { role: target.role },
      after: { role: updated.role },
    });
    return { id: updated.id, userId: updated.userId, role: updated.role };
  }

  async removeMember(userId: string, projectId: string, targetUserId: string) {
    const access = await assertProjectAccess(this.prisma, userId, projectId, 'viewer');
    if (!access.elevated) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PROJECT_ROLE',
        message: 'Requires project manager access',
      });
    }
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { companyId: true, createdBy: true },
    });
    if (!project) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found' });
    }
    if (!project.companyId && project.createdBy === targetUserId) {
      throw new BadRequestException({
        code: 'CANNOT_REMOVE_PROJECT_OWNER',
        message: 'A personal project owner cannot be removed from their own project',
      });
    }
    const target = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: targetUserId } },
    });
    if (!target) {
      throw new NotFoundException({ code: 'PROJECT_MEMBER_NOT_FOUND', message: 'Project member not found' });
    }
    await this.prisma.projectMember.delete({ where: { id: target.id } });
    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId,
      actorId: userId,
      entityType: 'project_member',
      entityId: target.id,
      action: 'removed',
      before: { userId: targetUserId, role: target.role },
    });
    return { ok: true };
  }
}
