import type { CompanyRole, ProjectRole } from '@prisma/client';

/** The user attached to the request by `JwtAuthGuard`. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  /** Company roles resolved at token-issue time (informational). */
  companyRoles: CompanyRole[];
  /** Union of company permissions resolved at token-issue time. */
  companyPermissions: string[];
  isSuperAdmin?: boolean;
  /** Access-token jti and expiry, used by logout. */
  jti?: string;
  exp?: number;
  /** Refresh-family id shared by the access+refresh pair. */
  fam?: string;
}

export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Envelope every successful response is wrapped in by TransformInterceptor. */
export interface ApiResponse<T> {
  success: true;
  data: T;
  pagination?: Pagination;
}

export interface ApiError {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/** Result of resolving a project's access policy for one user. */
export interface ProjectAccess {
  projectId: string;
  companyId: string | null;
  /** Effective project role. */
  role: ProjectRole;
  /** The caller's company role, when the project belongs to a company. */
  companyRole: CompanyRole | null;
  /** owner/manager or company owner/admin: may manage project settings. */
  elevated: boolean;
  /** owner or company owner/admin: may delete other people's content. */
  moderator: boolean;
  permissions: ReadonlySet<string>;
}
