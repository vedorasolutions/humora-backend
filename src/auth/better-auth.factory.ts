import { createHash } from 'node:crypto';
import { prismaAdapter } from '@better-auth/prisma-adapter';
import { APIError, createAuthMiddleware } from 'better-auth/api';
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
  fixedDevelopmentOtp?: boolean;
  sendVerificationOTP: (email: string, otp: string) => Promise<void>;
}

interface TenantMembership {
  tenant_id: string;
  id: string;
  auth_version: number;
}

interface TenantLoginContext {
  membership_count: number;
  tenant_id: string | null;
  tenant_slug: string | null;
  tenant_name: string | null;
  membership_id: string | null;
  auth_version: number | null;
}

interface PlatformPrincipal {
  user_id: string;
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

function bodyHas(context: AuthEndpointContext | null, key: string): boolean {
  const body: unknown = context?.body;
  return isRecord(body) && Object.hasOwn(body, key);
}

function isTenantSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug);
}

function tenantSlugFromRequest(
  context: AuthEndpointContext | null | undefined,
): string | undefined {
  const slug = context?.request?.headers.get('x-humora-tenant')?.trim();
  return slug && isTenantSlug(slug) ? slug : undefined;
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
      AND NOT EXISTS (SELECT 1 FROM humora_app.resolve_platform_login_context(${email}::citext))
  `;
  return rows.length > 0;
}

async function mayRequestOtpByEmail(
  database: PrismaClient,
  email: string,
): Promise<boolean> {
  const user = await database.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (!user) {
    return false;
  }
  const [platformPrincipals, activeMemberships] = await Promise.all([
    database.$queryRaw<PlatformPrincipal[]>`
        SELECT user_id, auth_version
        FROM humora_app.resolve_platform_login_context(${email}::citext)
      `,
    database.$queryRaw<{ eligible: boolean }[]>`
        SELECT humora_app.has_active_tenant_membership(${user.id}) AS eligible
      `,
  ]);
  if (platformPrincipals.length > 0) {
    return false;
  }
  return activeMemberships[0]?.eligible === true;
}

async function resolvePlatformPrincipal(
  database: PrismaClient,
  userId: string,
  email: string,
): Promise<PlatformPrincipal | undefined> {
  const rows = await database.$queryRaw<PlatformPrincipal[]>`
    SELECT user_id, auth_version
    FROM humora_app.resolve_platform_login_context(${email}::citext)
    WHERE user_id = ${userId}
  `;
  return rows[0];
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
        scope: { type: 'string', required: true, input: false },
        tenantId: { type: 'string', required: false, input: false },
        membershipId: { type: 'string', required: false, input: false },
        authVersion: { type: 'number', required: true, input: false },
        absoluteExpiresAt: { type: 'date', required: true, input: false },
      },
    },
    emailAndPassword: { enabled: true, disableSignUp: true },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/email-otp/send-verification-otp') {
          const email = bodyString(ctx, 'email');
          const slug = tenantSlugFromRequest(ctx);
          const invitation = invitationTokenFromRequest(ctx);
          if (
            bodyString(ctx, 'type') !== 'sign-in' ||
            !email ||
            (ctx.request?.headers.has('x-humora-tenant') && !slug) ||
            (invitation && !slug) ||
            ctx.request?.headers.has('x-humora-auth-scope') ||
            !(await (slug
              ? mayRequestOtp(database, email, slug, invitation)
              : mayRequestOtpByEmail(database, email)))
          )
            return ctx.json({ success: true });
        }
        if (ctx.path === '/sign-in/email-otp') {
          const email = bodyString(ctx, 'email');
          const slug = bodyString(ctx, 'tenantSlug');
          const invitation = bodyString(ctx, 'invitationToken');
          if (
            !email ||
            (slug && !isTenantSlug(slug)) ||
            (invitation && !slug) ||
            !(await (slug
              ? mayRequestOtp(database, email, slug, invitation)
              : mayRequestOtpByEmail(database, email)))
          ) {
            throw APIError.from('UNAUTHORIZED', {
              code: 'UNAUTHORIZED',
              message: 'Invalid sign-in details.',
            });
          }
        }
      }),
    },
    plugins: [
      {
        id: 'company-mobile-login',
        async onRequest(request) {
          const path = new URL(request.url).pathname;
          const requesting =
            path === '/api/v1/auth/email-otp/send-verification-otp';
          if (
            request.method !== 'POST' ||
            (!requesting &&
              path !== '/api/v1/auth/sign-in/email-otp' &&
              path !== '/api/v1/auth/sign-in/email')
          )
            return;
          const body: unknown = await request
            .clone()
            .json()
            .catch(() => null);
          if (
            !isRecord(body) ||
            typeof body.email !== 'string' ||
            body.email.includes('@')
          )
            return;
          const identifier = body.email.trim();
          const digits = identifier.replace(/[^0-9]/g, '');
          const tenantSlug = requesting
            ? request.headers.get('x-humora-tenant')
            : body.tenantSlug;
          const rows =
            /^\+?[0-9 ()-]{7,22}$/.test(identifier) && digits.length >= 7
              ? await database.$queryRaw<{ email: string | null }[]>`
                SELECT humora_app.resolve_company_login_email(${digits}, ${typeof tenantSlug === 'string' ? tenantSlug : null}) AS email
              `
              : [];
          const email = rows[0]?.email;
          if (!email)
            return {
              response: Response.json(
                requesting
                  ? { success: true }
                  : { message: 'Invalid sign-in details.' },
                { status: requesting ? 200 : 401 },
              ),
            };
          const headers = new Headers(request.headers);
          headers.delete('content-length');
          return {
            request: new Request(request.url, {
              method: request.method,
              headers,
              body: JSON.stringify({ ...body, email }),
            }),
          };
        },
      },
      emailOTP({
        disableSignUp: true,
        allowedAttempts: 3,
        expiresIn: 300,
        storeOTP: 'hashed',
        rateLimit: {
          window: 300,
          max: configuration.fixedDevelopmentOtp ? 100 : 3,
        },
        generateOTP: ({ type }) =>
          type === 'sign-in' && configuration.fixedDevelopmentOtp
            ? '123456'
            : undefined,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === 'sign-in' && !configuration.fixedDevelopmentOtp) {
            await configuration.sendVerificationOTP(email, otp);
          }
        },
      }),
    ],
    databaseHooks: {
      session: {
        create: {
          before: async (session, context) => {
            const tenantSlug = bodyString(context, 'tenantSlug');
            const invitationToken = bodyString(context, 'invitationToken');
            const hasTenantSlug = bodyHas(context, 'tenantSlug');
            if (bodyHas(context, 'authScope')) {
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

            const absoluteExpiresAt = new Date(
              Date.now() + 12 * 60 * 60 * 1000,
            );
            const expiresAt =
              session.expiresAt > absoluteExpiresAt
                ? absoluteExpiresAt
                : session.expiresAt;

            const platformPrincipal = await resolvePlatformPrincipal(
              database,
              session.userId,
              user.email,
            );
            const passwordSignIn = context?.path === '/sign-in/email';
            if (platformPrincipal) {
              const tenantMembership = await database.$queryRaw<
                { has_membership: boolean }[]
              >`
                SELECT humora_app.has_tenant_membership(
                  ${session.userId}
                ) AS has_membership
              `;
              if (
                !passwordSignIn ||
                context?.request?.headers.get('x-humora-auth-scope') ===
                  'company' ||
                hasTenantSlug ||
                invitationToken ||
                tenantMembership[0]?.has_membership !== false
              ) {
                throw APIError.from('UNAUTHORIZED', {
                  code: 'UNAUTHORIZED',
                  message: 'Invalid sign-in details.',
                });
              }
              return {
                data: {
                  scope: 'PLATFORM',
                  tenantId: null,
                  membershipId: null,
                  authVersion: platformPrincipal.auth_version,
                  absoluteExpiresAt,
                  expiresAt,
                },
              };
            }

            if (
              (passwordSignIn &&
                context?.request?.headers.get('x-humora-auth-scope') !==
                  'company') ||
              (!passwordSignIn && context?.path !== '/sign-in/email-otp') ||
              (passwordSignIn && invitationToken)
            ) {
              throw APIError.from('UNAUTHORIZED', {
                code: 'UNAUTHORIZED',
                message: 'Invalid sign-in details.',
              });
            }

            if (
              (hasTenantSlug && (!tenantSlug || !isTenantSlug(tenantSlug))) ||
              (!hasTenantSlug && invitationToken)
            ) {
              throw APIError.from('UNAUTHORIZED', {
                code: 'UNAUTHORIZED',
                message: 'Invalid sign-in details.',
              });
            }

            if (!tenantSlug) {
              const rows = await database.$queryRaw<TenantLoginContext[]>`
                SELECT membership_count, tenant_id, tenant_slug, tenant_name,
                       membership_id, auth_version
                FROM humora_app.resolve_tenant_sign_in_context(
                  ${session.userId}
                )
              `;
              const signInContext = rows[0];
              if (!signInContext || signInContext.membership_count === 0) {
                throw APIError.from('UNAUTHORIZED', {
                  code: 'UNAUTHORIZED',
                  message: 'Invalid sign-in details.',
                });
              }
              if (signInContext.membership_count === 1) {
                if (
                  !signInContext.tenant_id ||
                  !signInContext.membership_id ||
                  signInContext.auth_version == null
                ) {
                  throw APIError.from('UNAUTHORIZED', {
                    code: 'UNAUTHORIZED',
                    message: 'Invalid sign-in details.',
                  });
                }
                return {
                  data: {
                    scope: 'TENANT',
                    tenantId: signInContext.tenant_id,
                    membershipId: signInContext.membership_id,
                    authVersion: signInContext.auth_version,
                    absoluteExpiresAt,
                    expiresAt,
                  },
                };
              }
              if (signInContext.membership_count > 1) {
                return {
                  data: {
                    scope: 'TENANT_SELECTION',
                    tenantId: null,
                    membershipId: null,
                    authVersion: 1,
                    absoluteExpiresAt,
                    expiresAt,
                  },
                };
              }
              throw APIError.from('UNAUTHORIZED', {
                code: 'UNAUTHORIZED',
                message: 'Invalid sign-in details.',
              });
            }

            const membership = await resolveSessionMembership(
              database,
              session.userId,
              tenantSlug,
              invitationToken,
              user.email,
            );
            if (!membership) {
              throw APIError.from('UNAUTHORIZED', {
                code: 'UNAUTHORIZED',
                message: 'Invalid sign-in details.',
              });
            }

            return {
              data: {
                scope: 'TENANT',
                tenantId: membership.tenant_id,
                membershipId: membership.id,
                authVersion: membership.auth_version,
                absoluteExpiresAt,
                expiresAt,
              },
            };
          },
        },
        update: {
          before: async (session, context) => {
            // Better Auth refreshes sessions by token with a partial update payload.
            const sessionId =
              session.id ?? context?.context.session?.session.id;
            if (!sessionId) {
              return false;
            }
            const existing = await database.session.findUnique({
              where: { id: sessionId },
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
