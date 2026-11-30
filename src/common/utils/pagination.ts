import type { Pagination } from '../types';

/** Build the standard pagination envelope from a total row count. */
export function buildPagination(page: number, pageSize: number, total: number): Pagination {
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/** Prisma `skip`/`take` for a 1-based page. */
export function pageArgs(page: number, pageSize: number): { skip: number; take: number } {
  return { skip: (page - 1) * pageSize, take: pageSize };
}

/**
 * Resolve a client `sortBy` against a per-entity whitelist.
 *
 * Unknown/absent keys fall back to `fallback`, and an id tiebreak keeps
 * pagination stable (without it, rows with equal sort values can appear on two
 * pages while disappearing from a third).
 */
export function orderByFrom<T>(
  sortBy: string | undefined,
  sortOrder: 'asc' | 'desc',
  whitelist: Record<string, T>,
  fallback: T,
): T[] {
  const primary = (sortBy && whitelist[sortBy]) || fallback;
  return [primary, { id: sortOrder } as T];
}
