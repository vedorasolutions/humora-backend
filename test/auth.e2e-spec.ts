import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  Controller,
  Get,
  INestApplication,
  Module,
  Req,
  UnauthorizedException,
  ValidationPipe,
  UseGuards,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import type { AuthenticatedRequest } from '../src/auth/auth-context.js';
import { AuthGuard } from '../src/auth/auth.guard.js';
import { AuthModule } from '../src/auth/auth.module.js';
import { AuthService } from '../src/auth/auth.service.js';
import { registerAuthHandler } from '../src/auth/auth-handler.js';
import { MailService } from '../src/auth/mail.service.js';
import { PermissionGuard } from '../src/auth/permission.guard.js';
import { RequireTenantPermission } from '../src/auth/permission.decorator.js';
import { verifyPeople } from './people-checks.js';
import { verifyOrganization } from './organization-checks.js';
import { DatabaseService } from '../src/database/database.service.js';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const migrationEnvironment = dotenv.parse(
  await readFile(join(backendDirectory, '.env')),
);
if (!migrationEnvironment.MIGRATION_DATABASE_URL) {
  throw new Error('MIGRATION_DATABASE_URL is required for end-to-end tests.');
}
const migrationUrl = new URL(migrationEnvironment.MIGRATION_DATABASE_URL);
migrationUrl.pathname = '/humora_test';

const inviterId = `auth_inviter_${randomUUID()}`;
const platformAdminId = `auth_platform_admin_${randomUUID()}`;
const platformAdminEmail = `platform-${randomUUID()}@example.invalid`;
const mixedPlatformAdminId = `auth_mixed_platform_admin_${randomUUID()}`;
const mixedPlatformAdminEmail = `mixed-platform-${randomUUID()}@example.invalid`;
const activeUserId = `auth_active_${randomUUID()}`;
const invitedUserId = `auth_invited_${randomUUID()}`;
const managerUserId = `auth_manager_${randomUUID()}`;
const activeTenantId = randomUUID();
const invitedTenantId = randomUUID();
const noAdminTenantId = randomUUID();
const secondActiveTenantId = randomUUID();
const activeMembershipId = `auth_membership_${randomUUID()}`;
const invitedMembershipId = `auth_membership_${randomUUID()}`;
const managerMembershipId = `auth_membership_${randomUUID()}`;
const secondActiveMembershipId = `auth_membership_${randomUUID()}`;
const mixedPlatformMembershipId = `auth_membership_${randomUUID()}`;
const activeRoleId = `auth_role_${randomUUID()}`;
const activeBranchId = randomUUID();
const managerBranchId = randomUUID();
const invitedBranchId = randomUUID();
const secondActiveTenantSlug = `auth-${randomUUID().slice(0, 8)}`;
const activeEmail = `auth-${randomUUID()}@example.invalid`;
const invitedEmail = `auth-${randomUUID()}@example.invalid`;
const managerEmail = `auth-${randomUUID()}@example.invalid`;
const issuedEmail = `auth-${randomUUID()}@example.invalid`;
const platformInviteEmail = `platform-invite-${randomUUID()}@example.invalid`;
const initialAdminEmail = `initial-admin-${randomUUID()}@example.invalid`;
const activeTenantSlug = `auth-${randomUUID().slice(0, 8)}`;
const invitedTenantSlug = `auth-${randomUUID().slice(0, 8)}`;
const noAdminTenantSlug = `auth-${randomUUID().slice(0, 8)}`;
const invitationToken = randomBytes(32).toString('base64url');
const invitationTokenHash = createHash('sha256')
  .update(invitationToken)
  .digest('hex');
let app: INestApplication<App> | undefined;
let migrationPool: Pool | undefined;
const createdCompanyIds: string[] = [];
const createdCompanyAdminEmails: string[] = [];

@Controller('auth-test')
@UseGuards(AuthGuard, PermissionGuard)
class AuthTestController {
  constructor(private readonly database: DatabaseService) {}

  @Get('members')
  @RequireTenantPermission('tenant.members.read')
  getMembers(@Req() request: AuthenticatedRequest) {
    const principal = request.authContext;
    return {
      tenantId: principal?.scope === 'TENANT' ? principal.tenantId : null,
    };
  }

  @Get('context')
  getContext(@Req() request: AuthenticatedRequest) {
    const principal = request.authContext;
    return {
      tenantId: principal?.scope === 'TENANT' ? principal.tenantId : null,
    };
  }

  @Get('tenant-settings')
  @RequireTenantPermission('tenant.settings.read')
  getTenantSettings(@Req() request: AuthenticatedRequest) {
    const principal = request.authContext;
    const tenantId =
      principal?.scope === 'TENANT' ? principal.tenantId : undefined;
    if (!tenantId) {
      throw new UnauthorizedException();
    }
    return this.database.withTenant(tenantId, (transaction) =>
      transaction.tenantSetting.findMany({
        select: { key: true, value: true },
      }),
    );
  }

  @Get('settings')
  @RequireTenantPermission('tenant.settings.update')
  getSettings() {
    return { status: 'ok' };
  }
}

@Module({
  imports: [AuthModule],
  controllers: [AuthTestController],
})
class AuthTestModule {}

