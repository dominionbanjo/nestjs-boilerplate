import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';
import type { ApiResponse, Pagination } from '../types';
import { IS_RAW_TEXT_KEY } from '../decorators/raw-text.decorator';

/**
 * Wraps every successful response in `{ success: true, data, pagination? }`.
 *
 * Rules:
 * - a plain array passes through untouched (`data` IS the array);
 * - a handler returning `{ data, pagination }` is unwrapped, with pagination
 *   hoisted onto the envelope;
 * - any other object is kept as-is;
 * - `@RawText()` routes bypass the envelope entirely.
 */
@Injectable()
export class TransformInterceptor<T> implements NestInterceptor<T, ApiResponse<T>> {
  constructor(private readonly reflector?: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<ApiResponse<T>> {
    const raw =
      this.reflector?.getAllAndOverride<boolean>(IS_RAW_TEXT_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? false;
    if (raw) return next.handle() as Observable<ApiResponse<T>>;

    return next.handle().pipe(
      map((result: T & { pagination?: Pagination }) => {
        if (result === null || result === undefined) return { success: true, data: {} as T };
        if (Array.isArray(result)) return { success: true, data: result };
        if (typeof result === 'object') {
          const { pagination, ...rest } = result as Record<string, unknown> & {
            pagination?: Pagination;
          };
          const payload: ApiResponse<T> = { success: true, data: rest as T };
          if (pagination) {
            payload.pagination = pagination;
            const keys = Object.keys(rest);
            if (keys.length === 1 && 'data' in rest) payload.data = rest.data as T;
          }
          return payload;
        }
        return { success: true, data: result };
      }),
    );
  }
}
