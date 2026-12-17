import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Auth } from 'better-auth';
import type { EnvironmentVariables } from '../config/environment.validation.js';
import { AuthDatabaseService } from '../database/auth-database.service.js';
import { createBetterAuth } from './better-auth.factory.js';
import { MailService } from './mail.service.js';

@Injectable()
export class AuthService {
  readonly auth: Auth;

  constructor(
    database: AuthDatabaseService,
    config: ConfigService<EnvironmentVariables, true>,
    mail: MailService,
  ) {
    this.auth = createBetterAuth(database, {
      secret: config.get('BETTER_AUTH_SECRET', { infer: true }),
      baseURL: config.get('BETTER_AUTH_URL', { infer: true }),
      fixedOtpEmail:
        config.get('NODE_ENV', { infer: true }) === 'development' &&
        config.get('DEV_SUPER_ADMIN_FIXED_OTP', { infer: true })
          ? config.get('SUPER_ADMIN_EMAIL', { infer: true })?.toLowerCase()
          : undefined,
      trustedOrigins: config
        .get('CORS_ORIGINS', { infer: true })
        .split(',')
        .map((origin) => origin.trim()),
      sendVerificationOTP: (email, otp) => mail.sendSignInCode(email, otp),
    });
  }
}
