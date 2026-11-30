import type { SchemaObject } from './zod-schema.helper';

export const paginationSchema: SchemaObject = {
  type: 'object',
  properties: {
    page: { type: 'integer', example: 1 },
    pageSize: { type: 'integer', example: 25 },
    total: { type: 'integer', example: 42 },
    totalPages: { type: 'integer', example: 2 },
  },
  required: ['page', 'pageSize', 'total', 'totalPages'],
};

/**
 * Build the `{ success: true, data, pagination? }` envelope around a data schema.
 * Every handler is wrapped by TransformInterceptor unless it uses `@RawText()`.
 */
export function successSchema(
  data?: SchemaObject,
  opts: { paginated?: boolean } = {},
): SchemaObject {
  const properties: Record<string, SchemaObject> = {
    success: { type: 'boolean', enum: [true], example: true },
  };
  const required: string[] = ['success'];
  if (data) {
    properties.data = data;
    required.push('data');
  }
  if (opts.paginated) {
    properties.pagination = paginationSchema;
    required.push('pagination');
  }
  return { type: 'object', properties, required };
}

export function successArraySchema(
  items: SchemaObject,
  opts: { paginated?: boolean } = {},
): SchemaObject {
  return successSchema({ type: 'array', items }, opts);
}
