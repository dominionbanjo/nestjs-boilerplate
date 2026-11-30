import { applyDecorators, SetMetadata } from '@nestjs/common';
import type { AnyPermission } from '../constants/rbac';

export const ROLES_KEY = 'app:roles';
export const PERMISSIONS_KEY = 'app:permissions';

/** Require one or more COMPANY roles on a route. Usage: @Roles('owner','admin') */
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

/**
 * Require one or more permissions on a route. The company scope is resolved by
 * WorkspaceService (`X-Company-Id`, `:companyId`, `?companyId=` or body).
 *
 * Project-scoped routes deliberately do NOT use this decorator: the project
 * must be loaded before its access can be decided, so those routes are gated in
 * the service layer by `assertProjectAccess`.
 */
export const Permissions = (...perms: AnyPermission[]) => SetMetadata(PERMISSIONS_KEY, perms);

/** Combine role + permission metadata on one decorator (both must pass). */
export function Access(roles: string[], perms: AnyPermission[]) {
  return applyDecorators(Roles(...roles), Permissions(...perms));
}
