import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { User } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { invalidateTokenVersion } from '../../common/guards/auth-token.util';
import { hashPassword, verifyPassword } from '../../common/crypto/password.util';
import { MailService } from '../../common/mail/mail.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { writeAuditLog } from '../../common/utils/audit-log';
import { uniqueCompanySlug } from '../../common/utils/slug';
import type { ChangePasswordDto, LoginDto, RegisterDto, ResetPasswordDto } from './auth.dto';
import { SessionService, type DeviceContext } from './session.service';
import { TokenService } from './token.service';
import { TwoFactorService } from './two-factor.service';

const MAX_LOGIN_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const RESET_TOKEN_TTL = '30m';
const VERIFY_TOKEN_TTL = '24h';
const ROTATION_GRACE_MS = 120_000;
const TOKEN_TYPE_REFRESH = 'refresh';
const TOKEN_TYPE_RESET = 'password-reset';
const TOKEN_TYPE_VERIFY = 'email-verification';
const TOKEN_TYPE_2FA = 'two-factor-pending';

interface LoginAttempt {
  fails: number;
  lockedUntil: number | null;
}

interface TypedTokenPayload {
  sub: string;
  type?: string;
  jti?: string;
  fam?: string;
  exp?: number;
  tokenVersion?: number;
}

