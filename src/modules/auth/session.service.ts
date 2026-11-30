import { Injectable } from '@nestjs/common';
import { UAParser } from 'ua-parser-js';
import { PrismaService } from '../../common/prisma/prisma.service';

type DeviceType = 'desktop' | 'mobile' | 'tablet' | 'bot';

interface ParsedDevice {
  deviceType: DeviceType;
  browser: string | null;
  os: string | null;
  deviceName: string | null;
}

export interface SessionInfo {
  id: string;
  familyId: string;
  deviceType: DeviceType | null;
  browser: string | null;
  os: string | null;
  deviceName: string | null;
  ipAddress: string | null;
  lastActiveAt: Date;
  expiresAt: Date;
  createdAt: Date;
  isCurrent: boolean;
}

export interface DeviceContext {
  userAgent?: string;
  ipAddress?: string;
}

/**
 * Device session bookkeeping. One row per device (refresh family), not one per
 * refresh: `rotateSessionFamily` moves the family id in place.
 */
@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  parseUserAgent(ua?: string | null): ParsedDevice {
    if (!ua) return { deviceType: 'desktop', browser: null, os: null, deviceName: null };
    const result = new UAParser(ua).getResult();
    let deviceType: DeviceType = 'desktop';
    const type = result.device.type?.toLowerCase();
    if (type === 'mobile') deviceType = 'mobile';
    else if (type === 'tablet') deviceType = 'tablet';
    if (/bot|crawler|spider|scrapy|headless|phantom/i.test(ua)) deviceType = 'bot';

    const browser = result.browser.name
      ? `${result.browser.name}${result.browser.version ? ` ${result.browser.version}` : ''}`
      : null;
    const os = result.os.name
      ? `${result.os.name}${result.os.version ? ` ${result.os.version}` : ''}`
      : null;
    const deviceName = result.device.model
      ? result.device.vendor
        ? `${result.device.vendor} ${result.device.model}`
        : result.device.model
      : null;

    return { deviceType, browser, os, deviceName };
  }

  async createSession(
    userId: string,
    familyId: string,
    expiresAt: Date,
    ctx?: DeviceContext,
  ): Promise<void> {
    const { deviceType, browser, os, deviceName } = this.parseUserAgent(ctx?.userAgent);
    const ipAddress = ctx?.ipAddress ?? null;
    await this.prisma.session.upsert({
      where: { familyId },
      create: { userId, familyId, deviceType, browser, os, deviceName, ipAddress, expiresAt },
      update: {
        lastActiveAt: new Date(),
        ...(ipAddress ? { ipAddress } : {}),
        ...(browser ? { browser, os, deviceType, deviceName } : {}),
      },
    });
  }

  async listActiveSessions(userId: string, currentFamilyId?: string): Promise<SessionInfo[]> {
    const rows = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastActiveAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      familyId: r.familyId,
      deviceType: r.deviceType as DeviceType | null,
      browser: r.browser,
      os: r.os,
      deviceName: r.deviceName,
      ipAddress: r.ipAddress,
      lastActiveAt: r.lastActiveAt,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
      isCurrent: r.familyId === currentFamilyId,
    }));
  }

  async rotateSessionFamily(
    oldFamilyId: string,
    newFamilyId: string,
    expiresAt: Date,
    ctx?: DeviceContext,
  ): Promise<void> {
    const { deviceType, browser, os, deviceName } = this.parseUserAgent(ctx?.userAgent);
    const ipAddress = ctx?.ipAddress ?? null;
    await this.prisma.session
      .updateMany({
        where: { familyId: oldFamilyId, revokedAt: null },
        data: {
          familyId: newFamilyId,
          expiresAt,
          lastActiveAt: new Date(),
          ...(ipAddress ? { ipAddress } : {}),
          ...(browser ? { browser, os, deviceType, deviceName } : {}),
        },
      })
      .catch(() => undefined);
  }

  async revokeSession(userId: string, sessionId: string): Promise<{ familyId: string } | null> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId, revokedAt: null },
      select: { id: true, familyId: true },
    });
    if (!session) return null;
    await this.prisma.session.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });
    return { familyId: session.familyId };
  }

  async revokeOtherSessions(userId: string, currentFamilyId: string): Promise<string[]> {
    const targets = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, familyId: { not: currentFamilyId } },
      select: { id: true, familyId: true },
    });
    if (targets.length === 0) return [];
    await this.prisma.session.updateMany({
      where: { id: { in: targets.map((t) => t.id) } },
      data: { revokedAt: new Date() },
    });
    return targets.map((t) => t.familyId);
  }

  async revokeAllSessions(userId: string): Promise<string[]> {
    const rows = await this.prisma.session.findMany({
      where: { userId, revokedAt: null },
      select: { familyId: true },
    });
    await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return rows.map((r) => r.familyId);
  }

  async cleanupExpired(): Promise<number> {
    const result = await this.prisma.session.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    return result.count;
  }
}
