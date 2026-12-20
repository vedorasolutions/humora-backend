import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import { Pool } from 'pg';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const runtimeEnvironment = dotenv.parse(
  await readFile(join(backendDirectory, process.env.HUMORA_ENV_FILE || '.env')),
);
for (const key of ['DATABASE_URL', 'AUTH_DATABASE_URL']) {
  const url = new URL(runtimeEnvironment[key]);
  url.pathname = '/humora_test';
  runtimeEnvironment[key] = url.href;
}
const migrationUrl = new URL(runtimeEnvironment.MIGRATION_DATABASE_URL);
migrationUrl.pathname = '/humora_test';

if (
  new URL(runtimeEnvironment.DATABASE_URL).pathname !== '/humora_test' ||
  new URL(runtimeEnvironment.AUTH_DATABASE_URL).pathname !== '/humora_test'
) {
  throw new Error(
    'Tenant isolation tests require the isolated humora_test database.',
  );
}

const migrationPool = new Pool({
  connectionString: migrationUrl.toString(),
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: 'humora-tenant-isolation-test-setup',
});
const runtimePool = new Pool({
  connectionString: runtimeEnvironment.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: 'humora-tenant-isolation-test-runtime',
});
const authPool = new Pool({
  connectionString: runtimeEnvironment.AUTH_DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: 'humora-tenant-isolation-test-auth',
});

const tenantIds = [randomUUID(), randomUUID()];
const branchIds = [randomUUID(), randomUUID()];
const userIds = [`rls_${randomUUID()}`, `rls_${randomUUID()}`];
const membershipIds = [
  `membership_${randomUUID()}`,
  `membership_${randomUUID()}`,
];
const tenantRoleIds = [`role_${randomUUID()}`, `role_${randomUUID()}`];
const emails = [
  `rls-${randomUUID()}@example.invalid`,
  `rls-${randomUUID()}@example.invalid`,
];
const invitationHashes = [0, 1].map(() =>
  createHash('sha256').update(randomBytes(32)).digest('hex'),
);
let stage = 'fixture creation';

