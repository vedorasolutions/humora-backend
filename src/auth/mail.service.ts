import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';
import type { EnvironmentVariables } from '../config/environment.validation.js';

@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly transporter: Transporter;
  private readonly from: string;
  private readonly frontendOrigin: string;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const port = config.get('SMTP_PORT', { infer: true });
    const secure = config.get('SMTP_SECURE', { infer: true });
    const user = config.get('SMTP_USER', { infer: true });
    const pass = config.get('SMTP_PASSWORD', { infer: true });
    this.from = config.get('SMTP_FROM', { infer: true });
    this.frontendOrigin = config
      .get('CORS_ORIGINS', { infer: true })
      .split(',')[0]
      .trim();
    this.transporter = createTransport({
      host: config.get('SMTP_HOST', { infer: true }),
      port,
      secure,
      requireTLS: !secure && Boolean(user && pass),
      ...(user && pass ? { auth: { user, pass } } : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
    });
  }

  async sendSignInCode(email: string, otp: string): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: email,
      subject: 'Your HUMORA sign-in code',
      text: `Your HUMORA sign-in code is ${otp}. It expires in 5 minutes. If you did not request this code, you can ignore this email.`,
    });
  }

  async sendInvitation(
    email: string,
    tenantSlug: string,
    invitationToken: string,
  ): Promise<void> {
    const invitationUrl = new URL('/login', this.frontendOrigin);
    invitationUrl.searchParams.set('tenantSlug', tenantSlug);
    invitationUrl.hash = new URLSearchParams({
      invitationToken,
    }).toString();

    await this.transporter.sendMail({
      from: this.from,
      to: email,
      subject: 'You are invited to HUMORA HRMS',
      text: `You have been invited to join ${tenantSlug} on HUMORA HRMS. Accept the invitation and verify your email here: ${invitationUrl.toString()}\n\nThe invitation expires in 7 days and can only be used once.`,
    });
  }

  onModuleDestroy(): void {
    this.transporter.close();
  }
}
