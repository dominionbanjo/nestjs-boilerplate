import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS ?? 500);

/**
 * Prisma client with lifecycle hooks and slow-query visibility.
 *
 * `enableShutdownHooks()` in main.ts is what makes `onModuleDestroy` run on
 * SIGTERM, so the pool is drained on a deploy instead of being SIGKILLed.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Prisma');

  constructor() {
    super({
      log: [
        { level: 'error', emit: 'stdout' },
        { level: 'warn', emit: 'stdout' },
        { level: 'query', emit: 'event' },
      ],
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    const evented = this as unknown as {
      $on: (event: 'query', callback: (e: { duration: number; query: string }) => void) => void;
    };
    evented.$on('query', (e) => {
      if (e.duration > SLOW_QUERY_MS) {
        this.logger.warn(`Slow query (${e.duration}ms): ${e.query.slice(0, 200)}`);
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
