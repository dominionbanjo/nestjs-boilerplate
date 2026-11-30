import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { PermissionService } from '../../common/permissions/permission.service';
import { PrismaService } from '../../common/prisma/prisma.service';

export interface TokenPayload {
  sub: string;
  email: string;
  name: string;
  companyRoles: string[];
  companyPermissions: string[];
  isSuperAdmin: boolean;
  tokenVersion: number;
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  fam: string;
  refreshExpiresAt: Date;
}

export interface TokenUser {
  id: string;
  email: string;
  name: string;
}

const UNIT_MS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  y: 31_536_000_000,
};

/**
 * The ONE place a token pair is minted and a family is blacklisted.
 *
 * Splitting this out of `AuthService` matters: a future account-switch feature
 * has to mint a pair for a session it did not create, and a second copy of the
 * payload assembly would drift (two sign-in paths producing different claims).
 */
@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
  ) {}

  jwtSecret(): string {
    return this.config.get<string>('JWT_SECRET') ?? 'dev-secret';
  }

  /**
   * Mint an access+refresh pair. Every claim that guards a call is resolved
   * HERE, from the database, at issue time — never copied from a client or a
   * previous token.
   */
  async issueTokens(user: TokenUser): Promise<IssuedTokens> {
    const [memberships, companyPermissions, fullUser] = await Promise.all([
      this.prisma.membership.findMany({ where: { userId: user.id }, select: { role: true } }),
      this.permissions.permissionsForUser(user.id),
      this.prisma.user.findUnique({
        where: { id: user.id },
        select: { isSuperAdmin: true, tokenVersion: true },
      }),
    ]);

    const payload: TokenPayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      companyRoles: memberships.map((m) => m.role),
      companyPermissions,
      isSuperAdmin: fullUser?.isSuperAdmin ?? false,
      tokenVersion: fullUser?.tokenVersion ?? 0,
    };

    const secret = this.jwtSecret();
    const accessExpiresIn = (this.config.get<string>('JWT_EXPIRES_IN') ?? '15m') as `${number}${
      | 's'
      | 'm'
      | 'h'
      | 'd'
      | 'w'
      | 'y'}`;
    const refreshExpiresIn = (this.config.get<string>('JWT_REFRESH_EXPIRES_IN') ?? '30d') as `${number}${
      | 's'
      | 'm'
      | 'h'
      | 'd'
      | 'w'
      | 'y'}`;

    const accessJti = randomUUID();
    const refreshJti = randomUUID();
    const fam = randomUUID();

    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(
        { ...payload, type: 'access', jti: accessJti, fam },
        { expiresIn: accessExpiresIn, secret },
      ),
      this.jwt.signAsync(
        {
          sub: user.id,
          email: user.email,
          type: 'refresh',
          jti: refreshJti,
          fam,
          // Carried so /auth/refresh can reject tokens minted before a
          // "logout everywhere" / password reset bump.
          tokenVersion: fullUser?.tokenVersion ?? 0,
        },
        { expiresIn: refreshExpiresIn, secret },
      ),
    ]);

    return {
      accessToken,
      refreshToken,
      fam,
      refreshExpiresAt: new Date(Date.now() + this.ttlMs(refreshExpiresIn)),
    };
  }

  /** Insert a blacklist row; unique races are harmless no-ops. */
  async revoke(
    kind: 'jti' | 'family',
    value: string,
    userId: string,
    expiresAt?: Date,
  ): Promise<void> {
    try {
      await this.prisma.revokedToken.create({
        data: {
          kind,
          value,
          userId,
          expiresAt: expiresAt ?? new Date(Date.now() + 31 * 24 * 60 * 60 * 1000),
        },
      });
    } catch {
      // already revoked
    }
  }

  private ttlMs(expiresIn: string): number {
    const match = expiresIn.match(/^(\d+)([smhdwy])$/);
    if (match) return Number(match[1]) * (UNIT_MS[match[2]] ?? UNIT_MS.d);
    if (/^\d+$/.test(expiresIn)) return Number(expiresIn) * 1000;
    return 30 * UNIT_MS.d;
  }
}
