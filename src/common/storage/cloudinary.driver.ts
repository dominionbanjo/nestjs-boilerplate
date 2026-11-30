import { Injectable } from '@nestjs/common';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { resourceTypeFromMime } from './mime';
import type {
  CreateUploadInput,
  RemoteAssetInfo,
  StorageDriver,
  StorageLocation,
  UploadTarget,
} from './storage.types';

/** Cloudinary implementation of the storage driver (signed multipart upload). */
@Injectable()
export class CloudinaryDriver implements StorageDriver {
  readonly provider = 'cloudinary' as const;

  constructor(private readonly cloudinary: CloudinaryService) {}

  get configured(): boolean {
    return this.cloudinary.configured;
  }

  async createUploadTarget(input: CreateUploadInput): Promise<UploadTarget> {
    const params = this.cloudinary.signUpload({
      publicId: input.key,
      mimeType: input.mime,
      deliveryType: input.deliveryType,
    });
    return {
      url: this.cloudinary.uploadUrlFor(resourceTypeFromMime(input.mime)),
      method: 'POST',
      formParams: { ...params },
    };
  }

  buildRef(location: StorageLocation): string {
    return this.cloudinary.buildUrl(
      {
        publicId: location.publicId,
        resourceType: location.resourceType,
        deliveryType: location.deliveryType,
      },
      location.format ?? null,
    );
  }

  async readUrl(location: StorageLocation): Promise<string> {
    return this.cloudinary.signedUrl(
      {
        publicId: location.publicId,
        resourceType: location.resourceType,
        deliveryType: location.deliveryType,
      },
      location.format ?? null,
    );
  }

  resourceInfo(location: StorageLocation): Promise<RemoteAssetInfo> {
    return this.cloudinary.resourceInfo({
      publicId: location.publicId,
      resourceType: location.resourceType,
      deliveryType: location.deliveryType,
    });
  }

  destroy(location: StorageLocation): Promise<boolean> {
    return this.cloudinary.destroyByPublicId({
      publicId: location.publicId,
      resourceType: location.resourceType,
      deliveryType: location.deliveryType,
    });
  }
}
