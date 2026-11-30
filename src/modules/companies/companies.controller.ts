import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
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
import { Permissions, Roles } from '../../common/decorators/access.decorator';
import { CompanyIdParamSchema, ListQuerySchema, UuidSchema, type ListQuery } from '../../common/dto/pagination.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { zodSchema } from '../../common/swagger/zod-schema.helper';
import {
  CreateCompanySchema,
  UpdateCompanySchema,
  UpdateMemberRoleSchema,
  type CreateCompanyDto,
  type UpdateCompanyDto,
  type UpdateMemberRoleDto,
} from './companies.dto';
import { CompaniesService } from './companies.service';

const companySchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: 'string', example: 'Acme Inc' },
    slug: { type: 'string', example: 'acme-inc' },
    ownerId: { type: 'string', format: 'uuid' },
    plan: { type: 'string', example: 'free' },
    role: { type: 'string', enum: ['owner', 'admin', 'member', 'viewer'], example: 'owner' },
    createdAt: { type: 'string', format: 'date-time' },
  },
  required: ['id', 'name', 'slug', 'ownerId', 'plan'],
};

@ApiTags('Companies')
@ApiBearerAuth()
@Controller('companies')
export class CompaniesController {
  constructor(private readonly service: CompaniesService) {}

  @ApiOperation({
    summary: 'Create a company',
    description: 'Creates the company and makes the caller its owner (one transaction).',
  })
  @ApiBody({ schema: zodSchema(CreateCompanySchema) })
  @ApiOkResponse({ description: 'Company created', schema: successSchema(companySchema) })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post()
  create(
    @Body(new ZodValidationPipe(CreateCompanySchema)) dto: CreateCompanyDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.create(userId, dto);
  }

