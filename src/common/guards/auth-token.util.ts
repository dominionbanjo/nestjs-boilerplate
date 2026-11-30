import {
  HttpException,
  HttpStatus,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../types';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  name: string;
  type?: string;
  companyRoles?: string[];
  companyPermissions?: string[];
  isSuperAdmin?: boolean;
  jti?: string;
  exp?: number;
  tokenVersion?: number;
  fam?: string;
}

const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 2000;

const revocationCache = new Map<string, { revoked: boolean; ts: number }>();
const versionCache = new Map<string, { version: number; suspendedAt: Date | null; ts: number }>();

function cacheGet<T>(cache: Map<string, T & { ts: number }>, key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry;
}

function cacheSet<T>(cache: Map<string, T & { ts: number }>, key: string, value: T): void {
  if (cache.size >= CACHE_MAX) {
    const evict = Math.ceil(CACHE_MAX * 0.2);
    let removed = 0;
    for (const k of cache.keys()) {
      if (removed >= evict) break;
      cache.delete(k);
      removed += 1;
    }
  }
  cache.set(key, { ...value, ts: Date.now() });
}

/** Test hook: wipe the module-level auth caches. */
export function clearAuthTokenCaches(): void {
  revocationCache.clear();
  versionCache.clear();
}

/** Push a freshly written tokenVersion into the cache after "logout everywhere". */
export function invalidateTokenVersion(userId: string, version: number): void {
  cacheSet<{ version: number; suspendedAt: Date | null }>(versionCache, userId, {
    version,
    suspendedAt: null,
  });
}

/** Drop a user's cached verdict after suspend/activate. */
export function invalidateSuspendedUser(userId: string): void {
  versionCache.delete(userId);
}

const logger = new Logger('AuthToken');

/**
 * A dependency we could not reach. 503, never 401: the web client signs a user
 * out on hard auth failures, so a database blip must not log everyone out.
 */
export function authDependencyUnavailable(what: string): HttpException {
  logger.error(`auth dependency unavailable (${what}) - failing CLOSED`);
  return new HttpException(
    {
      code: 'AUTH_DEPENDENCY_UNAVAILABLE',
      message: 'Sign-in is temporarily unavailable - please retry',
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

export function toAuthenticatedUser(payload: AccessTokenPayload): AuthenticatedUser {
  return {
    id: payload.sub,
    email: payload.email,
    name: payload.name,
    companyRoles: (payload.companyRoles ?? []) as AuthenticatedUser['companyRoles'],
    companyPermissions: payload.companyPermissions ?? [],
    isSuperAdmin: payload.isSuperAdmin ?? false,
    jti: payload.jti,
    exp: payload.exp,
    fam: payload.fam,
  };
}

export interface VerifyAccessTokenOptions {
  /** Defaults to `['access']`. */
  allowedTypes?: readonly string[];
}

function revokedToken(): UnauthorizedException {
  return new UnauthorizedException({ code: 'TOKEN_REVOKED', message: 'Session was terminated' });
}

function suspendedAccount(): HttpException {
  return new HttpException(
    {
      code: 'ACCOUNT_SUSPENDED',
      message: 'Your account has been suspended. Please contact support for help.',
    },
    HttpStatus.FORBIDDEN,
  );
}

/**
 * Verify a bearer token and return the authenticated user.
 *
 * Enforces, in one place:
 *  - the token type the caller opted into;
 *  - the jti blacklist (single-token logout);
 *  - the refresh-family blacklist (logout from another device);
 *  - `tokenVersion` ("logout everywhere", password reset);
 *  - a deleted user row;
 *  - a suspended account.
 *
 * Every route and WebSocket gateway must use this; do not re-implement
 * `jwt.verifyAsync` locally, or one surface will silently skip the hardening.
 */
export async function verifyAccessToken(
  jwt: JwtService,
  config: ConfigService,
  prisma: PrismaService,
  token: string,
  opts: VerifyAccessTokenOptions = {},
): Promise<AuthenticatedUser> {
  const allowedTypes = opts.allowedTypes ?? ['access'];
  let payload: AccessTokenPayload;
  try {
    payload = await jwt.verifyAsync<AccessTokenPayload>(token, {
      secret: config.get<string>('JWT_SECRET'),
    });
  } catch {
    throw new UnauthorizedException({
      code: 'INVALID_TOKEN',
      message: 'Invalid or expired token',
    });
  }

  if (payload.type && !allowedTypes.includes(payload.type)) {
    throw new UnauthorizedException({
      code: 'INVALID_TOKEN_TYPE',
      message: 'This token cannot be used for this request',
    });
  }

  if (payload.jti) {
    const cached = cacheGet(revocationCache, payload.jti);
    if (cached?.revoked) throw revokedToken();
    if (!cached) {
      let revoked = false;
      try {
        const row = await prisma.revokedToken.findUnique({
          where: { value: payload.jti },
          select: { expiresAt: true },
        });
        if (row && row.expiresAt > new Date()) revoked = true;
      } catch {
        throw authDependencyUnavailable('revokedToken lookup');
      }
      cacheSet(revocationCache, payload.jti, { revoked });
      if (revoked) throw revokedToken();
    }
  }

  if (payload.fam) {
    const key = `fam:${payload.fam}`;
    const cached = cacheGet(revocationCache, key);
    if (cached?.revoked) throw revokedToken();
    if (!cached) {
      let revoked = false;
      try {
        const row = await prisma.revokedToken.findUnique({
          where: { value: payload.fam },
          select: { expiresAt: true },
        });
        if (row && row.expiresAt > new Date()) revoked = true;
      } catch {
        throw authDependencyUnavailable('refresh-family revocation lookup');
      }
      cacheSet(revocationCache, key, { revoked });
      if (revoked) throw revokedToken();
    }
  }

  if (payload.tokenVersion !== undefined) {
    const cached = cacheGet(versionCache, payload.sub);
    let dbVersion: number;
    let suspendedAt: Date | null;
    if (cached) {
      dbVersion = cached.version;
      suspendedAt = cached.suspendedAt;
    } else {
      const user = await prisma.user
        .findUnique({
          where: { id: payload.sub },
          select: { tokenVersion: true, suspendedAt: true },
        })
        .catch(() => {
          throw authDependencyUnavailable('tokenVersion lookup');
        });
      if (user === null) {
        throw new UnauthorizedException({
          code: 'TOKEN_USER_GONE',
          message: 'This account no longer exists',
        });
      }
      dbVersion = user.tokenVersion;
      suspendedAt = user.suspendedAt;
      if (suspendedAt == null) {
        cacheSet<{ version: number; suspendedAt: Date | null }>(versionCache, payload.sub, {
          version: dbVersion,
          suspendedAt,
        });
      }
    }
    if (suspendedAt != null) throw suspendedAccount();
    if (payload.tokenVersion < dbVersion) {
      throw new UnauthorizedException({
        code: 'TOKEN_VERSION_MISMATCH',
        message: 'Session was terminated - please log in again',
      });
    }
  }

  return toAuthenticatedUser(payload);
}
