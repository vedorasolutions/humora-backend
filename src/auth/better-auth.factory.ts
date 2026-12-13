import { createHash } from 'node:crypto';
import { prismaAdapter } from '@better-auth/prisma-adapter';
import { APIError } from 'better-auth/api';
import { betterAuth } from 'better-auth/minimal';
import { emailOTP, type EmailOTPOptions } from 'better-auth/plugins';
import type { Auth, BetterAuthOptions } from 'better-auth';
import type { PrismaClient } from '@prisma/client';

type AuthEndpointContext = NonNullable<
  Parameters<EmailOTPOptions['sendVerificationOTP']>[1]
>;

export interface BetterAuthConfiguration {
  secret: string;
  baseURL: string;
  trustedOrigins: readonly string[];
  sendVerificationOTP: (email: string, otp: string) => Promise<void>;
}

interface TenantMembership {
  tenant_id: string;
  id: string;
  auth_version: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function bodyString(
  context: AuthEndpointContext | null,
  key: string,
): string | undefined {
  const body: unknown = context?.body;
  if (!isRecord(body) || typeof body[key] !== 'string') {
    return undefined;
  }
  return body[key];
}

function tenantSlugFromRequest(
  context: AuthEndpointContext | null | undefined,
): string | undefined {
  const slug = context?.request?.headers.get('x-humora-tenant')?.trim();
  return slug && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)
    ? slug
    : undefined;
}

function invitationTokenFromRequest(
  context: AuthEndpointContext | null | undefined,
): string | undefined {
  const token = context?.request?.headers.get('x-humora-invitation')?.trim();
  return token && /^[A-Za-z0-9_-]{32,128}$/.test(token) ? token : undefined;
}

function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function mayRequestOtp(
  database: PrismaClient,
  email: string,
  tenantSlug: string,
  invitationToken: string | undefined,
): Promise<boolean> {
  const user = await database.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (!user) {
    return false;
  }

  const tokenHash = invitationToken
    ? hashInvitationToken(invitationToken)
    : null;
  const rows = await database.$queryRaw<TenantMembership[]>`
    SELECT tenant_id, membership_id AS id, auth_version
    FROM humora_app.resolve_auth_login_context(
      ${tenantSlug}::citext,
      ${email}::citext,
      ${tokenHash}
    )
    WHERE user_id = ${user.id}
  `;
  return rows.length > 0;
}

async function resolveSessionMembership(
  database: PrismaClient,
  userId: string,
  tenantSlug: string,
  invitationToken: string | undefined,
  email: string,
): Promise<TenantMembership | undefined> {
  const tokenHash = invitationToken
    ? hashInvitationToken(invitationToken)
    : null;
  const resolveMembership = (client: PrismaClient) =>
    client.$queryRaw<TenantMembership[]>`
      SELECT tenant_id, membership_id AS id, auth_version
      FROM humora_app.resolve_auth_login_context(
        ${tenantSlug}::citext,
        ${email}::citext,
        ${tokenHash}
      )
      WHERE user_id = ${userId}
    `;

  if (!invitationToken) {
    const memberships = await resolveMembership(database);
    return memberships[0];
  }

  return database.$transaction(async (transaction) => {
    const eligible = await transaction.$queryRaw<TenantMembership[]>`
      SELECT tenant_id, membership_id AS id, auth_version
      FROM humora_app.resolve_auth_login_context(
        ${tenantSlug}::citext,
        ${email}::citext,
        ${tokenHash}
      )
      WHERE user_id = ${userId}
    `;
    if (eligible.length === 0) {
      return undefined;
    }

    const accepted = await transaction.$queryRaw<TenantMembership[]>`
      SELECT tenant_id, membership_id AS id, auth_version
      FROM humora_app.accept_tenant_invitation(
        ${tokenHash},
        ${email}::citext
      )
    `;
    return accepted[0];
  });
}

export function createBetterAuth(
  database: PrismaClient,
  configuration: BetterAuthConfiguration,
): Auth {
  const options: BetterAuthOptions = {
    appName: 'HUMORA HRMS',
    basePath: '/api/v1/auth',
    baseURL: configuration.baseURL,
    secret: configuration.secret,
    trustedOrigins: [...configuration.trustedOrigins],
    advanced: {
      useSecureCookies: configuration.baseURL.startsWith('https://'),
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: configuration.baseURL.startsWith('https://'),
      },
    },
    database: prismaAdapter(database, { provider: 'postgresql' }),
    session: {
      expiresIn: 30 * 60,
      updateAge: 10 * 60,
      additionalFields: {
        tenantId: { type: 'string', required: true, input: false },
        membershipId: { type: 'string', required: true, input: false },
        authVersion: { type: 'number', required: true, input: false },
        absoluteExpiresAt: { type: 'date', required: true, input: false },
      },
    },
    emailAndPassword: { enabled: false },
    plugins: [
      emailOTP({
        disableSignUp: true,
        allowedAttempts: 3,
        expiresIn: 300,
        storeOTP: 'hashed',
        rateLimit: { window: 300, max: 3 },
        sendVerificationOTP: async ({ email, otp, type }, context) => {
          if (type !== 'sign-in') {
            return;
          }
          const tenantSlug = tenantSlugFromRequest(context);
          if (
            !tenantSlug ||
            !(await mayRequestOtp(
              database,
              email,
              tenantSlug,
              invitationTokenFromRequest(context),
            ))
          ) {
            return;
          }
          await configuration.sendVerificationOTP(email, otp);
        },
      }),
    ],
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => {
            const tenantSlug = bodyString(context, 'tenantSlug');
            if (
              !tenantSlug ||
              !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenantSlug)
            ) {
              throw APIError.from('UNAUTHORIZED', {
                code: 'UNAUTHORIZED',
                message: 'Invalid sign-in details.',
              });
            }

            const user = await database.user.findUnique({
              where: { id: session.userId },
              select: { email: true },
            });
            if (!user) {
              throw APIError.from('UNAUTHORIZED', {
                code: 'UNAUTHORIZED',
                message: 'Invalid sign-in details.',
              });
            }

            const membership = await resolveSessionMembership(
              database,
              session.userId,
              tenantSlug,
              bodyString(context, 'invitationToken'),
              user.email,
            );
            if (!membership) {
              throw APIError.from('UNAUTHORIZED', {
                code: 'UNAUTHORIZED',
                message: 'Invalid sign-in details.',
              });
            }

            const absoluteExpiresAt = new Date(
              Date.now() + 12 * 60 * 60 * 1000,
            );
            return {
              data: {
                tenantId: membership.tenant_id,
                membershipId: membership.id,
                authVersion: membership.auth_version,
                absoluteExpiresAt,
                expiresAt:
                  session.expiresAt > absoluteExpiresAt
                    ? absoluteExpiresAt
                    : session.expiresAt,
              },
            };
          },
        },
        update: {
          before: async (session) => {
            if (!session.id) {
              return false;
            }
            const existing = await database.session.findUnique({
              where: { id: session.id },
              select: { absoluteExpiresAt: true },
            });
            if (
              !existing ||
              existing.absoluteExpiresAt.getTime() <= Date.now()
            ) {
              return false;
            }
            if (
              session.expiresAt instanceof Date &&
              session.expiresAt > existing.absoluteExpiresAt
            ) {
              return { data: { expiresAt: existing.absoluteExpiresAt } };
            }
          },
        },
      },
    },
  };
  return betterAuth(options);
}
