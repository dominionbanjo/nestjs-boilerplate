import { Injectable, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AssetStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface StorageScope {
  companyId: string | null;
  ownerUserId: string | null;
}

export interface StorageSnapshot {
  usedBytes: number;
  limitBytes: number | null;
  plan: string;
  basis: 'company' | 'personal';
}

/** Human-readable byte formatting for error messages. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i];
  }
  return `${unit === 'B' ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

/**
 * Workspace storage quota.
 *
 * Storage is charged to the WORKSPACE a file lives in: a company project uses
 * the company plan, a personal project uses the owner's plan. Usage is one SUM
 * over active asset rows, so deleting a file drops usage immediately.
 */
@Injectable()
export class StorageQuotaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Plan budgets come from env so a fork can change them without code. */
  private limitFor(plan: string): number | null {
    const freeMb = Number(this.config.get('STORAGE_FREE_MB') ?? 500);
    const proMb = Number(this.config.get('STORAGE_PRO_MB') ?? 10240);
    const mb = plan === 'pro' ? proMb : freeMb;
    if (!Number.isFinite(mb) || mb <= 0) return null;
    return mb * 1024 * 1024;
  }

  async usageForCompany(companyId: string): Promise<StorageSnapshot> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { plan: true },
    });
    const plan = company?.plan ?? 'free';
    const agg = await this.prisma.asset.aggregate({
      _sum: { sizeBytes: true },
      where: { companyId, status: AssetStatus.active },
    });
    return {
      usedBytes: agg._sum.sizeBytes ?? 0,
      limitBytes: this.limitFor(plan),
      plan,
      basis: 'company',
    };
  }

  async usageForPersonal(userId: string): Promise<StorageSnapshot> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true },
    });
    const plan = user?.plan ?? 'free';
    const agg = await this.prisma.asset.aggregate({
      _sum: { sizeBytes: true },
      where: { ownerUserId: userId, companyId: null, status: AssetStatus.active },
    });
    return {
      usedBytes: agg._sum.sizeBytes ?? 0,
      limitBytes: this.limitFor(plan),
      plan,
      basis: 'personal',
    };
  }

  /**
   * Throw `STORAGE_LIMIT_EXCEEDED` (413) when `incomingBytes` would exceed the
   * scope's budget. `delta` subtracts bytes already counted for this asset
   * (link() charges the difference between declared and real size).
   */
  async assertCanUploadForScope(
    scope: StorageScope,
    incomingBytes: number | null | undefined,
    label?: string,
    delta = 0,
  ): Promise<void> {
    if (
      incomingBytes === null ||
      incomingBytes === undefined ||
      !Number.isFinite(incomingBytes) ||
      incomingBytes <= 0
    ) {
      return;
    }
    const charge = incomingBytes - delta;
    if (charge <= 0) return;

    const snapshot = scope.companyId
      ? await this.usageForCompany(scope.companyId)
      : scope.ownerUserId
        ? await this.usageForPersonal(scope.ownerUserId)
        : null;
    if (!snapshot) return;

    const { usedBytes, limitBytes, plan, basis } = snapshot;
    if (limitBytes === null) return;
    if (usedBytes + charge <= limitBytes) return;

    throw new PayloadTooLargeException({
      code: 'STORAGE_LIMIT_EXCEEDED',
      message:
        `${basis === 'company' ? 'Company' : 'Personal'} storage limit reached (${plan} plan): ` +
        `${formatBytes(usedBytes)} of ${formatBytes(limitBytes)} used - this upload needs ` +
        `${formatBytes(charge)}${label ? ` (${label})` : ''}. Free up space or upgrade.`,
      details: { usedBytes, limitBytes, incomingBytes: charge, plan, basis },
    });
  }
}
