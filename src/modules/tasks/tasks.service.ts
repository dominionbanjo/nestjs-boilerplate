import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TASK_TRANSITIONS } from '../../common/constants/enums';
import { PrismaService } from '../../common/prisma/prisma.service';
import { writeAuditLog } from '../../common/utils/audit-log';
import { buildPagination, orderByFrom, pageArgs } from '../../common/utils/pagination';
import { assertProjectAccess } from '../../common/utils/project-access';
import type { CreateTaskDto, ListTasksQuery, UpdateTaskDto } from './tasks.dto';

const TASK_INCLUDE = {
  assignee: { select: { id: true, name: true, email: true, avatarUrl: true } },
  creator: { select: { id: true, name: true, email: true, avatarUrl: true } },
} as const;

@Injectable()
export class TasksService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, projectId: string, dto: CreateTaskDto) {
    const access = await assertProjectAccess(this.prisma, userId, projectId, 'member');
    if (dto.assigneeId) {
      await this.assertAssigneeAllowed(dto.assigneeId, userId, projectId, access.companyId);
    }

    const task = await this.prisma.task.create({
      data: {
        projectId,
        title: dto.title,
        description: dto.description ?? null,
        priority: dto.priority,
        assigneeId: dto.assigneeId ?? null,
        dueDate: dto.dueDate ?? null,
        createdBy: userId,
      },
      include: TASK_INCLUDE,
    });
    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId,
      actorId: userId,
      entityType: 'task',
      entityId: task.id,
      action: 'created',
      after: { title: task.title, status: task.status, priority: task.priority },
    });
    return task;
  }

  async list(userId: string, projectId: string, query: ListTasksQuery) {
    await assertProjectAccess(this.prisma, userId, projectId, 'viewer');

    const where: Prisma.TaskWhereInput = {
      projectId,
      ...(query.status ? { status: { in: query.status } } : {}),
      ...(query.priority ? { priority: { in: query.priority } } : {}),
      ...(query.assigneeId ? { assigneeId: query.assigneeId } : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: 'insensitive' } },
              { description: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const orderBy = orderByFrom<Prisma.TaskOrderByWithRelationInput>(
      query.sortBy,
      query.sortOrder,
      {
        title: { title: query.sortOrder },
        dueDate: { dueDate: query.sortOrder },
        priority: { priority: query.sortOrder },
        createdAt: { createdAt: query.sortOrder },
        updatedAt: { updatedAt: query.sortOrder },
      },
      { createdAt: query.sortOrder },
    );

    const [total, rows] = await Promise.all([
      this.prisma.task.count({ where }),
      this.prisma.task.findMany({
        where,
        ...pageArgs(query.page, query.pageSize),
        orderBy,
        include: TASK_INCLUDE,
      }),
    ]);

    return { data: rows, pagination: buildPagination(query.page, query.pageSize, total) };
  }

  async getOne(userId: string, taskId: string) {
    const task = await this.loadTask(taskId);
    await assertProjectAccess(this.prisma, userId, task.projectId, 'viewer');
    return task;
  }

  async update(userId: string, taskId: string, dto: UpdateTaskDto) {
    const task = await this.loadTask(taskId);
    const access = await assertProjectAccess(this.prisma, userId, task.projectId, 'member');

    if (dto.status && dto.status !== task.status) {
      const allowed = TASK_TRANSITIONS[task.status] ?? [];
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException({
          code: 'INVALID_TRANSITION',
          message: `Cannot move a task from ${task.status} to ${dto.status}`,
        });
      }
    }
    if (dto.assigneeId) {
      await this.assertAssigneeAllowed(dto.assigneeId, userId, task.projectId, access.companyId);
    }

    const task2 = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.assigneeId !== undefined ? { assigneeId: dto.assigneeId } : {}),
        ...(dto.dueDate !== undefined ? { dueDate: dto.dueDate } : {}),
        ...(dto.status !== undefined
          ? {
              status: dto.status,
              resolvedAt:
                dto.status === 'resolved'
                  ? new Date()
                  : task.status === 'resolved'
                    ? null
                    : task.resolvedAt,
            }
          : {}),
      },
      include: TASK_INCLUDE,
    });

    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId: task.projectId,
      actorId: userId,
      entityType: 'task',
      entityId: taskId,
      action: 'updated',
      before: {
        title: task.title,
        status: task.status,
        priority: task.priority,
        assigneeId: task.assigneeId,
      },
      after: {
        title: task2.title,
        status: task2.status,
        priority: task2.priority,
        assigneeId: task2.assigneeId,
      },
    });
    return task2;
  }

  async remove(userId: string, taskId: string) {
    const task = await this.loadTask(taskId);
    const access = await assertProjectAccess(this.prisma, userId, task.projectId, 'member');
    if (!access.elevated && !access.permissions.has('task.delete')) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PROJECT_ROLE',
        message: 'Requires project manager access',
      });
    }
    await this.prisma.task.delete({ where: { id: taskId } });
    void writeAuditLog(this.prisma, {
      companyId: access.companyId,
      projectId: task.projectId,
      actorId: userId,
      entityType: 'task',
      entityId: taskId,
      action: 'deleted',
      before: { title: task.title, status: task.status },
    });
    return { ok: true };
  }

  private async loadTask(taskId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      include: TASK_INCLUDE,
    });
    if (!task) {
      throw new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found' });
    }
    return task;
  }

  private async assertAssigneeAllowed(
    assigneeId: string,
    actorId: string,
    projectId: string,
    companyId: string | null,
  ): Promise<void> {
    if (assigneeId === actorId) return;
    const user = await this.prisma.user.findUnique({
      where: { id: assigneeId },
      select: { id: true },
    });
    if (!user) {
      throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'Assignee not found' });
    }
    const projectMember = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: assigneeId } },
      select: { id: true },
    });
    if (projectMember) return;
    if (companyId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_companyId: { userId: assigneeId, companyId } },
        select: { id: true },
      });
      if (membership) return;
    }
    throw new BadRequestException({
      code: 'ASSIGNEE_NOT_IN_PROJECT',
      message: 'The assignee must be a member of this project',
    });
  }
}
