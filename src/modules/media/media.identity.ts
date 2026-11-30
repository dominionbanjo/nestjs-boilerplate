import type { ResourceType } from '../../common/storage/storage.types';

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
 * The identity rule: an object key / public id is a PURE FUNCTION of
 * `(namespace, assetId, resource type, extension)`. Nothing a client sends can
 * change it, so reserve, verify, read and destroy can never address different
 * objects.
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
