import { ForbiddenException, Injectable } from '@nestjs/common';
import type { CompanyRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  COMPANY_ROLE_PERMISSIONS,
  OWNER_PERMISSIONS,
  type AnyPermission,
} from '../constants/rbac';

/**
 * Authoritative permission resolution.
 *
 * The JWT carries a snapshot for convenience, but every enforcement decision
 * reads the database: a permission removed from a role must take effect on the
 * next request, not when the 15-minute access token happens to expire.
 */
@Injectable()
export class PermissionService {
  constructor(private readonly prisma: PrismaService) {}

  async membershipRole(companyId: string, userId: string): Promise<CompanyRole | null> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_companyId: { userId, companyId } },
      select: { role: true },
    });
    return membership?.role ?? null;
  }

  /** Resolved permission strings for one membership. Empty when not a member. */
  async permissionsForCompany(companyId: string, userId: string): Promise<string[]> {
    const role = await this.membershipRole(companyId, userId);
    if (!role) return [];
    return [...(COMPANY_ROLE_PERMISSIONS[role] ?? [])];
  }

  /** Union of every company permission the user holds (for JWT claims). */
  async permissionsForUser(userId: string): Promise<string[]> {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      select: { role: true },
    });
    const out = new Set<string>();
    for (const membership of memberships) {
      const perms = COMPANY_ROLE_PERMISSIONS[membership.role] ?? OWNER_PERMISSIONS;
      for (const perm of perms) out.add(perm);
    }
    return [...out];
  }

  async hasCompanyPermission(
    companyId: string,
    userId: string,
    required: AnyPermission,
  ): Promise<boolean> {
    const perms = await this.permissionsForCompany(companyId, userId);
    return perms.includes(required);
  }

  async requireCompanyPermission(
    companyId: string,
    userId: string,
    required: AnyPermission,
  ): Promise<void> {
    if (!(await this.hasCompanyPermission(companyId, userId, required))) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: `Requires permission: ${required} in this company`,
      });
    }
  }

  /** Require one of the listed company roles (owner/admin style gates). */
  async requireRole(companyId: string, userId: string, roles: readonly CompanyRole[]): Promise<void> {
    const role = await this.membershipRole(companyId, userId);
    if (!role || !roles.includes(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: `Requires one of roles: ${roles.join(', ')}`,
      });
    }
  }
}
