import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

export interface WriteAuditLogInput {
  companyId?: string | null;
  projectId?: string | null;
  actorId?: string | null;
  entityType: string;
  entityId: string;
  action: string;
  before?: unknown;
  after?: unknown;
  metadata?: unknown;
}

const SECRET_KEY = /password|secret|token|authorization|api[_-]?key/i;

/** Redact obvious secrets from an audit snapshot (shallow, best effort). */
export function redact(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(redact);
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) ? '[redacted]' : redact(entry);
  }
  return out;
}

/**
 * Append one audit row. Best-effort by design: an audit write must never fail
 * the business request it describes. Security-critical callers that need
 * atomicity should write inside their own transaction instead.
 */
export async function writeAuditLog(
  prisma: PrismaService,
  input: WriteAuditLogInput,
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        companyId: input.companyId ?? null,
        projectId: input.projectId ?? null,
        actorId: input.actorId ?? null,
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        ...(input.before !== undefined
          ? { before: redact(input.before) as Prisma.InputJsonValue }
          : {}),
        ...(input.after !== undefined
          ? { after: redact(input.after) as Prisma.InputJsonValue }
          : {}),
        ...(input.metadata !== undefined
          ? { metadata: redact(input.metadata) as Prisma.InputJsonValue }
          : {}),
      },
    });
  } catch {
    // never block the caller because the trail is unavailable
  }
}
