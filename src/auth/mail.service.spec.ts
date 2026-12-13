import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentVariables } from '../config/environment.validation.js';
import { MailService } from './mail.service.js';

const { sendMailMock, closeMock, createTransportMock } = vi.hoisted(() => {
  const sendMail = vi.fn().mockResolvedValue({ messageId: 'mock-id' });
  const close = vi.fn();
  const createTransport = vi.fn((_options: Record<string, unknown>) => {
    void _options;
    return { sendMail, close };
  });
  return {
    sendMailMock: sendMail,
    closeMock: close,
    createTransportMock: createTransport,
  };
});

vi.mock('nodemailer', () => ({
  createTransport: createTransportMock,
}));

function buildConfig(
  overrides: Partial<EnvironmentVariables> = {},
): ConfigService<EnvironmentVariables, true> {
  const values: Record<string, unknown> = {
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: 587,
    SMTP_SECURE: false,
    SMTP_USER: 'humora@gmail.com',
    SMTP_PASSWORD: 'app-password',
    SMTP_FROM: 'HUMORA HRMS <humora@gmail.com>',
    CORS_ORIGINS: 'http://localhost:3000,http://127.0.0.1:3000',
    ...overrides,
  };

  return {
    get: (key: string) => values[key],
  } as ConfigService<EnvironmentVariables, true>;
}

describe('MailService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('configures STARTTLS on port 587 for Gmail SMTP with credentials', async () => {
    const service = new MailService(buildConfig());

    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        requireTLS: true,
        auth: {
          user: 'humora@gmail.com',
          pass: 'app-password',
        },
      }),
    );

    await service.sendSignInCode('user@example.com', '123456');
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'HUMORA HRMS <humora@gmail.com>',
        to: 'user@example.com',
        subject: 'Your HUMORA sign-in code',
      }),
    );

    await service.sendInvitation('invitee@example.com', 'acme', 'token_abc');
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'HUMORA HRMS <humora@gmail.com>',
        to: 'invitee@example.com',
        subject: 'You are invited to HUMORA HRMS',
        text: expect.stringContaining(
          'http://localhost:3000/login?tenantSlug=acme#invitationToken=token_abc',
        ),
      }),
    );

    service.onModuleDestroy();
    expect(closeMock).toHaveBeenCalledOnce();
  });

  it('supports implicit TLS and unauthenticated SMTP configuration', () => {
    new MailService(
      buildConfig({
        SMTP_PORT: 465,
        SMTP_SECURE: true,
        SMTP_USER: undefined,
        SMTP_PASSWORD: undefined,
      }),
    );

    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 465,
        secure: true,
        requireTLS: false,
      }),
    );
    const transportConfig = createTransportMock.mock.calls[0]?.[0];
    expect(transportConfig).not.toHaveProperty('auth');
  });
});
