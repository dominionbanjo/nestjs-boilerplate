import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Asset, CompanyRole } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StorageQuotaService, formatBytes } from '../../common/storage/storage-quota.service';
import { StorageService } from '../../common/storage/storage.service';
import type {
  DeliveryType,
  ResourceType,
  StorageLocation,
  StorageProvider,
} from '../../common/storage/storage.types';
import { resourceTypeFromMime } from '../../common/storage/mime';
import { writeAuditLog } from '../../common/utils/audit-log';
import { assertProjectAccess } from '../../common/utils/project-access';
import type { LinkAssetDto, ReserveAssetDto } from './media.dto';
import { extensionOf, storagePublicId } from './media.identity';

@Injectable()
export class MediaService {
  private readonly namespace: string;
  private readonly reserveTtlMs: number;
  private readonly maxBytes: number;
  private readonly readTtlSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
    private readonly quota: StorageQuotaService,
  ) {
    this.namespace = config.get<string>('STORAGE_NAMESPACE') || 'assets';
    this.reserveTtlMs = Number(config.get('STORAGE_RESERVE_TTL_MINUTES') ?? 60) * 60 * 1000;
    this.maxBytes = Number(config.get('STORAGE_MAX_FILE_MB') ?? 100) * 1024 * 1024;
    this.readTtlSeconds = Number(config.get('STORAGE_READ_URL_TTL_SECONDS') ?? 3600);
  }

  // ------------------------------------------------------------------
  // Reserve + link (the two-step direct upload)
  // ------------------------------------------------------------------

  async reserve(userId: string, dto: ReserveAssetDto) {
    this.storage.assertConfigured();
    if (dto.sizeBytes > this.maxBytes) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: `Files are limited to ${formatBytes(this.maxBytes)}`,
      });
    }

    const scope = await this.resolveScope(userId, dto);
    await this.quota.assertCanUploadForScope(scope, dto.sizeBytes, dto.originalName);

    const resourceType = resourceTypeFromMime(dto.mime);
    const extension = extensionOf(dto.originalName, dto.mime);
    const assetId = randomUUID();
    const publicId = storagePublicId(assetId, resourceType, extension, this.namespace);
    const deliveryType: DeliveryType = dto.delivery;
    const location: StorageLocation = {
      publicId,
      resourceType,
      deliveryType,
      format: resourceType === 'raw' ? null : extension,
    };
    const ref = this.storage.buildRef(location);
    const provider = this.storage.provider;

    // Mint the upload target BEFORE the row exists: a misconfigured provider
    // fails without leaving an orphan reservation behind.
    const target = await this.storage.createUploadTarget({
      key: publicId,
      mime: dto.mime,
      deliveryType,
    });

    const asset = await this.prisma.asset.create({
      data: {
        id: assetId,
        kind: dto.kind,
        ref,
        provider,
        publicId,
        resourceType,
        deliveryType,
        originalName: dto.originalName ?? null,
        mime: dto.mime,
        sizeBytes: dto.sizeBytes,
        companyId: scope.companyId,
        ownerUserId: scope.ownerUserId,
        uploadedById: userId,
        refType: dto.refType ?? null,
        refId: dto.refId ?? null,
        status: 'pending',
        expiresAt: new Date(Date.now() + this.reserveTtlMs),
      },
    });

    void writeAuditLog(this.prisma, {
      companyId: scope.companyId,
      actorId: userId,
      entityType: 'asset',
      entityId: asset.id,
      action: 'reserved',
      after: { kind: asset.kind, mime: asset.mime, sizeBytes: asset.sizeBytes, provider },
    });

    return {
      assetId: asset.id,
      provider,
      uploadUrl: target.url,
      method: target.method,
      // Cloudinary uses multipart form fields; S3 uses headers on a PUT.
      formParams: target.formParams ?? {},
      headers: target.headers ?? {},
      expiresAt: asset.expiresAt,
    };
  }

  async link(userId: string, assetId: string, dto: LinkAssetDto) {
    const asset = await this.loadAsset(userId, assetId, 'write');
    if (asset.status === 'active') return asset;
    if (asset.status !== 'pending') {
      throw new BadRequestException({
        code: 'ASSET_NOT_LINKABLE',
        message: 'This asset cannot be linked',
      });
    }

    const info = await this.storage.resourceInfo(this.location(asset), this.providerOf(asset));
    if (info.outcome === 'missing') {
      throw new BadRequestException({
        code: 'ASSET_UPLOAD_NOT_FOUND',
        message: 'The file was not found in storage. Upload it again.',
      });
    }
    if (info.outcome === 'error') {
      throw new ServiceUnavailableException({
        code: 'ASSET_VERIFY_UNAVAILABLE',
        message: 'Storage could not be verified right now. Retry in a moment.',
      });
    }

    const realBytes = info.bytes ?? dto.sizeBytes ?? asset.sizeBytes ?? null;
    await this.quota.assertCanUploadForScope(
      { companyId: asset.companyId, ownerUserId: asset.ownerUserId },
      realBytes,
      asset.originalName ?? undefined,
      0,
    );

    const updated = await this.prisma.asset.update({
      where: { id: asset.id },
      data: {
        status: 'active',
        sizeBytes: realBytes,
        mime: info.mime ?? dto.mime ?? asset.mime,
        verifiedAt: new Date(),
        expiresAt: null,
      },
    });
    void writeAuditLog(this.prisma, {
      companyId: asset.companyId,
      actorId: userId,
      entityType: 'asset',
      entityId: asset.id,
      action: 'linked',
      after: { sizeBytes: updated.sizeBytes, mime: updated.mime },
    });
    return updated;
  }

  // ------------------------------------------------------------------
  // Read + release
  // ------------------------------------------------------------------

  async readUrl(userId: string, assetId: string) {
    const asset = await this.loadAsset(userId, assetId, 'read');
    if (asset.status !== 'active') {
      throw new BadRequestException({
        code: 'ASSET_NOT_READY',
        message: 'This asset has not finished uploading',
      });
    }
    const url = await this.storage.readUrl(this.location(asset), this.providerOf(asset));
    return {
      assetId: asset.id,
      provider: asset.provider,
      url,
      // Cloudinary authenticated signatures have no expiry; S3 presigned URLs do.
      expiresInSeconds: asset.provider === 'cloudinary' ? 0 : this.readTtlSeconds,
      mime: asset.mime,
      sizeBytes: asset.sizeBytes,
      originalName: asset.originalName,
    };
  }

  async release(userId: string, assetId: string) {
    const asset = await this.loadAsset(userId, assetId, 'write');
    if (asset.status === 'deleted') return { ok: true, alreadyDeleted: true };
    const destroyed = await this.storage.destroy(this.location(asset), this.providerOf(asset));
    const deleted = await this.prisma.asset.update({
      where: { id: asset.id },
      data: {
        status: 'deleted',
        deletedAt: new Date(),
        // Only a CONFIRMED destroy is stamped; otherwise the sweeper retries.
        cleanedAt: destroyed ? new Date() : null,
      },
    });
    void writeAuditLog(this.prisma, {
      companyId: asset.companyId,
      actorId: userId,
      entityType: 'asset',
      entityId: asset.id,
      action: 'deleted',
      after: { cleaned: destroyed },
    });
    return { ok: true, cleaned: deleted.cleanedAt !== null };
  }

  async usage(userId: string, companyId?: string) {
    if (companyId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_companyId: { userId, companyId } },
        select: { role: true },
      });
      if (!membership) {
        throw new ForbiddenException({
          code: 'COMPANY_ACCESS_DENIED',
          message: 'You are not a member of this company',
        });
      }
      const snapshot = await this.quota.usageForCompany(companyId);
      return this.withFormatting(snapshot);
    }
    return this.withFormatting(await this.quota.usageForPersonal(userId));
  }

  async listByRef(userId: string, refType: string, refId: string) {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      select: { companyId: true },
    });
    const companyIds = memberships.map((m) => m.companyId);
    return this.prisma.asset.findMany({
      where: {
        refType,
        refId,
        status: 'active',
        OR: [
          { ownerUserId: userId },
          { uploadedById: userId },
          ...(companyIds.length > 0 ? [{ companyId: { in: companyIds } }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        kind: true,
        provider: true,
        mime: true,
        sizeBytes: true,
        originalName: true,
        createdAt: true,
        uploadedById: true,
      },
    });
  }

  // ------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------

  private withFormatting(snapshot: {
    usedBytes: number;
    limitBytes: number | null;
    plan: string;
    basis: 'company' | 'personal';
  }) {
    return {
      ...snapshot,
      used: formatBytes(snapshot.usedBytes),
      limit: snapshot.limitBytes === null ? null : formatBytes(snapshot.limitBytes),
      usedPercent:
        snapshot.limitBytes === null || snapshot.limitBytes === 0
          ? null
          : Math.min(100, Math.round((snapshot.usedBytes / snapshot.limitBytes) * 100)),
    };
  }

  private async resolveScope(
    userId: string,
    dto: ReserveAssetDto,
  ): Promise<{ companyId: string | null; ownerUserId: string | null }> {
    if (dto.projectId) {
      const access = await assertProjectAccess(this.prisma, userId, dto.projectId, 'member');
      await this.validateProjectRef(userId, dto, dto.projectId, access.companyId);
      if (access.companyId) return { companyId: access.companyId, ownerUserId: null };
      const project = await this.prisma.project.findUnique({
        where: { id: dto.projectId },
        select: { createdBy: true },
      });
      return { companyId: null, ownerUserId: project?.createdBy ?? userId };
    }
    if (dto.companyId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_companyId: { userId, companyId: dto.companyId } },
        select: { role: true },
      });
      if (!membership) {
        throw new ForbiddenException({
          code: 'COMPANY_ACCESS_DENIED',
          message: 'You are not a member of this company',
        });
      }
      if (membership.role === 'viewer') {
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          message: 'Viewers cannot upload files',
        });
      }
      await this.validateProjectRef(userId, dto, null, dto.companyId);
      return { companyId: dto.companyId, ownerUserId: null };
    }
    await this.validateProjectRef(userId, dto, null, null);
    return { companyId: null, ownerUserId: userId };
  }

  /**
   * A `refType: "project"` binding must name a project the caller can reach and,
   * when the upload names a scope, a project in THAT scope. Other ref types are
   * free-form metadata.
   */
  private async validateProjectRef(
    userId: string,
    dto: ReserveAssetDto,
    projectId: string | null,
    companyId: string | null,
  ): Promise<void> {
    if (dto.refType !== 'project' || !dto.refId) return;
    if (projectId && dto.refId !== projectId) {
      throw new BadRequestException({
        code: 'REF_NOT_IN_PROJECT',
        message: 'That project does not match the upload scope',
      });
    }
    if (companyId) {
      const project = await this.prisma.project.findUnique({
        where: { id: dto.refId },
        select: { companyId: true },
      });
      if (!project || project.companyId !== companyId) {
        throw new BadRequestException({
          code: 'REF_NOT_IN_COMPANY',
          message: 'That project does not belong to this company',
        });
      }
      return;
    }
    if (!projectId) {
      await assertProjectAccess(this.prisma, userId, dto.refId, 'member');
    }
  }

  private async loadAsset(userId: string, assetId: string, mode: 'read' | 'write') {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset) {
      throw new NotFoundException({ code: 'ASSET_NOT_FOUND', message: 'Asset not found' });
    }
    if (asset.companyId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_companyId: { userId, companyId: asset.companyId } },
        select: { role: true },
      });
      if (!membership) {
        throw new ForbiddenException({
          code: 'ASSET_ACCESS_DENIED',
          message: 'You cannot access this asset',
        });
      }
      const privileged: CompanyRole[] = ['owner', 'admin'];
      if (
        mode === 'write' &&
        asset.uploadedById !== userId &&
        !privileged.includes(membership.role)
      ) {
        throw new ForbiddenException({
          code: 'ASSET_ACCESS_DENIED',
          message: 'Only the uploader or a company admin may change this asset',
        });
      }
    } else if (asset.ownerUserId !== userId && asset.uploadedById !== userId) {
      throw new ForbiddenException({
        code: 'ASSET_ACCESS_DENIED',
        message: 'You cannot access this asset',
      });
    }
    return asset;
  }

  private location(asset: Asset): StorageLocation {
    if (!asset.publicId || !asset.resourceType || !asset.deliveryType) {
      throw new BadRequestException({
        code: 'ASSET_IDENTITY_MISSING',
        message: 'This asset has no storage identity',
      });
    }
    return {
      publicId: asset.publicId,
      resourceType: asset.resourceType as ResourceType,
      deliveryType: asset.deliveryType as DeliveryType,
      format: this.formatOf(asset),
    };
  }

  private formatOf(asset: Asset): string | null {
    if (asset.resourceType === 'raw') return null;
    return extensionOf(asset.originalName, asset.mime);
  }

  /** Route reads/deletes to the provider the row was created with. */
  private providerOf(asset: Asset): StorageProvider | undefined {
    return asset.provider === 'cloudinary' || asset.provider === 's3'
      ? asset.provider
      : undefined;
  }
}
