import type { SchemaObject } from './zod-schema.helper';

/** Reusable user fields for Swagger response examples. */
export const userProps: Record<string, SchemaObject> = {
  id: { type: 'string', format: 'uuid' },
  name: { type: 'string', example: 'Ada Lovelace' },
  email: { type: 'string', format: 'email', example: 'ada@example.com' },
  avatarUrl: { type: 'string', nullable: true, example: null },
  provider: { type: 'string', enum: ['email', 'google'], example: 'email' },
  emailVerifiedAt: { type: 'string', format: 'date-time', nullable: true },
  isSuperAdmin: { type: 'boolean', example: false },
  createdAt: { type: 'string', format: 'date-time' },
};

export const userSchema: SchemaObject = {
  type: 'object',
  properties: userProps,
  required: ['id', 'name', 'email', 'provider', 'isSuperAdmin', 'createdAt'],
};

/** The token pair returned by every successful sign-in path. */
export const tokensProperties: Record<string, SchemaObject> = {
  accessToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIs...' },
  refreshToken: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIs...' },
};

export const tokensSchema: SchemaObject = {
  type: 'object',
  properties: tokensProperties,
  required: ['accessToken', 'refreshToken'],
};