async function seedFixtures() {
  const client = await migrationPool.connect();
  try {
    await client.query('BEGIN');
    for (let index = 0; index < tenantIds.length; index += 1) {
      await client.query(
        `INSERT INTO public.tenants (id, slug, name, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', statement_timestamp(), statement_timestamp())`,
        [
          tenantIds[index],
          `rls-${tenantIds[index]}`,
          `RLS fixture ${index + 1}`,
        ],
      );
      await client.query(
        `INSERT INTO public.users (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, $2, $3, false, statement_timestamp(), statement_timestamp())`,
        [userIds[index], `RLS fixture user ${index + 1}`, emails[index]],
      );
      await client.query(
        `INSERT INTO public.tenant_profiles
           (tenant_id, display_name, locale, time_zone, created_at, updated_at)
         VALUES ($1, $2, 'en', 'UTC', statement_timestamp(), statement_timestamp())`,
        [tenantIds[index], `RLS fixture ${index + 1}`],
      );
      await client.query(
        `INSERT INTO public.branches
           (id, tenant_id, code, name, status, created_at, updated_at)
         VALUES ($1, $2, 'HQ', $3, 'ACTIVE',
                 statement_timestamp(), statement_timestamp())`,
        [branchIds[index], tenantIds[index], `RLS fixture branch ${index + 1}`],
      );
      await client.query(
        `INSERT INTO public.tenant_settings
           (tenant_id, key, value, created_at, updated_at)
         VALUES ($1, 'fixture', '{"synthetic": true}'::jsonb, statement_timestamp(), statement_timestamp())`,
        [tenantIds[index]],
      );
      await client.query(
        `INSERT INTO public.tenant_memberships
           (id, tenant_id, user_id, status, auth_version, created_at, updated_at)
         VALUES ($1, $2, $3, 'INVITED', 1, statement_timestamp(), statement_timestamp())`,
        [membershipIds[index], tenantIds[index], userIds[index]],
      );
      await client.query(
        `INSERT INTO public.tenant_roles
           (id, tenant_id, code, name, is_system, created_at, updated_at)
         VALUES ($1, $2, 'RLS_FIXTURE', $3, false,
                 statement_timestamp(), statement_timestamp())`,
        [
          tenantRoleIds[index],
          tenantIds[index],
          `RLS fixture role ${index + 1}`,
        ],
      );
      await client.query(
        `INSERT INTO public.tenant_role_permissions
           (tenant_id, role_id, permission_code, permission_scope, created_at)
         VALUES ($1, $2, $3, 'TENANT', statement_timestamp())`,
        [
          tenantIds[index],
          tenantRoleIds[index],
          index === 0 ? 'tenant.members.read' : 'tenant.settings.update',
        ],
      );
      await client.query(
        `INSERT INTO public.tenant_membership_roles
           (tenant_id, membership_id, role_id, assigned_by_user_id, assigned_at)
         VALUES ($1, $2, $3, $4, statement_timestamp())`,
        [
          tenantIds[index],
          membershipIds[index],
          tenantRoleIds[index],
          userIds[index],
        ],
      );
      await client.query(
        `INSERT INTO public.tenant_membership_branches
           (tenant_id, membership_id, branch_id, assigned_by_user_id, assigned_at)
         VALUES ($1, $2, $3, $4, statement_timestamp())`,
        [
          tenantIds[index],
          membershipIds[index],
          branchIds[index],
          userIds[index],
        ],
      );
      await client.query(
        `INSERT INTO public.tenant_invitations
           (id, tenant_id, membership_id, email, token_hash, status,
            invited_by_user_id, expires_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'PENDING', $6,
                 statement_timestamp() + interval '1 hour',
                 statement_timestamp(), statement_timestamp())`,
        [
          `invitation_${randomUUID()}`,
          tenantIds[index],
          membershipIds[index],
          emails[index],
          invitationHashes[index],
          userIds[index],
        ],
      );
      await client.query(
        `INSERT INTO public.tenant_audit_events
           (id, tenant_id, actor_membership_id, actor_user_id, action,
            target_type, target_id, metadata, created_at)
         VALUES ($1, $2, $3, $4, 'tenant.members.invited',
                 'membership', $3, '{"synthetic": true}'::jsonb,
                 statement_timestamp())`,
        [randomUUID(), tenantIds[index], membershipIds[index], userIds[index]],
      );
    }
    const defaultRoles = await client.query(
      `SELECT tenant_id, array_agg(code ORDER BY code) AS codes
       FROM public.tenant_roles
       WHERE tenant_id = ANY($1::uuid[])
       GROUP BY tenant_id
       ORDER BY tenant_id`,
      [tenantIds],
    );
    assert.deepEqual(
      defaultRoles.rows,
      tenantIds
        .slice()
        .sort()
        .map((tenantId) => ({
          tenant_id: tenantId,
          codes: [
            'EMPLOYEE',
            'HR_ADMIN',
            'MANAGER',
            'RLS_FIXTURE',
            'TENANT_ADMIN',
          ],
        })),
      'New tenants must receive four built-in roles and remain tenant-scoped',
    );
    await client.query(
      `INSERT INTO public.system_administrators
         (user_id, status, auth_version, created_at, updated_at)
       VALUES ($1, 'ACTIVE', 1, statement_timestamp(), statement_timestamp())`,
      [userIds[0]],
    );
    await client.query(
      `INSERT INTO public.system_audit_events
         (id, actor_user_id, target_tenant_id, action, target_type, target_id,
          metadata, created_at)
       VALUES ($1, $2, $3, 'system.tenants.updated', 'tenant', $4,
               '{"synthetic": true}'::jsonb, statement_timestamp())`,
      [randomUUID(), userIds[0], tenantIds[0], tenantIds[0]],
    );
    await client.query(
      `INSERT INTO public.system_role_assignments
         (user_id, role_id, granted_by_user_id, created_at)
       VALUES ($1, 'system_platform_admin', $1, statement_timestamp())`,
      [userIds[0]],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function verifyRuntimeIsolation() {
  const client = await runtimePool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('humora.tenant_id', $1, true)`, [
      tenantIds[0],
    ]);

    for (const table of [
      'tenants',
      'tenant_profiles',
      'tenant_settings',
      'branches',
      'tenant_memberships',
      'tenant_invitations',
      'tenant_roles',
      'tenant_role_permissions',
      'tenant_membership_roles',
      'tenant_membership_branches',
      'tenant_audit_events',
    ]) {
      const tenantColumn = table === 'tenants' ? 'id' : 'tenant_id';
      const { rows } = await client.query(
        `SELECT ${tenantColumn} FROM public.${table}`,
      );
      assert.ok(rows.length > 0, `${table} must contain fixture rows`);
      assert.ok(
        rows.every((row) => row[tenantColumn] === tenantIds[0]),
        `${table} must return only the selected tenant's rows`,
      );
    }

    await client.query('SAVEPOINT denied_cross_tenant_write');
    await assert.rejects(
      client.query(
        `INSERT INTO public.tenant_settings
           (tenant_id, key, value, created_at, updated_at)
         VALUES ($1, 'cross-tenant-attempt', '{}'::jsonb,
                 statement_timestamp(), statement_timestamp())`,
        [tenantIds[1]],
      ),
      (error) => error.code === '42501',
    );
    await client.query('ROLLBACK TO SAVEPOINT denied_cross_tenant_write');

    await client.query('SAVEPOINT denied_system_role_write');
    await assert.rejects(
      client.query(
        `INSERT INTO public.tenant_roles
           (id, tenant_id, code, name, is_system, created_at, updated_at)
         VALUES ($1, $2, 'RLS_FORGED_SYSTEM', 'Forged system role', true,
                 statement_timestamp(), statement_timestamp())`,
        [`forged_${randomUUID()}`, tenantIds[0]],
      ),
      (error) => error.code === '42501',
    );
    await client.query('ROLLBACK TO SAVEPOINT denied_system_role_write');

    await client.query('SAVEPOINT denied_system_permission');
    await assert.rejects(
      client.query(
        `INSERT INTO public.tenant_role_permissions
           (tenant_id, role_id, permission_code, permission_scope, created_at)
         VALUES ($1, $2, 'system.tenants.read', 'TENANT', statement_timestamp())`,
        [tenantIds[0], tenantRoleIds[0]],
      ),
      (error) => error.code === '23503',
    );
    await client.query('ROLLBACK TO SAVEPOINT denied_system_permission');

    await client.query('SAVEPOINT denied_system_audit_read');
    await assert.rejects(
      client.query('SELECT * FROM public.system_audit_events'),
      (error) => error.code === '42501',
    );
    await client.query('ROLLBACK TO SAVEPOINT denied_system_audit_read');

    await client.query('SAVEPOINT denied_audit_mutation');
    await assert.rejects(
      client.query('UPDATE public.tenant_audit_events SET action = action'),
      (error) => error.code === '42501',
    );
    await client.query('ROLLBACK TO SAVEPOINT denied_audit_mutation');
    await client.query('ROLLBACK');

    const emptyContext = await client.query(
      `SELECT humora_app.current_tenant_id() AS tenant_id,
              (SELECT count(*) FROM public.tenants) AS visible_tenants`,
    );
    assert.equal(emptyContext.rows[0].tenant_id, null);
    assert.equal(emptyContext.rows[0].visible_tenants, '0');
  } finally {
    client.release();
  }
}

