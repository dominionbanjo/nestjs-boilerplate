import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  invitationTemplate,
  resetPasswordTemplate,
  verifyEmailTemplate,
  welcomeTemplate,
} from './templates';

export interface SendMailOptions {
  to: { email: string; name?: string };
  subject: string;
  html: string;
  text?: string;
}

/**
 * Transactional mail via Brevo's REST API (no SDK).
 *
 * With no `BREVO_API_KEY` every send is LOGGED and reports `delivered: false`.
 * That is deliberate for local development: the auth flows keep working, and
 * the reset/verification links are also returned by the API outside production.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly apiKey: string | undefined;
  private readonly senderName: string;
  private readonly senderEmail: string;
  private readonly webAppUrl: string;

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('BREVO_API_KEY') || undefined;
    this.senderName = config.get<string>('BREVO_SENDER_NAME') ?? 'NestJS Boilerplate';
    this.senderEmail = config.get<string>('BREVO_SENDER_EMAIL') ?? 'no-reply@example.com';
    this.webAppUrl = config.get<string>('WEB_APP_URL') ?? 'http://localhost:3000';
  }

  get isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  /** Absolute URL inside the web app (used by every template). */
  url(path: string): string {
    return `${this.webAppUrl}${path}`;
  }

  /** Core send primitive; every template funnels through here. */
  async send(options: SendMailOptions): Promise<{ delivered: boolean; id?: string }> {
    if (!this.apiKey) {
      this.logger.log(`[mail:noop] "${options.subject}" -> ${options.to.email} (Brevo not configured)`);
      return { delivered: false };
    }
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': this.apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: { name: this.senderName, email: this.senderEmail },
          to: [{ email: options.to.email, name: options.to.name }],
          subject: options.subject,
          htmlContent: options.html,
          textContent: options.text,
        }),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        this.logger.error(
          `[mail:brevo] ${res.status} for "${options.subject}" -> ${options.to.email}: ${detail.slice(0, 200)}`,
        );
        return { delivered: false };
      }
      const json = (await res.json().catch(() => ({}))) as { messageId?: string };
      this.logger.log(`[mail:brevo] delivered "${options.subject}" -> ${options.to.email}`);
      return { delivered: true, id: json.messageId };
    } catch (err) {
      this.logger.error(
        `[mail:brevo] transport error for "${options.subject}" -> ${options.to.email}: ${(err as Error).message}`,
      );
      return { delivered: false };
    }
  }

  async sendVerificationEmail(email: string, name: string, token: string): Promise<boolean> {
    const link = this.url(`/verify-email?token=${encodeURIComponent(token)}`);
    const tpl = verifyEmailTemplate({ name, link });
    return this.send({ to: { email, name }, ...tpl }).then((r) => r.delivered);
  }

  async sendPasswordResetEmail(email: string, name: string, token: string): Promise<boolean> {
    const link = this.url(`/reset-password?token=${encodeURIComponent(token)}`);
    const tpl = resetPasswordTemplate({ name, link });
    return this.send({ to: { email, name }, ...tpl }).then((r) => r.delivered);
  }

  async sendInvitationEmail(
    email: string,
    data: {
      inviterName: string;
      contextName: string;
      contextType: 'company' | 'project';
      role: string;
      token: string;
    },
  ): Promise<boolean> {
    const link = this.url(`/invitations?token=${encodeURIComponent(data.token)}`);
    const tpl = invitationTemplate({ ...data, link });
    return this.send({ to: { email }, ...tpl }).then((r) => r.delivered);
  }

  async sendWelcomeEmail(email: string, name: string): Promise<boolean> {
    const tpl = welcomeTemplate({ name, link: this.url('/dashboard') });
    return this.send({ to: { email, name }, ...tpl }).then((r) => r.delivered);
  }
}
