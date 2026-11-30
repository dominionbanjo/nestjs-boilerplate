import { Injectable } from '@nestjs/common';
import type { Request } from 'express';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolves which company a request acts on.
 *
 * Precedence: `X-Company-Id` header -> `:companyId` route param ->
 * `companyId` query -> `companyId` body field. A value that is not a UUID is
 * ignored, so a malformed header cannot become an arbitrary string filter.
 *
 * Membership is NOT checked here; `PermissionService.requireCompanyPermission`
 * (or a service-level membership check) is what proves the caller belongs.
 */
@Injectable()
export class WorkspaceService {
  resolveCompanyId(request: Request): string | null {
    const header = request.headers?.['x-company-id'];
    const headerValue = Array.isArray(header) ? header[0] : header;
    const params = request.params as Record<string, unknown> | undefined;
    const query = request.query as Record<string, unknown> | undefined;
    const body = request.body as Record<string, unknown> | undefined;

    const candidates = [headerValue, params?.companyId, query?.companyId, body?.companyId];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && UUID_RE.test(candidate)) return candidate;
    }
    return null;
  }
}