  @ApiOperation({
    summary: 'List your companies',
    description: 'Every company you are a member of, with your role in each.',
  })
  @ApiOkResponse({ description: 'Companies', schema: successSchema({ type: 'array', items: companySchema }) })
  @errs([401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Get()
  list(@CurrentUser('id') userId: string) {
    return this.service.list(userId);
  }

  @ApiOperation({ summary: 'Get a company', description: 'Requires membership.' })
  @ApiParam({ name: 'companyId', required: true, format: 'uuid' })
  @ApiOkResponse({ description: 'Company', schema: successSchema(companySchema) })
  @errs([401, ['INVALID_TOKEN']], [403, ['COMPANY_ACCESS_DENIED']], [404, ['COMPANY_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Permissions('company.read')
  @Get(':companyId')
  getOne(
    @Param(new ZodValidationPipe(CompanyIdParamSchema)) params: { companyId: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.getOne(userId, params.companyId);
  }

  @ApiOperation({ summary: 'Update a company', description: 'Requires `company.update`.' })
  @ApiParam({ name: 'companyId', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(UpdateCompanySchema) })
  @ApiOkResponse({ description: 'Updated company', schema: successSchema(companySchema) })
  @errs(
    [400, ['VALIDATION_ERROR']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED']],
    [404, ['COMPANY_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Permissions('company.update')
  @Patch(':companyId')
  update(
    @Param(new ZodValidationPipe(CompanyIdParamSchema)) params: { companyId: string },
    @Body(new ZodValidationPipe(UpdateCompanySchema)) dto: UpdateCompanyDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.update(userId, params.companyId, dto);
  }

  @ApiOperation({
    summary: 'Delete a company',
    description: 'Owner only. Cascades to memberships, projects, tasks, invitations and assets.',
  })
  @ApiParam({ name: 'companyId', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Deleted',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['ROLE_REQUIRED']], [404, ['COMPANY_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Roles('owner')
  @Delete(':companyId')
  remove(
    @Param(new ZodValidationPipe(CompanyIdParamSchema)) params: { companyId: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.remove(userId, params.companyId);
  }

  @ApiOperation({
    summary: 'Your permissions in a company',
    description: 'Resolved role + permission strings (useful for hiding UI).',
  })
  @ApiParam({ name: 'companyId', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Membership and permissions',
    schema: successSchema({
      type: 'object',
      properties: {
        companyId: { type: 'string', format: 'uuid' },
        role: { type: 'string' },
        permissions: { type: 'array', items: { type: 'string' } },
        joinedAt: { type: 'string', format: 'date-time' },
      },
      required: ['companyId', 'role', 'permissions'],
    }),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['COMPANY_ACCESS_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Get(':companyId/me')
  me(
    @Param(new ZodValidationPipe(CompanyIdParamSchema)) params: { companyId: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.me(userId, params.companyId);
  }

  @ApiOperation({ summary: 'List company members', description: 'Requires `membership.list`.' })
  @ApiParam({ name: 'companyId', required: true, format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 25 })
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Name or email fragment' })
  @ApiOkResponse({
    description: 'Paginated members',
    schema: successSchema(
      {
        type: 'object',
        properties: {
          data: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                userId: { type: 'string', format: 'uuid' },
                role: { type: 'string' },
                joinedAt: { type: 'string', format: 'date-time' },
                user: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', format: 'uuid' },
                    name: { type: 'string' },
                    email: { type: 'string' },
                    avatarUrl: { type: 'string', nullable: true },
                  },
                },
              },
            },
          },
        },
        required: ['data'],
      },
      { paginated: true },
    ),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['PERMISSION_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Permissions('membership.list')
  @Get(':companyId/members')
  listMembers(
    @Param(new ZodValidationPipe(CompanyIdParamSchema)) params: { companyId: string },
    @CurrentUser('id') userId: string,
    @Query(new ZodValidationPipe(ListQuerySchema)) query: ListQuery,
  ) {
    return this.service.listMembers(params.companyId, userId, query);
  }

  @ApiOperation({
    summary: 'Change a member role',
    description: 'Requires `company.manage`. The owner role is never grantable or changeable.',
  })
  @ApiParam({ name: 'companyId', required: true, format: 'uuid' })
  @ApiParam({ name: 'userId', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(UpdateMemberRoleSchema) })
  @ApiOkResponse({
    description: 'Updated member',
    schema: successSchema({
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        userId: { type: 'string', format: 'uuid' },
        role: { type: 'string' },
      },
      required: ['id', 'userId', 'role'],
    }),
  })
  @errs(
    [400, ['VALIDATION_ERROR']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED', 'CANNOT_CHANGE_OWNER']],
    [404, ['MEMBERSHIP_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Permissions('company.manage')
  @Patch(':companyId/members/:userId')
  updateMemberRole(
    @Param(new ZodValidationPipe(CompanyIdParamSchema)) params: { companyId: string },
    @Param('userId', new ZodValidationPipe(UuidSchema)) userId: string,
    @Body(new ZodValidationPipe(UpdateMemberRoleSchema)) dto: UpdateMemberRoleDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.service.updateMemberRole(actorId, params.companyId, userId, dto);
  }

  @ApiOperation({
    summary: 'Remove a member',
    description:
      'Requires `company.manage`. Also deletes the member’s project memberships in this company, so offboarding cannot leave project access behind.',
  })
  @ApiParam({ name: 'companyId', required: true, format: 'uuid' })
  @ApiParam({ name: 'userId', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Removed',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs(
    [400, ['CANNOT_REMOVE_OWNER']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED']],
    [404, ['MEMBERSHIP_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Permissions('company.manage')
  @Delete(':companyId/members/:userId')
  removeMember(
    @Param(new ZodValidationPipe(CompanyIdParamSchema)) params: { companyId: string },
    @Param('userId', new ZodValidationPipe(UuidSchema)) userId: string,
    @CurrentUser('id') actorId: string,
  ) {
    return this.service.removeMember(actorId, params.companyId, userId);
  }
}