async function verifyAuthenticationBoundary() {
  stage = 'authentication role table grants';
  await assert.rejects(
    authPool.query('SELECT * FROM public.tenant_memberships'),
    (error) => error.code === '42501',
  );
  await assert.rejects(
    authPool.query('SELECT * FROM public.tenant_invitations'),
    (error) => error.code === '42501',
  );
  const systemAuditEvents = await authPool.query(
    'SELECT action FROM public.system_audit_events',
  );
  assert.deepEqual(systemAuditEvents.rows, [
    { action: 'system.tenants.updated' },
  ]);
  await assert.rejects(
    authPool.query('DELETE FROM public.system_audit_events'),
    (error) => error.code === '42501',
  );

  stage = 'security-definer membership lookup';
  const { rows } = await authPool.query(
    `SELECT user_id, tenant_id, membership_id, auth_version
     FROM humora_app.resolve_auth_membership($1::uuid, $2::citext)`,
    [tenantIds[0], emails[0]],
  );
  assert.deepEqual(rows, [
    {
      user_id: userIds[0],
      tenant_id: tenantIds[0],
      membership_id: membershipIds[0],
      auth_version: 1,
    },
  ]);

  stage = 'tenant-bound OTP lookup';
  const invitedLoginContext = await authPool.query(
    `SELECT user_id, tenant_id, membership_id, auth_version
     FROM humora_app.resolve_auth_login_context($1::citext, $2::citext, $3)`,
    [`rls-${tenantIds[1]}`, emails[1], invitationHashes[1]],
  );
  assert.deepEqual(invitedLoginContext.rows, [
    {
      user_id: userIds[1],
      tenant_id: tenantIds[1],
      membership_id: membershipIds[1],
      auth_version: 1,
    },
  ]);
  const unboundInvitationLookup = await authPool.query(
    `SELECT user_id
     FROM humora_app.resolve_auth_login_context($1::citext, $2::citext, NULL)`,
    [`rls-${tenantIds[1]}`, emails[1]],
  );
  assert.deepEqual(unboundInvitationLookup.rows, []);

  stage = 'security-definer invitation acceptance';
  const accepted = await authPool.query(
    `SELECT tenant_id, membership_id, user_id, auth_version
     FROM humora_app.accept_tenant_invitation($1, $2::citext)`,
    [invitationHashes[0], emails[0]],
  );
  assert.deepEqual(accepted.rows, [
    {
      tenant_id: tenantIds[0],
      membership_id: membershipIds[0],
      user_id: userIds[0],
      auth_version: 2,
    },
  ]);
  const activeLoginContext = await authPool.query(
    `SELECT user_id, tenant_id, membership_id, auth_version
     FROM humora_app.resolve_auth_login_context($1::citext, $2::citext, NULL)`,
    [`rls-${tenantIds[0]}`, emails[0]],
  );
  assert.deepEqual(activeLoginContext.rows, [
    {
      user_id: userIds[0],
      tenant_id: tenantIds[0],
      membership_id: membershipIds[0],
      auth_version: 2,
    },
  ]);

  stage = 'tenant permission lookup';
  const tenantPermission = await authPool.query(
    `SELECT humora_app.has_tenant_permission($1::uuid, $2::text, $3::text) AS allowed`,
    [tenantIds[0], membershipIds[0], 'tenant.members.read'],
  );
  assert.equal(tenantPermission.rows[0].allowed, true);

  const deniedTenantPermission = await authPool.query(
    `SELECT humora_app.has_tenant_permission($1::uuid, $2::text, $3::text) AS allowed`,
    [tenantIds[0], membershipIds[0], 'tenant.roles.manage'],
  );
  assert.equal(deniedTenantPermission.rows[0].allowed, false);

  stage = 'system permission lookup';
  const systemPermission = await authPool.query(
    `SELECT humora_app.has_system_permission($1::text, $2::text) AS allowed`,
    [userIds[0], 'system.tenants.read'],
  );
  assert.equal(systemPermission.rows[0].allowed, true);

  const deniedSystemPermission = await authPool.query(
    `SELECT humora_app.has_system_permission($1::text, $2::text) AS allowed`,
    [userIds[1], 'system.tenants.read'],
  );
  assert.equal(deniedSystemPermission.rows[0].allowed, false);

  stage = 'bound session lifecycle';
  const validSession = await authPool.query(
    `SELECT humora_app.is_auth_session_valid($1::uuid, $2, $3, 2) AS valid`,
    [tenantIds[0], membershipIds[0], userIds[0]],
  );
  assert.equal(validSession.rows[0].valid, true);
  const staleSession = await authPool.query(
    `SELECT humora_app.is_auth_session_valid($1::uuid, $2, $3, 1) AS valid`,
    [tenantIds[0], membershipIds[0], userIds[0]],
  );
  assert.equal(staleSession.rows[0].valid, false);

  stage = 'composite session membership constraint';
  await assert.rejects(
    authPool.query(
      `INSERT INTO public.sessions
         (id, token, expires_at, created_at, updated_at, user_id, tenant_id,
          membership_id, auth_version, absolute_expires_at)
       VALUES ($1, $2, statement_timestamp() + interval '1 hour',
               statement_timestamp(), statement_timestamp(), $3, $4, $5, 2,
               statement_timestamp() + interval '8 hours')`,
      [
        `session_${randomUUID()}`,
        randomBytes(32).toString('base64url'),
        userIds[0],
        tenantIds[1],
        membershipIds[0],
      ],
    ),
    (error) => error.code === '23503',
  );
}

