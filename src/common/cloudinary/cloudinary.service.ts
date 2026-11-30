import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';

export type ResourceType = 'image' | 'video' | 'raw';
export type DeliveryType = 'upload' | 'authenticated' | 'private';

export interface AssetLocation {
  publicId: string;
  resourceType: ResourceType;
  deliveryType: DeliveryType;
}

export type ResourceLookup = 'found' | 'missing' | 'error';

export interface RemoteAssetInfo {
  secureUrl: string | null;
  bytes: number | null;
  format: string | null;
  outcome: ResourceLookup;
  exists: boolean;
}

export interface SignedUploadParams {
  cloud_name: string;
  api_key: string;
  timestamp: string;
  signature: string;
  type: string;
  public_id: string;
  resource_type?: string;
}

/**
 * Cloudinary direct-upload signing and Admin-API lookups.
 *
 * The browser uploads straight to Cloudinary with the returned signed params;
 * the API never buffers the file. Two rules carried over from production:
 *
 * 1. The public id carries the WHOLE path. `folder` is never sent: Cloudinary
 *    PREPENDS `folder` to `public_id`, so sending both stores the asset at
 *    `folder/<public_id>` and every verify/destroy then addresses an id that
 *    does not exist.
 * 2. The upload path segment (`/image|/video|/raw/upload`) is the ONLY thing
 *    that decides the resource type. Never post to `/auto/upload`: Cloudinary
 *    classifies a PDF as an image there, while the registry derives a `raw` id.
 */
@Injectable()
export class CloudinaryService {
  private readonly cloudName: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  readonly configured: boolean;

  constructor(config: ConfigService) {
    this.cloudName = config.get<string>('CLOUDINARY_CLOUD_NAME') ?? '';
    this.apiKey = config.get<string>('CLOUDINARY_API_KEY') ?? '';
    this.apiSecret = config.get<string>('CLOUDINARY_API_SECRET') ?? '';
    this.configured = Boolean(this.cloudName && this.apiKey && this.apiSecret);
    if (this.configured) {
      cloudinary.config({
        cloud_name: this.cloudName,
        api_key: this.apiKey,
        api_secret: this.apiSecret,
      });
    }
  }

  private assertConfigured(): void {
    if (!this.configured) {
      throw new ServiceUnavailableException({
        code: 'STORAGE_NOT_CONFIGURED',
        message:
          'File storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.',
      });
    }
  }

  /** Upload endpoint for a specific resource type. Never use `auto`. */
  uploadUrlFor(resourceType: ResourceType): string {
    return `https://api.cloudinary.com/v1_1/${this.cloudName}/${resourceType}/upload`;
  }

  /** Sign a direct upload. `public_id` is the only location parameter. */
  signUpload(input: {
    publicId: string;
    mimeType?: string;
    deliveryType?: DeliveryType;
  }): SignedUploadParams {
    this.assertConfigured();
    if (!input.publicId) throw new Error('signUpload requires a full-path publicId');
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const deliveryType: DeliveryType = input.deliveryType ?? 'authenticated';
    const params: Record<string, string> = {
      timestamp,
      type: deliveryType,
      public_id: input.publicId,
    };
    const signature = cloudinary.utils.api_sign_request(params, this.apiSecret);
    return {
      cloud_name: this.cloudName,
      api_key: this.apiKey,
      timestamp,
      signature,
      type: deliveryType,
      public_id: input.publicId,
    };
  }

  /**
   * Build the stable delivery URL for an asset, without contacting Cloudinary.
   * `ref` in the registry is a pure function of this, so it never changes when
   * an authenticated asset is re-signed.
   */
  buildUrl(location: AssetLocation, format?: string | null): string {
    const { publicId, resourceType, deliveryType } = location;
    const suffix = format && resourceType !== 'raw' ? `.${format.replace(/^\./, '')}` : '';
    return `https://res.cloudinary.com/${this.cloudName}/${resourceType}/${deliveryType}/${publicId}${suffix}`;
  }