/** Refuse authentication for a suspended account. 403: the credential is valid, the account is not. */
function assertNotSuspended(user: { suspendedAt: Date | null | undefined }): void {
  if (user.suspendedAt != null) {
    throw new HttpException(
      {
        code: 'ACCOUNT_SUSPENDED',
        message: 'Your account has been suspended. Please contact support for help.',
      },
      HttpStatus.FORBIDDEN,
    );
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly loginAttempts = new Map<string, LoginAttempt>();
  private readonly resetEmailCooldownMs = 5 * 60 * 1000;
  private readonly lastResetEmailAt = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly sessions: SessionService,
    private readonly tokens: TokenService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  // ------------------------------------------------------------------
  // Registration & login
  // ------------------------------------------------------------------

  async register(dto: RegisterDto, ctx?: DeviceContext) {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) {
      throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'Email already registered' });
    }

    const passwordHash = await hashPassword(dto.password);
    const isBusiness = dto.workspaceType === 'business';

    const { user, company } = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: { name: dto.name, email: dto.email, passwordHash, provider: 'email' },
      });
      let createdCompany: { id: string; name: string; slug: string } | null = null;
      if (isBusiness) {
        const companyName = dto.companyName?.trim() || `${dto.name}'s Workspace`;
        const slug = await uniqueCompanySlug(tx, companyName);
        const row = await tx.company.create({
          data: { name: companyName, slug, ownerId: created.id },
        });
        await tx.membership.create({
          data: { userId: created.id, companyId: row.id, role: 'owner' },
        });
        createdCompany = { id: row.id, name: row.name, slug: row.slug };
      }
      return { user: created, company: createdCompany };
    });

    const tokens = await this.tokens.issueTokens(user);
    await this.sessions.createSession(user.id, tokens.fam, tokens.refreshExpiresAt, ctx);

    const verificationToken = await this.signTypedToken(
      user.id,
      TOKEN_TYPE_VERIFY,
      VERIFY_TOKEN_TTL,
    );
    void this.mail.sendVerificationEmail(user.email, user.name, verificationToken).catch(() => undefined);
    void this.mail.sendWelcomeEmail(user.email, user.name).catch(() => undefined);
    void writeAuditLog(this.prisma, {
      companyId: company?.id ?? null,
      actorId: user.id,
      entityType: 'auth',
      entityId: user.id,
      action: 'registered',
      after: { email: user.email, business: isBusiness },
    });

    return {
      user: this.publicUser(user),
      company,
      ...tokens,
      emailVerificationRequired: !user.emailVerifiedAt,
      // Dev convenience: no inbox access is assumed locally. Never in production.
      ...(process.env.NODE_ENV === 'production' ? {} : { verificationToken }),
    };
  }

  async login(dto: LoginDto, ctx?: DeviceContext) {
    const attempt = this.loginAttempts.get(dto.email) ?? { fails: 0, lockedUntil: null };
    if (attempt.lockedUntil && attempt.lockedUntil > Date.now()) {
      throw new HttpException(
        { code: 'ACCOUNT_LOCKED', message: 'Too many failed attempts. Try again later.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    const passwordValid = await verifyPassword(dto.password, user?.passwordHash ?? null);

    if (!user || !passwordValid) {
      attempt.fails += 1;
      attempt.lockedUntil = attempt.fails >= MAX_LOGIN_FAILS ? Date.now() + LOCK_MS : null;
      this.loginAttempts.set(dto.email, attempt);
      void writeAuditLog(this.prisma, {
        actorId: user?.id ?? null,
        entityType: 'auth',
        entityId: user?.id ?? dto.email,
        action: 'failed_login',
        metadata: { email: dto.email, fails: attempt.fails, locked: Boolean(attempt.lockedUntil) },
      });
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    // Suspension is checked AFTER the password: a wrong password on a suspended
    // account still answers INVALID_CREDENTIALS (no oracle).
    assertNotSuspended(user);

    if (
      this.config.get<string>('REQUIRE_EMAIL_VERIFICATION') === 'true' &&
      !user.emailVerifiedAt
    ) {
      throw new HttpException(
        {
          code: 'EMAIL_NOT_VERIFIED',
          message: 'Verify your email address before signing in.',
        },
        HttpStatus.FORBIDDEN,
      );
    }

    this.loginAttempts.delete(dto.email);

    if (user.twoFactorEnabled) {
      const temporaryToken = await this.signTypedToken(user.id, TOKEN_TYPE_2FA, '5m');
      return { user: this.publicUser(user), requires2FA: true, temporaryToken };
    }

    const tokens = await this.tokens.issueTokens(user);
    await this.sessions.createSession(user.id, tokens.fam, tokens.refreshExpiresAt, ctx);
    void writeAuditLog(this.prisma, {
      actorId: user.id,
      entityType: 'auth',
      entityId: user.id,
      action: 'login',
    });
    return { user: this.publicUser(user), ...tokens };
  }

  async loginWith2FA(temporaryToken: string, code: string, ctx?: DeviceContext) {
    const payload = await this.verifyTypedToken(temporaryToken, TOKEN_TYPE_2FA);
    const user = await this.twoFactor.verifyCode(payload.sub, code);
    assertNotSuspended(user);
    const tokens = await this.tokens.issueTokens(user);
    await this.sessions.createSession(user.id, tokens.fam, tokens.refreshExpiresAt, ctx);
    void writeAuditLog(this.prisma, {
      actorId: user.id,
      entityType: 'auth',
      entityId: user.id,
      action: 'login_2fa',
    });
    return { user: this.publicUser(user), ...tokens };
  }

  // ------------------------------------------------------------------
  // Refresh rotation
  // ------------------------------------------------------------------

  async refresh(refreshToken: string, ctx?: DeviceContext) {
    let verified: TypedTokenPayload;
    try {
      verified = await this.verifyTypedToken(refreshToken, TOKEN_TYPE_REFRESH);
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_REFRESH_TOKEN',
        message: 'Invalid or expired refresh token',
      });
    }
    const sub = verified.sub;

    // Idempotent rotation: a replay of an already-consumed jti returns the same
    // pair (dropped response / two tabs), instead of a spurious logout.
    if (verified.jti) {
      const prior = await this.prisma.refreshRotation.findUnique({
        where: { oldJti: verified.jti },
      });
      if (prior) {
        const replayed = await this.tryReplayRotation(prior, sub);
        if (replayed) return replayed;
        throw new UnauthorizedException({
          code: 'TOKEN_REVOKED',
          message: 'Session was terminated',
        });
      }
    }

    await this.assertNotRevoked(verified);
    const user = await this.prisma.user.findUnique({ where: { id: sub } });
    if (!user) {
      throw new UnauthorizedException({
        code: 'INVALID_REFRESH_TOKEN',
        message: 'Invalid refresh token',
      });
    }
    assertNotSuspended(user);
    if (
      verified.tokenVersion !== undefined &&
      verified.tokenVersion < (user.tokenVersion ?? 0)
    ) {
      throw new UnauthorizedException({
        code: 'TOKEN_VERSION_MISMATCH',
        message: 'Session was terminated - please log in again',
      });
    }

    const tokens = await this.tokens.issueTokens(user);

    if (verified.jti) {
      const rotation = await this.prisma.refreshRotation.upsert({
        where: { oldJti: verified.jti },
        create: {
          oldJti: verified.jti,
          userId: sub,
          newFam: tokens.fam,
          newAccessToken: tokens.accessToken,
          newRefreshToken: tokens.refreshToken,
          refreshExpiresAt: tokens.refreshExpiresAt,
          graceUntil: new Date(Date.now() + ROTATION_GRACE_MS),
        },
        update: {},
      });
      if (rotation.newFam !== tokens.fam) {
        const replayed = await this.tryReplayRotation(rotation, sub);
        if (replayed) return replayed;
        throw new UnauthorizedException({
          code: 'TOKEN_REVOKED',
          message: 'Session was terminated',
        });
      }
    }

    if (verified.fam) {
      await this.sessions.rotateSessionFamily(verified.fam, tokens.fam, tokens.refreshExpiresAt, ctx);
    } else {
      await this.sessions.createSession(sub, tokens.fam, tokens.refreshExpiresAt, ctx);
    }

    await this.prisma.refreshRotation
      .deleteMany({ where: { refreshExpiresAt: { lt: new Date() } } })
      .catch(() => undefined);
    return { ...tokens };
  }

  /**
   * Benign replay vs theft: while the successor has never been consumed (or the
   * grace window is open), reissuing is safe; once the successor was used, a
   * replay of its predecessor is theft and the family is killed.
   */
  private async tryReplayRotation(
    prior: {
      newAccessToken: string;
      newRefreshToken: string;
      newFam: string;
      refreshExpiresAt: Date;
      graceUntil: Date;
    },
    userId: string,
  ) {
    await this.assertNotRevoked({ fam: prior.newFam });
    if (prior.refreshExpiresAt <= new Date()) return null;

    const successorJti = this.jtiOfToken(prior.newRefreshToken);
    const successorConsumed = successorJti
      ? await this.prisma.refreshRotation.findUnique({
          where: { oldJti: successorJti },
          select: { id: true },
        })
      : null;

    if (!successorConsumed || prior.graceUntil > new Date()) {
      return {
        accessToken: prior.newAccessToken,
        refreshToken: prior.newRefreshToken,
        fam: prior.newFam,
        refreshExpiresAt: prior.refreshExpiresAt,
      };
    }

    await this.tokens.revoke('family', prior.newFam, userId).catch(() => undefined);
    return null;
  }

  private jtiOfToken(token: string): string | null {
    try {
      const part = token.split('.')[1];
      if (!part) return null;
      const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as {
        jti?: string;
      };
      return typeof payload.jti === 'string' ? payload.jti : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // Logout
  // ------------------------------------------------------------------

  async logout(
    userId: string,
    opts: {
      accessJti?: string;
      accessExp?: number;
      accessTokenFam?: string;
      refreshToken?: string;
    },
  ): Promise<{ ok: true }> {
    if (opts.accessTokenFam) {
      await this.prisma.session
        .updateMany({
          where: { familyId: opts.accessTokenFam, revokedAt: null },
          data: { revokedAt: new Date() },
        })
        .catch(() => undefined);
    }
    if (opts.accessJti) {
      await this.tokens
        .revoke(
          'jti',
          opts.accessJti,
          userId,
          opts.accessExp ? new Date(opts.accessExp * 1000) : undefined,
        )
        .catch(() => undefined);
    }
    if (opts.refreshToken) {
      try {
        const payload = await this.jwt.verifyAsync<TypedTokenPayload>(opts.refreshToken, {
          secret: this.tokens.jwtSecret(),
        });
        if (payload.type === TOKEN_TYPE_REFRESH && payload.sub === userId) {
          const expiresAt = payload.exp ? new Date(payload.exp * 1000) : undefined;
          if (payload.jti) {
            await this.tokens.revoke('jti', payload.jti, userId, expiresAt).catch(() => undefined);
          }
          if (payload.fam) {
            await this.tokens
              .revoke('family', payload.fam, userId, expiresAt)
              .catch(() => undefined);
            await this.prisma.session
              .updateMany({
                where: { familyId: payload.fam, revokedAt: null },
                data: { revokedAt: new Date() },
              })
              .catch(() => undefined);
          }
        }
      } catch {
        // expired/unknown refresh: the access jti revoke already happened
      }
    }
    await this.purgeExpiredAuthArtifacts();
    void writeAuditLog(this.prisma, {
      actorId: userId,
      entityType: 'auth',
      entityId: userId,
      action: 'logout',
    });
    return { ok: true };
  }

  /** Revoke a refresh family using ONLY the token (public route, same trust as refresh). */
  async revokeRefresh(refreshToken: string): Promise<{ ok: true }> {
    try {
      const payload = await this.jwt.verifyAsync<TypedTokenPayload>(refreshToken, {
        secret: this.tokens.jwtSecret(),
      });
      if (payload.type === TOKEN_TYPE_REFRESH && payload.sub) {
        const expiresAt = payload.exp ? new Date(payload.exp * 1000) : undefined;
        if (payload.jti) {
          await this.tokens.revoke('jti', payload.jti, payload.sub, expiresAt).catch(() => undefined);
        }
        if (payload.fam) {
          await this.tokens
            .revoke('family', payload.fam, payload.sub, expiresAt)
            .catch(() => undefined);
          await this.prisma.session
            .updateMany({
              where: { familyId: payload.fam, revokedAt: null },
              data: { revokedAt: new Date() },
            })
            .catch(() => undefined);
        }
      }
    } catch {
      // already dead: that is the state the caller wants
    }
    return { ok: true };
  }

  async logoutAll(
    userId: string,
    opts: { accessJti?: string; accessExp?: number },
  ): Promise<{ ok: true }> {
    const families = await this.sessions.revokeAllSessions(userId);
    for (const familyId of families) {
      await this.tokens.revoke('family', familyId, userId).catch(() => undefined);
    }
    if (opts.accessJti) {
      await this.tokens
        .revoke(
          'jti',
          opts.accessJti,
          userId,
          opts.accessExp ? new Date(opts.accessExp * 1000) : undefined,
        )
        .catch(() => undefined);
    }
    const updated = await this.prisma.user
      .update({
        where: { id: userId },
        data: { tokenVersion: { increment: 1 } },
        select: { tokenVersion: true },
      })
      .catch(() => null);
    if (updated) invalidateTokenVersion(userId, updated.tokenVersion);
    await this.purgeExpiredAuthArtifacts();
    void writeAuditLog(this.prisma, {
      actorId: userId,
      entityType: 'auth',
      entityId: userId,
      action: 'logout_all',
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------
  // Password reset / change
  // ------------------------------------------------------------------

  async forgotPassword(dto: { email: string }) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user?.passwordHash) return { resetToken: null };

    const last = this.lastResetEmailAt.get(user.email) ?? 0;
    if (Date.now() - last < this.resetEmailCooldownMs) return { resetToken: null };
    this.lastResetEmailAt.set(user.email, Date.now());

    const resetToken = await this.signTypedToken(user.id, TOKEN_TYPE_RESET, RESET_TOKEN_TTL);
    void this.mail.sendPasswordResetEmail(user.email, user.name, resetToken).catch(() => undefined);
    void writeAuditLog(this.prisma, {
      actorId: user.id,
      entityType: 'auth',
      entityId: user.id,
      action: 'password_forgot',
    });
    return {
      resetToken: process.env.NODE_ENV === 'production' ? null : resetToken,
    };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const { sub } = await this.verifyTypedToken(dto.token, TOKEN_TYPE_RESET);
    const passwordHash = await hashPassword(dto.password);
    const updated = await this.prisma.user.update({
      where: { id: sub },
      data: { passwordHash, tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });
    invalidateTokenVersion(sub, updated.tokenVersion);
    await this.revokeEverything(sub);
    void writeAuditLog(this.prisma, {
      actorId: sub,
      entityType: 'auth',
      entityId: sub,
      action: 'password_reset',
    });
    return { message: 'Password updated' };
  }

  /**
   * Change password with the current one. Session families are revoked, but a
   * NEW pair is issued for this device so the caller is not logged out of the
   * tab they just used.
   */
  async changePassword(userId: string, dto: ChangePasswordDto, ctx?: DeviceContext) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (!user.passwordHash) {
      throw new BadRequestException({
        code: 'OAUTH_ACCOUNT',
        message: 'This account signs in with a provider and has no password',
      });
    }
    if (!(await verifyPassword(dto.currentPassword, user.passwordHash))) {
      throw new BadRequestException({
        code: 'INVALID_PASSWORD',
        message: 'Current password is incorrect',
      });
    }
    const passwordHash = await hashPassword(dto.newPassword);
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });
    invalidateTokenVersion(userId, updated.tokenVersion);
    await this.revokeEverything(userId);
    const tokens = await this.tokens.issueTokens(user);
    await this.sessions.createSession(userId, tokens.fam, tokens.refreshExpiresAt, ctx);
    void writeAuditLog(this.prisma, {
      actorId: userId,
      entityType: 'auth',
      entityId: userId,
      action: 'password_changed',
    });
    return { message: 'Password updated', ...tokens };
  }

  private async revokeEverything(userId: string): Promise<void> {
    const families = await this.sessions.revokeAllSessions(userId);
    for (const familyId of families) {
      await this.tokens.revoke('family', familyId, userId).catch(() => undefined);
    }
    await this.purgeExpiredAuthArtifacts();
  }

  // ------------------------------------------------------------------
  // Email verification
  // ------------------------------------------------------------------

  async verifyEmail(token: string) {
    const { sub } = await this.verifyTypedToken(token, TOKEN_TYPE_VERIFY);
    await this.prisma.user.update({
      where: { id: sub },
      data: { emailVerifiedAt: new Date() },
    });
    void writeAuditLog(this.prisma, {
      actorId: sub,
      entityType: 'auth',
      entityId: sub,
      action: 'email_verified',
    });
    return { message: 'Email verified' };
  }

  async resendVerification(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (user.emailVerifiedAt) {
      throw new BadRequestException({
        code: 'EMAIL_ALREADY_VERIFIED',
        message: 'Email is already verified',
      });
    }
    const token = await this.signTypedToken(user.id, TOKEN_TYPE_VERIFY, VERIFY_TOKEN_TTL);
    void this.mail.sendVerificationEmail(user.email, user.name, token).catch(() => undefined);
    return {
      message: 'Verification email sent',
      ...(process.env.NODE_ENV === 'production' ? {} : { verificationToken: token }),
    };
  }

  // ------------------------------------------------------------------
  // Profile & sessions
  // ------------------------------------------------------------------

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        memberships: {
          include: { company: { select: { id: true, name: true, slug: true, plan: true } } },
        },
      },
    });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return {
      ...this.publicUser(user),
      memberships: user.memberships.map((m) => ({
        id: m.id,
        companyId: m.companyId,
        role: m.role,
        joinedAt: m.joinedAt,
        company: m.company,
      })),
    };
  }

  listSessions(userId: string, currentFamilyId?: string) {
    return this.sessions.listActiveSessions(userId, currentFamilyId);
  }

  async revokeSession(userId: string, sessionId: string) {
    const result = await this.sessions.revokeSession(userId, sessionId);
    if (!result) {
      throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: 'Session not found' });
    }
    await this.tokens.revoke('family', result.familyId, userId).catch(() => undefined);
    return { ok: true };
  }

  async revokeOtherSessions(userId: string, currentFamilyId: string) {
    const families = await this.sessions.revokeOtherSessions(userId, currentFamilyId);
    for (const familyId of families) {
      await this.tokens.revoke('family', familyId, userId).catch(() => undefined);
    }
    return { ok: true, revoked: families.length };
  }

  // ------------------------------------------------------------------
  // 2FA delegation
  // ------------------------------------------------------------------

  begin2FA(userId: string) {
    return this.twoFactor.beginSetup(userId);
  }

  enable2FA(userId: string, code: string) {
    return this.twoFactor.enable(userId, code);
  }

  disable2FA(userId: string, code: string) {
    return this.twoFactor.disable(userId, code);
  }

  // ------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------

  private async signTypedToken(
    sub: string,
    type: string,
    expiresIn: `${number}${'s' | 'm' | 'h' | 'd' | 'w' | 'y'}`,
  ): Promise<string> {
    return this.jwt.signAsync(
      { sub, type, jti: randomUUID() },
      { expiresIn, secret: this.tokens.jwtSecret() },
    );
  }

  private async verifyTypedToken(token: string, type: string): Promise<TypedTokenPayload> {
    let payload: TypedTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TypedTokenPayload>(token, {
        secret: this.tokens.jwtSecret(),
      });
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired token',
      });
    }
    if (payload.type !== type || !payload.sub) {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired token',
      });
    }
    return payload;
  }

  private async assertNotRevoked(verified: { jti?: string; fam?: string }): Promise<void> {
    const values = [verified.jti, verified.fam].filter((v): v is string => Boolean(v));
    if (values.length === 0) return;
    const hits = await this.prisma.revokedToken.findMany({
      where: { value: { in: values }, expiresAt: { gt: new Date() } },
      select: { value: true },
    });
    if (hits.length > 0) {
      throw new UnauthorizedException({
        code: 'TOKEN_REVOKED',
        message: 'Session was terminated',
      });
    }
  }

  private async purgeExpiredAuthArtifacts(): Promise<void> {
    await this.prisma.revokedToken
      .deleteMany({ where: { expiresAt: { lt: new Date() } } })
      .catch(() => undefined);
    await this.sessions.cleanupExpired().catch(() => undefined);
  }

  private publicUser(user: User) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      avatarUrl: user.avatarUrl,
      provider: user.provider,
      emailVerifiedAt: user.emailVerifiedAt,
      isSuperAdmin: user.isSuperAdmin,
      twoFactorEnabled: user.twoFactorEnabled,
      createdAt: user.createdAt,
    };
  }
}
