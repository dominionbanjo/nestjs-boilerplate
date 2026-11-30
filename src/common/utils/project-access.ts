import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { CompanyRole, ProjectRole } from '@prisma/client';
import { PROJECT_ROLE_PERMISSIONS } from '../constants/rbac';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProjectAccess } from '../types';

const ROLE_RANK: Record<ProjectRole, number> = {
  viewer: 1,
  member: 2,
  manager: 3,
  owner: 4,
};

/**
 * Resolve and enforce access to one project.
 *
 * This is the project-scoped half of authorization. It cannot live in a global
 * guard because the project (and therefore its company scope) is only known
 * after a database read.
 *
 * Rules:
 * - company project: the caller must be a company member. A `project_members`
 *   row refines the role; company owner/admin are implicitly elevated. A
 *   company viewer never becomes more than a project viewer.
 * - personal project: the creator owns it; collaborators may be added through
 *   `project_members`.
 *
 * `minRole` uses the hierarchy viewer < member < manager < owner.
 */
export async function assertProjectAccess(
  prisma: PrismaService,
  userId: string,
  projectId: string,
  minRole: ProjectRole = 'viewer',
): Promise<ProjectAccess> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, companyId: true, createdBy: true },
  });
  if (!project) {
    throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found' });
  }

  const member = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true },
  });

  let role: ProjectRole;
  let companyRole: CompanyRole | null = null;
  let elevated = false;
  let moderator = false;

  if (project.companyId) {
    const membership = await prisma.membership.findUnique({
      where: { userId_companyId: { userId, companyId: project.companyId } },
      select: { role: true },
    });
    if (!membership) {
      throw new ForbiddenException({
        code: 'PROJECT_ACCESS_DENIED',
        message: 'You are not a member of this project',
      });
    }
    companyRole = membership.role;
    const companyOwner = membership.role === 'owner' || membership.role === 'admin';
    role = member?.role ?? (membership.role === 'viewer' ? 'viewer' : 'member');
    elevated = companyOwner || role === 'owner' || role === 'manager';
    moderator = companyOwner || role === 'owner';
  } else {
    const isCreator = project.createdBy === userId;
    if (!isCreator && !member) {
      throw new ForbiddenException({
        code: 'PROJECT_ACCESS_DENIED',
        message: 'You are not a member of this project',
      });
    }
    role = isCreator ? 'owner' : (member?.role ?? 'member');
    elevated = role === 'owner' || role === 'manager';
    moderator = role === 'owner';
  }

  if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw new ForbiddenException({
      code: 'INSUFFICIENT_PROJECT_ROLE',
      message: `Requires project role: ${minRole}`,
    });
  }

  return {
    projectId,
    companyId: project.companyId,
    role,
    companyRole,
    elevated,
    moderator,
    permissions: PROJECT_ROLE_PERMISSIONS[role] ?? new Set(),
  };
}

/** owner | manager | company owner/admin. */
export const isElevated = (access: ProjectAccess): boolean => access.elevated;

/** owner or company owner/admin (can moderate other people's content). */
export const isModerator = (access: ProjectAccess): boolean => access.moderator;