const sentOtpEmails: Array<{ email: string; otp: string }> = [];
const sentInvitations: Array<{
  email: string;
  tenantSlug: string;
  invitationToken: string;
}> = [];
const mockMailService = {
  sendSignInCode: vi.fn(async (email: string, otp: string) => {
    sentOtpEmails.push({ email: email.toLowerCase(), otp });
  }),
  sendInvitation: vi.fn(
    async (email: string, tenantSlug: string, token: string) => {
      sentInvitations.push({
        email: email.toLowerCase(),
        tenantSlug,
        invitationToken: token,
      });
    },
  ),
};

async function seedFixtures(): Promise<void> {
  if (!migrationPool) {
    throw new Error('The migration pool has not been initialized.');
  }
  await migrationPool.query('BEGIN');
  try {
    for (const [id, email, name] of [
      [
        inviterId,
        `inviter-${randomUUID()}@example.invalid`,
        'Auth test inviter',
      ],
      [activeUserId, activeEmail, 'Auth test active user'],
      [invitedUserId, invitedEmail, 'Auth test invited user'],
      [managerUserId, managerEmail, 'Auth test manager'],
      [platformAdminId, platformAdminEmail, 'Auth test platform admin'],
      [
        mixedPlatformAdminId,
        mixedPlatformAdminEmail,
        'Auth test mixed platform admin',
      ],
    ]) {
      await migrationPool.query(
        `INSERT INTO public.users
           (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, $2, $3, false, statement_timestamp(), statement_timestamp())`,
        [id, name, email],
      );
    }

    await migrationPool.query(
      `INSERT INTO public.system_administrators
         (user_id, status, auth_version, created_at, updated_at)
       VALUES
         ($1, 'ACTIVE', 1, statement_timestamp(), statement_timestamp()),
         ($2, 'ACTIVE', 1, statement_timestamp(), statement_timestamp())`,
      [platformAdminId, mixedPlatformAdminId],
    );
    await migrationPool.query(
      `INSERT INTO public.system_role_assignments
         (user_id, role_id, granted_by_user_id, created_at)
       VALUES
         ($1, 'system_platform_admin', $1, statement_timestamp()),
         ($2, 'system_platform_admin', $2, statement_timestamp())`,
      [platformAdminId, mixedPlatformAdminId],
    );

    await migrationPool.query(
      `INSERT INTO public.tenants
         (id, slug, name, status, created_at, updated_at)
       VALUES
         ($1, $2, 'Auth active fixture', 'ACTIVE', statement_timestamp(), statement_timestamp()),
         ($3, $4, 'Auth invitation fixture', 'ACTIVE', statement_timestamp(), statement_timestamp()),
         ($5, $6, 'Auth company without admin', 'ACTIVE', statement_timestamp(), statement_timestamp()),
         ($7, $8, 'Auth second fixture', 'ACTIVE', statement_timestamp(), statement_timestamp())`,
      [
        activeTenantId,
        activeTenantSlug,
        invitedTenantId,
        invitedTenantSlug,
        noAdminTenantId,
        noAdminTenantSlug,
        secondActiveTenantId,
        secondActiveTenantSlug,
      ],
    );
    await migrationPool.query(
      `INSERT INTO public.branches
         (id, tenant_id, code, name, status, created_at, updated_at)
       VALUES
         ($1, $2, 'ACTIVE', 'Active fixture branch', 'ACTIVE', statement_timestamp(), statement_timestamp()),
         ($3, $2, 'MANAGER', 'Manager fixture branch', 'ACTIVE', statement_timestamp(), statement_timestamp()),
         ($4, $5, 'INVITED', 'Invitation fixture branch', 'ACTIVE', statement_timestamp(), statement_timestamp())`,
      [
        activeBranchId,
        activeTenantId,
        managerBranchId,
        invitedBranchId,
        invitedTenantId,
      ],
    );
    await migrationPool.query(
      `INSERT INTO public.tenant_memberships
         (id, tenant_id, user_id, status, auth_version, created_at, updated_at)
       VALUES
         ($1, $2, $3, 'ACTIVE', 4, statement_timestamp(), statement_timestamp()),
         ($4, $5, $6, 'INVITED', 1, statement_timestamp(), statement_timestamp()),
         ($7, $2, $8, 'ACTIVE', 1, statement_timestamp(), statement_timestamp()),
         ($9, $10, $3, 'ACTIVE', 2, statement_timestamp(), statement_timestamp()),
         ($11, $2, $12, 'ACTIVE', 1, statement_timestamp(), statement_timestamp())`,
      [
        activeMembershipId,
        activeTenantId,
        activeUserId,
        invitedMembershipId,
        invitedTenantId,
        invitedUserId,
        managerMembershipId,
        managerUserId,
        secondActiveMembershipId,
        secondActiveTenantId,
        mixedPlatformMembershipId,
        mixedPlatformAdminId,
      ],
    );
    await migrationPool.query(
      `INSERT INTO public.tenant_invitations
         (id, tenant_id, membership_id, email, token_hash, status,
          invited_by_user_id, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'PENDING', $6,
               statement_timestamp() + interval '1 hour',
               statement_timestamp(), statement_timestamp())`,
      [
        `auth_invitation_${randomUUID()}`,
        invitedTenantId,
        invitedMembershipId,
        invitedEmail,
        invitationTokenHash,
        inviterId,
      ],
    );
    await migrationPool.query(
      `INSERT INTO public.tenant_roles
         (id, tenant_id, code, name, is_system, created_at, updated_at)
       VALUES ($1, $2, 'AUTH_E2E', 'Auth e2e role', false,
               statement_timestamp(), statement_timestamp())`,
      [activeRoleId, activeTenantId],
    );
    await migrationPool.query(
      `INSERT INTO public.tenant_role_permissions
         (tenant_id, role_id, permission_code, permission_scope, created_at)
       SELECT $1, $2, permission, 'TENANT', statement_timestamp()
       FROM unnest($3::text[]) AS permission`,
      [
        activeTenantId,
        activeRoleId,
        [
          'tenant.members.read',
          'tenant.members.read_all',
          'tenant.members.invite',
          'tenant.members.update',
          'tenant.members.revoke',
          'tenant.settings.read',
          'tenant.roles.read',
          'tenant.roles.manage',
          'tenant.branches.read',
          'tenant.branches.manage',
        ],
      ],
    );
    const managerRole = await migrationPool.query<{ id: string }>(
      `SELECT id FROM public.tenant_roles
       WHERE tenant_id = $1 AND code = 'MANAGER'`,
      [activeTenantId],
    );
    const managerRoleId: string | undefined = managerRole.rows[0]?.id;
    if (!managerRoleId) {
      throw new Error('The default Manager role was not provisioned.');
    }
    await migrationPool.query(
      `INSERT INTO public.tenant_settings
         (tenant_id, key, value, created_at, updated_at)
       VALUES
         ($1, 'auth-e2e', '{"scope":"active"}'::jsonb, statement_timestamp(), statement_timestamp()),
         ($2, 'auth-e2e', '{"scope":"invited"}'::jsonb, statement_timestamp(), statement_timestamp())`,
      [activeTenantId, invitedTenantId],
    );
    await migrationPool.query(
      `INSERT INTO public.tenant_membership_roles
         (tenant_id, membership_id, role_id, assigned_by_user_id, assigned_at)
       VALUES ($1, $2, $3, $4, statement_timestamp())`,
      [activeTenantId, activeMembershipId, activeRoleId, activeUserId],
    );
    await migrationPool.query(
      `INSERT INTO public.tenant_membership_roles
         (tenant_id, membership_id, role_id, assigned_by_user_id, assigned_at)
       VALUES ($1, $2, $3, $4, statement_timestamp())`,
      [activeTenantId, managerMembershipId, managerRoleId, managerUserId],
    );
    await migrationPool.query(
      `INSERT INTO public.tenant_membership_branches
         (tenant_id, membership_id, branch_id, assigned_by_user_id, assigned_at)
       VALUES
         ($1, $2, $3, $4, statement_timestamp()),
         ($1, $5, $6, $7, statement_timestamp()),
         ($8, $9, $10, $4, statement_timestamp())`,
      [
        activeTenantId,
        activeMembershipId,
        activeBranchId,
        activeUserId,
        managerMembershipId,
        managerBranchId,
        managerUserId,
        invitedTenantId,
        invitedMembershipId,
        invitedBranchId,
      ],
    );
    await migrationPool.query('COMMIT');
  } catch (error) {
    await migrationPool.query('ROLLBACK');
    throw error;
  }
}