  /** A readable URL for a private asset (the SDK appends the delivery signature). */
  signedUrl(location: AssetLocation, format?: string | null): string {
    this.assertConfigured();
    const { publicId, resourceType, deliveryType } = location;
    if (deliveryType === 'upload') return this.buildUrl(location, format);
    return cloudinary.url(publicId, {
      secure: true,
      sign_url: true,
      resource_type: resourceType,
      type: deliveryType,
      ...(format && resourceType !== 'raw' ? { format: format.replace(/^\./, '') } : {}),
    });
  }

  /**
   * Authoritative metadata from the Admin API. Tri-state by design:
   * `missing` = the bytes are not there; `error` = we could not ask.
   * Collapsing those is how a storage outage becomes "the upload never landed".
   */
  async resourceInfo(location: AssetLocation): Promise<RemoteAssetInfo> {
    if (!this.configured) {
      return { secureUrl: null, bytes: null, format: null, outcome: 'error', exists: false };
    }
    const api = cloudinary.api as unknown as {
      resource: (
        publicId: string,
        params: { resource_type: string; type: string },
      ) => Promise<{ secure_url?: string; bytes?: number; format?: string }>;
    };
    try {
      const result = await api.resource(location.publicId, {
        resource_type: location.resourceType,
        type: location.deliveryType,
      });
      return {
        secureUrl: result?.secure_url ?? null,
        bytes: typeof result?.bytes === 'number' && result.bytes >= 0 ? result.bytes : null,
        format: result?.format ?? null,
        outcome: 'found',
        exists: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? 'unknown');
      if (/not[\s_-]?found|404/i.test(message)) {
        return { secureUrl: null, bytes: null, format: null, outcome: 'missing', exists: false };
      }
      console.warn(`[cloudinary] resourceInfo failed for ${location.publicId}: ${message}`);
      return { secureUrl: null, bytes: null, format: null, outcome: 'error', exists: false };
    }
  }

  /**
   * Destroy by public id. NEVER throws: it reports whether the bytes are gone.
   * A `not found` counts as destroyed (the goal is no bytes).
   */
  async destroyByPublicId(location: AssetLocation): Promise<boolean> {
    if (!location?.publicId) return true;
    if (!this.configured) return false;
    try {
      await cloudinary.uploader.destroy(location.publicId, {
        resource_type: location.resourceType,
        type: location.deliveryType,
      });
      return true;
    } catch (err) {
      console.warn(
        `[cloudinary] destroy failed for ${location.publicId}:`,
        err instanceof Error ? err.message : String(err),
      );
      return false;
    }
  }
}

/** MIME -> Cloudinary resource_type. PDFs and office files are `raw`, never image. */
export function resourceTypeFromMime(mime: string): ResourceType {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return 'raw';
}

/** Extract `{ resourceType, publicId, deliveryType, format }` from a res.cloudinary.com URL. */
export function parseCloudinaryUrl(
  url: string,
): (AssetLocation & { format: string | null }) | null {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return null;
  }
  if (hostname !== 'res.cloudinary.com') return null;
  const match = url.match(
    /\/(image|video|raw)\/(upload|authenticated|private)\/(?:s--[^-]+--\/)?(?:v\d+\/)?(.+?)(?:\.([A-Za-z0-9]+))?(?:\?[^\s]*)?$/,
  );
  if (!match) return null;
  const resourceType = match[1] as ResourceType;
  const deliveryType = match[2] as DeliveryType;
  const publicId = match[3];
  const extension = match[4] ?? null;
  if (!resourceType || !publicId) return null;
  // For raw, the extension IS the public id; for image/video it is the format.
  if (resourceType === 'raw' && extension) {
    return { resourceType, deliveryType, publicId: `${publicId}.${extension}`, format: extension };
  }
  return { resourceType, publicId, deliveryType, format: extension };
}
