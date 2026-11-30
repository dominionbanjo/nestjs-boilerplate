import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CloudinaryDriver } from './cloudinary.driver';
import { S3Driver } from './s3.driver';
import type {
  CreateUploadInput,
  RemoteAssetInfo,
  StorageDriver,
  StorageLocation,
  StorageProvider,
  UploadTarget,
} from './storage.types';

/**
 * The one storage entry point the media layer talks to.
 *
 * Provider selection: `STORAGE_PROVIDER=cloudinary|s3`. When unset, a configured
 * Cloudinary wins, then a configured S3 bucket, else Cloudinary (which then
 * reports `configured: false`, so uploads answer STORAGE_NOT_CONFIGURED).
 *
 * Existing assets remember their provider on `Asset.provider`, so reads and
 * deletes are routed to THAT driver. Switching providers therefore keeps old
 * files working as long as the previous provider's credentials stay configured.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger('Storage');
  private readonly cloudinary: CloudinaryDriver;
  private readonly s3: S3Driver;
  private readonly active: StorageDriver;

  constructor(config: ConfigService, cloudinary: CloudinaryDriver, s3: S3Driver) {
    this.cloudinary = cloudinary;
    this.s3 = s3;

    const requested = (config.get<string>('STORAGE_PROVIDER') ?? '').trim().toLowerCase();
    if (requested === 's3') this.active = s3;
    else if (requested === 'cloudinary') this.active = cloudinary;
    else this.active = cloudinary.configured ? cloudinary : s3.configured ? s3 : cloudinary;

    this.logger.log(
      `provider: ${this.active.provider} (${this.active.configured ? 'configured' : 'NOT configured'})`,
    );
  }

  get provider(): StorageProvider {
    return this.active.provider;
  }

  get configured(): boolean {
    return this.active.configured;
  }

  assertConfigured(): void {
    if (this.active.configured) return;
    throw new ServiceUnavailableException({
      code: 'STORAGE_NOT_CONFIGURED',
      message:
        'File storage is not configured. Set STORAGE_PROVIDER and the matching credentials (CLOUDINARY_* or S3_*).',
    });
  }

  /** Uploads always target the ACTIVE provider. */
  createUploadTarget(input: CreateUploadInput): Promise<UploadTarget> {
    return this.active.createUploadTarget(input);
  }

  buildRef(location: StorageLocation): string {
    return this.active.buildRef(location);
  }

  /** Reads/deletes route to the provider the asset was CREATED with. */
  readUrl(location: StorageLocation, provider?: StorageProvider): Promise<string> {
    return this.driverFor(provider).readUrl(location);
  }

  resourceInfo(location: StorageLocation, provider?: StorageProvider): Promise<RemoteAssetInfo> {
    return this.driverFor(provider).resourceInfo(location);
  }

  destroy(location: StorageLocation, provider?: StorageProvider): Promise<boolean> {
    return this.driverFor(provider).destroy(location);
  }

  private driverFor(provider?: StorageProvider): StorageDriver {
    if (provider === 's3') return this.s3;
    if (provider === 'cloudinary') return this.cloudinary;
    return this.active;
  }
}
