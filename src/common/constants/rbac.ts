import type { CompanyRole, ProjectRole } from '@prisma/client';

/**
 * RBAC foundation, mirroring the TeamShare backend's permission model.
 *
 * A permission is `${entity}.${action}` where `action` is one of the CRUDL
 * verbs. Anything that is not CRUDL (a reveal, a connect, an audit read) is a
 * SPECIAL permission and is granted explicitly.
 *
 * Two independent role axes exist:
 *   - COMPANY_ROLE_PERMISSIONS applies company-wide (membership row).
 *   - PROJECT_ROLE_PERMISSIONS applies inside one project (project_members row).
 *
 * The guards enforce the company axis; project routes are enforced in the
 * service layer by `assertProjectAccess`, because the project must be loaded
 * before its scope can be decided.
 */
export const ACTIONS = ['create', 'read', 'list', 'update', 'delete'] as const;
export type Action = (typeof ACTIONS)[number];

export const ENTITIES = [
  'company',
  'membership',
  'invitation',
  'project',
  'project_member',
  'task',
  'asset',
] as const;
export type Entity = (typeof ENTITIES)[number];

export type Permission = `${Entity}.${Action}`;

export const permission = (entity: Entity, action: Action): Permission => `${entity}.${action}`;

/** Non-CRUDL permissions. `audit.read` is why `audit` is not an ENTITY. */
export const SPECIAL_PERMISSIONS = [
  'company.manage',
  'audit.read',
  'audit.list',
  'invitation.resend',
  'invitation.revoke',
] as const;
export type SpecialPermission = (typeof SPECIAL_PERMISSIONS)[number];

export type AnyPermission = Permission | SpecialPermission;

function ALL(): Permission[] {
  return ENTITIES.flatMap((entity) => ACTIONS.map((action) => permission(entity, action)));
}

export const VALID_PERMISSIONS: ReadonlySet<AnyPermission> = new Set([
  ...ALL(),
  ...SPECIAL_PERMISSIONS,
]);

export const OWNER_PERMISSIONS: ReadonlySet<AnyPermission> = new Set([
  ...ALL(),
  ...SPECIAL_PERMISSIONS,
]);

/** Company roles -> permissions. */
export const COMPANY_ROLE_PERMISSIONS: Record<CompanyRole, ReadonlySet<AnyPermission>> = {
  owner: OWNER_PERMISSIONS,
  admin: new Set(
    [...ALL(), ...SPECIAL_PERMISSIONS].filter(
      // Deleting the company is an owner-only, irreversible action.
      (p) => p !== 'company.delete',
    ),
  ),
  member: new Set<AnyPermission>([
    permission('company', 'read'),
    permission('company', 'list'),
    permission('membership', 'read'),
    permission('membership', 'list'),
    permission('invitation', 'read'),
    permission('invitation', 'list'),
    permission('project', 'create'),
    permission('project', 'read'),
    permission('project', 'list'),
    permission('project', 'update'),
    permission('project_member', 'read'),
    permission('project_member', 'list'),
    permission('task', 'create'),
    permission('task', 'read'),
    permission('task', 'list'),
    permission('task', 'update'),
    permission('task', 'delete'),
    permission('asset', 'create'),
    permission('asset', 'read'),
    permission('asset', 'list'),
    permission('asset', 'update'),
    permission('asset', 'delete'),
  ]),
  viewer: new Set<AnyPermission>([
    permission('company', 'read'),
    permission('company', 'list'),
    permission('membership', 'read'),
    permission('membership', 'list'),
    permission('invitation', 'read'),
    permission('invitation', 'list'),
    permission('project', 'read'),
    permission('project', 'list'),
    permission('project_member', 'read'),
    permission('project_member', 'list'),
    permission('task', 'read'),
    permission('task', 'list'),
    permission('asset', 'read'),
    permission('asset', 'list'),
  ]),
};

/** The project `member` catalog, reused by `manager` so they cannot drift. */
const PROJECT_MEMBER_PERMISSIONS: ReadonlySet<AnyPermission> = new Set<AnyPermission>([
  permission('project', 'read'),
  permission('project', 'list'),
  permission('project_member', 'read'),
  permission('project_member', 'list'),
  permission('invitation', 'read'),
  permission('invitation', 'list'),
  permission('task', 'create'),
  permission('task', 'read'),
  permission('task', 'list'),
  permission('task', 'update'),
  permission('asset', 'create'),
  permission('asset', 'read'),
  permission('asset', 'list'),
  permission('asset', 'update'),
  permission('asset', 'delete'),
]);

/** Project roles -> permissions. */
export const PROJECT_ROLE_PERMISSIONS: Record<ProjectRole, ReadonlySet<AnyPermission>> = {
  owner: new Set<AnyPermission>([
    ...ALL(),
    'invitation.resend',
    'invitation.revoke',
  ]),
  manager: new Set<AnyPermission>([
    ...PROJECT_MEMBER_PERMISSIONS,
    permission('project', 'update'),
    permission('project', 'delete'),
    permission('project_member', 'create'),
    permission('project_member', 'update'),
    permission('project_member', 'delete'),
    permission('invitation', 'create'),
    'invitation.resend',
    'invitation.revoke',
    permission('task', 'delete'),
    permission('asset', 'update'),
    permission('asset', 'delete'),
  ]),
  member: PROJECT_MEMBER_PERMISSIONS,
  viewer: new Set<AnyPermission>([
    permission('project', 'read'),
    permission('project', 'list'),
    permission('project_member', 'read'),
    permission('project_member', 'list'),
    permission('invitation', 'read'),
    permission('invitation', 'list'),
    permission('task', 'read'),
    permission('task', 'list'),
    permission('asset', 'read'),
    permission('asset', 'list'),
  ]),
};

/** True when any of the supplied role names grants `required`. */
export function can(roles: readonly string[], required: AnyPermission): boolean {
  return roles.some((role) => {
    const company = COMPANY_ROLE_PERMISSIONS[role as CompanyRole];
    const project = PROJECT_ROLE_PERMISSIONS[role as ProjectRole];
    return Boolean(company?.has(required) || project?.has(required));
  });
}

export const RBAC_DEFAULTS = {
  companyOwner: 'owner',
  companyInvite: 'member',
  /** A company project is created by a manager, never an owner. */
  projectManager: 'manager',
  projectInvite: 'member',
  personalProjectOwner: 'owner',
} as const;
