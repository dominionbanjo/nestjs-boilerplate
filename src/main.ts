// Loaded BEFORE anything reads process.env: the AUTO_MIGRATE check below runs
// before Nest's ConfigModule initialises, so without this a `.env`-only
// AUTO_MIGRATE would be invisible.
import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { NextFunction, Request, Response } from 'express';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from './app.module';
import { requestIdMiddleware } from './common/logging/request-id.middleware';
import { createOpenApiDocument } from './common/swagger/swagger.config';

/**
 * Process-level safety net: a stray rejection must not take the API down. Every
 * background sweep catches its own errors; this is the last resort and it logs
 * loudly (an unhandled rejection used to be a silent crash-loop on a host).
 */
process.on('unhandledRejection', (reason) => {
  Logger.error(
    `Unhandled promise rejection (kept alive): ${
      reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)
    }`,
    'UnhandledRejection',
  );
});
process.on('uncaughtException', (err) => {
  Logger.error(`Uncaught exception (kept alive): ${err.stack ?? err.message}`, 'UncaughtException');
});

/**
 * Opt-in `prisma migrate deploy` at boot (AUTO_MIGRATE=true). A deploy that
 * ships code selecting a new column while the migration was not applied 500s
 * every request that touches it; this makes the schema at least as new as the
 * code. A no-op when a pre-deploy step already applied everything.
 */
function applyPendingMigrations(): void {
  const cli = resolve(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');
  if (!existsSync(cli)) {
    Logger.error(
      `AUTO_MIGRATE is on but the Prisma CLI is missing at ${cli}. Move \`prisma\` to dependencies or disable AUTO_MIGRATE.`,
      'Bootstrap',
    );
    process.exit(1);
  }
  Logger.log('AUTO_MIGRATE enabled - running prisma migrate deploy', 'Bootstrap');
  const result = spawnSync(process.execPath, [cli, 'migrate', 'deploy'], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
    timeout: Number(process.env.AUTO_MIGRATE_TIMEOUT_MS) || 5 * 60_000,
  });
  if (result.error || result.status !== 0) {
    Logger.error(
      `prisma migrate deploy failed (${result.error?.message ?? `exit ${String(result.status)}`}) - aborting startup. Serving traffic against a stale schema is worse than a failed deploy.`,
      'Bootstrap',
    );
    process.exit(result.status ?? 1);
  }
}

async function bootstrap(): Promise<void> {
  if (process.env.AUTO_MIGRATE === 'true') applyPendingMigrations();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });

  // SIGTERM runs OnModuleDestroy, so Prisma disconnects instead of the container
  // container being SIGKILLed with its pool still open.
  app.enableShutdownHooks();

  // CORS before any parser: a parser can reject a request before routing, and a
  // response without CORS headers is invisible to browser JS.
  const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.enableCors({ origin: origins, credentials: true });

  // 2 MB JSON bodies (the default 100 KB cannot carry a rich text description).
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { limit: '2mb', extended: true });

  // Behind a reverse proxy, trust one hop so req.ip is the real client address
  // and the throttler does not bucket every user under the proxy IP.
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  const prefix = (process.env.API_PREFIX ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (prefix) app.setGlobalPrefix(prefix);

  app.use(requestIdMiddleware);

  // Helmet everywhere EXCEPT the Swagger UI: the generated page uses an inline
  // script to boot, and helmet's default CSP blocks inline scripts (blank docs).
  // Swagger mounts at `/docs` regardless of the global route prefix.
  const docsPath = '/docs';
  const helmetMiddleware = helmet();
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === docsPath || req.path.startsWith(`${docsPath}/`)) return next();
    helmetMiddleware(req, res, next);
  });

  const document = createOpenApiDocument(app);
  SwaggerModule.setup('docs', app, document, {
    swaggerOptions: {
      persistAuthorization: true,
      tagsSorter: 'alpha',
      operationsSorter: 'method',
    },
  });

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, '0.0.0.0');
  Logger.log(
    `NestJS Boilerplate API listening on http://localhost:${port}${prefix ? `/${prefix}` : ''} (docs: /docs)`,
    'Bootstrap',
  );
}

void bootstrap().catch((err) => {
  // Fail fast with the cause instead of staying alive with no bound port.
  Logger.error(
    `Bootstrap failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    'Bootstrap',
  );
  process.exit(1);
});
