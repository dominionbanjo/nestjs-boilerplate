/** Minimal shape `uniqueCompanySlug` needs: a lookup that works with the client OR a transaction. */
export interface SlugLookup {
  company: {
    findUnique: (args: {
      where: { slug: string };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
}

/** Lowercase, URL-safe slug: `Acme Inc.` -> `acme-inc`. */
export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * A slug that is unique among companies. Append `-2`, `-3`, ... until free.
 * The unique index is the real guarantee; this only turns the conflict into a
 * friendly value instead of a 500.
 */
export async function uniqueCompanySlug(
  prisma: SlugLookup,
  name: string,
  excludeCompanyId?: string,
): Promise<string> {
  const base = slugify(name) || 'company';
  let candidate = base;
  for (let i = 2; i < 500; i += 1) {
    const existing = await prisma.company.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!existing || existing.id === excludeCompanyId) return candidate;
    candidate = `${base}-${i}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}
