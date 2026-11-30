import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { CompanyRole } from '@prisma/client';
import type { Request } from 'express';
import { PERMISSIONS_KEY, ROLES_KEY } from '../decorators/access.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { PermissionService } from '../permissions/permission.service';
import { WorkspaceService } from '../workspace/workspace.service';
import type { AnyPermission } from '../constants/rbac';
import type { AuthenticatedUser } from '../types';

interface AuthRequest extends Request {
  user?: AuthenticatedUser;
}

/**
 * Workspace-aware role/permission guard.
 *
 * `@Permissions(...)` and `@Roles(...)` are resolved against the ONE company the
 * request addresses (`X-Company-Id`, `:companyId`, `?companyId=`, body). No
 * cross-company union, no personal/project role leakage. A route requiring a
 * company permission with no company context is denied.
 *
 * Project routes do not use this guard's company axis; they call
 * `assertProjectAccess` in the service, where the project row is available.
 */
@Injectable()
export class RbacGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissions: PermissionService,
    private readonly workspace: WorkspaceService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredPermissions = this.reflector.getAllAndOverride<AnyPermission[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles?.length && !requiredPermissions?.length) return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const user = request.user;
    if (!user) throw new ForbiddenException({ code: 'NOT_AUTHENTICATED', message: 'Not authenticated' });

    const companyId = this.workspace.resolveCompanyId(request);
    if (!companyId) {
      throw new ForbiddenException({
        code: 'COMPANY_CONTEXT_REQUIRED',
        message:
          'This action requires a company context. Send X-Company-Id or address a company resource.',
      });
    }

    if (requiredRoles?.length) {
      await this.permissions.requireRole(companyId, user.id, requiredRoles as CompanyRole[]);
    }
    for (const perm of requiredPermissions ?? []) {
      await this.permissions.requireCompanyPermission(companyId, user.id, perm);
    }
    return true;
  }
}
