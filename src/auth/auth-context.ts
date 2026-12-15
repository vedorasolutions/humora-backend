import type { Request } from 'express';

export interface TenantAuthenticatedContext {
  scope: 'TENANT';
  userId: string;
  email: string;
  tenantId: string;
  membershipId: string | null;
  actorId: string;
  companyPermissions?: string[];
  authVersion: number;
  absoluteExpiresAt: Date;
}

export interface PlatformAuthenticatedContext {
  scope: 'PLATFORM';
  userId: string;
  email: string;
  authVersion: number;
  absoluteExpiresAt: Date;
}

export type AuthenticatedContext =
  | TenantAuthenticatedContext
  | PlatformAuthenticatedContext;

export interface AuthenticatedRequest extends Request {
  authContext?: AuthenticatedContext;
}
