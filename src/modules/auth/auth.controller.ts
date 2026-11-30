import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { IdParamSchema } from '../../common/dto/pagination.dto';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { successSchema } from '../../common/swagger/envelope.schemas';
import { INTERNAL_ERROR_CODES, errs } from '../../common/swagger/error.schemas';
import { tokensProperties, tokensSchema, userSchema } from '../../common/swagger/user.schemas';
import { zodSchema } from '../../common/swagger/zod-schema.helper';
import type { AuthenticatedUser } from '../../common/types';
import {
  ChangePasswordSchema,
  ForgotPasswordSchema,
  Login2FASchema,
  LoginSchema,
  LogoutSchema,
  RefreshSchema,
  RegisterSchema,
  ResetPasswordSchema,
  RevokeRefreshSchema,
  TwoFactorCodeSchema,
  VerifyEmailSchema,
  type ChangePasswordDto,
  type ForgotPasswordDto,
  type Login2FADto,
  type LoginDto,
  type LogoutDto,
  type RefreshDto,
  type RegisterDto,
  type ResetPasswordDto,
  type RevokeRefreshDto,
  type TwoFactorCodeDto,
  type VerifyEmailDto,
} from './auth.dto';
import { AuthService } from './auth.service';

const okObject = (properties: Record<string, unknown>, required: string[]) =>
  successSchema({ type: 'object', properties, required });

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly service: AuthService) {}

  private deviceCtx(req: Request) {
    const userAgent =
      (req.headers['x-device-user-agent'] as string | undefined) ??
      req.headers['user-agent'] ??
      undefined;
    return {
      userAgent,
      ipAddress:
        (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ??
        req.ip ??
        undefined,
    };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Register a new account',
    description:
      'Creates a user (scrypt password hash) and, for a business workspace, a company whose owner is the new user. Returns a token pair immediately and emails a verification link. In non-production the verification token is returned for convenience.',
  })
  @ApiBody({ schema: zodSchema(RegisterSchema) })
  @ApiOkResponse({
    description: 'Account created and signed in',
    schema: okObject(
      {
        user: userSchema,
        company: {
          type: 'object',
          nullable: true,
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            slug: { type: 'string' },
          },
        },
        ...tokensProperties,
        emailVerificationRequired: { type: 'boolean' },
      },
      ['user', 'accessToken', 'refreshToken'],
    ),
  })
  @errs([400, ['VALIDATION_ERROR']], [409, ['EMAIL_TAKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('register')
  register(@Body(new ZodValidationPipe(RegisterSchema)) dto: RegisterDto, @Req() req: Request) {
    return this.service.register(dto, this.deviceCtx(req));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Log in with email and password',
    description:
      'Returns a JWT access/refresh pair. If 2FA is enabled, returns `requires2FA: true` and a 5-minute `temporaryToken` instead; finish with POST /auth/2fa/login. Five failed attempts lock the email for 15 minutes.',
  })
  @ApiBody({ schema: zodSchema(LoginSchema) })
  @ApiOkResponse({
    description: 'Authenticated (or a 2FA challenge)',
    schema: okObject(
      {
        user: userSchema,
        ...tokensProperties,
        requires2FA: { type: 'boolean' },
        temporaryToken: { type: 'string' },
      },
      ['user'],
    ),
  })
  @errs(
    [400, ['VALIDATION_ERROR']],
    [401, ['INVALID_CREDENTIALS']],
    [403, ['ACCOUNT_SUSPENDED', 'EMAIL_NOT_VERIFIED']],
    [429, ['ACCOUNT_LOCKED']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post('login')
  login(@Body(new ZodValidationPipe(LoginSchema)) dto: LoginDto, @Req() req: Request) {
    return this.service.login(dto, this.deviceCtx(req));
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Complete a 2FA login',
    description:
      'Provide the temporaryToken from the login response plus the 6-digit TOTP code. Returns the real token pair.',
  })
  @ApiBody({ schema: zodSchema(Login2FASchema) })
  @ApiOkResponse({
    description: 'Authenticated',
    schema: successSchema({ type: 'object', properties: { user: userSchema, ...tokensProperties } }),
  })
  @errs(
    [400, ['VALIDATION_ERROR', 'INVALID_2FA_CODE', 'TWO_FACTOR_NOT_ENABLED']],
    [401, ['INVALID_TOKEN']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post('2fa/login')
  login2FA(
    @Body(new ZodValidationPipe(Login2FASchema)) dto: Login2FADto,
    @Req() req: Request,
  ) {
    return this.service.loginWith2FA(dto.temporaryToken, dto.code, this.deviceCtx(req));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Refresh the token pair',
    description:
      'Exchanges a refresh token for a new pair. Rotation is idempotent: replaying the same refresh token inside the grace window returns the same pair, so a dropped response never signs the user out.',
  })
  @ApiBody({ schema: zodSchema(RefreshSchema) })
  @ApiOkResponse({ description: 'New token pair', schema: successSchema(tokensSchema) })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_REFRESH_TOKEN', 'TOKEN_REVOKED']], [500, INTERNAL_ERROR_CODES])
  @Post('refresh')
  refresh(@Body(new ZodValidationPipe(RefreshSchema)) dto: RefreshDto, @Req() req: Request) {
    return this.service.refresh(dto.refreshToken, this.deviceCtx(req));
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Log out this device',
    description:
      'Revokes the presented access token and, when a refresh token is supplied, its whole device family. Scope is THIS device only.',
  })
  @ApiBody({ schema: zodSchema(LogoutSchema) })
  @ApiOkResponse({
    description: 'Revoked',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN', 'TOKEN_REVOKED']], [500, INTERNAL_ERROR_CODES])
  @Post('logout')
  logout(
    @Body(new ZodValidationPipe(LogoutSchema)) dto: LogoutDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.logout(user.id, {
      accessJti: user.jti,
      accessExp: user.exp,
      accessTokenFam: user.fam,
      refreshToken: dto.refreshToken,
    });
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Revoke a refresh-token family',
    description:
      'Kills the presented refresh token and its family without a bearer. This is what a browser with several saved accounts needs (it holds a parked refresh token but no access token for it). Idempotent.',
  })
  @ApiBody({ schema: zodSchema(RevokeRefreshSchema) })
  @ApiOkResponse({
    description: 'Revoked (or nothing to revoke)',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs([400, ['VALIDATION_ERROR']], [500, INTERNAL_ERROR_CODES])
  @Post('revoke-refresh')
  revokeRefresh(@Body(new ZodValidationPipe(RevokeRefreshSchema)) dto: RevokeRefreshDto) {
    return this.service.revokeRefresh(dto.refreshToken);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Log out of every device',
    description:
      'Revokes every active session family and bumps tokenVersion, so every access and refresh token minted before this call is refused on any device.',
  })
  @ApiOkResponse({
    description: 'All sessions revoked',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs([401, ['INVALID_TOKEN', 'TOKEN_REVOKED']], [500, INTERNAL_ERROR_CODES])
  @Post('logout-all')
  logoutAll(@CurrentUser() user: AuthenticatedUser) {
    return this.service.logoutAll(user.id, { accessJti: user.jti, accessExp: user.exp });
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 600_000 } })
  @ApiOperation({
    summary: 'Request a password reset',
    description:
      'Emails a 30-minute reset link. Always answers 200 and returns `resetToken: null` for unknown accounts (no user enumeration). In non-production the token is returned for convenience.',
  })
  @ApiBody({ schema: zodSchema(ForgotPasswordSchema) })
  @ApiOkResponse({
    description: 'Reset token (or null)',
    schema: successSchema({
      type: 'object',
      properties: { resetToken: { type: 'string', nullable: true } },
      required: ['resetToken'],
    }),
  })
  @errs([400, ['VALIDATION_ERROR']], [500, INTERNAL_ERROR_CODES])
  @Post('forgot-password')
  forgotPassword(@Body(new ZodValidationPipe(ForgotPasswordSchema)) dto: ForgotPasswordDto) {
    return this.service.forgotPassword(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'Reset the password',
    description:
      'Sets a new password with the emailed token, bumps tokenVersion and revokes every session: all tokens issued before the reset stop working.',
  })
  @ApiBody({ schema: zodSchema(ResetPasswordSchema) })
  @ApiOkResponse({
    description: 'Password updated',
    schema: successSchema({
      type: 'object',
      properties: { message: { type: 'string' } },
      required: ['message'],
    }),
  })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('reset-password')
  resetPassword(@Body(new ZodValidationPipe(ResetPasswordSchema)) dto: ResetPasswordDto) {
    return this.service.resetPassword(dto);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change the password',
    description:
      'Requires the current password. Revokes every other session and returns a fresh pair for this device.',
  })
  @ApiBody({ schema: zodSchema(ChangePasswordSchema) })
  @ApiOkResponse({
    description: 'Password changed, new pair issued',
    schema: successSchema({ type: 'object', properties: { message: { type: 'string' }, ...tokensProperties } }),
  })
  @errs(
    [400, ['VALIDATION_ERROR', 'INVALID_PASSWORD', 'OAUTH_ACCOUNT']],
    [401, ['INVALID_TOKEN']],
    [500, INTERNAL_ERROR_CODES],
  )
  @Post('change-password')
  changePassword(
    @Body(new ZodValidationPipe(ChangePasswordSchema)) dto: ChangePasswordDto,
    @CurrentUser('id') userId: string,
    @Req() req: Request,
  ) {
    return this.service.changePassword(userId, dto, this.deviceCtx(req));
  }

  @Public()
  @ApiOperation({
    summary: 'Verify an email address',
    description: 'Marks the account verified using the token from the verification email.',
  })
  @ApiBody({ schema: zodSchema(VerifyEmailSchema) })
  @ApiOkResponse({
    description: 'Email verified',
    schema: successSchema({
      type: 'object',
      properties: { message: { type: 'string' } },
      required: ['message'],
    }),
  })
  @errs([400, ['VALIDATION_ERROR']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('verify-email')
  verifyEmail(@Body(new ZodValidationPipe(VerifyEmailSchema)) dto: VerifyEmailDto) {
    return this.service.verifyEmail(dto.token);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Resend the verification email',
    description: 'Sends a fresh verification link to the current user.',
  })
  @ApiOkResponse({
    description: 'Verification email sent',
    schema: successSchema({
      type: 'object',
      properties: { message: { type: 'string' }, verificationToken: { type: 'string' } },
      required: ['message'],
    }),
  })
  @errs([400, ['EMAIL_ALREADY_VERIFIED']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('resend-verification')
  resendVerification(@CurrentUser('id') userId: string) {
    return this.service.resendVerification(userId);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get the current user',
    description: 'Returns the authenticated user with all company memberships.',
  })
  @ApiOkResponse({ description: 'Current user', schema: successSchema(userSchema) })
  @errs([401, ['INVALID_TOKEN', 'TOKEN_REVOKED']], [404, ['USER_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Get('me')
  me(@CurrentUser('id') userId: string) {
    return this.service.me(userId);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Start 2FA setup',
    description:
      'Generates a TOTP secret and returns the otpauth URL plus a QR data URL. Not enabled until POST /auth/2fa/enable confirms a code.',
  })
  @ApiOkResponse({
    description: 'Setup payload',
    schema: successSchema({
      type: 'object',
      properties: {
        secret: { type: 'string' },
        otpauthUrl: { type: 'string' },
        qrDataUrl: { type: 'string' },
      },
      required: ['secret', 'otpauthUrl', 'qrDataUrl'],
    }),
  })
  @errs([400, ['TWO_FACTOR_ALREADY_ENABLED']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('2fa/setup')
  setup2FA(@CurrentUser('id') userId: string) {
    return this.service.begin2FA(userId);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: 'Enable 2FA', description: 'Confirms a code against the pending secret.' })
  @ApiBody({ schema: zodSchema(TwoFactorCodeSchema) })
  @ApiOkResponse({
    description: 'Enabled',
    schema: successSchema({ type: 'object', properties: { enabled: { type: 'boolean' } } }),
  })
  @errs([400, ['INVALID_2FA_CODE', 'TWO_FACTOR_SETUP_REQUIRED']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('2fa/enable')
  enable2FA(
    @Body(new ZodValidationPipe(TwoFactorCodeSchema)) dto: TwoFactorCodeDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.enable2FA(userId, dto.code);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disable 2FA', description: 'Requires a valid current code.' })
  @ApiBody({ schema: zodSchema(TwoFactorCodeSchema) })
  @ApiOkResponse({
    description: 'Disabled',
    schema: successSchema({ type: 'object', properties: { enabled: { type: 'boolean' } } }),
  })
  @errs([400, ['INVALID_2FA_CODE', 'TWO_FACTOR_NOT_ENABLED']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('2fa/disable')
  disable2FA(
    @Body(new ZodValidationPipe(TwoFactorCodeSchema)) dto: TwoFactorCodeDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.service.disable2FA(userId, dto.code);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List active sessions',
    description: 'One row per device (refresh family), with the current session flagged.',
  })
  @ApiOkResponse({
    description: 'Active sessions',
    schema: successSchema({
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          familyId: { type: 'string' },
          deviceType: { type: 'string', nullable: true },
          browser: { type: 'string', nullable: true },
          os: { type: 'string', nullable: true },
          deviceName: { type: 'string', nullable: true },
          ipAddress: { type: 'string', nullable: true },
          lastActiveAt: { type: 'string', format: 'date-time' },
          expiresAt: { type: 'string', format: 'date-time' },
          createdAt: { type: 'string', format: 'date-time' },
          isCurrent: { type: 'boolean' },
        },
      },
    }),
  })
  @errs([401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Get('sessions')
  listSessions(@CurrentUser() user: AuthenticatedUser) {
    return this.service.listSessions(user.id, user.fam);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Revoke a session',
    description: 'Logs out one device. Its token family is blacklisted so rotation cannot revive it.',
  })
  @ApiParam({ name: 'id', required: true, description: 'Session id' })
  @ApiOkResponse({
    description: 'Revoked',
    schema: successSchema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
  })
  @errs([401, ['INVALID_TOKEN']], [404, ['SESSION_NOT_FOUND']], [500, INTERNAL_ERROR_CODES])
  @Delete('sessions/:id')
  revokeSession(
    @Param(new ZodValidationPipe(IdParamSchema)) params: { id: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.service.revokeSession(userId, params.id);
  }

  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Revoke all other sessions',
    description: 'Signs out every device except the current one.',
  })
  @ApiOkResponse({
    description: 'Other sessions revoked',
    schema: successSchema({
      type: 'object',
      properties: { ok: { type: 'boolean' }, revoked: { type: 'integer' } },
      required: ['ok', 'revoked'],
    }),
  })
  @errs([400, ['NO_SESSION_FAMILY']], [401, ['INVALID_TOKEN']], [500, INTERNAL_ERROR_CODES])
  @Post('sessions/revoke-others')
  revokeOtherSessions(@CurrentUser() user: AuthenticatedUser) {
    if (!user.fam) {
      throw new BadRequestException({
        code: 'NO_SESSION_FAMILY',
        message: 'Cannot identify the current session',
      });
    }
    return this.service.revokeOtherSessions(user.id, user.fam);
  }
}
