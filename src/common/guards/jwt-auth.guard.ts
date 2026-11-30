import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { verifyAccessToken } from './auth-token.util';
import type { AuthenticatedUser } from '../types';

interface AuthRequest {
  headers?: { authorization?: string };
  user?: AuthenticatedUser;
}

/**
 * Global bearer-JWT guard. Attaches the authenticated user to `request.user`
 * and delegates every hardening rule to `verifyAccessToken`.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = this.extractToken(request.headers?.authorization);
    if (!token) throw new UnauthorizedException('Missing bearer token');

    request.user = await verifyAccessToken(this.jwtService, this.config, this.prisma, token);
    return true;
  }

  private extractToken(header?: string): string | undefined {
    if (!header) return undefined;
    const [type, token] = header.split(' ');
    return type === 'Bearer' ? token : undefined;
  }
}
