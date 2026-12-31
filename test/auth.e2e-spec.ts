import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { hashPassword } from 'better-auth/crypto';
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
import { seal } from '../src/modules/people/employee.dto.js';
import { verifyPeople } from './people-checks.js';
import { verifyOrganization } from './organization-checks.js';
import { AttendanceReviewService } from '../src/modules/attendance/attendance-review.service.js';
import { attendanceCases, attendanceConfig } from './attendance-cases.js';
import { FormulaService } from '../src/modules/formulas/formulas.module.js';
import { DatabaseService } from '../src/database/database.service.js';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const migrationEnvironment = dotenv.parse(
  await readFile(join(backendDirectory, process.env.HUMORA_ENV_FILE || '.env')),
);
if (!migrationEnvironment.MIGRATION_DATABASE_URL) {
  throw new Error('MIGRATION_DATABASE_URL is required for end-to-end tests.');
}
const migrationUrl = new URL(migrationEnvironment.MIGRATION_DATABASE_URL);
migrationUrl.pathname = '/humora_test';

const inviterId = `auth_inviter_${randomUUID()}`;
const platformAdminId = `auth_platform_admin_${randomUUID()}`;
const mobileLoginNumber = '919876543210';
const platformPassword = 'TestAdmin@1234';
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
const payslipEmployeeEmail = `payslip-self-${randomUUID()}@example.invalid`;
const payslipFileIds: string[] = [];
const payrollBankIds: string[] = [];
const finalReviewerEmail = `reviewer-${randomUUID()}@example.invalid`;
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
const salaryFixtureEmployeeIds: string[] = [];
const attendanceFixtureShiftIds: string[] = [];
const attendanceFixtureHolidayIds: string[] = [];
const attendanceFixtureWeeklyOffIds: string[] = [];
const attendanceFixtureLeaveIds: string[] = [];
const attendanceFixtureLeavePolicyIds: string[] = [];
const attendanceFixtureLeaveTypeIds: string[] = [];
let salaryAdminCookie: string | undefined;
let salaryReviewerCookie: string | undefined;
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
      'UPDATE public.users SET login_mobile = $1 WHERE id = $2',
      [mobileLoginNumber, activeUserId],
    );
    const platformPasswordHash = await hashPassword(platformPassword);
    await migrationPool.query(
      `INSERT INTO public.accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
       VALUES ($1, $2, 'credential', $2, $5, statement_timestamp(), statement_timestamp()),
              ($3, $4, 'credential', $4, $5, statement_timestamp(), statement_timestamp())`,
      [
        randomUUID(),
        platformAdminId,
        randomUUID(),
        mixedPlatformAdminId,
        platformPasswordHash,
      ],
    );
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
          'tenant.formulas.read',
          'tenant.formulas.manage',
          'tenant.formulas.approve',
          'tenant.payroll.read',
          'tenant.payroll.configure',
          'tenant.payroll.process',
          'tenant.payroll.adjust',
          'tenant.payroll.review_adjustment',
          'tenant.payroll.approve',
          'tenant.payroll.finalize',
          'tenant.payroll.reverse',
          'tenant.payroll.review_reversal',
          'tenant.payroll.reports',
          'tenant.payroll.bank_export',
          'tenant.payroll.payslip_manage',
          'tenant.payroll.payslip_review',
          'tenant.payroll.payslip_publish',
          'tenant.salary.read',
          'tenant.salary.manage',
          'tenant.salary.approve',
          'tenant.attendance.read',
          'tenant.attendance.manage',
          'tenant.attendance.regularize',
          'tenant.attendance.approve',
          'tenant.attendance.verify',
          'tenant.attendance.lock',
          'tenant.attendance.reopen',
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
      `INSERT INTO public.tenant_role_permissions
        (tenant_id,role_id,permission_code,permission_scope,created_at)
        SELECT $1,$2,permission,'TENANT',now()
        FROM unnest(ARRAY['tenant.salary.read','tenant.salary.approve','tenant.attendance.read','tenant.attendance.approve','tenant.attendance.verify','tenant.payroll.read','tenant.payroll.review_adjustment','tenant.payroll.approve','tenant.payroll.finalize','tenant.payroll.review_reversal','tenant.payroll.reports','tenant.payroll.payslip_review','tenant.payroll.payslip_publish']) permission`,
      [activeTenantId, managerRoleId],
    );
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
            finalReviewerEmail,
            payslipEmployeeEmail,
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
            `%${finalReviewerEmail}%`,
            `%${payslipEmployeeEmail}%`,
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
      for (const table of [
        'payslips',
        'payslip_branding',
        'payroll_output_contexts',
        'payroll_reversals',
        'payroll_adjustments',
        'finalized_payroll',
        'payroll_decisions',
        'payroll_reviews',
        'payroll_workflows',
        'payroll_period_locks',
        'payroll_drafts',
        'payroll_stat_rules',
        'payroll_periods',
        'salary_assignments',
        'salary_structure_lines',
        'salary_structures',
        'salary_components',
        'payroll_policies',
      ]) {
        await migrationPool.query(
          'DELETE FROM public.' + table + ' WHERE tenant_id = $1',
          [activeTenantId],
        );
      }
      for (const table of [
        'attendance_payroll_usages',
        'attendance_snapshots',
        'attendance_review_decisions',
        'attendance_month_reviews',
        'attendance_review_workflows',
        'attendance_verifications',
        'attendance_daily',
        'attendance_corrections',
        'attendance_punches',
        'attendance_assignments',
        'attendance_policies',
        'attendance_rule_masters',
        'shift_group_mappings',
        'shift_groups',
      ]) {
        await migrationPool.query(
          'DELETE FROM public.' + table + ' WHERE tenant_id = $1',
          [activeTenantId],
        );
      }
      await migrationPool.query(
        'DELETE FROM public.leave_slot WHERE "applicationId" = ANY($1::uuid[])',
        [attendanceFixtureLeaveIds],
      );
      await migrationPool.query(
        'DELETE FROM public.leave_application WHERE id = ANY($1::uuid[])',
        [attendanceFixtureLeaveIds],
      );
      await migrationPool.query(
        'DELETE FROM public.leave_policy WHERE id = ANY($1::uuid[])',
        [attendanceFixtureLeavePolicyIds],
      );
      await migrationPool.query(
        'DELETE FROM public.leave_type WHERE id = ANY($1::uuid[])',
        [attendanceFixtureLeaveTypeIds],
      );
      await migrationPool.query(
        'DELETE FROM public.holidays WHERE id = ANY($1::uuid[])',
        [attendanceFixtureHolidayIds],
      );
      await migrationPool.query(
        'DELETE FROM public.weekly_offs WHERE id = ANY($1::uuid[])',
        [attendanceFixtureWeeklyOffIds],
      );
      await migrationPool.query(
        'DELETE FROM public.shifts WHERE id = ANY($1::uuid[])',
        [attendanceFixtureShiftIds],
      );
      await migrationPool.query(
        'DELETE FROM public.employees WHERE id = ANY($1::uuid[])',
        [salaryFixtureEmployeeIds],
      );
      for (const fileId of payslipFileIds)
        await unlink(
          resolve(
            process.env.PRIVATE_STORAGE_DIR || '.private',
            activeTenantId,
            fileId,
          ),
        ).catch(() => undefined);
      await migrationPool.query('DELETE FROM banks WHERE id=ANY($1::uuid[])', [
        payrollBankIds,
      ]);
      await migrationPool.query(
        'DELETE FROM public.formula_versions WHERE tenant_id = ANY($1::uuid[])',
        [
          [
            activeTenantId,
            secondActiveTenantId,
            invitedTenantId,
            noAdminTenantId,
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
        'DELETE FROM public.accounts WHERE user_id = ANY($1::text[])',
        [userIds],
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
  it('stores employee telephone numbers and address master selections', async () => {
    const permissions = [
      'tenant.employees.read',
      'tenant.employees.manage',
      'tenant.organization.manage',
    ];
    await migrationPool!.query(
      `INSERT INTO public.tenant_role_permissions
        (tenant_id,role_id,permission_code,permission_scope,created_at)
        SELECT $1,$2,permission,'TENANT',now()
        FROM unnest($3::text[]) permission`,
      [activeTenantId, activeRoleId, permissions],
    );
    let employeeId: string | undefined;
    try {
      await requestOtp(activeEmail, activeTenantSlug);
      const cookie = sessionCookieHeader(
        await signIn(activeEmail, await readOtp(activeEmail), activeTenantSlug),
      );
      const api = request(app!.getHttpServer());
      const locationPath = '/api/v1/organization/employee-lookups/';
      const createLocation = async (kind: string, body: object) =>
        (
          await api
            .post(locationPath + kind)
            .set('Cookie', cookie)
            .send(body)
            .expect(201)
        ).body.id as string;
      const countryId = await createLocation('countries', {
        name: 'India',
        code: 'IN',
      });
      const stateId = await createLocation('states', {
        name: 'Delhi',
        code: 'DL',
        parentId: countryId,
      });
      const cityId = await createLocation('cities', {
        name: 'New Delhi',
        code: 'ND',
        parentId: stateId,
      });
      const telephoneNumbers = ['01123456789', '+912223456789'];
      const form = {
        firstName: 'Address Test',
        mobile: '9876543210',
        branchId: activeBranchId,
        joiningDate: '2020-01-01',
        countryId,
        stateId,
        cityId,
        postalCode: '110001',
        currentAddress: 'Example address',
        telephoneNumbers: JSON.stringify(telephoneNumbers),
      };
      const employees = '/api/v1/employees';
      const post = (fields: object) =>
        api
          .post(employees)
          .set('Cookie', cookie)
          .send({ payload: JSON.stringify(fields) });
      await post({ ...form, mobile: '+919876543210' }).expect(400);
      await post({ ...form, telephoneNumbers: JSON.stringify(['123']) }).expect(
        400,
      );
      await post({ ...form, countryId: '' }).expect(400);
      employeeId = (await post(form).expect(201)).body.id;
      const path = employees + '/' + employeeId;
      const detail = (await api.get(path).set('Cookie', cookie).expect(200))
        .body;
      expect(detail.telephoneNumbers).toEqual(telephoneNumbers);
      expect(detail.country.name).toBe('India');
      expect(detail.state.name).toBe('Delhi');
      expect(detail.city.name).toBe('New Delhi');
      const directory = (
        await api.get(employees).set('Cookie', cookie).expect(200)
      ).body;
      expect(directory).toContainEqual(
        expect.objectContaining({
          id: employeeId,
          telephoneNumbers,
          country: expect.objectContaining({ id: countryId, name: 'India' }),
        }),
      );
      await api
        .delete(locationPath + 'cities/' + cityId)
        .set('Cookie', cookie)
        .expect(409);
      await api
        .put(path)
        .set('Cookie', cookie)
        .send({
          payload: JSON.stringify({
            ...form,
            revision: '1',
            telephoneNumbers: '[]',
          }),
        })
        .expect(200);
      expect(
        (await api.get(path).set('Cookie', cookie).expect(200)).body
          .telephoneNumbers,
      ).toEqual([]);
      await api.delete(path).set('Cookie', cookie).expect(200);
      employeeId = undefined;
    } finally {
      if (employeeId) {
        await migrationPool!.query(
          'DELETE FROM public.employment_events WHERE tenant_id=$1 AND employee_id=$2',
          [activeTenantId, employeeId],
        );
        await migrationPool!.query(
          'DELETE FROM public.employees WHERE tenant_id=$1 AND id=$2',
          [activeTenantId, employeeId],
        );
      }
      await migrationPool!.query(
        'DELETE FROM public.tenant_role_permissions WHERE tenant_id=$1 AND role_id=$2 AND permission_code=ANY($3::text[])',
        [activeTenantId, activeRoleId, permissions],
      );
      await migrationPool!.query(
        "DELETE FROM public.tenant_settings WHERE tenant_id=$1 AND (key='employee_code' OR key LIKE 'employee_lookup:%')",
        [activeTenantId],
      );
    }
  });

  it('seeds the formula catalogue and enforces version lifecycle and tenant isolation', async () => {
    await requestOtp(activeEmail, activeTenantSlug);
    const cookie = sessionCookieHeader(
      await signIn(activeEmail, await readOtp(activeEmail), activeTenantSlug),
    );
    const http = request(app!.getHttpServer());
    const library = await http
      .get('/api/v1/formulas')
      .set('Cookie', cookie)
      .expect(200);
    expect(library.body.templates).toHaveLength(85);
    expect(
      library.body.templates.filter((t: { statutory: boolean }) => t.statutory),
    ).toHaveLength(13);
    const rule = {
      ...library.body.templates.find(
        (t: { code: string }) => t.code === 'SAL-003',
      ).rule,
      tests: [{ inputs: { BASIC: '25000' }, expected: '10000.00' }],
    };
    const draft = await http
      .post('/api/v1/formulas/SAL-003/versions')
      .set('Cookie', cookie)
      .send({ rule, effectiveFrom: '2026-12-01' })
      .expect(201);
    const id = draft.body.id;
    await http
      .post('/api/v1/formulas/versions/' + id + '/simulate')
      .set('Cookie', cookie)
      .send({ BASIC: '25000' })
      .expect(201, { versionId: id, result: '10000.00' });
    await http
      .post('/api/v1/formulas/versions/' + id + '/test')
      .set('Cookie', cookie)
      .expect(201);
    await http
      .post('/api/v1/formulas/versions/' + id + '/approve')
      .set('Cookie', cookie)
      .expect(403);
    const service = app!.get(FormulaService);
    const reviewer = {
      scope: 'TENANT' as const,
      tenantId: activeTenantId,
      userId: managerUserId,
      email: managerEmail,
      membershipId: managerMembershipId,
      actorId: managerMembershipId,
      authVersion: 1,
      absoluteExpiresAt: new Date(),
    };
    await service.transition(reviewer, id, 'approve');
    await service.transition(reviewer, id, 'activate');
    expect(
      (await service.effective(reviewer, 'SAL-003', '2026-12-01')).id,
    ).toBe(id);
    const database = app!.get(DatabaseService);
    const hidden = await database.withTenant(secondActiveTenantId, (tx) =>
      tx.formulaVersion.findUnique({ where: { id } }),
    );
    expect(hidden).toBeNull();
    const events = await database.withTenant(activeTenantId, (tx) =>
      tx.tenantAuditEvent.findMany({ where: { targetId: id } }),
    );
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'formula.create',
        'formula.test',
        'formula.approve',
        'formula.activate',
      ]),
    );
  });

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

    const sessionId = sessionResponse.body.session.id as string;
    await migrationPool!.query(
      "UPDATE public.sessions SET expires_at = now() + interval '19 minutes', absolute_expires_at = now() + interval '25 minutes' WHERE id = $1",
      [sessionId],
    );
    const refreshed = await request(app!.getHttpServer())
      .get('/api/v1/auth-test/members')
      .set('Cookie', cookieHeader)
      .expect(200, { tenantId: activeTenantId });
    expect(refreshed.headers['set-cookie']).toBeDefined();
    const renewed = await migrationPool!.query<{ bounded: boolean }>(
      "SELECT expires_at <= absolute_expires_at AND expires_at >= absolute_expires_at - interval '1 millisecond' AS bounded FROM public.sessions WHERE id = $1",
      [sessionId],
    );
    expect(renewed.rows[0]?.bounded).toBe(true);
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
    salaryReviewerCookie = managerCookie;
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
    salaryReviewerCookie = cookie;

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

    await requestOtp('+91 98765 43210');
    const otp = await readOtp(activeEmail);
    const signInResponse = await signIn(mobileLoginNumber, otp);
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
    expect(sentOtpEmails).toHaveLength(sentCount);
    await request(app!.getHttpServer())
      .post('/api/v1/auth/sign-in/email-otp')
      .set('Origin', 'http://localhost:3000')
      .send({ email: platformAdminEmail, otp: '123456' })
      .expect(401);
    await request(app!.getHttpServer())
      .post('/api/v1/auth/sign-in/email')
      .set('Origin', 'http://localhost:3000')
      .send({ email: platformAdminEmail, password: 'wrong-password' })
      .expect(401);
    const platformSignIn = await request(app!.getHttpServer())
      .post('/api/v1/auth/sign-in/email')
      .set('Origin', 'http://localhost:3000')
      .send({ email: platformAdminEmail, password: platformPassword })
      .expect(200);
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
        adminMobile: '+91 98765 43211',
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
    await requestOtp('919876543211', tenantSlug, replacementToken);
    const invitedOtp = await readOtp(platformInviteEmail);
    const invitedSignIn = await signIn(
      '+91 98765 43211',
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

    const fresh = sessionCookieHeader(
      await request(app!.getHttpServer())
        .post('/api/v1/auth/sign-in/email')
        .set('Origin', 'http://localhost:3000')
        .send({ email: platformAdminEmail, password: platformPassword })
        .expect(200),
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
    salaryAdminCookie = adminCookie;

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
  it('configures salary masters, calculates separate totals and approves effective-dated revisions', async () => {
    if (!salaryAdminCookie) {
      await requestOtp(activeEmail, activeTenantSlug);
      salaryAdminCookie = sessionCookieHeader(
        await signIn(activeEmail, await readOtp(activeEmail), activeTenantSlug),
      );
    }
    if (!salaryReviewerCookie) {
      await requestOtp(managerEmail, activeTenantSlug);
      salaryReviewerCookie = sessionCookieHeader(
        await signIn(
          managerEmail,
          await readOtp(managerEmail),
          activeTenantSlug,
        ),
      );
    }
    const adminCookie = salaryAdminCookie,
      reviewerCookie = salaryReviewerCookie;
    const http = request(app!.getHttpServer());
    const post = (path: string, body: object, cookie = adminCookie) =>
      http
        .post('/api/v1/salary-setup' + path)
        .set('Cookie', cookie)
        .send(body);
    const library = await http
      .get('/api/v1/formulas')
      .set('Cookie', adminCookie)
      .expect(200);
    const service = app!.get(FormulaService);
    const reviewer = {
      scope: 'TENANT' as const,
      tenantId: activeTenantId,
      userId: managerUserId,
      email: managerEmail,
      membershipId: managerMembershipId,
      actorId: managerMembershipId,
      authVersion: 1,
      absoluteExpiresAt: new Date(),
    };
    const cases: Record<
      string,
      { inputs: Record<string, unknown>; expected: string }
    > = {
      'SAL-001': { inputs: { ANNUAL_CTC: '120000' }, expected: '10000.00' },
      'SAL-002': { inputs: { TARGET_GROSS: '50000' }, expected: '25000.00' },
      'SAL-003': { inputs: { BASIC: '25000' }, expected: '10000.00' },
      'SAL-005': { inputs: {}, expected: '1600.00' },
      'SAL-006': { inputs: {}, expected: '1500.00' },
      'SAL-011': {
        inputs: { EARNING_COMPONENTS: ['100', '200'] },
        expected: '300.00',
      },
      'SAL-013': {
        inputs: { ANNUAL_CTC_COMPONENTS: ['1200', '2400'] },
        expected: '3600.00',
      },
      'DED-001': {
        inputs: { EMI_AMOUNT: '1000', OUTSTANDING_LOAN: '2000' },
        expected: '1000.00',
      },
      'DED-006': {
        inputs: { APPLICABLE_DEDUCTIONS: ['100', '200'] },
        expected: '300.00',
      },
      'DED-007': {
        inputs: { GROSS_PAYABLE_EARNINGS: '1000', TOTAL_DEDUCTIONS: '100' },
        expected: '900.00',
      },
    };
    const formulaIds: Record<string, string> = {};
    for (const [code, test] of Object.entries(cases)) {
      const existing = library.body.versions.find(
        (v: { code: string; status: string }) =>
          v.code === code && v.status === 'ACTIVE',
      );
      if (existing) {
        formulaIds[code] = existing.id;
        continue;
      }
      const template = library.body.templates.find(
        (t: { code: string }) => t.code === code,
      );
      const draft = await http
        .post('/api/v1/formulas/' + code + '/versions')
        .set('Cookie', adminCookie)
        .send({
          rule: { ...template.rule, tests: [test] },
          effectiveFrom: '2026-12-01',
        })
        .expect(201);
      await http
        .post('/api/v1/formulas/versions/' + draft.body.id + '/test')
        .set('Cookie', adminCookie)
        .expect(201);
      await service.transition(reviewer, draft.body.id, 'approve');
      await service.transition(reviewer, draft.body.id, 'activate');
      formulaIds[code] = draft.body.id;
    }
    const statutoryTemplate = library.body.templates.find(
      (t: { code: string }) => t.code === 'STAT-001',
    );
    const statutory = await http
      .post('/api/v1/formulas/STAT-001/versions')
      .set('Cookie', adminCookie)
      .send({ rule: statutoryTemplate.rule, effectiveFrom: '2026-12-01' })
      .expect(201);
    await post('/components', {
      code: 'STATUTORY',
      name: 'Unverified statutory',
      category: 'EMPLOYEE_DEDUCTION',
      proratable: false,
      formulaVersionId: statutory.body.id,
      effectiveFrom: '2026-12-01',
    }).expect(400);
    const employeeId = randomUUID(),
      outsideId = randomUUID();
    salaryFixtureEmployeeIds.push(employeeId, outsideId);
    await migrationPool!.query(
      `INSERT INTO employees(id,tenant_id,code,first_name,joining_date,status,branch_id,profile,revision)
      VALUES ($1,$3,'SALARY_FIXTURE','Salary fixture','2026-01-01','Active',$4,'{}',1),
      ($2,$3,'SALARY_OUTSIDE','Salary outside','2026-01-01','Active',$5,'{}',1)`,
      [employeeId, outsideId, activeTenantId, managerBranchId, activeBranchId],
    );
    const makeComponent = async (
      code: string,
      category: string,
      formulaCode: string,
    ) =>
      (
        await post('/components', {
          code,
          name: code,
          category,
          proratable: category === 'EARNING',
          formulaVersionId: formulaIds[formulaCode],
          effectiveFrom: '2026-12-01',
        }).expect(201)
      ).body.id as string;
    const basic = await makeComponent('BASIC', 'EARNING', 'SAL-002');
    const hra = await makeComponent('HRA', 'EARNING', 'SAL-003');
    const loan = await makeComponent('LOAN', 'EMPLOYEE_DEDUCTION', 'DED-001');
    const employer = await makeComponent(
      'EMPLOYER',
      'EMPLOYER_CONTRIBUTION',
      'SAL-005',
    );
    const other = await makeComponent('OTHER', 'OTHER_CTC', 'SAL-006');
    await post(
      '/components',
      {
        code: 'DENIED',
        name: 'Denied',
        category: 'EARNING',
        proratable: false,
        formulaVersionId: formulaIds['SAL-002'],
        effectiveFrom: '2026-12-01',
      },
      reviewerCookie,
    ).expect(403);
    const policy = (
      await post('/policies', {
        code: 'MONTHLY',
        name: 'Monthly policy',
        effectiveFrom: '2026-12-01',
        currency: 'INR',
        precision: 2,
        salaryBasis: 'CALENDAR',
        prorationMode: 'EARNINGS',
        totalFormulas: {
          gross: formulaIds['SAL-011'],
          deductions: formulaIds['DED-006'],
          net: formulaIds['DED-007'],
          annualCtc: formulaIds['SAL-013'],
          monthlyCtc: formulaIds['SAL-001'],
        },
      }).expect(201)
    ).body;
    const lines = [
      { componentId: hra, bindings: { BASIC: { component: 'BASIC' } } },
      {
        componentId: basic,
        bindings: { TARGET_GROSS: { input: 'TARGET_GROSS' } },
      },
      {
        componentId: loan,
        bindings: {
          EMI_AMOUNT: { input: 'EMI' },
          OUTSTANDING_LOAN: { input: 'BALANCE' },
        },
      },
      { componentId: employer, bindings: {} },
      { componentId: other, bindings: {} },
    ];
    await post('/structures', {
      code: 'CYCLE',
      name: 'Cycle',
      effectiveFrom: '2026-12-01',
      policyId: policy.id,
      lines: [
        lines[0],
        {
          componentId: basic,
          bindings: { TARGET_GROSS: { component: 'HRA' } },
        },
      ],
    }).expect(400);
    const structure = (
      await post('/structures', {
        code: 'STANDARD',
        name: 'Standard',
        effectiveFrom: '2026-12-01',
        policyId: policy.id,
        lines,
      }).expect(201)
    ).body;
    const body = {
      employeeId,
      structureId: structure.id,
      effectiveFrom: '2026-12-01',
      inputs: { TARGET_GROSS: '50000', EMI: '1000', BALANCE: '2000' },
      reason: 'Initial salary',
    };
    const simulated = await post('/simulate', body).expect(201);
    expect(simulated.body).toMatchObject({
      gross: '35000.00',
      employeeDeductions: '1000.00',
      employerContributions: '1600.00',
      otherCtc: '1500.00',
      net: '34000.00',
      monthlyCtc: '38100.00',
      annualCtc: '457200.00',
    });
    const initial = (await post('/assignments', body).expect(201)).body;
    await post('/assignments', body).expect(400);
    await post(
      '/assignments/' + initial.id + '/approve',
      {},
      reviewerCookie,
    ).expect(400);
    await post('/assignments/' + initial.id + '/submit', {}).expect(201);
    await post('/assignments/' + initial.id + '/approve', {}).expect(403);
    await post(
      '/assignments/' + initial.id + '/approve',
      {},
      reviewerCookie,
    ).expect(201);
    const hraTemplate = library.body.templates.find(
      (t: { code: string }) => t.code === 'SAL-003',
    );
    const newHra = await http
      .post('/api/v1/formulas/SAL-003/versions')
      .set('Cookie', adminCookie)
      .send({
        rule: {
          ...hraTemplate.rule,
          parameters: { HRA_RATE: '0.50' },
          tests: [{ inputs: { BASIC: '25000' }, expected: '12500.00' }],
        },
        effectiveFrom: '2027-01-01',
      })
      .expect(201);
    await http
      .post('/api/v1/formulas/versions/' + newHra.body.id + '/test')
      .set('Cookie', adminCookie)
      .expect(201);
    await service.transition(reviewer, newHra.body.id, 'approve');
    await service.transition(reviewer, newHra.body.id, 'activate');
    const revisionBody = {
      ...body,
      effectiveFrom: '2027-01-01',
      inputs: { ...body.inputs, TARGET_GROSS: '60000' },
      reason: 'Annual revision',
    };
    const revision = (
      await post('/assignments/' + initial.id + '/revise', revisionBody).expect(
        201,
      )
    ).body;
    expect(revision.previousId).toBe(initial.id);
    await post('/assignments/' + revision.id + '/submit', {}).expect(201);
    await post(
      '/assignments/' + revision.id + '/approve',
      {},
      reviewerCookie,
    ).expect(201);
    const old = await http
      .get(
        '/api/v1/salary-setup/employees/' +
          employeeId +
          '/effective?date=2026-12-31',
      )
      .set('Cookie', adminCookie)
      .expect(200);
    const next = await http
      .get(
        '/api/v1/salary-setup/employees/' +
          employeeId +
          '/effective?date=2027-01-01',
      )
      .set('Cookie', adminCookie)
      .expect(200);
    expect(old.body.result.monthlyCtc).toBe('38100.00');
    expect(next.body.result.monthlyCtc).toBe('45100.00');
    const outside = (
      await post('/assignments', { ...body, employeeId: outsideId }).expect(201)
    ).body;
    await post('/assignments/' + outside.id + '/submit', {}).expect(201);
    await post(
      '/assignments/' + outside.id + '/approve',
      {},
      reviewerCookie,
    ).expect(404);
    const managerLibrary = await http
      .get('/api/v1/salary-setup')
      .set('Cookie', reviewerCookie)
      .expect(200);
    expect(
      managerLibrary.body.assignments.map((a: { id: string }) => a.id),
    ).not.toContain(outside.id);
    const database = app!.get(DatabaseService);
    expect(
      await database.withTenant(secondActiveTenantId, (tx) =>
        tx.salaryAssignment.findUnique({ where: { id: initial.id } }),
      ),
    ).toBeNull();
    const detail = await http
      .get('/api/v1/salary-setup/assignments/' + revision.id)
      .set('Cookie', reviewerCookie)
      .expect(200);
    expect(detail.body.assignment.id).toBe(revision.id);
    expect(detail.body.audit).toHaveLength(3);
    const events = await database.withTenant(activeTenantId, (tx) =>
      tx.tenantAuditEvent.findMany({ where: { targetId: revision.id } }),
    );
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'salary.revision.create',
        'salary.assignment.submit',
        'salary.assignment.approve',
      ]),
    );
  });
  it('manages overnight attendance and verifies, approves, locks and reopens monthly attendance', async () => {
    if (!salaryAdminCookie) {
      await requestOtp(activeEmail, activeTenantSlug);
      salaryAdminCookie = sessionCookieHeader(
        await signIn(activeEmail, await readOtp(activeEmail), activeTenantSlug),
      );
    }
    if (!salaryReviewerCookie) {
      await requestOtp(managerEmail, activeTenantSlug);
      salaryReviewerCookie = sessionCookieHeader(
        await signIn(
          managerEmail,
          await readOtp(managerEmail),
          activeTenantSlug,
        ),
      );
    }
    const adminCookie = salaryAdminCookie,
      reviewerCookie = salaryReviewerCookie;
    const http = request(app!.getHttpServer());
    const post = (path: string, body: object, cookie = adminCookie) =>
      http
        .post('/api/v1/attendance' + path)
        .set('Cookie', cookie)
        .send(body);
    const library = await http
      .get('/api/v1/formulas')
      .set('Cookie', adminCookie)
      .expect(200);
    const service = app!.get(FormulaService);
    const reviewer = {
      scope: 'TENANT' as const,
      tenantId: activeTenantId,
      userId: managerUserId,
      email: managerEmail,
      membershipId: managerMembershipId,
      actorId: managerMembershipId,
      authVersion: 1,
      absoluteExpiresAt: new Date(),
    };
    const formulaIds: Record<string, string> = {};
    for (const [code, test] of Object.entries(attendanceCases)) {
      const template = library.body.templates.find(
        (t: { code: string }) => t.code === code,
      );
      const draft = await http
        .post('/api/v1/formulas/' + code + '/versions')
        .set('Cookie', adminCookie)
        .send({
          rule: { ...template.rule, tests: [test] },
          effectiveFrom: '2026-12-01',
        })
        .expect(201);
      await http
        .post('/api/v1/formulas/versions/' + draft.body.id + '/test')
        .set('Cookie', adminCookie)
        .expect(201);
      await service.transition(reviewer, draft.body.id, 'approve');
      await service.transition(reviewer, draft.body.id, 'activate');
      formulaIds[code] = draft.body.id;
    }
    const employeeId = randomUUID(),
      outsideId = randomUUID(),
      shiftId = randomUUID(),
      holidayId = randomUUID(),
      offId = randomUUID(),
      leaveTypeId = randomUUID(),
      leavePolicyId = randomUUID(),
      fullLeaveId = randomUUID(),
      halfLeaveId = randomUUID();
    salaryFixtureEmployeeIds.push(employeeId, outsideId);
    attendanceFixtureShiftIds.push(shiftId);
    attendanceFixtureHolidayIds.push(holidayId);
    attendanceFixtureWeeklyOffIds.push(offId);
    attendanceFixtureLeaveTypeIds.push(leaveTypeId);
    attendanceFixtureLeavePolicyIds.push(leavePolicyId);
    attendanceFixtureLeaveIds.push(fullLeaveId, halfLeaveId);
    await migrationPool!.query(
      `INSERT INTO employees(id,tenant_id,code,first_name,joining_date,status,branch_id,profile,revision)
      VALUES ($1,$3,'ATTENDANCE_FIXTURE','Attendance fixture','2026-01-01','Active',$4,'{}',1),($2,$3,'ATTENDANCE_OUTSIDE','Attendance outside','2026-01-01','Active',$5,'{}',1)`,
      [employeeId, outsideId, activeTenantId, managerBranchId, activeBranchId],
    );
    await migrationPool!.query(
      `INSERT INTO shifts(id,tenant_id,name,code,start_time,end_time,updated_at) VALUES ($1,$2,'Night shift fixture','NIGHT_FIXTURE','22:00','06:00',now())`,
      [shiftId, activeTenantId],
    );
    await migrationPool!.query(
      `INSERT INTO holidays(id,tenant_id,name,date,all_branches,updated_at) VALUES($1,$2,'Fixture holiday','2026-12-05',true,now())`,
      [holidayId, activeTenantId],
    );
    await migrationPool!.query(
      `INSERT INTO weekly_offs(id,tenant_id,branch_id,days,updated_at) VALUES($1,$2,$3,ARRAY[6,7],now())`,
      [offId, activeTenantId, managerBranchId],
    );
    await migrationPool!.query(
      `INSERT INTO leave_type(id,tenant_id,name,code,description,paid,allocated,active) VALUES($1,$2,'Attendance paid leave','ATT_FIXTURE','',true,false,true)`,
      [leaveTypeId, activeTenantId],
    );
    await migrationPool!.query(
      `INSERT INTO leave_policy(id,tenant_id,name,created_by) VALUES($1,$2,'Attendance fixture','fixture-author')`,
      [leavePolicyId, activeTenantId],
    );
    await migrationPool!.query(
      `UPDATE leave_policy SET approval_status='APPROVED',approved_by='fixture-reviewer',approved_at=now() WHERE id=$1`,
      [leavePolicyId],
    );
    await migrationPool!.query(
      `INSERT INTO leave_application(id,tenant_id,"employeeId",cycle,"policyId","typeId",snapshot,start,"end",part,days,reason,status,cancelling,actor)
      VALUES($1,$3,$4,'2026-01-01',$5,$6,'{"paid":true,"sandwich":false}','2026-12-03','2026-12-03','Full',1,'Fixture','Approved',false,$7),
      ($2,$3,$4,'2026-01-01',$5,$6,'{"paid":true,"sandwich":false}','2026-12-04','2026-12-04','AM',0.5,'Fixture','Approved',false,$7)`,
      [
        fullLeaveId,
        halfLeaveId,
        activeTenantId,
        employeeId,
        leavePolicyId,
        leaveTypeId,
        activeUserId,
      ],
    );
    await migrationPool!.query(
      `INSERT INTO leave_slot(id,tenant_id,"employeeId","applicationId",day,part)
      VALUES(gen_random_uuid(),$1,$2,$3,'2026-12-03','AM'),(gen_random_uuid(),$1,$2,$3,'2026-12-03','PM'),(gen_random_uuid(),$1,$2,$4,'2026-12-04','AM')`,
      [activeTenantId, employeeId, fullLeaveId, halfLeaveId],
    );
    const shiftGroup = (
      await post('/shift-groups', {
        code: 'NIGHT_GROUP',
        name: 'Night group',
        description: 'Fixture',
        effectiveFrom: '2026-12-01',
        branchIds: [managerBranchId, activeBranchId],
        shiftIds: [shiftId],
        defaultShiftId: shiftId,
        active: true,
      }).expect(201)
    ).body;
    await post('/shift-groups/' + shiftGroup.id + '/approve', {}).expect(403);
    await migrationPool!.query(
      `UPDATE shift_groups SET approval_status='APPROVED',approved_by='fixture-reviewer',approved_at=now() WHERE id=$1`,
      [shiftGroup.id],
    );
    const attendanceRule = (
      await post('/rules', {
        code: 'NIGHT_RULE',
        name: 'Night rule',
        effectiveFrom: '2026-12-01',
        config: attendanceConfig,
      }).expect(201)
    ).body;
    await post('/rules/' + attendanceRule.id + '/approve', {}).expect(403);
    await migrationPool!.query(
      `UPDATE attendance_rule_masters SET approval_status='APPROVED',approved_by='fixture-reviewer',approved_at=now() WHERE id=$1`,
      [attendanceRule.id],
    );
    const policyBody = {
      policyNumber: 'NIGHT',
      name: 'Night policy',
      effectiveFrom: '2026-12-01',
      config: attendanceConfig,
      formulas: formulaIds,
    };
    await post('/policies', policyBody, reviewerCookie).expect(403);
    await post('/policies', {
      ...policyBody,
      config: { ...attendanceConfig, lateGraceMinutes: 30 },
    }).expect(400);
    const policy = (
      await post('/policies', {
        ...policyBody,
        ruleId: attendanceRule.id,
        shiftGroupId: shiftGroup.id,
      }).expect(201)
    ).body;
    await post('/policies/' + policy.id + '/approve', {}).expect(403);
    await migrationPool!.query(
      `UPDATE attendance_policies SET approval_status='APPROVED',approved_by='fixture-reviewer',approved_at=now() WHERE id=$1`,
      [policy.id],
    );
    const assignment = (
      await post('/assignments', {
        employeeId,
        policyId: policy.id,
        shiftId,
        effectiveFrom: '2026-12-01',
      }).expect(201)
    ).body;
    await post('/assignments', {
      employeeId: outsideId,
      policyId: policy.id,
      shiftId,
      effectiveFrom: '2026-12-01',
    }).expect(201);
    const zone = assignment.shiftSnapshot.timeZone;
    expect(zone).toBe('UTC');
    const rows = [
      {
        employeeId,
        workDate: '2026-12-01',
        direction: 'IN',
        occurredAt: '2026-12-01T22:30:00Z',
      },
      {
        employeeId,
        workDate: '2026-12-01',
        direction: 'OUT',
        occurredAt: '2026-12-02T07:00:00Z',
      },
      {
        employeeId,
        workDate: '2026-12-02',
        direction: 'IN',
        occurredAt: '2026-12-02T22:00:00Z',
      },
      {
        employeeId,
        workDate: '2026-12-04',
        direction: 'IN',
        occurredAt: '2026-12-05T02:00:00Z',
      },
      {
        employeeId,
        workDate: '2026-12-04',
        direction: 'OUT',
        occurredAt: '2026-12-05T06:00:00Z',
      },
    ];
    await post('/punches', {
      reason: 'Manual attendance',
      rows: [rows[0]],
    }).expect(201, { inserted: 1, duplicates: 0 });
    await post('/import', { reason: 'Bulk fixture', rows }).expect(201, {
      inserted: 4,
      duplicates: 1,
    });
    await post('/import', { reason: 'Retry', rows }).expect(201, {
      inserted: 0,
      duplicates: 5,
    });
    await post('/import', {
      reason: 'Conflict',
      rows: [{ ...rows[0], direction: 'OUT' }],
    }).expect(400);
    await post('/punches', {
      reason: 'Bad offset',
      rows: [{ ...rows[0], occurredAt: '2026-12-01T22:30:00' }],
    }).expect(400);
    const calculated = await post('/calculate', {
      employeeIds: [employeeId],
      from: '2026-12-01',
      to: '2026-12-07',
    }).expect(201);
    expect(
      calculated.body.results.map((r: { status: string }) => r.status),
    ).toEqual([
      'PRESENT',
      'PENDING',
      'LEAVE',
      'HALF_DAY',
      'HOLIDAY',
      'WEEKLY_OFF',
      'PENDING',
    ]);
    const first = calculated.body.results[0];
    expect(first.result).toMatchObject({
      netWorkedMinutes: '510.00',
      lateMinutes: '15.00',
      eligibleOvertimeMinutes: '30.00',
    });
    const correction = (
      await post('/regularizations', {
        employeeId,
        workDate: '2026-12-02',
        reason: 'Missing OUT',
        explicitAbsent: false,
        punches: [
          { direction: 'IN', occurredAt: '2026-12-02T22:00:00Z' },
          { direction: 'OUT', occurredAt: '2026-12-03T06:00:00Z' },
        ],
      }).expect(201)
    ).body;
    await post('/regularizations/' + correction.id + '/approve', {}).expect(
      403,
    );
    const corrected = await post(
      '/regularizations/' + correction.id + '/approve',
      {},
      reviewerCookie,
    ).expect(201);
    expect(corrected.body.daily).toMatchObject({
      revision: 2,
      status: 'PRESENT',
      correctionId: correction.id,
    });
    const raw = await http
      .get(
        '/api/v1/attendance/punches?employeeId=' +
          employeeId +
          '&date=2026-12-02',
      )
      .set('Cookie', adminCookie)
      .expect(200);
    expect(raw.body).toHaveLength(1);
    const absent = (
      await post('/regularizations', {
        employeeId,
        workDate: '2026-12-07',
        reason: 'Recorded absence',
        explicitAbsent: true,
        punches: [],
      }).expect(201)
    ).body;
    await post(
      '/regularizations/' + absent.id + '/approve',
      {},
      reviewerCookie,
    ).expect(201);
    const outside = (
      await post('/regularizations', {
        employeeId: outsideId,
        workDate: '2026-12-07',
        reason: 'Outside scope',
        explicitAbsent: true,
        punches: [],
      }).expect(201)
    ).body;
    await post(
      '/regularizations/' + outside.id + '/approve',
      {},
      reviewerCookie,
    ).expect(404);
    const versionTemplate = library.body.templates.find(
      (t: { code: string }) => t.code === 'ATT-006',
    );
    const later = await http
      .post('/api/v1/formulas/ATT-006/versions')
      .set('Cookie', adminCookie)
      .send({
        effectiveFrom: '2026-12-10',
        rule: {
          ...versionTemplate.rule,
          parameters: { LATE_GRACE: '30' },
          tests: [
            { inputs: { FIRST_IN: '30', SHIFT_START: '0' }, expected: '0.00' },
          ],
        },
      })
      .expect(201);
    await http
      .post('/api/v1/formulas/versions/' + later.body.id + '/test')
      .set('Cookie', adminCookie)
      .expect(201);
    await service.transition(reviewer, later.body.id, 'approve');
    await service.transition(reviewer, later.body.id, 'activate');
    await migrationPool!.query(
      "UPDATE shifts SET start_time='21:00',updated_at=now() WHERE id=$1",
      [shiftId],
    );
    const recalc = await post('/calculate', {
      employeeIds: [employeeId],
      from: '2026-12-01',
      to: '2026-12-01',
    }).expect(201);
    expect(recalc.body.results[0]).toMatchObject({
      revision: 2,
      result: { lateMinutes: '15.00' },
    });
    expect(
      recalc.body.results[0].trace.formulas.find(
        (t: { code: string }) => t.code === 'ATT-006',
      ).versionId,
    ).toBe(formulaIds['ATT-006']);
    const detail = await http
      .get('/api/v1/attendance/daily/' + first.id)
      .set('Cookie', reviewerCookie)
      .expect(200);
    expect(detail.body.history).toHaveLength(2);
    const register = await http
      .get(
        '/api/v1/attendance/register?employeeId=' +
          employeeId +
          '&from=2026-12-01&to=2026-12-07',
      )
      .set('Cookie', reviewerCookie)
      .expect(200);
    expect(register.body).toHaveLength(7);
    await http
      .get(
        '/api/v1/attendance/register?employeeId=' +
          outsideId +
          '&from=2026-12-01&to=2026-12-07',
      )
      .set('Cookie', reviewerCookie)
      .expect(404);
    const summary = await http
      .get(
        '/api/v1/attendance/summary?employeeId=' +
          employeeId +
          '&month=2026-12',
      )
      .set('Cookie', reviewerCookie)
      .expect(200);
    expect(summary.body).toMatchObject({
      presentDays: '2.00',
      halfDays: '1.00',
      paidLeaveDays: '1.50',
      recordedAbsenceDays: '1.00',
      holidayDays: '1.00',
      weeklyOffDays: '1.00',
      paidOffDays: '2.00',
      eligibleOvertimeMinutes: '30.00',
    });
    const monthlyRegister = await http
      .get('/api/v1/attendance/summaries?month=2026-12')
      .set('Cookie', reviewerCookie)
      .expect(200);
    expect(
      monthlyRegister.body.rows.some(
        (r: { employeeId: string }) => r.employeeId === employeeId,
      ),
    ).toBe(true);
    expect(
      monthlyRegister.body.rows.some(
        (r: { employeeId: string }) => r.employeeId === outsideId,
      ),
    ).toBe(false);
    const database = app!.get(DatabaseService);
    expect(
      await database.withTenant(secondActiveTenantId, (tx) =>
        tx.attendanceDaily.findUnique({ where: { id: first.id } }),
      ),
    ).toBeNull();
    const audit = await database.withTenant(activeTenantId, (tx) =>
      tx.tenantAuditEvent.findMany({ where: { targetId: correction.id } }),
    );
    expect(audit.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'attendance.correction.create',
        'attendance.correction.approve',
      ]),
    );

    // A short employment period permits complete monthly review during December.
    const reviewEmployees = [randomUUID(), randomUUID()];
    salaryFixtureEmployeeIds.push(...reviewEmployees);
    const finalUser = 'attendance_reviewer_' + randomUUID();
    const finalMember = 'attendance_member_' + randomUUID();
    await migrationPool!.query(
      "INSERT INTO users(id,name,email,email_verified,created_at,updated_at) VALUES($1,'Final attendance reviewer',$2,false,now(),now())",
      [finalUser, finalReviewerEmail],
    );
    await migrationPool!.query(
      "INSERT INTO tenant_memberships(id,tenant_id,user_id,status,auth_version,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',1,now(),now())",
      [finalMember, activeTenantId, finalUser],
    );
    await migrationPool!.query(
      "INSERT INTO tenant_membership_roles(tenant_id,membership_id,role_id,assigned_by_user_id,assigned_at) SELECT $1,$2,id,$3,now() FROM tenant_roles WHERE tenant_id=$1 AND code='MANAGER'",
      [activeTenantId, finalMember, activeUserId],
    );
    await migrationPool!.query(
      'INSERT INTO tenant_membership_branches(tenant_id,membership_id,branch_id,assigned_by_user_id,assigned_at) VALUES($1,$2,$3,$4,now())',
      [activeTenantId, finalMember, managerBranchId, activeUserId],
    );
    await requestOtp(finalReviewerEmail, activeTenantSlug);
    const finalCookie = sessionCookieHeader(
      await signIn(
        finalReviewerEmail,
        await readOtp(finalReviewerEmail),
        activeTenantSlug,
      ),
    );
    await post('/review/workflows', {
      name: 'Two independent reviews',
      effectiveFrom: '2026-12-01',
      stages: [
        { primary: 'user/' + managerMembershipId },
        { primary: 'user/' + finalMember },
      ],
    }).expect(201);
    await http
      .get(
        '/api/v1/attendance/review/preview?employeeId=' +
          outsideId +
          '&month=2026-12',
      )
      .set('Cookie', reviewerCookie)
      .expect(404);
    const reviewIds: string[] = [];
    const dailyIds: string[] = [];
    for (const [index, id] of reviewEmployees.entries()) {
      await migrationPool!.query(
        "INSERT INTO employees(id,tenant_id,code,first_name,joining_date,last_working_date,status,branch_id,profile,revision) VALUES($1,$2,$3,'Review fixture','2026-12-01','2026-12-01','Separated',$4,'{}',1)",
        [id, activeTenantId, 'REVIEW_' + index, managerBranchId],
      );
      await post('/assignments', {
        employeeId: id,
        policyId: policy.id,
        shiftId,
        effectiveFrom: '2026-12-01',
      }).expect(201);
      const punches = [
        {
          employeeId: id,
          workDate: '2026-12-01',
          direction: 'IN',
          occurredAt: '2026-12-01T21:00:00Z',
        },
        {
          employeeId: id,
          workDate: '2026-12-01',
          direction: 'OUT',
          occurredAt: '2026-12-02T06:00:00Z',
        },
      ];
      await post('/import', { reason: 'Review fixture', rows: punches }).expect(
        201,
      );
      const calcBody = {
        employeeIds: [id],
        from: '2026-12-01',
        to: '2026-12-01',
      };
      const computed = (await post('/calculate', calcBody).expect(201)).body
        .results[0];
      dailyIds.push(computed.id);
      const submit = { employeeId: id, month: '2026-12' };
      await post('/review/submit', submit).expect(400);
      await post('/verification/' + computed.id + '/verify', {
        reason: 'Self check',
      }).expect(403);
      await post(
        '/verification/' + computed.id + '/exception',
        { reason: 'Investigate' },
        reviewerCookie,
      ).expect(201);
      await post('/review/submit', submit).expect(400);
      const requestBody = {
        employeeId: id,
        workDate: '2026-12-01',
        reason: 'Check time',
        explicitAbsent: true,
        punches: [],
      };
      const pendingCorrection = (
        await post('/regularizations', requestBody).expect(201)
      ).body;
      await post(
        '/verification/' + computed.id + '/verify',
        { reason: 'Pending correction' },
        reviewerCookie,
      ).expect(400);
      await post(
        '/regularizations/' + pendingCorrection.id + '/reject',
        { reason: 'Original punches valid' },
        reviewerCookie,
      ).expect(201);
      await post(
        '/verification/' + computed.id + '/verify',
        { reason: 'Verified punches' },
        reviewerCookie,
      ).expect(201);
      const pendingLeave = randomUUID();
      attendanceFixtureLeaveIds.push(pendingLeave);
      await migrationPool!.query(
        `INSERT INTO leave_application(id,tenant_id,"employeeId",cycle,"policyId","typeId",snapshot,start,"end",part,days,reason,status,cancelling,actor)
        VALUES($1,$2,$3,'2026-01-01',$4,$5,'{"paid":true}','2026-12-01','2026-12-01','Full',1,'Pending fixture','Pending',false,$6)`,
        [
          pendingLeave,
          activeTenantId,
          id,
          leavePolicyId,
          leaveTypeId,
          activeUserId,
        ],
      );
      await post('/review/submit', submit).expect(400);
      await migrationPool!.query(
        "UPDATE leave_application SET status='Rejected' WHERE id=$1",
        [pendingLeave],
      );
      const submitted = (await post('/review/submit', submit).expect(201)).body;
      reviewIds.push(submitted.id);
      await post('/review/' + submitted.id + '/approve', { stage: 0 }).expect(
        403,
      );
      // A source request created after submission must also block approval.
      const laterCorrection = (
        await post('/regularizations', requestBody).expect(201)
      ).body;
      await post(
        '/review/' + submitted.id + '/approve',
        { stage: 0 },
        reviewerCookie,
      ).expect(409);
      await post(
        '/regularizations/' + laterCorrection.id + '/reject',
        { reason: 'No correction needed' },
        reviewerCookie,
      ).expect(201);
    }
    const bulk = (stage: number) => ({
      reviews: reviewIds.map((id) => ({ id, stage })),
    });
    await post(
      '/review/bulk-approve',
      {
        reviews: [
          { id: reviewIds[0], stage: 0 },
          { id: reviewIds[1], stage: 1 },
        ],
      },
      reviewerCookie,
    ).expect(400);
    const firstStage = await post(
      '/review/bulk-approve',
      bulk(0),
      reviewerCookie,
    ).expect(201);
    expect(
      firstStage.body.every((r: { stageIndex: number }) => r.stageIndex === 1),
    ).toBe(true);
    await post(
      '/review/' + reviewIds[0] + '/approve',
      { stage: 1 },
      reviewerCookie,
    ).expect(403);
    const approved = await post(
      '/review/bulk-approve',
      bulk(1),
      finalCookie,
    ).expect(201);
    expect(
      approved.body.every((r: { status: string }) => r.status === 'APPROVED'),
    ).toBe(true);
    for (const id of reviewIds) {
      await post(
        '/review/' + id + '/lock',
        { reason: 'Monthly close' },
        reviewerCookie,
      ).expect(403);
      await post('/review/' + id + '/lock', { reason: 'Monthly close' }).expect(
        201,
      );
    }
    const frozen = await http
      .get(
        '/api/v1/attendance/summary?employeeId=' +
          reviewEmployees[0] +
          '&month=2026-12',
      )
      .set('Cookie', adminCookie)
      .expect(200);
    expect(frozen.body).toMatchObject({
      reviewStatus: 'LOCKED',
      snapshotId: approved.body[0].snapshotId,
    });
    const lockedCalc = {
      employeeIds: [reviewEmployees[0]],
      from: '2026-12-01',
      to: '2026-12-01',
    };
    await post('/calculate', lockedCalc).expect(409);
    await post(
      '/verification/' + dailyIds[0] + '/exception',
      { reason: 'Locked' },
      reviewerCookie,
    ).expect(409);
    await post('/regularizations', {
      employeeId: reviewEmployees[0],
      workDate: '2026-12-01',
      reason: 'Locked',
      explicitAbsent: true,
      punches: [],
    }).expect(409);
    await post('/punches', {
      reason: 'Locked',
      rows: [
        {
          employeeId: reviewEmployees[0],
          workDate: '2026-12-01',
          direction: 'IN',
          occurredAt: '2026-12-01T21:01:00Z',
        },
      ],
    }).expect(409);
    const payroll = (path: string, payload: object, cookie = adminCookie) =>
      http
        .post('/api/v1/payroll/' + path)
        .set('Cookie', cookie)
        .send(payload);
    const periodRequest = {
      month: '2026-12',
      requiredCodes: [],
      reason: 'Test fixture has no applicable statutory obligations',
    };
    await payroll('periods', periodRequest, reviewerCookie).expect(403);
    const payrollPeriod = (await payroll('periods', periodRequest).expect(201))
      .body;
    await payroll('periods', periodRequest).expect(409);
    const payrollSelection = {
      periodId: payrollPeriod.id,
      employeeIds: [reviewEmployees[0], employeeId],
    };
    const readiness = (await payroll('preview', payrollSelection).expect(201))
      .body;
    expect(readiness[0].exception).toContain('approved salary');
    expect(readiness[1].exception).toContain('Locked monthly attendance');
    const extra = (
      await payroll('adjustments', {
        periodId: payrollPeriod.id,
        employeeId: reviewEmployees[0],
        kind: 'EARNING',
        amount: '100.00',
        reason: 'Test allowance',
      }).expect(201)
    ).body;
    await payroll('adjustments/' + extra.id + '/approve', {}).expect(403);
    expect(
      await database.withTenant(secondActiveTenantId, (tx) =>
        tx.payrollPeriod.findUnique({ where: { id: payrollPeriod.id } }),
      ),
    ).toBeNull();
    const salaryMaster = await migrationPool!.query(
      "SELECT id FROM salary_structures WHERE tenant_id=$1 AND code='STANDARD'",
      [activeTenantId],
    );
    let otherPayrollReviewId: string | undefined;
    if (salaryMaster.rows.length) {
      const payload = {
        employeeId: reviewEmployees[1],
        structureId: salaryMaster.rows[0].id,
        effectiveFrom: '2026-12-01',
        inputs: { TARGET_GROSS: '50000', EMI: '1000', BALANCE: '2000' },
        reason: 'Payroll fixture',
      };
      const salary = (
        await http
          .post('/api/v1/salary-setup/assignments')
          .set('Cookie', adminCookie)
          .send(payload)
          .expect(201)
      ).body;
      await http
        .post('/api/v1/salary-setup/assignments/' + salary.id + '/submit')
        .set('Cookie', adminCookie)
        .send({})
        .expect(201);
      await http
        .post('/api/v1/salary-setup/assignments/' + salary.id + '/approve')
        .set('Cookie', reviewerCookie)
        .send({})
        .expect(201);
      const cases = {
        'PAY-019': {
          inputs: {
            MONTHLY_SALARY: '3100',
            PAYABLE_DAYS: '1',
            SALARY_DAYS: '31',
          },
          expected: '100.00',
        },
        'PAY-007': {
          inputs: { PAYABLE_EARNING_COMPONENTS: ['100'] },
          expected: '100.00',
        },
        'PAY-011': {
          inputs: { APPLICABLE_DEDUCTIONS: ['10'] },
          expected: '10.00',
        },
        'PAY-012': {
          inputs: { TOTAL_EARNINGS: '100', TOTAL_DEDUCTIONS: '10' },
          expected: '90.00',
        },
        'PAY-008': {
          inputs: { HOURLY_RATE: '100', APPROVED_OT_HOURS: '1' },
          expected: '200.00',
        },
      };
      for (const [code, test] of Object.entries(cases)) {
        const template = library.body.templates.find(
          (t: { code: string }) => t.code === code,
        );
        const draft = (
          await http
            .post('/api/v1/formulas/' + code + '/versions')
            .set('Cookie', adminCookie)
            .send({
              rule: { ...template.rule, tests: [test] },
              effectiveFrom: '2026-12-01',
            })
            .expect(201)
        ).body;
        await http
          .post('/api/v1/formulas/versions/' + draft.id + '/test')
          .set('Cookie', adminCookie)
          .expect(201);
        await service.transition(reviewer, draft.id, 'approve');
        await service.transition(reviewer, draft.id, 'activate');
      }
      const selection = {
        periodId: payrollPeriod.id,
        employeeIds: [reviewEmployees[1]],
      };
      const preview = (await payroll('preview', selection).expect(201)).body[0];
      expect(preview).toMatchObject({
        ready: false,
        exception: expect.stringContaining(
          'Missing approved input HOURLY_RATE',
        ),
      });
      const rate = (
        await payroll('adjustments', {
          periodId: payrollPeriod.id,
          employeeId: reviewEmployees[1],
          kind: 'OT_RATE',
          amount: '100.00',
          reason: 'Overnight overtime rate',
        }).expect(201)
      ).body;
      await payroll('adjustments/' + rate.id + '/approve', {}).expect(403);
      await payroll(
        'adjustments/' + rate.id + '/approve',
        {},
        reviewerCookie,
      ).expect(201);
      const readyPreview = (await payroll('preview', selection).expect(201))
        .body[0];
      expect(readyPreview, JSON.stringify(readyPreview)).toMatchObject({
        ready: true,
      });
      expect(readyPreview.data.ledger).toContainEqual({
        code: 'OVERTIME',
        category: 'EARNING',
        amount: '200.00',
      });
      const processed = (await payroll('process', selection).expect(201))
        .body[0];
      expect(processed.revision).toBe(1);
      expect(processed.data.net).toBe(readyPreview.data.net);
      expect(
        (await payroll('process', selection).expect(201)).body[0].exception,
      ).toContain('already exists');
      expect(
        (await payroll('recalculate', selection).expect(201)).body[0].id,
      ).toBe(processed.id);
      // Phase 6 uses the same approved salary and locked attendance evidence.
      await payroll('review/workflows', {
        effectiveMonth: '2026-12',
        stages: [
          { primary: 'user/' + managerMembershipId, fallback: '' },
          { primary: 'user/' + finalMember, fallback: '' },
        ],
      }).expect(201);
      const submitReview = async (draftId: string) =>
        (await payroll('review/submit', { draftId }).expect(201)).body;
      let review = await submitReview(processed.id);
      const approveStage = (
        reviewId: string,
        stage: number,
        cookie = reviewerCookie,
      ) =>
        payroll(
          'review/approve',
          { reviews: [{ id: reviewId, stage }] },
          cookie,
        );
      await approveStage(review.id, 0, adminCookie).expect(403);
      await payroll(
        'review/finalize',
        { reviews: [{ id: review.id }] },
        reviewerCookie,
      ).expect(400);
      await payroll(
        'review/' + review.id + '/reject',
        { stage: 0, reason: 'Check allowance' },
        reviewerCookie,
      ).expect(201);
      review = await submitReview(processed.id);
      const first = (await approveStage(review.id, 0).expect(201)).body;
      expect(first.results[0].stageIndex).toBe(1);
      await approveStage(review.id, 1).expect(403);
      const allowance = (
        await payroll('adjustments', {
          periodId: payrollPeriod.id,
          employeeId: reviewEmployees[1],
          kind: 'EARNING',
          amount: '25.00',
          reason: 'Approved allowance',
        }).expect(201)
      ).body;
      await approveStage(review.id, 1, finalCookie).expect(400);
      await payroll(
        'adjustments/' + allowance.id + '/approve',
        {},
        reviewerCookie,
      ).expect(201);
      const latest = (await payroll('recalculate', selection).expect(201))
        .body[0];
      expect(latest.revision).toBe(2);
      review = await submitReview(latest.id);
      await payroll(
        'review/approve',
        {
          reviews: [
            { id: review.id, stage: 0 },
            { id: review.id, stage: 0 },
          ],
        },
        reviewerCookie,
      ).expect(400);
      // Process the second employee so bulk approval exercises two distinct reviews.
      const secondSalary = (
        await http
          .post('/api/v1/salary-setup/assignments')
          .set('Cookie', adminCookie)
          .send({ ...payload, employeeId: reviewEmployees[0] })
          .expect(201)
      ).body;
      await http
        .post('/api/v1/salary-setup/assignments/' + secondSalary.id + '/submit')
        .set('Cookie', adminCookie)
        .send({})
        .expect(201);
      await http
        .post(
          '/api/v1/salary-setup/assignments/' + secondSalary.id + '/approve',
        )
        .set('Cookie', reviewerCookie)
        .send({})
        .expect(201);
      await payroll(
        'adjustments/' + extra.id + '/approve',
        {},
        reviewerCookie,
      ).expect(201);
      const secondRate = (
        await payroll('adjustments', {
          periodId: payrollPeriod.id,
          employeeId: reviewEmployees[0],
          kind: 'OT_RATE',
          amount: '100',
          reason: 'Overtime rate',
        }).expect(201)
      ).body;
      await payroll(
        'adjustments/' + secondRate.id + '/approve',
        {},
        reviewerCookie,
      ).expect(201);
      const otherDraft = (
        await payroll('process', {
          periodId: payrollPeriod.id,
          employeeIds: [reviewEmployees[0]],
        }).expect(201)
      ).body[0];
      expect(otherDraft, JSON.stringify(otherDraft)).toHaveProperty(
        'revision',
        1,
      );
      const otherReview = await submitReview(otherDraft.id);
      otherPayrollReviewId = otherReview.id;
      await payroll(
        'review/approve',
        {
          reviews: [
            { id: review.id, stage: 0 },
            { id: otherReview.id, stage: 1 },
          ],
        },
        reviewerCookie,
      ).expect(400);
      const bulk = (stage: number) => ({
        reviews: [
          { id: review.id, stage },
          { id: otherReview.id, stage },
        ],
      });
      expect(
        (await payroll('review/approve', bulk(0), reviewerCookie).expect(201))
          .body.results,
      ).toHaveLength(2);
      expect(
        (
          await payroll('review/approve', bulk(1), finalCookie).expect(201)
        ).body.results.every(
          (r: { status: string }) => r.status === 'APPROVED',
        ),
      ).toBe(true);

      await payroll(
        'review/finalize',
        { reviews: [{ id: review.id }] },
        adminCookie,
      ).expect(403);
      // Simulate changed mandatory statutory applicability using the fixture's database owner.
      // Runtime roles cannot directly edit a payroll period.
      await migrationPool!.query(
        "UPDATE payroll_periods SET statutory_review='REQUIRED',required_codes=ARRAY['STAT-001'] WHERE id=$1",
        [payrollPeriod.id],
      );
      const missingStat = (
        await payroll(
          'review/finalize',
          { reviews: [{ id: review.id }] },
          reviewerCookie,
        ).expect(201)
      ).body;
      expect(missingStat.status).toBe('INVALIDATED');
      expect(missingStat.exceptions[0].exception).toContain(
        'Verified statutory configuration',
      );
      expect(
        await database.withTenant(activeTenantId, (tx) =>
          tx.finalizedPayroll.count({ where: { periodId: payrollPeriod.id } }),
        ),
      ).toBe(0);
      await migrationPool!.query(
        "UPDATE payroll_periods SET statutory_review='NONE_APPLICABLE',required_codes=ARRAY[]::text[] WHERE id=$1",
        [payrollPeriod.id],
      );
      review = await submitReview(latest.id);
      await approveStage(review.id, 0).expect(201);
      await approveStage(review.id, 1, finalCookie).expect(201);

      const previousEncryptionKey = process.env.EMPLOYEE_ENCRYPTION_KEY;
      process.env.EMPLOYEE_ENCRYPTION_KEY = randomBytes(32).toString('hex');
      const bankId = randomUUID();
      payrollBankIds.push(bankId);
      await migrationPool!.query(
        "INSERT INTO banks(id,tenant_id,name,code,updated_at) VALUES($1,$2,'Fixture bank','PAYSLIP_BANK',now())",
        [bankId, activeTenantId],
      );
      const bankAccount = '001234567890';
      await migrationPool!.query(
        'UPDATE employees SET bank_id=$1,secrets=$2 WHERE id=$3',
        [
          bankId,
          seal(
            {
              accountHolder: 'Fixture employee',
              accountNumber: bankAccount,
              ifsc: 'TEST0001234',
              accountType: 'Savings',
              pan: 'PRIVATEPAN123',
            },
            activeTenantId + reviewEmployees[1],
          ),
          reviewEmployees[1],
        ],
      );
      const finalized = (
        await payroll(
          'review/finalize',
          { reviews: [{ id: review.id }] },
          reviewerCookie,
        ).expect(201)
      ).body.results[0];
      // Phase 7: preserve finalized values, privately generate and publish the official PDF.
      const output = (path: string, body: object, cookie = adminCookie) =>
        http
          .post('/api/v1/payroll/outputs/' + path)
          .set('Cookie', cookie)
          .send(body);
      await output('branding', {
        payload: JSON.stringify({
          companyName: 'Fixture payroll',
          subtitle: 'Confidential',
          address: 'Head office',
          accent: '#164E63',
          footer: 'Private',
        }),
      }).expect(201);
      const selectionOutput = { finalizedIds: [finalized.id] };
      await output('generate', selectionOutput, reviewerCookie).expect(403);
      const concurrent = await Promise.all([
        output('generate', selectionOutput).expect(201),
        output('generate', selectionOutput).expect(201),
      ]);
      const slip = concurrent[0].body[0];
      expect(concurrent[1].body[0].id).toBe(slip.id);
      expect(slip.status).toBe('DRAFT');
      payslipFileIds.push(slip.fileId);
      expect(
        (await output('generate', selectionOutput).expect(201)).body[0].id,
      ).toBe(slip.id);
      await output(
        'payslips/' + slip.id + '/publish',
        {},
        reviewerCookie,
      ).expect(400);
      await output('payslips/' + slip.id + '/review', {}).expect(403);
      const member = 'payslip-member-' + randomUUID(),
        user = 'payslip-user-' + randomUUID();
      await migrationPool!.query(
        "INSERT INTO users(id,name,email,email_verified,created_at,updated_at) VALUES($1,'Payslip employee',$2,false,now(),now())",
        [user, payslipEmployeeEmail],
      );
      await migrationPool!.query(
        "INSERT INTO tenant_memberships(id,tenant_id,user_id,status,auth_version,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',1,now(),now())",
        [member, activeTenantId, user],
      );
      await migrationPool!.query(
        "INSERT INTO tenant_membership_roles(tenant_id,membership_id,role_id,assigned_by_user_id,assigned_at) SELECT $1,$2,id,$3,now() FROM tenant_roles WHERE tenant_id=$1 AND code='EMPLOYEE'",
        [activeTenantId, member, activeUserId],
      );
      await migrationPool!.query(
        'INSERT INTO tenant_membership_branches(tenant_id,membership_id,branch_id,assigned_by_user_id,assigned_at) VALUES($1,$2,$3,$4,now())',
        [activeTenantId, member, managerBranchId, activeUserId],
      );
      await migrationPool!.query(
        "UPDATE employees SET membership_id=$1,status='Active' WHERE id=$2",
        [member, reviewEmployees[1]],
      );
      await requestOtp(payslipEmployeeEmail, activeTenantSlug);
      const employeeCookie = sessionCookieHeader(
        await signIn(
          payslipEmployeeEmail,
          await readOtp(payslipEmployeeEmail),
          activeTenantSlug,
        ),
      );
      const selfSlips = () =>
        http.get('/api/v1/self-service/payslips').set('Cookie', employeeCookie);
      expect((await selfSlips().expect(200)).body).toHaveLength(0);
      await http
        .get('/api/v1/self-service/payslips/' + slip.id + '/pdf')
        .set('Cookie', employeeCookie)
        .expect(404);
      await output(
        'payslips/' + slip.id + '/reject',
        { reason: 'Branding review' },
        reviewerCookie,
      ).expect(201);
      const regenerated = (
        await output('generate', selectionOutput).expect(201)
      ).body[0];
      expect(regenerated.version).toBe(2);
      payslipFileIds.push(regenerated.fileId);
      await output(
        'payslips/' + regenerated.id + '/review',
        {},
        reviewerCookie,
      ).expect(201);
      await output(
        'payslips/' + regenerated.id + '/publish',
        {},
        reviewerCookie,
      ).expect(201);
      const mine = (await selfSlips().expect(200)).body;
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        id: regenerated.id,
        net: finalized.data.net,
      });
      await http
        .get('/api/v1/self-service/payslips/' + regenerated.id + '/pdf')
        .set('Cookie', employeeCookie)
        .expect(200)
        .expect('Content-Type', /application\/pdf/)
        .expect('Cache-Control', 'private, no-store');
      await http
        .get('/api/v1/self-service/payslips/' + regenerated.id + '/pdf')
        .set('Cookie', finalCookie)
        .expect(404);
      await http
        .get('/api/v1/payroll/outputs/payslips/' + regenerated.id + '/pdf')
        .set('Cookie', employeeCookie)
        .expect(403);
      const report = (kind: string, cookie = adminCookie, format?: string) =>
        http
          .get(
            '/api/v1/payroll/outputs/reports/' +
              kind +
              '?periodId=' +
              payrollPeriod.id +
              (format ? '&format=' + format : ''),
          )
          .set('Cookie', cookie);
      const register = (await report('register').expect(200)).body;
      expect(register.rows[0]).toMatchObject({
        Net: finalized.data.net,
        Gross: finalized.data.gross,
        Deductions: finalized.data.deductions,
      });
      for (const kind of [
        'summary',
        'history',
        'earnings',
        'deductions',
        'attendance',
        'lop',
        'overtime',
        'adjustments',
        'revisions',
        'statutory',
        'statutory-summary',
      ])
        await report(kind).expect(200);
      await report('register', employeeCookie).expect(403);
      await http
        .get(
          '/api/v1/payroll/outputs/reports/register?periodId=' +
            payrollPeriod.id +
            '&employeeId=' +
            outsideId,
        )
        .set('Cookie', reviewerCookie)
        .expect(404);
      await output('generate', {
        finalizedIds: [finalized.id, finalized.id],
      }).expect(400);

      await report('register', reviewerCookie, 'csv')
        .expect(200)
        .expect('Content-Type', /text\/csv/);
      await report('register', adminCookie, 'xlsx')
        .expect(200)
        .expect('Content-Type', /spreadsheetml/);
      await report('bank', reviewerCookie).expect(403);
      const maskedBank = (await report('bank').expect(200)).body;
      expect(maskedBank.rows[0].Account).toMatch(/7890$/);
      expect(JSON.stringify(maskedBank)).not.toContain(bankAccount);
      const fullBank = await report('bank', adminCookie, 'csv').expect(200);
      expect(fullBank.text).toContain(bankAccount);
      expect(fullBank.text).not.toContain('PRIVATEPAN123');
      expect(
        await database.withTenant(secondActiveTenantId, (tx) =>
          tx.payslip.findUnique({ where: { id: regenerated.id } }),
        ),
      ).toBeNull();
      await migrationPool!.query(
        "UPDATE employees SET status='Separated' WHERE id=$1",
        [reviewEmployees[1]],
      );
      if (previousEncryptionKey)
        process.env.EMPLOYEE_ENCRYPTION_KEY = previousEncryptionKey;
      else delete process.env.EMPLOYEE_ENCRYPTION_KEY;

      expect(finalized.data.net).toBe(latest.data.net);
      expect(finalized.snapshotId).toBe(approved.body[1].snapshotId);
      await payroll(
        'review/finalize',
        { reviews: [{ id: review.id }] },
        reviewerCookie,
      ).expect(400);
      expect(
        (await payroll('recalculate', selection).expect(201)).body[0].exception,
      ).toContain('locked');
      await payroll('adjustments', {
        periodId: payrollPeriod.id,
        employeeId: reviewEmployees[1],
        kind: 'DEDUCTION',
        amount: '10',
        reason: 'Locked adjustment',
      }).expect(400);
      await payroll('review/lock-period', {
        periodId: payrollPeriod.id,
        reason: 'Other employees outstanding',
      }).expect(400);
      const reversal = (
        await payroll('review/reversals', {
          finalizedId: finalized.id,
          reason: 'Full accounting reversal',
        }).expect(201)
      ).body;
      await payroll('review/reversals/' + reversal.id + '/approve', {
        reason: 'Self review',
      }).expect(403);
      const reversed = (
        await payroll(
          'review/reversals/' + reversal.id + '/approve',
          { reason: 'Verified reversal' },
          reviewerCookie,
        ).expect(201)
      ).body;
      expect(reversed.reversalData.net).toBe('-' + finalized.data.net);
      const reversedRegister = (await report('register').expect(200)).body;
      expect(reversedRegister.rows).toHaveLength(2);
      expect(reversedRegister.summary[0].Net).toBe('0');
      expect((await report('bank').expect(200)).body.rows).toHaveLength(0);

      await payroll('review/reversals', {
        finalizedId: finalized.id,
        reason: 'Duplicate reversal',
      }).expect(409);
      expect(
        await database.withTenant(secondActiveTenantId, (tx) =>
          tx.finalizedPayroll.findUnique({ where: { id: finalized.id } }),
        ),
      ).toBeNull();
      const reviewed = await http
        .get('/api/v1/payroll/review/' + review.id)
        .set('Cookie', reviewerCookie)
        .expect(200);
      expect(
        reviewed.body.decisions.map((d: { action: string }) => d.action),
      ).toEqual(['SUBMIT', 'APPROVE_STAGE', 'APPROVE', 'FINALIZE']);
      expect(reviewed.body.finalized.digest).toBe(latest.digest);
      const correctionPeriod = (
        await payroll('periods', {
          month: '2027-01',
          requiredCodes: [],
          reason: 'Correction test',
        }).expect(201)
      ).body;
      // The separated employee cannot receive a new assignment in January; correction eligibility is checked explicitly.
      await payroll('adjustments', {
        periodId: correctionPeriod.id,
        employeeId: reviewEmployees[1],
        kind: 'EARNING',
        amount: '10',
        reason: 'Correction',
        sourceFinalizedId: finalized.id,
      }).expect(400);
    }
    const snapshotId = approved.body[1].snapshotId as string;
    await expect(
      migrationPool!.query(
        `INSERT INTO leave_application(id,tenant_id,"employeeId",cycle,"policyId","typeId",snapshot,start,"end",part,days,reason,status,cancelling,actor)
      VALUES($1,$2,$3,'2026-01-01',$4,$5,'{"paid":true}','2026-12-01','2026-12-01','Full',1,'Locked fixture','Pending',false,$6)`,
        [
          randomUUID(),
          activeTenantId,
          reviewEmployees[1],
          leavePolicyId,
          leaveTypeId,
          activeUserId,
        ],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await database.withTenant(activeTenantId, (tx) =>
      app!
        .get(AttendanceReviewService)
        .linkFinalizedPayroll(
          tx,
          reviewer,
          snapshotId,
          'fixture-finalized-payroll',
        ),
    );
    await post('/review/' + reviewIds[1] + '/reopen', {
      reason: 'No reopening after payroll',
    }).expect(409);
    await post('/review/' + reviewIds[0] + '/reopen', {
      reason: 'Correct attendance',
    }).expect(201);
    if (otherPayrollReviewId) {
      await payroll(
        'review/finalize',
        { reviews: [{ id: otherPayrollReviewId }] },
        reviewerCookie,
      ).expect(400);
      const invalidated = await http
        .get('/api/v1/payroll/review/' + otherPayrollReviewId)
        .set('Cookie', reviewerCookie)
        .expect(200);
      expect(invalidated.body.review.status).toBe('INVALIDATED');
      expect(invalidated.body.decisions.at(-1).reason).toContain(
        'Attendance snapshot reopened',
      );
    }

    const recalculated = (await post('/calculate', lockedCalc).expect(201)).body
      .results[0];
    await post(
      '/verification/' + dailyIds[0] + '/verify',
      { reason: 'Old revision' },
      reviewerCookie,
    ).expect(400);
    await post('/review/submit', {
      employeeId: reviewEmployees[0],
      month: '2026-12',
    }).expect(400);
    await post(
      '/verification/' + recalculated.id + '/verify',
      { reason: 'New calculation checked' },
      reviewerCookie,
    ).expect(201);
    const resubmitted = (
      await post('/review/submit', {
        employeeId: reviewEmployees[0],
        month: '2026-12',
      }).expect(201)
    ).body;
    expect(resubmitted).toMatchObject({ version: 2, status: 'SUBMITTED' });

    const history = await http
      .get('/api/v1/attendance/review/' + reviewIds[0])
      .set('Cookie', adminCookie)
      .expect(200);
    expect(history.body.review).toMatchObject({
      status: 'REOPENED',
      snapshot: { id: approved.body[0].snapshotId },
    });
    expect(
      history.body.review.decisions.map((r: { action: string }) => r.action),
    ).toEqual(['SUBMIT', 'APPROVE_STAGE', 'APPROVE', 'LOCK', 'REOPEN']);
    expect(
      await database.withTenant(secondActiveTenantId, (tx) =>
        tx.attendanceSnapshot.findUnique({ where: { id: snapshotId } }),
      ),
    ).toBeNull();
  }, 150000);
});
