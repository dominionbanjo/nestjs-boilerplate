/** Storage types shared by the Cloudinary and S3 drivers. */

export type StorageProvider = 'cloudinary' | 's3';

/** `raw` carries non-image/non-video files (pdf, docx, zip…). */
export type ResourceType = 'image' | 'video' | 'raw';

/** Cloudinary delivery type. `authenticated` is private: reads need a signature. */
export type DeliveryType = 'upload' | 'authenticated' | 'private';

/**
 * Addressable location of a stored asset. `publicId` is the Cloudinary public id
 * or the S3 object key — the server-minted identity, never a client value.
 */
export interface StorageLocation {
  publicId: string;
  resourceType: ResourceType;
  deliveryType: DeliveryType;
  /** image/video extension (Cloudinary format). Ignored for `raw` and S3. */
  format?: string | null;
}

/** Backwards-compatible name used by the Cloudinary service. */
export type AssetLocation = StorageLocation;

/**
 * Authoritative lookup outcome. THREE states, not a boolean:
 * `missing` = the provider says the bytes are absent; `error` = the lookup
 * itself failed. Collapsing them makes an outage look like a missing upload.
 */
export type ResourceLookup = 'found' | 'missing' | 'error';

export interface RemoteAssetInfo {
  secureUrl: string | null;
  bytes: number | null;
  format: string | null;
  /** MIME reported by the provider (S3), when known. */
  mime: string | null;
  outcome: ResourceLookup;
  exists: boolean;
}

/** Everything a browser needs to upload directly to the provider. */
export interface UploadTarget {
  url: string;
  method: 'POST' | 'PUT';
  /** Cloudinary: multipart form fields. */
  formParams?: Record<string, string>;
  /** S3: headers the PUT must send (the Content-Type is signed). */
  headers?: Record<string, string>;
}

export interface CreateUploadInput {
  key: string;
  mime: string;
  deliveryType: DeliveryType;
}

export interface StorageDriver {
  readonly provider: StorageProvider;
  readonly configured: boolean;
  createUploadTarget(input: CreateUploadInput): Promise<UploadTarget>;
  buildRef(location: StorageLocation): string;
  readUrl(location: StorageLocation): Promise<string>;
  resourceInfo(location: StorageLocation): Promise<RemoteAssetInfo>;
  /** True only when the bytes are CONFIRMED gone (or already absent). */
  destroy(location: StorageLocation): Promise<boolean>;
}
