import { $Enums } from '@prisma/client';
import type {
  AssetDeliveryType,
  AssetStatus,
  CompanyRole,
  InvitationStatus,
  ProjectRole,
  Provider,
  TaskPriority,
  TaskStatus,
} from '@prisma/client';
import { z } from 'zod';

/**
 * Zod schemas built from Prisma's own runtime enums (`$Enums`).
 *
 * There is no Prisma -> zod codegen here on purpose: a generated schema tree
 * drifts from the code that uses it, and a hand-copied list drifts from the
 * database. Reading `$Enums` at runtime means the DTO, the OpenAPI document and
 * the database can never disagree about an enum member.
 */
export const PROVIDER_VALUES = Object.values($Enums.Provider) as [Provider, ...Provider[]];
export const COMPANY_ROLE_VALUES = Object.values($Enums.CompanyRole) as [
  CompanyRole,
  ...CompanyRole[],
];
export const PROJECT_ROLE_VALUES = Object.values($Enums.ProjectRole) as [
  ProjectRole,
  ...ProjectRole[],
];
export const TASK_STATUS_VALUES = Object.values($Enums.TaskStatus) as [TaskStatus, ...TaskStatus[]];
export const TASK_PRIORITY_VALUES = Object.values($Enums.TaskPriority) as [
  TaskPriority,
  ...TaskPriority[],
];
export const INVITATION_STATUS_VALUES = Object.values($Enums.InvitationStatus) as [
  InvitationStatus,
  ...InvitationStatus[],
];
export const ASSET_STATUS_VALUES = Object.values($Enums.AssetStatus) as [
  AssetStatus,
  ...AssetStatus[],
];
export const ASSET_DELIVERY_TYPE_VALUES = Object.values($Enums.AssetDeliveryType) as [
  AssetDeliveryType,
  ...AssetDeliveryType[],
];

export const ProviderEnum = z.enum(PROVIDER_VALUES);
export const CompanyRoleEnum = z.enum(COMPANY_ROLE_VALUES);
export const ProjectRoleEnum = z.enum(PROJECT_ROLE_VALUES);
export const TaskStatusEnum = z.enum(TASK_STATUS_VALUES);
export const TaskPriorityEnum = z.enum(TASK_PRIORITY_VALUES);
export const InvitationStatusEnum = z.enum(INVITATION_STATUS_VALUES);
export const AssetStatusEnum = z.enum(ASSET_STATUS_VALUES);
export const AssetDeliveryTypeEnum = z.enum(ASSET_DELIVERY_TYPE_VALUES);

/** Roles that may be granted through an invitation or a member update. */
export const GRANTABLE_COMPANY_ROLES = ['admin', 'member', 'viewer'] as const;
export const GRANTABLE_PROJECT_ROLES = ['manager', 'member', 'viewer'] as const;

/** Task lifecycle. Reopening is explicit and never a side effect of an edit. */
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  open: ['in_progress', 'closed'],
  in_progress: ['open', 'in_review', 'closed'],
  in_review: ['in_progress', 'resolved', 'closed'],
  resolved: ['closed', 'in_review', 'open'],
  closed: ['open'],
};
