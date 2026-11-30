import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Asset } from '@prisma/client';
import { StorageService } from '../../common/storage/storage.service';
import type { DeliveryType, ResourceType } from '../../common/storage/storage.types';
import { PrismaService } from '../../common/prisma/prisma.service';

const BATCH = 100;

/**
 * Reaps uploads that were reserved but never linked, and retries destroys that
 * previously failed. Runs every 15 minutes.
 *
 * `cleanedAt` is stamped ONLY on a confirmed destroy, so a storage outage never
 * abandons bytes silently: the row keeps `cleanedAt: null` and is retried.
 */
@Injectable()
export class MediaCleanupSweeper {
  private readonly logger = new Logger(MediaCleanupSweeper.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  @Cron('0 */15 * * * *')
  async sweep(): Promise<void> {
    if (process.env.MEDIA_SWEEP_ENABLED === 'false') return;
    try {
      const expired = await this.reapExpiredReservations();
      const retried = await this.retryFailedDeletes();
      if (expired > 0 || retried > 0) {
        this.logger.log(`media sweep: ${expired} expired reservation(s), ${retried} delete retry(ies)`);
      }
    } catch (err) {
      this.logger.error(`media sweep failed: ${(err as Error).message}`);
    }
  }

  private async reapExpiredReservations(): Promise<number> {
    const rows = await this.prisma.asset.findMany({
      where: { status: 'pending', expiresAt: { lt: new Date() } },
      take: BATCH,
    });
    let handled = 0;
    for (const asset of rows) {
      const destroyed = await this.destroy(asset);
      await this.prisma.asset.update({
        where: { id: asset.id },
        data: {
          status: 'deleted',
          deletedAt: new Date(),
          cleanedAt: destroyed ? new Date() : null,
          cleanupAttempts: { increment: 1 },
        },
      });
      handled += 1;
    }
    return handled;
  }

  private async retryFailedDeletes(): Promise<number> {
    const rows = await this.prisma.asset.findMany({
      where: { status: 'deleted', cleanedAt: null, cleanupAttempts: { lt: 10 } },
      take: BATCH,
    });
    let handled = 0;
    for (const asset of rows) {
      const destroyed = await this.destroy(asset);
      await this.prisma.asset.update({
        where: { id: asset.id },
        data: {
          cleanedAt: destroyed ? new Date() : null,
          cleanupAttempts: { increment: 1 },
        },
      });
      handled += 1;
    }
    return handled;
  }

  /** Returns whether the bytes are confirmed gone (no identity counts as gone). */
  private async destroy(asset: Asset): Promise<boolean> {
    if (!asset.publicId || !asset.resourceType || !asset.deliveryType) return true;
    return this.storage.destroy(
      {
        publicId: asset.publicId,
        resourceType: asset.resourceType as ResourceType,
        deliveryType: asset.deliveryType as DeliveryType,
      },
      asset.provider === 's3' || asset.provider === 'cloudinary' ? asset.provider : undefined,
    );
  }
}