async function readOtp(email: string): Promise<string> {
  const normalizedEmail = email.toLowerCase();
  const match = [...sentOtpEmails]
    .reverse()
    .find((entry) => entry.email === normalizedEmail);
  if (!match) {
    throw new Error(`No test OTP email was captured for ${email}.`);
  }
  return match.otp;
}

async function readInvitationToken(email: string): Promise<string> {
  const normalizedEmail = email.toLowerCase();
  const match = [...sentInvitations]
    .reverse()
    .find((entry) => entry.email === normalizedEmail);
  if (!match) {
    throw new Error(`No test invitation email was captured for ${email}.`);
  }
  return match.invitationToken;
}

async function requestOtp(
  email: string,
  tenantSlug?: string,
  token?: string,
): Promise<void> {
  if (!app) {
    throw new Error('The test application has not been initialized.');
  }
  const otpRequest = request(app.getHttpServer())
    .post('/api/v1/auth/email-otp/send-verification-otp')
    .set('Origin', 'http://localhost:3000');
  if (tenantSlug) {
    otpRequest.set('x-humora-tenant', tenantSlug);
  }
  if (token) {
    otpRequest.set('x-humora-invitation', token);
  }
  await otpRequest.send({ email, type: 'sign-in' }).expect(200, {
    success: true,
  });
}

async function signIn(
  email: string,
  otp: string,
  tenantSlug?: string,
  token?: string,
) {
  if (!app) {
    throw new Error('The test application has not been initialized.');
  }
  const payload: Record<string, string> = { email, otp };
  if (tenantSlug) {
    payload.tenantSlug = tenantSlug;
  }
  if (token) {
    payload.invitationToken = token;
  }
  return request(app.getHttpServer())
    .post('/api/v1/auth/sign-in/email-otp')
    .set('Origin', 'http://localhost:3000')
    .send(payload)
    .expect(200);
}

function sessionCookieHeader(response: {
  headers: Record<string, unknown>;
}): string {
  const cookies = response.headers['set-cookie'];
  if (
    !Array.isArray(cookies) ||
    !cookies.every((cookie) => typeof cookie === 'string')
  ) {
    throw new Error('Better Auth did not set a session cookie.');
  }
  return cookies.map((cookie) => cookie.split(';', 1)[0]).join('; ');
}

