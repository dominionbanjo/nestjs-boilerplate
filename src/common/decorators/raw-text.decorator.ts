import { SetMetadata } from '@nestjs/common';

export const IS_RAW_TEXT_KEY = 'app:rawText';

/**
 * Bypass the JSON response envelope for handlers that write a raw body (a file
 * download, a `.env` export, a redirect). Errors are unaffected.
 */
export const RawText = () => SetMetadata(IS_RAW_TEXT_KEY, true);
