import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Permissions } from '../../common/decorators/access.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { AuditEntityQuerySchema, AuditTrailQuerySchema, type AuditTrailQuery } from './audit.dto';
import { AuditService } from './audit.service';

const entrySchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    companyId: { type: 'string', format: 'uuid', nullable: true },
    projectId: { type: 'string', format: 'uuid', nullable: true },
    actorId: { type: 'string', format: 'uuid', nullable: true },
    entityType: { type: 'string', example: 'project' },
    entityId: { type: 'string' },
    action: { type: 'string', example: 'updated' },
    before: { type: 'object', additionalProperties: true, nullable: true },
    after: { type: 'object', additionalProperties: true, nullable: true },
    createdAt: { type: 'string', format: 'date-time' },
  },
  required: ['id', 'entityType', 'entityId', 'action', 'createdAt'],
};

@ApiTags('Audit')
@ApiBearerAuth()
@Controller('audit')
export class AuditController {
  constructor(private readonly service: AuditService) {}

  @ApiOperation({
    summary: 'Company audit trail',
    description:
      'Requires `audit.read` in the addressed company (send `X-Company-Id` or `?companyId=`). Newest first; secrets are redacted before they are stored.',
  })
  @ApiQuery({ name: 'companyId', required: true, type: String, format: 'uuid' })
  @ApiQuery({ name: 'entityType', required: false, type: String })
  @ApiQuery({ name: 'entityId', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 25 })
  @ApiOkResponse({
    description: 'Paginated audit entries',
    schema: successSchema(
      { type: 'object', properties: { data: { type: 'array', items: entrySchema } }, required: ['data'] },
      { paginated: true },
    ),
  })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [403, ['PERMISSION_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Permissions('audit.read')
  @Get('trail')
  list(@Query(new ZodValidationPipe(AuditTrailQuerySchema)) query: AuditTrailQuery) {
    return this.service.list(query.companyId, query);
  }

  @ApiOperation({
    summary: 'Audit trail for one record',
    description: 'Requires `audit.read`. Returns the latest 100 entries for that entity.',
  })
  @ApiParam({ name: 'entityType', required: true, example: 'project' })
  @ApiParam({ name: 'entityId', required: true })
  @ApiQuery({ name: 'companyId', required: true, type: String, format: 'uuid' })
  @ApiOkResponse({ description: 'Audit entries', schema: successSchema({ type: 'array', items: entrySchema }) })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [403, ['PERMISSION_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Permissions('audit.read')
  @Get('trail/:entityType/:entityId')
  forEntity(
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Query(new ZodValidationPipe(AuditEntityQuerySchema)) query: { companyId: string },
  ) {
    return this.service.forEntity(query.companyId, entityType, entityId);
  }
}