beforeAll(async () => {
  migrationPool = new Pool({
    connectionString: migrationUrl.toString(),
    max: 1,
    connectionTimeoutMillis: 5_000,
    application_name: 'humora-auth-e2e-fixtures',
  });
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule, AuthTestModule],
  })
    .overrideProvider(MailService)
    .useValue(mockMailService)
    .compile();
  app = moduleFixture.createNestApplication({ bodyParser: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  registerAuthHandler(app, app.get(AuthService).auth);
  await app.init();
  await seedFixtures();
});

afterAll(async () => {
  if (app) {
    await app.close();
  }
  if (migrationPool) {
    await migrationPool.query('BEGIN');
    try {
      const users = await migrationPool.query<{ id: string }>(
        `SELECT id FROM public.users
         WHERE id = ANY($1::text[]) OR email = ANY($2::citext[])`,
        [
          [inviterId, platformAdminId, mixedPlatformAdminId],
          [
            activeEmail,
            invitedEmail,
            managerEmail,
            issuedEmail,
            platformAdminEmail,
            mixedPlatformAdminEmail,
            platformInviteEmail,
            initialAdminEmail,
            ...createdCompanyAdminEmails,
          ],
        ],
      );
      const userIds = users.rows.map((row) => row.id);
      await migrationPool.query(
        `DELETE FROM public.system_audit_events
         WHERE actor_user_id = ANY($1::text[])
            OR target_tenant_id = ANY($2::uuid[])`,
        [userIds, createdCompanyIds],
      );
      await migrationPool.query(
        'DELETE FROM public.sessions WHERE user_id = ANY($1::text[])',
        [userIds],
      );
      await migrationPool.query(
        'DELETE FROM public.verifications WHERE identifier LIKE ANY($1::text[])',
        [
          [
            `%${activeEmail}%`,
            `%${invitedEmail}%`,
            `%${managerEmail}%`,
            `%${issuedEmail}%`,
            `%${platformAdminEmail}%`,
            `%${mixedPlatformAdminEmail}%`,
            `%${platformInviteEmail}%`,
            `%${initialAdminEmail}%`,
            ...createdCompanyAdminEmails.map((email) => `%${email}%`),
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.system_role_assignments WHERE user_id = ANY($1::text[])',
        [userIds],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_invitations WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_audit_events WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.system_administrators WHERE user_id = ANY($1::text[])',
        [userIds],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_membership_branches WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_membership_roles WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_settings WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_role_permissions WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_memberships WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_roles WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.branches WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenant_profiles WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.tenants WHERE id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            invitedTenantId,
            noAdminTenantId,
            secondActiveTenantId,
            ...createdCompanyIds,
          ],
        ],
      );
      await migrationPool.query(
        'DELETE FROM public.users WHERE id = ANY($1::text[])',
        [userIds],
      );
      await migrationPool.query('COMMIT');
    } catch (error) {
      await migrationPool.query('ROLLBACK');
      throw error;
    } finally {
      await migrationPool.end();
    }
  }
});

