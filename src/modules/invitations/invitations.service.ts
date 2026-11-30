import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { CompanyRole, ProjectRole } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import {
  GRANTABLE_COMPANY_ROLES,
  GRANTABLE_PROJECT_ROLES,
} from '../../common/constants/enums';
import { MailService } from '../../common/mail/mail.service';
import { PermissionService } from '../../common/permissions/permission.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { writeAuditLog } from '../../common/utils/audit-log';
import { assertProjectAccess } from '../../common/utils/project-access';
import { buildPagination, pageArgs } from '../../common/utils/pagination';
import type { ListInvitationsQuery } from './invitations.dto';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Store only a hash of the bearer token; the raw value exists in the email. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly mail: MailService,
  ) {}

  async create(actorId: string, dto: {
    email: string;
    companyId?: string;
    projectId?: string;
    role: string;
  }) {
    let contextName: string;
    let contextType: 'company' | 'project';

    if (dto.companyId) {
      await this.permissions.requireCompanyPermission(dto.companyId, actorId, 'invitation.create');
      if (!(GRANTABLE_COMPANY_ROLES as readonly string[]).includes(dto.role)) {
        throw new BadRequestException({
          code: 'INVALID_INVITATION_ROLE',
          message: `A company invitation role must be one of: ${GRANTABLE_COMPANY_ROLES.join(', ')}`,
        });
      }
      const company = await this.prisma.company.findUnique({ where: { id: dto.companyId } });
      if (!company) {
        throw new NotFoundException({ code: 'COMPANY_NOT_FOUND', message: 'Company not found' });
      }
      contextName = company.name;
      contextType = 'company';
      await this.assertNotAlreadyMember(dto.email, dto.companyId);
    } else if (dto.projectId) {
      await assertProjectAccess(this.prisma, actorId, dto.projectId, 'manager');
      if (!(GRANTABLE_PROJECT_ROLES as readonly string[]).includes(dto.role)) {
        throw new BadRequestException({
          code: 'INVALID_INVITATION_ROLE',
          message: `A project invitation role must be one of: ${GRANTABLE_PROJECT_ROLES.join(', ')}`,
        });
      }
      const project = await this.prisma.project.findUnique({
        where: { id: dto.projectId },
        select: { name: true, companyId: true },
      });
      if (!project) {
        throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Project not found' });
      }
      // A company project is readable only by company members. Inviting an
      // outsider to the project alone would create a membership the access
      // check refuses, so require company membership first.
      if (project.companyId) {
        const invitee = await this.prisma.user.findUnique({
          where: { email: dto.email },
          select: { id: true },
        });
        const membership = invitee
          ? await this.prisma.membership.findUnique({
              where: {
                userId_companyId: { userId: invitee.id, companyId: project.companyId },
              },
            })
          : null;
        if (!membership) {
          throw new BadRequestException({
            code: 'TARGET_NOT_COMPANY_MEMBER',
            message: 'Add the person to the company first, then invite them to the project',
          });
        }
      }
      contextName = project.name;
      contextType = 'project';
      await this.assertNotAlreadyMember(dto.email, null, dto.projectId);
    } else {
      throw new BadRequestException({
        code: 'INVITATION_SCOPE_REQUIRED',
        message: 'Provide companyId or projectId',
      });
    }

    // Replace a previous pending invitation for the same address + scope.
    await this.prisma.invitation.deleteMany({
      where: {
        email: dto.email,
        status: 'pending',
        ...(dto.companyId ? { companyId: dto.companyId } : {}),
        ...(dto.projectId ? { projectId: dto.projectId } : {}),
      },
    });

    const token = randomBytes(32).toString('base64url');
    const invitation = await this.prisma.invitation.create({
      data: {
        email: dto.email,
        companyId: dto.companyId ?? null,
        projectId: dto.projectId ?? null,
        role: dto.role,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        invitedById: actorId,
      },
    });

    const inviter = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { name: true },
    });
    void this.mail
      .sendInvitationEmail(dto.email, {
        inviterName: inviter?.name ?? 'A teammate',
        contextName,
        contextType,
        role: dto.role,
        token,
      })
      .catch(() => undefined);

    void writeAuditLog(this.prisma, {
      companyId: dto.companyId ?? null,
      projectId: dto.projectId ?? null,
      actorId,
      entityType: 'invitation',
      entityId: invitation.id,
      action: 'created',
      after: { email: dto.email, role: dto.role, contextType },
    });

    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      // Dev convenience: no inbox access locally. Never in production.
      ...(process.env.NODE_ENV === 'production'
        ? {}
        : { inviteToken: token, inviteUrl: `/invitations?token=${token}` }),
    };
  }

  async list(actorId: string, query: ListInvitationsQuery) {
    if (query.companyId) {
      await this.permissions.requireCompanyPermission(query.companyId, actorId, 'invitation.list');
    } else if (query.projectId) {
      await assertProjectAccess(this.prisma, actorId, query.projectId, 'member');
    }
    const where = {
      ...(query.companyId ? { companyId: query.companyId } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.status ? { status: { in: query.status } } : {}),
      ...(query.search ? { email: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.invitation.count({ where }),
      this.prisma.invitation.findMany({
        where,
        ...pageArgs(query.page, query.pageSize),
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role,
        status: row.status,
        companyId: row.companyId,
        projectId: row.projectId,
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
        acceptedAt: row.acceptedAt,
      })),
      pagination: buildPagination(query.page, query.pageSize, total),
    };
  }

  /** Public preview for the accept screen (no secrets beyond the token itself). */
  async preview(token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        company: { select: { name: true } },
        project: { select: { name: true } },
      },
    });
    if (!invitation) {
      throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'Invitation not found' });
    }
    const valid =
      invitation.status === 'pending' && invitation.expiresAt.getTime() > Date.now();
    return {
      email: invitation.email,
      role: invitation.role,
      contextType: invitation.companyId ? 'company' : 'project',
      contextName: invitation.company?.name ?? invitation.project?.name ?? '',
      expiresAt: invitation.expiresAt,
      valid,
      status: invitation.status,
    };
  }

  async accept(userId: string, token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!invitation) {
      throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'Invitation not found' });
    }
    if (invitation.status !== 'pending') {
      throw new BadRequestException({
        code: 'INVITATION_NOT_PENDING',
        message: `This invitation is ${invitation.status}`,
      });
    }
    if (invitation.expiresAt.getTime() <= Date.now()) {
      await this.prisma.invitation.update({
        where: { id: invitation.id },
        data: { status: 'expired' },
      });
      throw new BadRequestException({
        code: 'INVITATION_EXPIRED',
        message: 'This invitation has expired',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (user.email.toLowerCase() !== invitation.email.toLowerCase()) {
      throw new ForbiddenException({
        code: 'INVITATION_EMAIL_MISMATCH',
        message: `This invitation was sent to ${invitation.email}. Sign in with that address.`,
      });
    }

    // A project invitation on a company project still needs company access;
    // membership may have been removed between invite and accept.
    if (invitation.projectId) {
      const project = await this.prisma.project.findUnique({
        where: { id: invitation.projectId },
        select: { companyId: true },
      });
      if (project?.companyId) {
        const membership = await this.prisma.membership.findUnique({
          where: {
            userId_companyId: { userId, companyId: project.companyId },
          },
        });
        if (!membership) {
          throw new BadRequestException({
            code: 'COMPANY_MEMBERSHIP_REQUIRED',
            message: 'You are not a member of this company any more. Ask an admin to add you first.',
          });
        }
      }
    }

    await this.prisma.$transaction(async (tx) => {
      if (invitation.companyId) {
        await tx.membership.upsert({
          where: {
            userId_companyId: { userId, companyId: invitation.companyId },
          },
          create: { userId, companyId: invitation.companyId, role: invitation.role as CompanyRole },
          update: {},
        });
      }
      if (invitation.projectId) {
        await tx.projectMember.upsert({
          where: { projectId_userId: { projectId: invitation.projectId, userId } },
          create: { projectId: invitation.projectId, userId, role: invitation.role as ProjectRole },
          update: {},
        });
      }
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { status: 'accepted', acceptedById: userId, acceptedAt: new Date() },
      });
    });

    void writeAuditLog(this.prisma, {
      companyId: invitation.companyId,
      projectId: invitation.projectId,
      actorId: userId,
      entityType: 'invitation',
      entityId: invitation.id,
      action: 'accepted',
    });

    return {
      ok: true,
      companyId: invitation.companyId,
      projectId: invitation.projectId,
      role: invitation.role,
    };
  }

  async revoke(actorId: string, invitationId: string) {
    const invitation = await this.prisma.invitation.findUnique({ where: { id: invitationId } });
    if (!invitation) {
      throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'Invitation not found' });
    }
    if (invitation.companyId) {
      await this.permissions.requireCompanyPermission(invitation.companyId, actorId, 'invitation.revoke');
    } else if (invitation.projectId) {
      await assertProjectAccess(this.prisma, actorId, invitation.projectId, 'manager');
    }
    const updated = await this.prisma.invitation.update({
      where: { id: invitation.id },
      data: { status: 'revoked' },
    });
    void writeAuditLog(this.prisma, {
      companyId: invitation.companyId,
      projectId: invitation.projectId,
      actorId,
      entityType: 'invitation',
      entityId: invitation.id,
      action: 'revoked',
    });
    return { id: updated.id, status: updated.status };
  }

  /**
   * Re-issue the token + expiry and email it again. A resend rotates the token,
   * so an old link stops working (single-use by construction).
   */
  async resend(actorId: string, invitationId: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
      include: {
        company: { select: { name: true } },
        project: { select: { name: true } },
      },
    });
    if (!invitation) {
      throw new NotFoundException({ code: 'INVITATION_NOT_FOUND', message: 'Invitation not found' });
    }
    if (invitation.status !== 'pending') {
      throw new BadRequestException({
        code: 'INVITATION_NOT_PENDING',
        message: `This invitation is ${invitation.status}`,
      });
    }
    if (invitation.companyId) {
      await this.permissions.requireCompanyPermission(invitation.companyId, actorId, 'invitation.resend');
    } else if (invitation.projectId) {
      await assertProjectAccess(this.prisma, actorId, invitation.projectId, 'manager');
    }

    const token = randomBytes(32).toString('base64url');
    const updated = await this.prisma.invitation.update({
      where: { id: invitation.id },
      data: { tokenHash: hashToken(token), expiresAt: new Date(Date.now() + INVITATION_TTL_MS) },
    });

    const inviter = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { name: true },
    });
    void this.mail
      .sendInvitationEmail(invitation.email, {
        inviterName: inviter?.name ?? 'A teammate',
        contextName: invitation.company?.name ?? invitation.project?.name ?? '',
        contextType: invitation.companyId ? 'company' : 'project',
        role: invitation.role,
        token,
      })
      .catch(() => undefined);

    void writeAuditLog(this.prisma, {
      companyId: invitation.companyId,
      projectId: invitation.projectId,
      actorId,
      entityType: 'invitation',
      entityId: invitation.id,
      action: 'resent',
    });

    return {
      id: updated.id,
      email: updated.email,
      role: updated.role,
      status: updated.status,
      expiresAt: updated.expiresAt,
      ...(process.env.NODE_ENV === 'production'
        ? {}
        : { inviteToken: token, inviteUrl: `/invitations?token=${token}` }),
    };
  }

  private async assertNotAlreadyMember(
    email: string,
    companyId?: string | null,
    projectId?: string | null,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (!user) return;
    if (companyId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_companyId: { userId: user.id, companyId } },
      });
      if (membership) {
        throw new BadRequestException({
          code: 'ALREADY_MEMBER',
          message: 'That person is already a member',
        });
      }
    }
    if (projectId) {
      const member = await this.prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId: user.id } },
      });
      if (member) {
        throw new BadRequestException({
          code: 'ALREADY_MEMBER',
          message: 'That person is already a member of this project',
        });
      }
    }
  }
}
