import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from './common/decorators/public.decorator';
import { successSchema } from './common/swagger/envelope.schemas';

@ApiTags('Health')
@Controller()
export class AppController {
  @Public()
  @ApiOperation({
    summary: 'API index',
    description: 'Returns the service name, version and the Swagger UI path.',
  })
  @ApiOkResponse({
    description: 'Service information',
    schema: successSchema({
      type: 'object',
      properties: {
        name: { type: 'string', example: 'NestJS Boilerplate API' },
        version: { type: 'string', example: '1.0.0' },
        docs: { type: 'string', example: '/docs' },
      },
      required: ['name', 'version', 'docs'],
    }),
  })
  @Get()
  index() {
    return {
      name: 'NestJS Boilerplate API',
      version: process.env.npm_package_version ?? '1.0.0',
      docs: '/docs',
    };
  }
}
