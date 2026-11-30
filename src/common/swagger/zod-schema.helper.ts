import { z } from 'zod';

/** OpenAPI 3.0 Schema Object (not exported by @nestjs/swagger). */
export type SchemaObject = Record<string, unknown>;

const DATE_TYPES = new Set(['date', 'datetime']);

/**
 * Convert a zod schema into an OpenAPI 3.0 JSON Schema for `@ApiBody`.
 *
 * Uses zod 4's own `z.toJSONSchema` (no third-party converter). Dates are
 * patched through the override hook because JSON Schema has no date type. A
 * schema zod cannot represent at all degrades to a permissive object rather
 * than crashing the module at import time.
 */
export function zodSchema(schema: z.ZodTypeAny): SchemaObject {
  try {
    return z.toJSONSchema(schema, {
      target: 'openapi-3.0',
      io: 'input',
      unrepresentable: 'any',
      override: ({ zodSchema: s, jsonSchema }) => {
        const type = (s as unknown as { _zod?: { def?: { type?: string } } })._zod?.def?.type;
        if (type && DATE_TYPES.has(type)) {
          jsonSchema.type = 'string';
          jsonSchema.format = 'date-time';
        }
      },
    }) as SchemaObject;
  } catch {
    return { type: 'object', additionalProperties: true };
  }
}
