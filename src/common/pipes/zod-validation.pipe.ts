import { BadRequestException, Injectable, type PipeTransform } from '@nestjs/common';
import type * as z from 'zod';

/**
 * Validates a payload against a zod schema and returns the parsed value.
 *
 * Usage:
 *   @Post()
 *   create(@Body(new ZodValidationPipe(CreateProjectSchema)) dto: ProjectCreateInput) {}
 *
 * A raw string body (possible with `rawBody: true`) is JSON-parsed first.
 */
@Injectable()
export class ZodValidationPipe<T> implements PipeTransform {
  constructor(private readonly schema: z.ZodType<T>) {}

  transform(value: unknown): T {
    let parsed = value;
    if (typeof value === 'string') {
      try {
        parsed = JSON.parse(value);
      } catch {
        // let zod report the shape error
      }
    }
    const result = this.schema.safeParse(parsed);
    if (!result.success) {
      const first = result.error.issues[0];
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: first ? `${first.path.join('.') || 'payload'}: ${first.message}` : 'Validation failed',
        details: result.error.flatten(),
      });
    }
    return result.data;
  }
}
