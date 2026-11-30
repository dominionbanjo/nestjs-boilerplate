import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { OpenAPIObject } from '@nestjs/swagger';

const API_DESCRIPTION = [
  'Production-shaped NestJS + Prisma starter.',
  '',
  '## Response envelope',
  'Every endpoint returns either:',
  '- Success: `{ "success": true, "data": <T>, "pagination"?: { page, pageSize, total, totalPages } }`',
  '- Error: `{ "success": false, "error": { "code": string, "message": string, "details"?: unknown } }`',
  '',
  'Validation failures are HTTP 400 `VALIDATION_ERROR` with the zod flatten in `details`.',
  '',
  '## Authentication',
  '- **Bearer JWT** (`Authorization: Bearer <token>`) on every route unless marked public.',
  '- **Company context** for company-scoped routes: send `X-Company-Id: <uuid>` (a `:companyId`',
  '  route param or `?companyId=` query works too).',
  '',
  '## Refresh rotation',
  '`POST /auth/refresh` rotates the pair. A replayed refresh token inside the grace window',
  'returns the same pair, so a dropped response never signs a user out.',
].join('\n');

export function buildSwaggerConfig(): Omit<OpenAPIObject, 'paths'> {
  return new DocumentBuilder()
    .setTitle('NestJS Boilerplate API')
    .setDescription(API_DESCRIPTION)
    .setVersion(process.env.npm_package_version ?? '1.0.0')
    .addBearerAuth()
    .addTag('Auth')
    .addTag('Users')
    .addTag('Companies')
    .addTag('Invitations')
    .addTag('Projects')
    .addTag('Tasks')
    .addTag('Media')
    .addTag('Audit')
    .addTag('Health')
    .build();
}

export function createOpenApiDocument(
  app: INestApplication | INestApplicationContext,
): OpenAPIObject {
  return SwaggerModule.createDocument(app as unknown as INestApplication, buildSwaggerConfig());
}
