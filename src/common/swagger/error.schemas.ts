import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from './zod-schema.helper';

/**
 * Failure envelope: `{ success: false, error: { code, message, details? } }`.
 * `codes` documents every code the endpoint can produce at that status.
 */
export function errorSchema(codes: string[]): SchemaObject {
  return {
    type: 'object',
    properties: {
      success: { type: 'boolean', enum: [false], example: false },
      error: {
        type: 'object',
        properties: {
          code: {
            type: 'string',
            enum: codes,
            example: codes[0],
            description: 'Machine-readable error code',
          },
          message: { type: 'string', description: 'Human-readable error message' },
          details: {
            type: 'object',
            additionalProperties: true,
            description: 'Optional structured details (e.g. zod flatten)',
          },
        },
        required: ['code', 'message'],
      },
    },
    required: ['success', 'error'],
  };
}

/**
 * Apply `@ApiResponse` failure decorators for one or more `[status, codes]`
 * groups:
 *   @errs([400, ['VALIDATION_ERROR']], [404, ['TASK_NOT_FOUND']])
 */
export function errs(
  ...groups: Array<[status: number, codes: string[], description?: string]>
): ReturnType<typeof applyDecorators> {
  return applyDecorators(
    ...groups.map(([status, codes, description]) =>
      ApiResponse({
        status,
        description: description ?? `${status} — ${codes.join(' | ')}`,
        schema: errorSchema(codes),
      }),
    ),
  );
}

export const VALIDATION_CODES: string[] = ['VALIDATION_ERROR'];
export const AUTH_401_CODES: string[] = ['INVALID_TOKEN', 'TOKEN_REVOKED'];
export const INTERNAL_ERROR_CODES: string[] = ['INTERNAL_ERROR'];
