import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../decorators/public.decorator';
import { successSchema } from '../swagger/envelope.schemas';
import { HealthService } from './health.service';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Public()
  @ApiOperation({
    summary: 'Service health',
    description:
      'Liveness + database round-trip + uptime + memory. Public so a load balancer or uptime monitor can poll it. Returns 200 with `status: "degraded"` when the database is unreachable (so a monitor can alert without the container being restarted).',
  })
  @ApiOkResponse({
    description: 'Health report',
    schema: successSchema({
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ok', 'degraded'], example: 'ok' },
        uptimeSeconds: { type: 'integer', example: 3600 },
        timestamp: { type: 'string', format: 'date-time' },
        version: { type: 'string', example: '1.0.0' },
        database: { type: 'string', enum: ['up', 'down'], example: 'up' },
        memory: {
          type: 'object',
          properties: {
            rssMb: { type: 'integer', example: 120 },
            heapUsedMb: { type: 'integer', example: 48 },
          },
        },
      },
      required: ['status', 'uptimeSeconds', 'timestamp', 'version', 'database'],
    }),
  })
  @Get()
  check() {
    return this.health.check();
  }

  @Public()
  @ApiOperation({ summary: 'Liveness probe', description: 'Returns ok as soon as the process serves HTTP.' })
  @ApiOkResponse({
    description: 'Alive',
    schema: successSchema({
      type: 'object',
      properties: { status: { type: 'string', example: 'ok' } },
      required: ['status'],
    }),
  })
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Public()
  @ApiOperation({
    summary: 'Readiness probe',
    description: 'Reports ready only when the database answers a trivial query.',
  })
  @ApiOkResponse({
    description: 'Readiness',
    schema: successSchema({
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ok', 'degraded'] },
        database: { type: 'string', enum: ['up', 'down'] },
      },
      required: ['status', 'database'],
    }),
  })
  @Get('ready')
  async ready() {
    const report = await this.health.check();
    return { status: report.status, database: report.database };
  }
}
