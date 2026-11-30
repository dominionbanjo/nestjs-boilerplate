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
import { ListQuerySchema, ProjectIdParamSchema, UuidSchema, type ListQuery } from '../../common/dto/pagination.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { zodSchema } from '../../common/swagger/zod-schema.helper';
import {
  AddProjectMemberSchema,
  CreateProjectSchema,
  ListProjectsQuerySchema,
  UpdateProjectMemberSchema,
  UpdateProjectSchema,
  type AddProjectMemberDto,
  type CreateProjectDto,
  type ListProjectsQuery,
  type UpdateProjectDto,
  type UpdateProjectMemberDto,
} from './projects.dto';
import { ProjectsService } from './projects.service';

const projectSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: 'string', example: 'Website redesign' },
    key: { type: 'string', nullable: true, example: 'WEB' },
    description: { type: 'string', nullable: true },
    companyId: { type: 'string', format: 'uuid', nullable: true },
    createdBy: { type: 'string', format: 'uuid', nullable: true },
    archivedAt: { type: 'string', format: 'date-time', nullable: true },
    role: { type: 'string', enum: ['owner', 'manager', 'member', 'viewer'] },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
  required: ['id', 'name', 'companyId', 'createdBy', 'createdAt'],
};

@ApiTags('Projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectsController {
  constructor(private readonly service: ProjectsService) {}

  @ApiOperation({
    summary: 'Create a project',
    description:
      'Omit `companyId` for a personal project (creator becomes owner). With a company, `project.create` is required and the creator becomes a manager.',
  })
  @ApiBody({ schema: zodSchema(CreateProjectSchema) })
  @ApiOkResponse({ description: 'Project created', schema: successSchema(projectSchema) })
  @errs(
    [400, ['VALIDATION_ERROR']],
    [401, ['INVALID_TOKEN']],
    [403, ['PERMISSION_DENIED']],
    [404, ['COMPANY_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post()
  create(
    @Body(new ZodValidationPipe(CreateProjectSchema)) dto: CreateProjectDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.create(userId, dto);
  }

  @ApiOperation({
    summary: 'List projects',
    description:
      'With `companyId`, lists that company’s projects (requires `project.list`). Without it, lists your personal projects (owned or shared with you). Archived projects are excluded unless `includeArchived=true`.',
  })
  @ApiQuery({ name: 'companyId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'includeArchived', required: false, type: Boolean })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 25 })
  @ApiOkResponse({
    description: 'Paginated projects',
    schema: successSchema(
      { type: 'object', properties: { data: { type: 'array', items: projectSchema } }, required: ['data'] },
      { paginated: true },
    ),
  })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [403, ['PERMISSION_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Get()
  list(
    @CurrentUser('id') userId: string,
    @Query(new ZodValidationPipe(ListProjectsQuerySchema)) query: ListProjectsQuery,
  ) {
    return this.service.list(userId, query);
  }

  @ApiOperation({ summary: 'Get a project', description: 'Requires project membership (company membership grants member access).' })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiOkResponse({ description: 'Project', schema: successSchema(projectSchema) })
  @errs(
    [401, ['INVALID_TOKEN']],
    [403, ['PROJECT_ACCESS_DENIED']],
    [404, ['PROJECT_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Get(':projectId')
  getOne(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.getOne(userId, params.projectId);
  }

  @ApiOperation({ summary: 'Update a project', description: 'Requires project manager access.' })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(UpdateProjectSchema) })
  @ApiOkResponse({ description: 'Updated project', schema: successSchema(projectSchema) })
  @errs(
    [400, ['VALIDATION_ERROR']],
    [401, ['INVALID_TOKEN']],
    [403, ['INSUFFICIENT_PROJECT_ROLE']],
    [404, ['PROJECT_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Patch(':projectId')
  update(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @Body(new ZodValidationPipe(UpdateProjectSchema)) dto: UpdateProjectDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.update(userId, params.projectId, dto);
  }

  @ApiOperation({
    summary: 'Delete a project',
    description: 'Requires project manager access. Cascades to tasks, members, invitations and assets.',
  })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Deleted',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['INSUFFICIENT_PROJECT_ROLE']], [404, ['PROJECT_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Delete(':projectId')
  remove(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.remove(userId, params.projectId);
  }

  @ApiOperation({ summary: 'List project members', description: 'Requires project membership.' })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 25 })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiOkResponse({
    description: 'Paginated members',
    schema: successSchema(
      { type: 'object', properties: { data: { type: 'array', items: { type: 'object' } } }, required: ['data'] },
      { paginated: true },
    ),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['PROJECT_ACCESS_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Get(':projectId/members')
  listMembers(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @CurrentUser('id') userId: string,
    @Query(new ZodValidationPipe(ListQuerySchema)) query: ListQuery,
  ) {
    return this.service.listMembers(
      userId,
      params.projectId,
      query.page,
      query.pageSize,
      query.search,
    );
  }

  @ApiOperation({
    summary: 'Add a project member',
    description:
      'Requires project manager access. For a company project the person must already be a company member. `owner` is never grantable.',
  })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(AddProjectMemberSchema) })
  @ApiOkResponse({
    description: 'Member added',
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
    [400, ['VALIDATION_ERROR', 'TARGET_NOT_COMPANY_MEMBER']],
    [401, ['INVALID_TOKEN']],
    [403, ['INSUFFICIENT_PROJECT_ROLE']],
    [404, ['USER_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post(':projectId/members')
  addMember(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @Body(new ZodValidationPipe(AddProjectMemberSchema)) dto: AddProjectMemberDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.addMember(userId, params.projectId, dto);
  }

  @ApiOperation({ summary: 'Change a project member role', description: 'Requires project manager access.' })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiParam({ name: 'userId', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(UpdateProjectMemberSchema) })
  @ApiOkResponse({
    description: 'Updated member',
    schema: successSchema({ type: 'object', properties: { id: { type: 'string' }, userId: { type: 'string' }, role: { type: 'string' } } }),
  })
  @errs(
    [400, ['VALIDATION_ERROR', 'CANNOT_CHANGE_PROJECT_OWNER']],
    [401, ['INVALID_TOKEN']],
    [403, ['INSUFFICIENT_PROJECT_ROLE']],
    [404, ['PROJECT_MEMBER_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Patch(':projectId/members/:userId')
  updateMemberRole(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @Param('userId', new ZodValidationPipe(UuidSchema)) userId: string,
    @Body(new ZodValidationPipe(UpdateProjectMemberSchema)) dto: UpdateProjectMemberDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.service.updateMemberRole(actorId, params.projectId, userId, dto);
  }

  @ApiOperation({
    summary: 'Remove a project member',
    description:
      'Requires project manager access. On a company project this removes the role refinement only; the person keeps company-level access.',
  })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiParam({ name: 'userId', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Removed',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs(
    [400, ['CANNOT_REMOVE_PROJECT_OWNER']],
    [401, ['INVALID_TOKEN']],
    [403, ['INSUFFICIENT_PROJECT_ROLE']],
    [404, ['PROJECT_MEMBER_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Delete(':projectId/members/:userId')
  removeMember(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @Param('userId', new ZodValidationPipe(UuidSchema)) userId: string,
    @CurrentUser('id') actorId: string,
  ) {
    return this.service.removeMember(actorId, params.projectId, userId);
  }
}