describe('Tenant-bound Better Auth OTP', () => {
  it('binds a sign-in session to the selected active membership', async () => {
    await requestOtp(activeEmail, activeTenantSlug);
    const otp = await readOtp(activeEmail);
    const response = await signIn(activeEmail, otp, activeTenantSlug);
    expect(response.body.user.email).toBe(activeEmail);

    const cookies = response.headers['set-cookie'];
    if (!Array.isArray(cookies)) {
      throw new Error('Better Auth did not set a session cookie.');
    }
    const cookieHeader = cookies
      .map((cookie) => cookie.split(';', 1)[0])
      .join('; ');
    const sessionResponse = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', cookieHeader)
      .expect(200);
    expect(sessionResponse.body.session.tenantId).toBe(activeTenantId);
    expect(sessionResponse.body.session.membershipId).toBe(activeMembershipId);
    expect(sessionResponse.body.session.authVersion).toBe(4);

    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/members')
      .set('Cookie', cookieHeader)
      .expect(200, { tenantId: activeTenantId });
    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/settings')
      .set('Cookie', cookieHeader)
      .expect(403);
    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/tenant-settings')
      .set('Cookie', cookieHeader)
      .expect(200, [{ key: 'auth-e2e', value: { scope: 'active' } }]);
    await request(app!.getHttpServer())
      .get('/api/v1/platform-admin/companies')
      .set('Cookie', cookieHeader)
      .expect(403);

    const rolesResponse = await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/roles')
      .set('Cookie', cookieHeader)
      .expect(200);
    expect(
      rolesResponse.body.map((role: { code: string }) => role.code),
    ).toEqual(
      expect.arrayContaining([
        'TENANT_ADMIN',
        'HR_ADMIN',
        'MANAGER',
        'EMPLOYEE',
      ]),
    );
    const adminBranches = await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/branches')
      .set('Cookie', cookieHeader)
      .expect(200);
    expect(
      adminBranches.body.map((branch: { id: string }) => branch.id),
    ).toEqual(expect.arrayContaining([activeBranchId, managerBranchId]));

    await requestOtp(managerEmail, activeTenantSlug);
    const managerOtp = await readOtp(managerEmail);
    const managerSignIn = await signIn(
      managerEmail,
      managerOtp,
      activeTenantSlug,
    );
    const managerCookie = sessionCookieHeader(managerSignIn);
    await request(app!.getHttpServer())
      .get('/api/v1/organization/departments')
      .set('Cookie', managerCookie)
      .expect(403);
    await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/branches/manage')
      .set('Cookie', managerCookie)
      .expect(403);
    const managerBranches = await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/branches')
      .set('Cookie', managerCookie)
      .expect(200);
    expect(
      managerBranches.body.map((branch: { id: string }) => branch.id),
    ).toEqual([managerBranchId]);
    const workspace = await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/context')
      .set('Cookie', managerCookie)
      .expect(200);
    expect(workspace.body).toMatchObject({
      companyName: expect.any(String),
      permissions: expect.arrayContaining(['tenant.members.read']),
    });
    expect(workspace.body.permissions).not.toContain('tenant.members.read_all');

    const managerMembers = await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/members')
      .set('Cookie', managerCookie)
      .expect(200);
    expect(
      managerMembers.body.map((member: { id: string }) => member.id),
    ).toEqual([managerMembershipId]);
    await request(app!.getHttpServer())
      .post('/api/v1/tenant-admin/roles')
      .set('Cookie', managerCookie)
      .send({
        code: 'MANAGER_ESCALATION',
        name: 'Manager escalation',
        permissionCodes: ['tenant.members.read'],
      })
      .expect(403);

    const stored = await migrationPool!.query(
      `SELECT tenant_id, membership_id, auth_version,
              expires_at <= absolute_expires_at AS bounded
       FROM public.sessions WHERE id = $1 AND user_id = $2`,
      [sessionResponse.body.session.id, activeUserId],
    );
    expect(stored.rows).toEqual([
      {
        tenant_id: activeTenantId,
        membership_id: activeMembershipId,
        auth_version: 4,
        bounded: true,
      },
    ]);
    await migrationPool!.query(
      'UPDATE public.tenant_memberships SET auth_version = auth_version + 1 WHERE id = $1',
      [activeMembershipId],
    );
    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/members')
      .set('Cookie', cookieHeader)
      .expect(401);
  });

  it('signs into a sole active company using only the email address', async () => {
    await requestOtp(managerEmail);
    const otp = await readOtp(managerEmail);
    const signInResponse = await signIn(managerEmail, otp);
    const cookie = sessionCookieHeader(signInResponse);

    const session = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Cookie', cookie)
      .expect(200);
    expect(session.body.session).toMatchObject({
      scope: 'TENANT',
      tenantId: activeTenantId,
      membershipId: managerMembershipId,
    });
  });

  it('requires a verified email before listing and selecting multiple companies', async () => {
    const unknownEmail = `unknown-${randomUUID()}@example.invalid`;
    const sentCount = sentOtpEmails.length;
    await requestOtp(unknownEmail);
    expect(sentOtpEmails).toHaveLength(sentCount);

    await requestOtp(activeEmail);
    const otp = await readOtp(activeEmail);
    const signInResponse = await signIn(activeEmail, otp);
    const cookie = sessionCookieHeader(signInResponse);
    const session = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Cookie', cookie)
      .expect(200);
    expect(session.body.session).toMatchObject({
      scope: 'TENANT_SELECTION',
      tenantId: null,
      membershipId: null,
    });

    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/context')
      .set('Cookie', cookie)
      .expect(401);
    await request(app!.getHttpServer())
      .get('/api/v1/auth/tenant-selection/options')
      .expect(401);

    const options = await request(app!.getHttpServer())
      .get('/api/v1/auth/tenant-selection/options')
      .set('Cookie', cookie)
      .expect(200);
    expect(options.body).toEqual([
      {
        id: activeTenantId,
        slug: activeTenantSlug,
        name: 'Auth active fixture',
      },
      {
        id: secondActiveTenantId,
        slug: secondActiveTenantSlug,
        name: 'Auth second fixture',
      },
    ]);

    await request(app!.getHttpServer())
      .post('/api/v1/auth/tenant-selection')
      .set('Cookie', cookie)
      .send({ tenantId: noAdminTenantId })
      .expect(403);
    await request(app!.getHttpServer())
      .post('/api/v1/auth/tenant-selection')
      .set('Cookie', cookie)
      .send({ tenantId: secondActiveTenantId })
      .expect(201, { success: true });

    const selectedSession = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Cookie', cookie)
      .expect(200);
    expect(selectedSession.body.session).toMatchObject({
      scope: 'TENANT',
      tenantId: secondActiveTenantId,
      membershipId: secondActiveMembershipId,
      authVersion: 2,
    });
    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/context')
      .set('Cookie', cookie)
      .expect(200, { tenantId: secondActiveTenantId });
    await request(app!.getHttpServer())
      .get('/api/v1/auth/tenant-selection/options')
      .set('Cookie', cookie)
      .expect(401);
  });

  it('creates companies, sends invitations, and isolates platform sessions', async () => {
    const sentCount = sentOtpEmails.length;
    await requestOtp(mixedPlatformAdminEmail);
    expect(sentOtpEmails).toHaveLength(sentCount);

    await requestOtp(platformAdminEmail);
    const platformOtp = await readOtp(platformAdminEmail);
    const platformSignIn = await signIn(platformAdminEmail, platformOtp);
    const platformCookie = sessionCookieHeader(platformSignIn);
    const session = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Cookie', platformCookie)
      .expect(200);
    expect(session.body.session).toMatchObject({
      scope: 'PLATFORM',
      tenantId: null,
      membershipId: null,
    });

    await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/roles')
      .set('Cookie', platformCookie)
      .expect(403);
    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/tenant-settings')
      .set('Cookie', platformCookie)
      .expect(403);

    createdCompanyAdminEmails.push(platformInviteEmail);
    const created = await request(app!.getHttpServer())
      .post('/api/v1/platform-admin/companies')
      .set('Cookie', platformCookie)
      .send({
        companyName: 'Platform Test Company',
        adminName: 'Platform Invite User',
        adminEmail: platformInviteEmail,
      })
      .expect(201);
    const companyId = created.body.id as string;
    const tenantSlug = created.body.slug as string;
    createdCompanyIds.push(companyId);
    expect(tenantSlug).toMatch(/^platform-test-company-[0-9a-f]{8}$/);
    expect(created.body.status).toBe('ACTIVE');
    expect(created.body.invitationSent).toBe(true);

    const companyRows = await request(app!.getHttpServer())
      .get('/api/v1/platform-admin/companies')
      .set('Cookie', platformCookie)
      .expect(200);
    const listedCompany = companyRows.body.find(
      (company: { id: string }) => company.id === companyId,
    );
    expect(listedCompany).toMatchObject({
      id: companyId,
      slug: tenantSlug,
      adminEmail: platformInviteEmail,
      adminMembershipStatus: 'INVITED',
    });
    expect(listedCompany.pendingInvitationId).toBeTruthy();

    const provisioned = await migrationPool!.query(
      `SELECT tenant.status,
              membership.status AS membership_status,
              invitation.status AS invitation_status,
              count(DISTINCT role.id)::int AS role_count
       FROM public.tenants AS tenant
       JOIN public.tenant_memberships AS membership
         ON membership.tenant_id = tenant.id
       JOIN public.tenant_membership_roles AS assignment
         ON assignment.tenant_id = membership.tenant_id
        AND assignment.membership_id = membership.id
       JOIN public.tenant_roles AS role
         ON role.tenant_id = assignment.tenant_id
        AND role.id = assignment.role_id
       JOIN public.tenant_invitations AS invitation
         ON invitation.tenant_id = membership.tenant_id
        AND invitation.membership_id = membership.id
       WHERE tenant.id = $1 AND role.code = 'TENANT_ADMIN'
       GROUP BY tenant.status, membership.status, invitation.status`,
      [companyId],
    );
    expect(provisioned.rows).toEqual([
      {
        status: 'ACTIVE',
        membership_status: 'INVITED',
        invitation_status: 'PENDING',
        role_count: 1,
      },
    ]);
    const defaultRoles = await migrationPool!.query(
      'SELECT count(*)::int AS count FROM public.tenant_roles WHERE tenant_id = $1',
      [companyId],
    );
    expect(defaultRoles.rows[0].count).toBe(4);

    const initialToken = await readInvitationToken(platformInviteEmail);
    const suspended = await request(app!.getHttpServer())
      .patch(`/api/v1/platform-admin/companies/${companyId}/status`)
      .set('Cookie', platformCookie)
      .send({ status: 'SUSPENDED' })
      .expect(200);
    expect(suspended.body.status).toBe('SUSPENDED');
    const headers = {
      'x-humora-company': companyId,
      'x-humora-session': String(session.body.session.id),
    };
    const managed = (id: string) =>
      request(app!.getHttpServer())
        .get('/api/v1/tenant-admin/context')
        .set('Cookie', platformCookie)
        .set({ ...headers, 'x-humora-company': id });
    expect((await managed(companyId).expect(200)).body.companyStatus).toBe(
      'SUSPENDED',
    );
    await managed(randomUUID()).expect(403);
    await managed(companyId).set('x-humora-session', 'expired').expect(403);
    await request(app!.getHttpServer())
      .patch(`/api/v1/platform-admin/companies/${companyId}/status`)
      .set('Cookie', platformCookie)
      .send({ status: 'ACTIVE' })
      .expect(200);

    await request(app!.getHttpServer())
      .post(`/api/v1/platform-admin/companies/${companyId}/resend-invitation`)
      .set('Cookie', platformCookie)
      .expect(201);
    const replacementToken = await readInvitationToken(platformInviteEmail);
    expect(replacementToken).not.toBe(initialToken);

    const replacementTokenHash = createHash('sha256')
      .update(replacementToken)
      .digest('hex');
    const storedInvitation = await migrationPool!.query(
      'SELECT token_hash FROM public.tenant_invitations WHERE tenant_id = $1',
      [companyId],
    );
    expect(storedInvitation.rows[0].token_hash.trim()).toBe(
      replacementTokenHash,
    );

    const otpCountBeforeStaleLink = sentOtpEmails.length;
    await requestOtp(platformInviteEmail, tenantSlug, initialToken);
    expect(sentOtpEmails).toHaveLength(otpCountBeforeStaleLink);
    await requestOtp(platformInviteEmail, tenantSlug, replacementToken);
    const invitedOtp = await readOtp(platformInviteEmail);
    const invitedSignIn = await signIn(
      platformInviteEmail,
      invitedOtp,
      tenantSlug,
      replacementToken,
    );
    const tenantCookie = sessionCookieHeader(invitedSignIn);
    const tenantSession = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Cookie', tenantCookie)
      .expect(200);
    expect(tenantSession.body.session).toMatchObject({
      scope: 'TENANT',
      tenantId: companyId,
    });
    await request(app!.getHttpServer())
      .get('/api/v1/platform-admin/companies')
      .set('Cookie', tenantCookie)
      .expect(403);
    await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/roles')
      .set('Cookie', tenantCookie)
      .expect(200);

    await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/context')
      .set('Cookie', tenantCookie)
      .set({
        ...headers,
        'x-humora-company': activeTenantId,
        'x-humora-session': String(tenantSession.body.session.id),
      })
      .expect(403);
    const { verifyRelease } = await import('./release-checks.js');
    await verifyRelease(
      app!.getHttpServer(),
      tenantCookie,
      platformCookie,
      headers,
      companyId,
      migrationPool!,
      async (email) => {
        createdCompanyAdminEmails.push(email);
        const token = await readInvitationToken(email);
        await requestOtp(email, tenantSlug, token);
        return sessionCookieHeader(
          await signIn(email, await readOtp(email), tenantSlug, token),
        );
      },
    );
    const audit = await migrationPool!.query(
      'SELECT actor_user_id,actor_membership_id FROM public.tenant_audit_events WHERE tenant_id=$1 AND platform_actor_id=$2',
      [companyId, platformAdminId],
    );
    expect(audit.rows).toContainEqual({
      actor_user_id: platformAdminId,
      actor_membership_id: null,
    });
    const input = { name: 'Temporary', code: 'TMP', active: true };
    const department = await request(app!.getHttpServer())
      .post('/api/v1/organization/departments')
      .set('Cookie', platformCookie)
      .set(headers)
      .send(input)
      .expect(201);
    const path =
      '/api/v1/organization/departments/' + String(department.body.id);
    await managed(activeTenantId).expect(200);
    await request(app!.getHttpServer())
      .delete(path)
      .set('Cookie', platformCookie)
      .set({ ...headers, 'x-humora-company': activeTenantId })
      .expect(404);
    await request(app!.getHttpServer())
      .put(path)
      .set('Cookie', platformCookie)
      .set(headers)
      .send({ ...input, active: false })
      .expect(200);
    await request(app!.getHttpServer())
      .delete(path)
      .set('Cookie', platformCookie)
      .set(headers)
      .expect(200);
    await request(app!.getHttpServer())
      .post('/api/v1/tenant-admin/branches')
      .set('Cookie', platformCookie)
      .set({ ...headers, 'x-humora-session': 'stale' })
      .send({ name: 'Stale', code: 'STALE' })
      .expect(403);
    await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/branches')
      .set('Cookie', platformCookie)
      .set({ ...headers, 'x-humora-company': activeTenantId })
      .expect(200)
      .expect((res) => {
        expect(res.text).not.toContain('Central');
      });
    await managed(companyId).expect(200);
    createdCompanyAdminEmails.push(initialAdminEmail);
    await request(app!.getHttpServer())
      .post(`/api/v1/platform-admin/companies/${noAdminTenantId}/invitations`)
      .set('Cookie', platformCookie)
      .send({
        adminName: 'Initial Tenant Admin',
        adminEmail: initialAdminEmail,
      })
      .expect(201);
    const initialAdminToken = await readInvitationToken(initialAdminEmail);
    await requestOtp(initialAdminEmail, noAdminTenantSlug, initialAdminToken);
    const initialAdminOtp = await readOtp(initialAdminEmail);
    const initialAdminSignIn = await signIn(
      initialAdminEmail,
      initialAdminOtp,
      noAdminTenantSlug,
      initialAdminToken,
    );
    const initialAdminCookie = sessionCookieHeader(initialAdminSignIn);
    await verifyOrganization(
      app!.getHttpServer(),
      initialAdminCookie,
      app!.get(DatabaseService),
      noAdminTenantId,
      activeTenantId,
      activeBranchId,
    );
    const employeeEmail = `employee-${randomUUID()}@example.invalid`;
    createdCompanyAdminEmails.push(employeeEmail);
    await verifyPeople(
      app!.getHttpServer(),
      initialAdminCookie,
      app!.get(DatabaseService),
      migrationPool!,
      noAdminTenantId,
      activeTenantId,
      activeBranchId,
      employeeEmail,
      async () => {
        const token = await readInvitationToken(employeeEmail);
        await requestOtp(employeeEmail, noAdminTenantSlug, token);
        const otp = await readOtp(employeeEmail);
        return sessionCookieHeader(
          await signIn(employeeEmail, otp, noAdminTenantSlug, token),
        );
      },
    );
    const initialAdminSession = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Cookie', initialAdminCookie)
      .expect(200);
    expect(initialAdminSession.body.session).toMatchObject({
      scope: 'TENANT',
      tenantId: noAdminTenantId,
    });

    await request(app!.getHttpServer())
      .patch(`/api/v1/platform-admin/companies/${companyId}/status`)
      .set('Cookie', platformCookie)
      .send({ status: 'SUSPENDED' })
      .expect(200);
    await request(app!.getHttpServer())
      .get('/api/v1/tenant-admin/roles')
      .set('Cookie', tenantCookie)
      .expect(401);
    await request(app!.getHttpServer())
      .patch(`/api/v1/platform-admin/companies/${companyId}/status`)
      .set('Cookie', platformCookie)
      .send({ status: 'ACTIVE' })
      .expect(200);
    await request(app!.getHttpServer())
      .post('/api/v1/auth/sign-out')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', platformCookie)
      .expect(200);
    await managed(companyId).expect(401);

    await requestOtp(platformAdminEmail);
    const fresh = sessionCookieHeader(
      await signIn(platformAdminEmail, await readOtp(platformAdminEmail)),
    );
    const freshSession = await request(app!.getHttpServer())
      .get('/api/v1/auth/get-session')
      .set('Cookie', fresh)
      .expect(200);
    const freshId = String(freshSession.body.session.id);
    await managed(companyId).set('Cookie', fresh).expect(403);
    await managed(companyId)
      .set('Cookie', fresh)
      .set('x-humora-session', freshId)
      .expect(200);
    await migrationPool!.query(
      "UPDATE public.sessions SET expires_at=now() - interval '1 second' WHERE id=$1",
      [freshId],
    );
    await managed(companyId)
      .set('Cookie', fresh)
      .set('x-humora-session', freshId)
      .expect(401);
  });

  it('accepts a pending invitation only after email OTP verification', async () => {
    await requestOtp(invitedEmail, invitedTenantSlug, invitationToken);
    const otp = await readOtp(invitedEmail);
    const response = await signIn(
      invitedEmail,
      otp,
      invitedTenantSlug,
      invitationToken,
    );
    expect(response.body.user.email).toBe(invitedEmail);

    const membership = await migrationPool!.query(
      `SELECT membership.status, membership.auth_version, invitation.status AS invitation_status
       FROM public.tenant_memberships AS membership
       JOIN public.tenant_invitations AS invitation
         ON invitation.tenant_id = membership.tenant_id
        AND invitation.membership_id = membership.id
       WHERE membership.id = $1`,
      [invitedMembershipId],
    );
    expect(membership.rows).toEqual([
      {
        status: 'ACTIVE',
        auth_version: 2,
        invitation_status: 'ACCEPTED',
      },
    ]);
  });

  it('issues tenant invitations, configures roles, and revokes suspended sessions', async () => {
    await requestOtp(activeEmail, activeTenantSlug);
    const adminOtp = await readOtp(activeEmail);
    const adminSignIn = await signIn(activeEmail, adminOtp, activeTenantSlug);
    const adminCookie = sessionCookieHeader(adminSignIn);

    await request(app!.getHttpServer())
      .post('/api/v1/tenant-admin/roles')
      .set('Cookie', adminCookie)
      .send({
        code: 'E2E_BRANCH_READER',
        name: 'Branch reader',
        permissionCodes: ['tenant.members.read'],
      })
      .expect(201);
    await request(app!.getHttpServer())
      .post('/api/v1/tenant-admin/roles')
      .set('Cookie', adminCookie)
      .send({
        code: 'E2E_SYSTEM_ESCALATION',
        name: 'System escalation',
        permissionCodes: ['system.tenants.read'],
      })
      .expect(403);

    const invitationResponse = await request(app!.getHttpServer())
      .post('/api/v1/tenant-admin/invitations')
      .set('Cookie', adminCookie)
      .send({
        email: issuedEmail,
        name: 'Issued invitation user',
        branchIds: [activeBranchId],
      })
      .expect(201);
    const invitationToken = await readInvitationToken(issuedEmail);
    await requestOtp(issuedEmail, activeTenantSlug, invitationToken);
    const issuedOtp = await readOtp(issuedEmail);
    const issuedSignIn = await signIn(
      issuedEmail,
      issuedOtp,
      activeTenantSlug,
      invitationToken,
    );
    const issuedCookie = sessionCookieHeader(issuedSignIn);
    const setCookies = issuedSignIn.headers['set-cookie'];
    if (!Array.isArray(setCookies)) {
      throw new Error('Better Auth did not set a session cookie.');
    }
    expect(setCookies.some((cookie) => /httponly/i.test(cookie))).toBe(true);
    expect(setCookies.some((cookie) => /samesite=lax/i.test(cookie))).toBe(
      true,
    );
    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/tenant-settings')
      .set('Cookie', issuedCookie)
      .expect(200, [{ key: 'auth-e2e', value: { scope: 'active' } }]);

    await request(app!.getHttpServer())
      .patch(
        `/api/v1/tenant-admin/members/${invitationResponse.body.membershipId}/status`,
      )
      .set('Cookie', adminCookie)
      .send({ status: 'SUSPENDED' })
      .expect(200, {
        id: invitationResponse.body.membershipId,
        status: 'SUSPENDED',
      });
    await request(app!.getHttpServer())
      .get('/api/v1/auth-test/tenant-settings')
      .set('Cookie', issuedCookie)
      .expect(401);

    const revokedSessionCount = await migrationPool!.query(
      'SELECT count(*)::int AS count FROM public.sessions WHERE membership_id = $1',
      [invitationResponse.body.membershipId],
    );
    expect(revokedSessionCount.rows[0].count).toBe(0);
  });
});
