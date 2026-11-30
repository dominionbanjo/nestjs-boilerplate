import type { ResourceType } from './storage.types';

/** MIME -> resource type. PDFs and office files are `raw`, never `image`. */
export function resourceTypeFromMime(mime: string): ResourceType {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return 'raw';
}
