import { toNodeHandler } from 'better-auth/node';
import type { Auth } from 'better-auth';
import { type INestApplication } from '@nestjs/common';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';

const allowedAuthRoutes = new Set([
  'POST /api/v1/auth/email-otp/send-verification-otp',
  'POST /api/v1/auth/sign-in/email-otp',
  'POST /api/v1/auth/sign-in/email',
  'GET /api/v1/auth/get-session',
  'POST /api/v1/auth/sign-out',
]);

const nestAuthRoutes = new Set([
  'GET /api/v1/auth/tenant-selection/options',
  'POST /api/v1/auth/tenant-selection',
]);

export function registerAuthHandler(app: INestApplication, auth: Auth): void {
  const handler = toNodeHandler(auth);
  app.use((request: Request, response: Response, next: NextFunction) => {
    if (!request.path.startsWith('/api/v1/auth/')) {
      next();
      return;
    }
    if (nestAuthRoutes.has(`${request.method} ${request.path}`)) {
      next();
      return;
    }
    if (!allowedAuthRoutes.has(`${request.method} ${request.path}`)) {
      response.sendStatus(404);
      return;
    }
    void handler(request, response).catch(next);
  });
  app.use(express.json({ limit: '1mb' }));
}
