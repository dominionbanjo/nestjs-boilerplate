import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { User } from '@prisma/client';
import { TOTP } from 'otpauth';
import * as QRCode from 'qrcode';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 (no padding) — what authenticator apps expect. */
function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    // Drop already-emitted bits, or `value` overflows 32 bits on long inputs.
    value &= (1 << bits) - 1;
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

/**
 * TOTP two-factor auth (RFC 6238) with a 30s step and a one-step window.
 * The secret is stored on the user row; it is never returned after setup
 * completes, and disabling clears it.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private issuer(): string {
    return this.config.get<string>('TWO_FACTOR_ISSUER') ?? 'NestJS Boilerplate';
  }

  private totp(label: string, secret: string): TOTP {
    return new TOTP({
      issuer: this.issuer(),
      label,
      secret,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });
  }

  private async loadUser(userId: string): Promise<User> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return user;
  }

  /** Generate a secret and return the otpauth URL + QR image. Not enabled yet. */
  async beginSetup(
    userId: string,
  ): Promise<{ secret: string; otpauthUrl: string; qrDataUrl: string }> {
    const user = await this.loadUser(userId);
    if (user.twoFactorEnabled) {
      throw new BadRequestException({
        code: 'TWO_FACTOR_ALREADY_ENABLED',
        message: 'Two-factor authentication is already enabled',
      });
    }
    const secret = base32Encode(randomBytes(20));
    await this.prisma.user.update({ where: { id: userId }, data: { twoFactorSecret: secret } });
    const otpauthUrl = this.totp(user.email, secret).toString();
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);
    return { secret, otpauthUrl, qrDataUrl };
  }

  async enable(userId: string, code: string): Promise<{ enabled: true }> {
    const user = await this.loadUser(userId);
    if (!user.twoFactorSecret) {
      throw new BadRequestException({
        code: 'TWO_FACTOR_SETUP_REQUIRED',
        message: 'Start two-factor setup before enabling it',
      });
    }
    this.assertCode(user, code);
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabled: true },
    });
    return { enabled: true };
  }

  async disable(userId: string, code: string): Promise<{ enabled: false }> {
    const user = await this.loadUser(userId);
    if (!user.twoFactorEnabled || !user.twoFactorSecret) {
      throw new BadRequestException({
        code: 'TWO_FACTOR_NOT_ENABLED',
        message: 'Two-factor authentication is not enabled',
      });
    }
    this.assertCode(user, code);
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabled: false, twoFactorSecret: null },
    });
    return { enabled: false };
  }

  /** Verify a code for the 2FA login step and return the user row. */
  async verifyCode(userId: string, code: string): Promise<User> {
    const user = await this.loadUser(userId);
    if (!user.twoFactorEnabled || !user.twoFactorSecret) {
      throw new BadRequestException({
        code: 'TWO_FACTOR_NOT_ENABLED',
        message: 'Two-factor authentication is not enabled',
      });
    }
    this.assertCode(user, code);
    return user;
  }

  private assertCode(user: User, code: string): void {
    if (!user.twoFactorSecret) {
      throw new BadRequestException({
        code: 'TWO_FACTOR_SETUP_REQUIRED',
        message: 'Two-factor setup has not been started',
      });
    }
    const delta = this.totp(user.email, user.twoFactorSecret).validate({
      token: code,
      window: 1,
    });
    if (delta === null) {
      throw new BadRequestException({
        code: 'INVALID_2FA_CODE',
        message: 'That code is not valid. Check your authenticator app and try again.',
      });
    }
  }
}
