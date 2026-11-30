import { buildPagination, orderByFrom, pageArgs } from './pagination';

describe('pagination helpers', () => {
  it('builds totals and never reports zero pages', () => {
    expect(buildPagination(1, 25, 0)).toEqual({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
    expect(buildPagination(2, 10, 21)).toEqual({ page: 2, pageSize: 10, total: 21, totalPages: 3 });
  });

  it('computes skip/take for a 1-based page', () => {
    expect(pageArgs(1, 25)).toEqual({ skip: 0, take: 25 });
    expect(pageArgs(3, 10)).toEqual({ skip: 20, take: 10 });
  });

  it('whitelists sort keys and always adds an id tiebreak', () => {
    const whitelist = {
      name: { name: 'asc' as const },
      createdAt: { createdAt: 'desc' as const },
    };
    expect(orderByFrom('name', 'asc', whitelist, { createdAt: 'desc' as const })).toEqual([
      { name: 'asc' },
      { id: 'asc' },
    ]);
    expect(orderByFrom('injected', 'desc', whitelist, { createdAt: 'desc' as const })).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
  });
});