async function cleanFixtures() {
  await migrationPool.query('BEGIN');
  try {
    await migrationPool.query(
      'DELETE FROM public.system_role_assignments WHERE user_id = ANY($1::text[])',
      [userIds],
    );
    await migrationPool.query(
      'DELETE FROM public.system_audit_events WHERE actor_user_id = ANY($1::text[])',
      [userIds],
    );
    await migrationPool.query(
      'DELETE FROM public.system_administrators WHERE user_id = ANY($1::text[])',
      [userIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_invitations WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_audit_events WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.sessions WHERE user_id = ANY($1::text[])',
      [userIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_membership_roles WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_membership_branches WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_role_permissions WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_memberships WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_roles WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_profiles WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.branches WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenant_settings WHERE tenant_id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.tenants WHERE id = ANY($1::uuid[])',
      [tenantIds],
    );
    await migrationPool.query(
      'DELETE FROM public.users WHERE id = ANY($1::text[])',
      [userIds],
    );
    await migrationPool.query('COMMIT');
  } catch (error) {
    await migrationPool.query('ROLLBACK');
    throw error;
  }
}

try {
  await seedFixtures();
  stage = 'runtime tenant isolation';
  await verifyRuntimeIsolation();
  stage = 'authentication boundary';
  await verifyAuthenticationBoundary();
  console.log(
    'Tenant RLS, scoped auth and RBAC, invitation activation, session binding, and append-only audits passed.',
  );
} catch (error) {
  console.error(
    `${stage}: ${error instanceof Error ? error.message : 'test failed.'}`,
  );
  process.exitCode = 1;
} finally {
  try {
    await cleanFixtures();
  } finally {
    await Promise.all([migrationPool.end(), runtimePool.end(), authPool.end()]);
  }
}
