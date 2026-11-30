import { z } from 'zod';

/** Standard pagination query params, shared by every list endpoint. */
export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

/**
 * Shared list contract: pagination + free-text `search` + client-controlled
 * `sortBy`/`sortOrder`. `sortBy` is validated per entity against a whitelist in
 * the service, never passed to Prisma blindly.
 */
export const ListQuerySchema = PaginationQuerySchema.extend({
  search: z.string().trim().max(100).optional(),
  sortBy: z.string().trim().max(40).optional(),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});
export type ListQuery = z.infer<typeof ListQuerySchema>;

/**
 * Multi-value list filter: accepts a single value, a CSV string (`"a,b"`) or an
 * array, yielding a validated non-empty array. Empty/missing input is
 * `undefined` (filter off).
 */
export const csvArray = <T extends z.ZodTypeAny>(item: T, max = 50) =>
  z.preprocess((raw: unknown) => {
    if (raw === undefined || raw === null || raw === '') return undefined;
    if (Array.isArray(raw)) return raw as unknown[];
    if (typeof raw !== 'string') return raw;
    const parts = raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    return parts.length > 0 ? parts : undefined;
  }, z.array(item).min(1).max(max).optional());

/** Three-state boolean filter: true / false / absent (any). */
export const triStateBool = z.preprocess((raw: unknown) => {
  if (raw === undefined || raw === null || raw === '' || raw === 'any') return undefined;
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return raw;
}, z.boolean().optional());

/** A bare UUID string, for `@Param('id')` which passes just the value. */
export const UuidSchema = z.string().uuid('Invalid UUID');

/** Route param named `id` (a UUID). */
export const IdParamSchema = z.object({ id: z.string().uuid('Invalid UUID') });
export type IdParam = z.infer<typeof IdParamSchema>;

/** Route param named `companyId`. */
export const CompanyIdParamSchema = z.object({ companyId: z.string().uuid('Invalid UUID') });
export type CompanyIdParam = z.infer<typeof CompanyIdParamSchema>;

/** Route param named `projectId`. */
export const ProjectIdParamSchema = z.object({ projectId: z.string().uuid('Invalid UUID') });
export type ProjectIdParam = z.infer<typeof ProjectIdParamSchema>;

/** Route param named `userId`. */
export const UserIdParamSchema = z.object({ userId: z.string().uuid('Invalid UUID') });
export type UserIdParam = z.infer<typeof UserIdParamSchema>;

/** Route param named `token` (invitation token). */
export const TokenParamSchema = z.object({ token: z.string().trim().min(20).max(200) });
