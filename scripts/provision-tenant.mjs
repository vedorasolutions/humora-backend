import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import dotenv from 'dotenv';
import { Pool } from 'pg';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const environment = dotenv.parse(
  await readFile(join(backendDirectory, '.env.migrate')),
);
if (!environment.MIGRATION_DATABASE_URL) {
  throw new Error('MIGRATION_DATABASE_URL is required in .env.migrate.');
}

if (!process.stdin.isTTY) {
  throw new Error('Tenant provisioning requires an interactive terminal.');
}

const prompt = createInterface({
  input: process.stdin,
  output: process.stdout,
});
const pool = new Pool({
  connectionString: environment.MIGRATION_DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 5_000,
  application_name: 'humora-manual-tenant-provisioning',
});

async function ask(label, validate) {
  const value = (await prompt.question(`${label}: `)).trim();
  if (!validate(value)) {
    throw new Error(`Invalid ${label.toLowerCase()}.`);
  }
  return value;
}

async function provision() {
  const slug = await ask(
    'Tenant slug (lowercase letters, digits, hyphens)',
    (value) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value),
  );
  const tenantName = await ask('Tenant name', (value) =>
    value.length > 0 && value.length <= 160,
  );
  const adminName = await ask('Initial Tenant Admin name', (value) =>
    value.length >= 2 && value.length <= 120,
  );
  const adminEmail = await ask('Initial Tenant Admin email', (value) =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320,
  );
  const branchCode = await ask('Initial branch code', (value) =>
    /^[A-Z0-9][A-Z0-9_-]{0,63}$/.test(value),
  );
  const branchName = await ask('Initial branch name', (value) =>
    value.length > 0 && value.length <= 160,
  );

  const tenantId = randomUUID();
  const adminId = randomUUID();
  const membershipId = `membership_${randomUUID()}`;
  const branchId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO public.tenants
         (id, slug, name, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'ACTIVE', statement_timestamp(), statement_timestamp())`,
      [tenantId, slug, tenantName],
    );
    await client.query(
      `INSERT INTO public.tenant_profiles
         (tenant_id, display_name, locale, time_zone, created_at, updated_at)
       VALUES ($1, $2, 'en', 'UTC', statement_timestamp(), statement_timestamp())`,
      [tenantId, tenantName],
    );
    await client.query(
      `INSERT INTO public.users
         (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, $2, $3, false, statement_timestamp(), statement_timestamp())
       ON CONFLICT (email) DO NOTHING`,
      [adminId, adminName, adminEmail.toLowerCase()],
    );
    const user = await client.query(
      'SELECT id FROM public.users WHERE email = $1',
      [adminEmail.toLowerCase()],
    );
    if (!user.rows[0]?.id) {
      throw new Error('Unable to create the initial Tenant Admin account.');
    }

    await client.query(
      `INSERT INTO public.tenant_memberships
         (id, tenant_id, user_id, status, auth_version, created_at, updated_at)
       VALUES ($1, $2, $3, 'ACTIVE', 1, statement_timestamp(), statement_timestamp())`,
      [membershipId, tenantId, user.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.branches
         (id, tenant_id, code, name, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'ACTIVE', statement_timestamp(), statement_timestamp())`,
      [branchId, tenantId, branchCode, branchName],
    );
    await client.query(
      `INSERT INTO public.tenant_membership_branches
         (tenant_id, membership_id, branch_id, assigned_by_user_id, assigned_at)
       VALUES ($1, $2, $3, $4, statement_timestamp())`,
      [tenantId, membershipId, branchId, user.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.tenant_membership_roles
         (tenant_id, membership_id, role_id, assigned_by_user_id, assigned_at)
       SELECT $1, $2, role.id, $3, statement_timestamp()
       FROM public.tenant_roles AS role
       WHERE role.tenant_id = $1 AND role.code = 'TENANT_ADMIN'`,
      [tenantId, membershipId, user.rows[0].id],
    );
    const tenantAdminRole = await client.query(
      `SELECT 1 FROM public.tenant_membership_roles AS assignment
       JOIN public.tenant_roles AS role
         ON role.tenant_id = assignment.tenant_id
        AND role.id = assignment.role_id
       WHERE assignment.tenant_id = $1
         AND assignment.membership_id = $2
         AND role.code = 'TENANT_ADMIN'`,
      [tenantId, membershipId],
    );
    if (tenantAdminRole.rowCount !== 1) {
      throw new Error(
        'Default tenant roles are missing; apply all database migrations first.',
      );
    }
    await client.query('COMMIT');
    console.log(
      `Tenant ${slug} provisioned. Initial Tenant Admin: ${adminEmail.toLowerCase()}. Tenant ID: ${tenantId}.`,
    );
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

try {
  await provision();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Provisioning failed.');
  process.exitCode = 1;
} finally {
  prompt.close();
  await pool.end();
}
