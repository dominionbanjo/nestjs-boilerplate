import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RawText } from '../../common/decorators/raw-text.decorator';
import { UuidSchema } from '../../common/dto/pagination.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { zodSchema } from '../../common/swagger/zod-schema.helper';
import {
  LinkAssetSchema,
  ListRefAssetsQuerySchema,
  MediaUsageQuerySchema,
  ReserveAssetSchema,
  type LinkAssetDto,
  type ReserveAssetDto,
} from './media.dto';
import { MediaService } from './media.service';

const assetSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    kind: { type: 'string', example: 'attachment' },
    status: { type: 'string', enum: ['pending', 'active', 'deleted'] },
    provider: { type: 'string', enum: ['cloudinary', 's3'] },
    mime: { type: 'string', nullable: true },
    sizeBytes: { type: 'integer', nullable: true },
    originalName: { type: 'string', nullable: true },
    ref: { type: 'string', description: 'Stable derived delivery URL' },
    publicId: { type: 'string', nullable: true },
    resourceType: { type: 'string', nullable: true },
    deliveryType: { type: 'string', nullable: true },
    companyId: { type: 'string', format: 'uuid', nullable: true },
    ownerUserId: { type: 'string', format: 'uuid', nullable: true },
    createdAt: { type: 'string', format: 'date-time' },
  },
  required: ['id', 'kind', 'status', 'ref'],
};

@ApiTags('Media')
@ApiBearerAuth()
@Controller('media')
export class MediaController {
  constructor(private readonly service: MediaService) {}

