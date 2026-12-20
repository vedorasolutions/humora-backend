import { Injectable, UnauthorizedException } from '@nestjs/common';
import { APIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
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
      fixedDevelopmentOtp:
        config.get('NODE_ENV', { infer: true }) === 'development' ||
        config.get('ENABLE_FIXED_OTP', { infer: true }),
      trustedOrigins: config
        .get('CORS_ORIGINS', { infer: true })
        .split(',')
        .map((origin) => origin.trim()),
      sendVerificationOTP: (email, otp) => mail.sendSignInCode(email, otp),
    });
  }

  async sessionForRequest(request: Request) {
    try {
      const result = await this.auth.api.getSession({
        headers: fromNodeHeaders(request.headers),
        returnHeaders: true,
      });
      // Forward renewed cookies when session retrieval happens inside a protected endpoint.
      const cookies = result.headers.getSetCookie();
      if (cookies.length) {
        request.res?.append('Set-Cookie', cookies);
      }
      return result.response;
    } catch (error) {
      if (error instanceof APIError && error.statusCode === 401) {
        throw new UnauthorizedException();
      }
      throw error;
    }
  }
}
