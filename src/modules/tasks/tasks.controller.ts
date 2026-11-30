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
import { IdParamSchema, ProjectIdParamSchema } from '../../common/dto/pagination.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { zodSchema } from '../../common/swagger/zod-schema.helper';
import {
  CreateTaskSchema,
  ListTasksQuerySchema,
  UpdateTaskSchema,
  type CreateTaskDto,
  type ListTasksQuery,
  type UpdateTaskDto,
} from './tasks.dto';
import { TasksService } from './tasks.service';

const taskSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    projectId: { type: 'string', format: 'uuid' },
    title: { type: 'string', example: 'Fix the login redirect' },
    description: { type: 'string', nullable: true },
    status: {
      type: 'string',
      enum: ['open', 'in_progress', 'in_review', 'resolved', 'closed'],
      example: 'open',
    },
    priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'], example: 'medium' },
    assigneeId: { type: 'string', format: 'uuid', nullable: true },
    createdBy: { type: 'string', format: 'uuid', nullable: true },
    dueDate: { type: 'string', format: 'date-time', nullable: true },
    resolvedAt: { type: 'string', format: 'date-time', nullable: true },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
  required: ['id', 'projectId', 'title', 'status', 'priority', 'createdAt'],
};

@ApiTags('Tasks')
@ApiBearerAuth()
@Controller()
export class TasksController {
  constructor(private readonly service: TasksService) {}

  @ApiOperation({ summary: 'Create a task', description: 'Requires project member access.' })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(CreateTaskSchema) })
  @ApiOkResponse({ description: 'Task created', schema: successSchema(taskSchema) })
  @errs(
    [400, ['VALIDATION_ERROR', 'ASSIGNEE_NOT_IN_PROJECT']],
    [401, ['INVALID_TOKEN']],
    [403, ['INSUFFICIENT_PROJECT_ROLE']],
    [404, ['PROJECT_NOT_FOUND', 'USER_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post('projects/:projectId/tasks')
  create(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @Body(new ZodValidationPipe(CreateTaskSchema)) dto: CreateTaskDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.create(userId, params.projectId, dto);
  }

  @ApiOperation({
    summary: 'List tasks',
    description:
      'Filter by status/priority (CSV), assignee, free-text search. Sort with `sortBy` in title|dueDate|priority|createdAt|updatedAt.',
  })
  @ApiParam({ name: 'projectId', required: true, format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, type: String, description: 'CSV of statuses' })
  @ApiQuery({ name: 'priority', required: false, type: String, description: 'CSV of priorities' })
  @ApiQuery({ name: 'assigneeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 25 })
  @ApiOkResponse({
    description: 'Paginated tasks',
    schema: successSchema(
      { type: 'object', properties: { data: { type: 'array', items: taskSchema } }, required: ['data'] },
      { paginated: true },
    ),
  })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [403, ['PROJECT_ACCESS_DENIED']], [500, INTERNAL_ERROR_CODES])
  @Get('projects/:projectId/tasks')
  list(
    @Param(new ZodValidationPipe(ProjectIdParamSchema)) params: { projectId: string },
    @CurrentUser('id') userId: string,
    @Query(new ZodValidationPipe(ListTasksQuerySchema)) query: ListTasksQuery,
  ) {
    return this.service.list(userId, params.projectId, query);
  }

  @ApiOperation({ summary: 'Get a task', description: 'Requires project access.' })
  @ApiParam({ name: 'id', required: true, format: 'uuid' })
  @ApiOkResponse({ description: 'Task', schema: successSchema(taskSchema) })
  @errs([401, ['INVALID_TOKEN']], [403, ['PROJECT_ACCESS_DENIED']], [404, ['TASK_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Get('tasks/:id')
  getOne(
    @Param(new ZodValidationPipe(IdParamSchema)) params: { id: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.getOne(userId, params.id);
  }

  @ApiOperation({
    summary: 'Update a task',
    description:
      'Requires project member access. Status changes follow the lifecycle open → in_progress → in_review → resolved → closed (reopening is allowed); an invalid move answers `INVALID_TRANSITION`.',
  })
  @ApiParam({ name: 'id', required: true, format: 'uuid' })
  @ApiBody({ schema: zodSchema(UpdateTaskSchema) })
  @ApiOkResponse({ description: 'Updated task', schema: successSchema(taskSchema) })
  @errs(
    [400, ['VALIDATION_ERROR', 'INVALID_TRANSITION', 'ASSIGNEE_NOT_IN_PROJECT']],
    [401, ['INVALID_TOKEN']],
    [403, ['INSUFFICIENT_PROJECT_ROLE']],
    [404, ['TASK_NOT_FOUND', 'USER_NOT_FOUND']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Patch('tasks/:id')
  update(
    @Param(new ZodValidationPipe(IdParamSchema)) params: { id: string },
    @Body(new ZodValidationPipe(UpdateTaskSchema)) dto: UpdateTaskDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.update(userId, params.id, dto);
  }

  @ApiOperation({ summary: 'Delete a task', description: 'Requires project manager access.' })
  @ApiParam({ name: 'id', required: true, format: 'uuid' })
  @ApiOkResponse({
    description: 'Deleted',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs([401, ['INVALID_TOKEN']], [403, ['INSUFFICIENT_PROJECT_ROLE']], [404, ['TASK_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Delete('tasks/:id')
  remove(
    @Param(new ZodValidationPipe(IdParamSchema)) params: { id: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.remove(userId, params.id);
  }
}
