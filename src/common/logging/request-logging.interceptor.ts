import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type Observable, tap } from 'rxjs';

/**
 * One line per request: method, URL, status, duration, actor. Kept deliberately
 * cheap (no body capture); use the request id to join it to error logs.
 */
@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { id?: string; user?: { id: string } }>();
    const response = http.getResponse<Response>();
    const startedAt = Date.now();

    return next.handle().pipe(
      tap({
        next: () => this.write(request, response.statusCode, startedAt),
        error: (err: { status?: number }) =>
          this.write(request, err?.status ?? response.statusCode ?? 500, startedAt),
      }),
    );
  }

  private write(request: Request & { id?: string; user?: { id: string } }, status: number, startedAt: number) {
    const ms = Date.now() - startedAt;
    this.logger.log(
      `${request.method} ${request.originalUrl ?? request.url} ${status} ${ms}ms ` +
        `[req:${request.id ?? '-'}][user:${request.user?.id ?? '-'}]`,
    );
  }
}
