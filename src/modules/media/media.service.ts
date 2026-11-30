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
import {
  CloudinaryService,
  type DeliveryType,
  type ResourceType,
  resourceTypeFromMime,
} from '../../common/cloudinary/cloudinary.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StorageQuotaService, formatBytes } from '../../common/storage/storage-quota.service';
import { writeAuditLog } from '../../common/utils/audit-log';
import { assertProjectAccess } from '../../common/utils/project-access';
import type { LinkAssetDto, ReserveAssetDto } from './media.dto';

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/csv': 'csv',
  'text/plain': 'txt',
  'application/zip': 'zip',
  'application/json': 'json',
};

/** Extension used for the storage identity (raw) and the delivery format (image/video). */
export function extensionOf(
  originalName?: string | null,
  mime?: string | null,
): string | null {
  const fromName = originalName?.includes('.') ? originalName.split('.').pop() : null;
  if (fromName && /^[A-Za-z0-9]{1,10}$/.test(fromName)) return fromName.toLowerCase();
  if (mime && MIME_EXT[mime]) return MIME_EXT[mime];
  return null;
}

/**
 * The identity rule: a public id is a PURE FUNCTION of `(namespace, assetId,
 * resource type, extension)`. Nothing a client sends can change it, so reserve,
 * verify, destroy and signed reads can never address different assets.
 *
 * `raw` carries its extension inside the id (Cloudinary has no separate format
 * component for raw); `image`/`video` keep it out and pass it as `format`.
 */
export function storagePublicId(
  assetId: string,
  resourceType: ResourceType,
  extension: string | null,
  namespace = 'assets',
): string {
  const suffixed = resourceType === 'raw' && extension ? `.${extension}` : '';
  return `${namespace}/${assetId.slice(0, 2)}/${assetId}${suffixed}`;
}

@Injectable()
export class MediaService {
  private readonly namespace: string;
  private readonly reserveTtlMs: number;
  private readonly maxBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly cloudinary: CloudinaryService,
    private readonly quota: StorageQuotaService,
  ) {
    this.namespace = config.get<string>('STORAGE_NAMESPACE') || 'assets';
    this.reserveTtlMs =
      Number(config.get('STORAGE_RESERVE_TTL_MINUTES') ?? 60) * 60 * 1000;
    this.maxBytes = Number(config.get('STORAGE_MAX_FILE_MB') ?? 100) * 1024 * 1024;
  }

  // ------------------------------------------------------------------
  // Reserve + link (the two-step direct upload)
  // ------------------------------------------------------------------

  async reserve(userId: string, dto: ReserveAssetDto) {
    if (!this.cloudinary.configured) {
      throw new ServiceUnavailableException({
        code: 'STORAGE_NOT_CONFIGURED',
        message:
          'File storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.',
      });
    }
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
    const location = { publicId, resourceType, deliveryType };
    const format = resourceType === 'raw' ? null : extension;
    const ref = this.cloudinary.buildUrl(location, format);

    // Signed BEFORE the row exists: if storage is misconfigured we fail without
    // leaving an orphan reservation behind.
    const signed = this.cloudinary.signUpload({
      publicId,
      mimeType: dto.mime,
      deliveryType,
    });

    const asset = await this.prisma.asset.create({
      data: {
        id: assetId,
        kind: dto.kind,
        ref,
        provider: 'cloudinary',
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
      after: { kind: asset.kind, mime: asset.mime, sizeBytes: asset.sizeBytes },
    });

    return {
      assetId: asset.id,
      uploadUrl: this.cloudinary.uploadUrlFor(resourceType),
      method: 'POST' as const,
      formParams: {
        ...signed,
        // Informational: the upload PATH decides the resource type, not this field.
        resource_type: resourceType,
      },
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

    const location = this.location(asset);
    const info = await this.cloudinary.resourceInfo(location);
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
        mime: dto.mime ?? asset.mime,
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
    const location = this.location(asset);
    return {
      assetId: asset.id,
      url: this.cloudinary.signedUrl(location, this.formatOf(asset)),
      // Authenticated Cloudinary signatures have no expiry; the URL is minted
      // per request and must never be stored.
      expiresInSeconds: 0,
      mime: asset.mime,
      sizeBytes: asset.sizeBytes,
      originalName: asset.originalName,
    };
  }

  async release(userId: string, assetId: string) {
    const asset = await this.loadAsset(userId, assetId, 'write');
    if (asset.status === 'deleted') return { ok: true, alreadyDeleted: true };
    const location = this.location(asset);
    const destroyed = await this.cloudinary.destroyByPublicId(location);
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
      await this.validateTaskRef(userId, dto, dto.projectId, access.companyId);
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
      await this.validateTaskRef(userId, dto, null, dto.companyId);
      return { companyId: dto.companyId, ownerUserId: null };
    }
    await this.validateTaskRef(userId, dto, null, null);
    return { companyId: null, ownerUserId: userId };
  }

  /**
   * A `refType: "task"` binding must point at a task the caller can reach, and
   * (when the upload names a scope) at a task in THAT scope. Otherwise an asset
   * could be attached to a task in another project/company by id.
   */
  private async validateTaskRef(
    userId: string,
    dto: ReserveAssetDto,
    projectId: string | null,
    companyId: string | null,
  ): Promise<void> {
    if (dto.refType !== 'task' || !dto.refId) return;
    const task = await this.prisma.task.findUnique({
      where: { id: dto.refId },
      select: { projectId: true, project: { select: { companyId: true } } },
    });
    if (!task) {
      throw new BadRequestException({ code: 'REF_NOT_FOUND', message: 'The referenced task was not found' });
    }
    if (projectId && task.projectId !== projectId) {
      throw new BadRequestException({
        code: 'REF_NOT_IN_PROJECT',
        message: 'That task does not belong to this project',
      });
    }
    if (companyId && task.project.companyId !== companyId) {
      throw new BadRequestException({
        code: 'REF_NOT_IN_COMPANY',
        message: 'That task does not belong to this company',
      });
    }
    if (!projectId && !companyId) {
      await assertProjectAccess(this.prisma, userId, task.projectId, 'member');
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

  private location(asset: Asset) {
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
    };
  }

  private formatOf(asset: Asset): string | null {
    if (asset.resourceType === 'raw') return null;
    return extensionOf(asset.originalName, asset.mime);
  }
}
