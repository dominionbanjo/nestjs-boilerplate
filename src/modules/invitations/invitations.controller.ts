import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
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
import { Public } from '../../common/decorators/public.decorator';
import { IdParamSchema, TokenParamSchema } from '../../common/dto/pagination.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { zodSchema } from '../../common/swagger/zod-schema.helper';
import {
  CreateInvitationSchema,
  ListInvitationsQuerySchema,
  type CreateInvitationDto,
  type ListInvitationsQuery,
} from './invitations.dto';
import { InvitationsService } from './invitations.service';

const invitationSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string', format: 'email' },
    role: { type: 'string' },
    status: { type: 'string', enum: ['pending', 'accepted', 'revoked', 'expired'] },
    companyId: { type: 'string', format: 'uuid', nullable: true },
    projectId: { type: 'string', format: 'uuid', nullable: true },
    expiresAt: { type: 'string', format: 'date-time' },
    createdAt: { type: 'string', format: 'date-time' },
    acceptedAt: { type: 'string', format: 'date-time', nullable: true },
  },
};

@ApiTags('Invitations')
@ApiBearerAuth()
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly service: InvitationsService) {}

  @ApiOperation({
    summary: 'Invite a person',
    description:
      'Exactly one of companyId or projectId. Company invitations require `invitation.create`; project invitations require project manager access. The role must be a grantable role for that scope (never `owner`). The email receives a single-use link valid for 7 days.',
  })
  @ApiBody({ schema: zodSchema(CreateInvitationSchema) })
  @ApiOkResponse({ description: 'Invitation created', schema: successSchema(invitationSchema) })
  @errs(
    [400, ['VALIDATION_ERROR', 'INVALID_INVITATION_ROLE', 'INVITATION_SCOPE_REQUIRED', 'ALREADY_MEMBER']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED', 'INSUFFICIENT_PROJECT_ROLE']],
    [404, ['COMPANY_NOT_FOUND', 'PROJECT_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post()
  create(
    @Body(new ZodValidationPipe(CreateInvitationSchema)) dto: CreateInvitationDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.service.create(actorId, dto);
  }

  @ApiOperation({
    summary: 'List invitations',
    description: 'Filter by company (requires `invitation.list`) or by project (requires membership).',
  })
  @ApiQuery({ name: 'companyId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'projectId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, type: String, description: 'CSV of statuses' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 25 })
  @ApiOkResponse({
    description: 'Paginated invitations',
    schema: successSchema(
      { type: 'object', properties: { data: { type: 'array', items: invitationSchema } }, required: ['data'] },
      { paginated: true },
    ),
  })
  @errs(
    [400, ['VALIDATION_ERROR']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED', 'INSUFFICIENT_PROJECT_ROLE']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Get()
  list(
    @CurrentUser('id') actorId: string,
    @Query(new ZodValidationPipe(ListInvitationsQuerySchema)) query: ListInvitationsQuery,
  ) {
    return this.service.list(actorId, query);
  }

  @Public()
  @ApiOperation({
    summary: 'Preview an invitation',
    description: 'Public metadata for the accept screen: target email, context name, role and validity.',
  })
  @ApiParam({ name: 'token', required: true, description: 'Invitation token from the email' })
  @ApiOkResponse({
    description: 'Invitation preview',
    schema: successSchema({
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        role: { type: 'string' },
        contextType: { type: 'string', enum: ['company', 'project'] },
        contextName: { type: 'string' },
        expiresAt: { type: 'string', format: 'date-time' },
        valid: { type: 'boolean' },
        status: { type: 'string' },
      },
      required: ['email', 'role', 'contextType', 'contextName', 'valid', 'status'],
    }),
  })
  @errs([400, ['VALIDATION_ERROR']], [404, ['INVITATION_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Get(':token/preview')
  preview(@Param(new ZodValidationPipe(TokenParamSchema)) params: { token: string }) {
    return this.service.preview(params.token);
  }

  @ApiOperation({
    summary: 'Accept an invitation',
    description:
      'Requires the invited email address. Creates the membership (or project membership) and marks the invitation accepted. Idempotent while pending.',
  })
  @ApiParam({ name: 'token', required: true })
  @ApiOkResponse({
    description: 'Accepted',
    schema: successSchema({
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        companyId: { type: 'string', format: 'uuid', nullable: true },
        projectId: { type: 'string', format: 'uuid', nullable: true },
        role: { type: 'string' },
      },
      required: ['ok', 'role'],
    }),
  })
  @errs(
    [400, ['VALIDATION_ERROR', 'INVITATION_NOT_PENDING', 'INVITATION_EXPIRED']],
    [401, ['INVALID_TOKEN']],
    [403, ['INVITATION_EMAIL_MISMATCH']],
    [404, ['INVITATION_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post(':token/accept')
  accept(
    @Param(new ZodValidationPipe(TokenParamSchema)) params: { token: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.accept(userId, params.token);
  }

  @ApiOperation({
    summary: 'Resend an invitation',
    description:
      'Rotates the token and emails it again (an old link stops working). Requires `invitation.resend` for a company invitation, or project manager access.',
  })
  @ApiParam({ name: 'id', required: true, format: 'uuid' })
  @ApiOkResponse({ description: 'Invitation re-sent', schema: successSchema(invitationSchema) })
  @errs(
    [400, ['VALIDATION_ERROR', 'INVITATION_NOT_PENDING']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED', 'INSUFFICIENT_PROJECT_ROLE']],
    [404, ['INVITATION_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post(':id/resend')
  resend(
    @Param(new ZodValidationPipe(IdParamSchema)) params: { id: string },
    @CurrentUser('id') actorId: string,
  ) {
    return this.service.resend(actorId, params.id);
  }

  @ApiOperation({
    summary: 'Revoke an invitation',
    description: 'Requires `invitation.revoke` for a company invitation, or project manager access.',
  })
  @ApiParam({ name: 'id', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Revoked',
    schema: successSchema({
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid' }, status: { type: 'string' } },
      required: ['id', 'status'],
    }),
  })
  @errs(
    [400, ['VALIDATION_ERROR']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED', 'INSUFFICIENT_PROJECT_ROLE']],
    [404, ['INVITATION_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Delete(':id')
  revoke(
    @Param(new ZodValidationPipe(IdParamSchema)) params: { id: string },
    @CurrentUser('id') actorId: string,
  ) {
    return this.service.revoke(actorId, params.id);
  }
}
