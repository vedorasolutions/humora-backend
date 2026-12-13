import type { Request } from 'express';

export interface AuthenticatedContext {
  userId: string;
  email: string;
  tenantId: string;
  membershipId: string;
  authVersion: number;
  absoluteExpiresAt: Date;
}

export interface AuthenticatedRequest extends Request {
  authContext?: AuthenticatedContext;
}
