import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiError, AuthenticatedUser } from '../types';

type LoggableRequest = Request & { id?: string; user?: AuthenticatedUser };

/** Prisma "table/column does not exist yet": the schema is behind the code. */
const PRISMA_SCHEMA_DRIFT = /^(P2021|P2022)$/;

function describeSchemaDrift(exception: unknown): string | null {
  if (!exception || typeof exception !== 'object') return null;
  const e = exception as { code?: unknown; clientVersion?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  if (!PRISMA_SCHEMA_DRIFT.test(code) || !e.clientVersion) return null;
  const raw = typeof e.message === 'string' ? e.message : '';
  const target =
    /column `([^`]+)` does not exist/i.exec(raw)?.[1] ??
    /table `([^`]+)` does not exist/i.exec(raw)?.[1] ??
    /relation "([^"]+)" does not exist/i.exec(raw)?.[1];
  const what = target
    ? `${code === 'P2021' ? 'table' : 'column'} \`${target}\``
    : 'a table or column this feature needs';
  return `Database schema is behind the deployed code — ${what} is missing. Run \`npx prisma migrate deploy\`.`;
}

const SCHEMA_DRIFT_PUBLIC_MESSAGE =
  'Something went wrong on our side. Please try again in a moment.';

function describePayloadTooLarge(exception: unknown): string | null {
  if (!exception || typeof exception !== 'object') return null;
  const e = exception as { type?: unknown; limit?: unknown };
  if (e.type !== 'entity.too.large') return null;
  const limit =
    typeof e.limit === 'number' && e.limit > 0
      ? ` (limit ${Math.round(e.limit / 1048576)} MB)`
      : '';
  return `Request body is too large${limit}. Upload a smaller file.`;
}

/** Canonical UPPER_SNAKE code for a status when the thrower supplied none. */
const STATUS_ERROR_CODES: Readonly<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  406: 'NOT_ACCEPTABLE',
  409: 'CONFLICT',
  410: 'GONE',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
  501: 'NOT_IMPLEMENTED',
  503: 'SERVICE_UNAVAILABLE',
  504: 'GATEWAY_TIMEOUT',
};

function codeForStatus(status: number): string {
  return STATUS_ERROR_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : `HTTP_${status}`);
}

/**
 * Normalizes every failure into `{ success: false, error: { code, message, details? } }`
 * and logs it: 4xx at warn, 5xx at error (with stack). Request context is attached
 * to every line; `details` is never logged.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<LoggableRequest>();

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'Something went wrong';
    let details: unknown;
    let logMessage = '';

    const schemaDrift = describeSchemaDrift(exception);
    if (schemaDrift) {
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      code = 'INTERNAL_ERROR';
      message = SCHEMA_DRIFT_PUBLIC_MESSAGE;
      logMessage = `[SCHEMA_NOT_READY] ${schemaDrift}`;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object') {
        const b = body as Record<string, unknown>;
        const inner = b.error && typeof b.error === 'object' ? (b.error as Record<string, unknown>) : null;
        const supplied = (b.code as string) ?? (inner?.code as string);
        if (supplied) code = supplied;
        message = (b.message as string) ?? (inner?.message as string) ?? message;
        details = b.details ?? inner?.details;
      }
      if (code === 'INTERNAL_ERROR') code = codeForStatus(status);
    } else {
      const tooLarge = describePayloadTooLarge(exception);
      if (tooLarge) {
        status = HttpStatus.PAYLOAD_TOO_LARGE;
        code = 'PAYLOAD_TOO_LARGE';
        message = tooLarge;
      }
    }

    const line = `${request.method} ${request.originalUrl ?? request.url} -> ${status} [${code}] ${
      logMessage || message
    } [req:${request.id ?? '-'}][user:${request.user?.id ?? '-'}]`;
    if (status >= 500) {
      this.logger.error(line, exception instanceof Error ? exception.stack : undefined);
    } else {
      this.logger.warn(line);
    }

    const payload: ApiError = { success: false, error: { code, message, details } };
    response.status(status).json(payload);
  }
}