  @ApiOperation({
    summary: 'Reserve an upload',
    description:
      'Mints the asset identity and returns a signed direct-upload target. The response says HOW to upload: Cloudinary returns `method: "POST"` with multipart `formParams`; S3 returns `method: "PUT"` with `headers` (the signed Content-Type). POST/PUT the file straight to `uploadUrl`, then call `/media/:assetId/link`. Files never pass through this API.',
  })
  @ApiBody({ schema: zodSchema(ReserveAssetSchema) })
  @ApiOkResponse({
    description: 'Signed upload target',
    schema: successSchema({
      type: 'object',
      properties: {
        assetId: { type: 'string', format: 'uuid' },
        provider: { type: 'string', enum: ['cloudinary', 's3'] },
        uploadUrl: { type: 'string', format: 'uri' },
        method: { type: 'string', enum: ['POST', 'PUT'] },
        formParams: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Cloudinary multipart fields (empty for S3)',
        },
        headers: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Headers the upload must send (S3 PUT)',
        },
        expiresAt: { type: 'string', format: 'date-time' },
      },
      required: ['assetId', 'provider', 'uploadUrl', 'method', 'formParams', 'headers'],
    }),
  })
  @errs(
    [400, ['VALIDATION_ERROR', 'FILE_TOO_LARGE', 'REF_NOT_IN_PROJECT', 'REF_NOT_IN_COMPANY']],
    [401, ['INVALID_TOKEN']],
    [403, ['COMPANY_ACCESS_DENIED', 'PROJECT_ACCESS_DENIED', 'PERMISSION_DENIED']],
    [413, ['STORAGE_LIMIT_EXCEEDED']],
    [503, ['STORAGE_NOT_CONFIGURED']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post('reserve')
  reserve(
    @Body(new ZodValidationPipe(ReserveAssetSchema)) dto: ReserveAssetDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.reserve(userId, dto);
  }

  @ApiOperation({
    summary: 'Link an uploaded asset',
    description:
      'Verifies the bytes with the Cloudinary Admin API, adopts the authoritative size and promotes the asset from `pending` to `active`. `missing` is a 400 (upload again); a storage fault is a 503 (retry). Idempotent on an active asset.',
  })
  @ApiParam({ name: 'assetId', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(LinkAssetSchema) })
  @ApiOkResponse({ description: 'Linked asset', schema: successSchema(assetSchema) })
  @errs(
    [400, ['VALIDATION_ERROR', 'ASSET_NOT_LINKABLE', 'ASSET_UPLOAD_NOT_FOUND']],
    [401, ['INVALID_TOKEN']],
    [403, ['ASSET_ACCESS_DENIED']],
    [404, ['ASSET_NOT_FOUND']],
    [413, ['STORAGE_LIMIT_EXCEEDED']],
    [503, ['ASSET_VERIFY_UNAVAILABLE']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post(':assetId/link')
  link(
    @Param('assetId', new ZodValidationPipe(UuidSchema)) assetId: string,
    @Body(new ZodValidationPipe(LinkAssetSchema)) dto: LinkAssetDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.link(userId, assetId, dto);
  }

  @ApiOperation({
    summary: 'Get a signed read URL',
    description:
      'Mints a fresh read URL for the asset. Never store it: Cloudinary authenticated signatures do not expire (`expiresInSeconds: 0`); S3 returns a presigned URL whose lifetime is reported.',
  })
  @ApiParam({ name: 'assetId', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Signed URL',
    schema: successSchema({
      type: 'object',
      properties: {
        assetId: { type: 'string', format: 'uuid' },
        provider: { type: 'string', enum: ['cloudinary', 's3'] },
        url: { type: 'string', format: 'uri' },
        expiresInSeconds: { type: 'integer', example: 3600 },
        mime: { type: 'string', nullable: true },
        sizeBytes: { type: 'integer', nullable: true },
        originalName: { type: 'string', nullable: true },
      },
      required: ['assetId', 'provider', 'url', 'expiresInSeconds'],
    }),
  })
  @errs(
    [400, ['ASSET_NOT_READY', 'ASSET_IDENTITY_MISSING']],
    [401, ['INVALID_TOKEN']],
    [403, ['ASSET_ACCESS_DENIED']],
    [404, ['ASSET_NOT_FOUND']],
    [503, ['STORAGE_NOT_CONFIGURED']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Get(':assetId/url')
  url(
    @Param('assetId', new ZodValidationPipe(UuidSchema)) assetId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.readUrl(userId, assetId);
  }

  @ApiOperation({
    summary: 'Redirect to the asset bytes',
    description:
      '302 to a freshly signed URL. Useful for `<img>`/`<video>` tags, which cannot send an Authorization header: put this path behind an app-origin proxy that attaches the session.',
  })
  @ApiParam({ name: 'assetId', required: true, format: 'uuid' })
  @ApiOkResponse({ description: 'Redirect', schema: { type: 'object', properties: {} } })
  @errs(
    [400, ['ASSET_NOT_READY']],
    [401, ['INVALID_TOKEN']],
    [403, ['ASSET_ACCESS_DENIED']],
    [404, ['ASSET_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @RawText()
  @Get(':assetId/raw')
  async raw(
    @Param('assetId', new ZodValidationPipe(UuidSchema)) assetId: string,
    @CurrentUser('id') userId: string,
    @Res() res: Response,
  ) {
    const { url } = await this.service.readUrl(userId, assetId);
    res.redirect(302, url);
  }

  @ApiOperation({
    summary: 'Release an asset',
    description:
      'Marks the asset deleted (usage drops immediately) and destroys the bytes. A failed destroy keeps `cleanedAt: null` so the sweeper retries.',
  })
  @ApiParam({ name: 'assetId', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Released',
    schema: successSchema({
      type: 'object',
      properties: { ok: { type: 'boolean' }, cleaned: { type: 'boolean' } },
      required: ['ok'],
    }),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['ASSET_ACCESS_DENIED']], [404, ['ASSET_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Delete(':assetId')
  release(
    @Param('assetId', new ZodValidationPipe(UuidSchema)) assetId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.release(userId, assetId);
  }

  @ApiOperation({
    summary: 'Storage usage',
    description: 'Used bytes, budget and percentage for a company (with `companyId`) or your personal workspace.',
  })
  @ApiQuery({ name: 'companyId', required: false, type: String, format: 'uuid' })
  @ApiOkResponse({
    description: 'Usage snapshot',
    schema: successSchema({
      type: 'object',
      properties: {
        usedBytes: { type: 'integer' },
        limitBytes: { type: 'integer', nullable: true },
        used: { type: 'string', example: '12.4 MB' },
        limit: { type: 'string', nullable: true, example: '500.0 MB' },
        usedPercent: { type: 'integer', nullable: true },
        plan: { type: 'string' },
        basis: { type: 'string', enum: ['company', 'personal'] },
      },
      required: ['usedBytes', 'plan', 'basis'],
    }),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['COMPANY_ACCESS_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Get('usage')
  usage(
    @Query(new ZodValidationPipe(MediaUsageQuerySchema)) query: { companyId?: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.usage(userId, query.companyId);
  }

  @ApiOperation({
    summary: 'List assets attached to a record',
    description: 'Active assets bound by `refType`/`refId` (e.g. refType=project, refId=<projectId>).',
  })
  @ApiQuery({ name: 'refType', required: true, type: String, example: 'project' })
  @ApiQuery({ name: 'refId', required: true, type: String, example: 'b3f1…' })
  @ApiOkResponse({ description: 'Assets', schema: successSchema({ type: 'array', items: assetSchema }) })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Get()
  listByRef(
    @Query(new ZodValidationPipe(ListRefAssetsQuerySchema)) query: { refType: string; refId: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.listByRef(userId, query.refType, query.refId);
  }
}
