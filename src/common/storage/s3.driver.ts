import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  CreateUploadInput,
  RemoteAssetInfo,
  StorageDriver,
  StorageLocation,
  UploadTarget,
} from './storage.types';

function notFound(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
    ?.httpStatusCode;
  return status === 404 || name === 'NotFound' || name === 'NoSuchKey';
}

/**
 * S3-compatible storage driver (AWS S3, Cloudflare R2, MinIO, Backblaze B2…).
 *
 * Uploads are **presigned PUT** requests: the browser sends the file straight to
 * the bucket and the API never buffers it. Reads are **presigned GET** URLs,
 * minted per request and never stored.
 *
 * The object key is the same server-minted identity the registry holds, so
 * reserve / verify / read / delete can never address different objects. The
 * bucket stays private; `S3_PUBLIC_BASE_URL` is only needed if you deliberately
 * publish a CDN in front of public assets.
 */
@Injectable()
export class S3Driver implements StorageDriver {
  readonly provider = 's3' as const;
  readonly configured: boolean;

  private readonly logger = new Logger('S3');
  private readonly bucket: string;
  private readonly region: string;
  private readonly endpoint?: string;
  private readonly publicBaseUrl?: string;
  private readonly uploadTtlSeconds: number;
  private readonly readTtlSeconds: number;
  private readonly client: S3Client | null;

  constructor(config: ConfigService) {
    this.bucket = (config.get<string>('S3_BUCKET') ?? '').trim();
    this.region = (config.get<string>('S3_REGION') ?? 'us-east-1').trim() || 'us-east-1';
    this.endpoint = (config.get<string>('S3_ENDPOINT') ?? '').trim() || undefined;
    this.publicBaseUrl =
      (config.get<string>('S3_PUBLIC_BASE_URL') ?? '').trim().replace(/\/+$/, '') || undefined;
    this.uploadTtlSeconds = Number(config.get('STORAGE_UPLOAD_URL_TTL_SECONDS') ?? 3600);
    this.readTtlSeconds = Number(config.get('STORAGE_READ_URL_TTL_SECONDS') ?? 3600);
    this.configured = Boolean(this.bucket);

    if (!this.configured) {
      this.client = null;
      return;
    }

    const accessKeyId = (config.get<string>('S3_ACCESS_KEY_ID') ?? '').trim() || undefined;
    const secretAccessKey =
      (config.get<string>('S3_SECRET_ACCESS_KEY') ?? '').trim() || undefined;
    const sessionToken = (config.get<string>('S3_SESSION_TOKEN') ?? '').trim() || undefined;
    // Custom endpoints (R2/MinIO/B2) almost always need path-style addressing.
    const forcePathStyle =
      (config.get<string>('S3_FORCE_PATH_STYLE') ?? '').toLowerCase() === 'true' ||
      Boolean(this.endpoint);

    this.client = new S3Client({
      region: this.region,
      ...(this.endpoint ? { endpoint: this.endpoint } : {}),
      forcePathStyle,
      ...(accessKeyId && secretAccessKey
        ? {
            credentials: {
              accessKeyId,
              secretAccessKey,
              ...(sessionToken ? { sessionToken } : {}),
            },
          }
        : {}),
    });
  }

  private requireClient(): S3Client {
    if (!this.client) {
      throw new ServiceUnavailableException({
        code: 'STORAGE_NOT_CONFIGURED',
        message:
          'S3 storage is not configured. Set STORAGE_PROVIDER=s3, S3_BUCKET and S3_REGION (plus S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY or an instance role).',
      });
    }
    return this.client;
  }

  async createUploadTarget(input: CreateUploadInput): Promise<UploadTarget> {
    const client = this.requireClient();
    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.key,
        ContentType: input.mime,
      }),
      { expiresIn: this.uploadTtlSeconds },
    );
    return {
      url,
      method: 'PUT',
      headers: { 'Content-Type': input.mime },
    };
  }

  /**
   * Stable object address (the registry's `ref`). It is PRIVATE: fetching it
   * without a signature is denied. Reads always go through `readUrl`.
   */
  buildRef(location: StorageLocation): string {
    if (this.publicBaseUrl && location.deliveryType === 'upload') {
      return `${this.publicBaseUrl}/${location.publicId}`;
    }
    if (this.endpoint) {
      return `${this.endpoint.replace(/\/+$/, '')}/${this.bucket}/${location.publicId}`;
    }
    return `https://${this.bucket}.s3.${this.region}.amazonaws.com/${location.publicId}`;
  }

  async readUrl(location: StorageLocation): Promise<string> {
    const client = this.requireClient();
    // Only a deliberately PUBLIC asset on a configured CDN skips signing.
    if (this.publicBaseUrl && location.deliveryType === 'upload') {
      return `${this.publicBaseUrl}/${location.publicId}`;
    }
    return getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: this.bucket, Key: location.publicId }),
      { expiresIn: this.readTtlSeconds },
    );
  }

  async resourceInfo(location: StorageLocation): Promise<RemoteAssetInfo> {
    const client = this.requireClient();
    try {
      const head = await client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: location.publicId }),
      );
      return {
        secureUrl: null,
        bytes: typeof head.ContentLength === 'number' ? head.ContentLength : null,
        format: null,
        mime: head.ContentType ?? null,
        outcome: 'found',
        exists: true,
      };
    } catch (error) {
      if (notFound(error)) {
        return {
          secureUrl: null,
          bytes: null,
          format: null,
          mime: null,
          outcome: 'missing',
          exists: false,
        };
      }
      this.logger.warn(
        `HeadObject failed for ${location.publicId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {
        secureUrl: null,
        bytes: null,
        format: null,
        mime: null,
        outcome: 'error',
        exists: false,
      };
    }
  }

  async destroy(location: StorageLocation): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: location.publicId }),
      );
      return true;
    } catch (error) {
      this.logger.warn(
        `DeleteObject failed for ${location.publicId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
