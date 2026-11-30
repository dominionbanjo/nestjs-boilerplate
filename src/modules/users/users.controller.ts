import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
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
import { IdParamSchema } from '../../common/dto/pagination.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { userSchema } from '../../common/swagger/user.schemas';
import { zodSchema } from '../../common/swagger/zod-schema.helper';
import { SearchUsersQuerySchema, UpdateUserSchema, type UpdateUserDto } from './users.dto';
import { UsersService } from './users.service';

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly service: UsersService) {}

  @ApiOperation({
    summary: 'Get your profile',
    description: 'Returns the authenticated user with every company membership.',
  })
  @ApiOkResponse({ description: 'Current user', schema: successSchema(userSchema) })
  @errs([401, ['INVALID_TOKEN']], [404, ['USER_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Get('me')
  me(@CurrentUser('id') userId: string) {
    return this.service.me(userId);
  }

  @ApiOperation({
    summary: 'Update your profile',
    description: 'Updates your name and/or an external avatar URL.',
  })
  @ApiBody({ schema: zodSchema(UpdateUserSchema) })
  @ApiOkResponse({ description: 'Updated profile', schema: successSchema(userSchema) })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Patch('me')
  updateMe(
    @Body(new ZodValidationPipe(UpdateUserSchema)) dto: UpdateUserDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.update(userId, dto);
  }

  @ApiOperation({
    summary: 'Search users',
    description: 'Searches by name or email for pickers. Returns at most 10 results.',
  })
  @ApiQuery({ name: 'q', required: true, example: 'ada', description: 'Name or email fragment' })
  @ApiOkResponse({
    description: 'Matching users',
    schema: successSchema({ type: 'array', items: userSchema }),
  })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Get('search')
  search(@Query(new ZodValidationPipe(SearchUsersQuerySchema)) query: { q: string }) {
    return this.service.search(query.q);
  }

  @ApiOperation({ summary: 'Get a user', description: 'Basic public profile of any user.' })
  @ApiParam({ name: 'id', required: true, format: 'uuid' })
  @ApiOkResponse({ description: 'User profile', schema: successSchema(userSchema) })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [404, ['USER_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Get(':id')
  getOne(@Param(new ZodValidationPipe(IdParamSchema)) params: { id: string }) {
    return this.service.getOne(params.id);
  }
}
