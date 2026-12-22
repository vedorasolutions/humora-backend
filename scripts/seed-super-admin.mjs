import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { hashPassword } from 'better-auth/crypto';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));

async function loadEnvFile(filename) {
  const fullPath = join(backendDirectory, filename);
  if (!existsSync(fullPath)) {
    return {};
  }
  return dotenv.parse(await readFile(fullPath));
}

const rootEnv = await loadEnvFile(process.env.HUMORA_ENV_FILE || '.env');

const migrationUrl =
  process.env.MIGRATION_DATABASE_URL || rootEnv.MIGRATION_DATABASE_URL;
if (!migrationUrl) {
  throw new Error('MIGRATION_DATABASE_URL is required in .env.');
}

const rawEmail = (
  process.env.SUPER_ADMIN_EMAIL ||
  rootEnv.SUPER_ADMIN_EMAIL ||
  ''
).trim();

const superAdminEmail = rawEmail.toLowerCase();
if (
  !superAdminEmail ||
  !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(superAdminEmail) ||
  superAdminEmail.length > 320
) {
  throw new Error(
    'A valid SUPER_ADMIN_EMAIL must be set in the environment or backend/.env.',
  );
}

const password =
  process.env.SUPER_ADMIN_PASSWORD || rootEnv.SUPER_ADMIN_PASSWORD;
if (!password || password.length < 8 || password.length > 128) {
  throw new Error(
    'Set SUPER_ADMIN_PASSWORD to a password of 8–128 characters.',
  );
}
const passwordHash = await hashPassword(password);

async function seedCredential(client, userId) {
  const credential = await client.query(
    `INSERT INTO public.accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
     VALUES ($1, $2, 'credential', $2, $3, statement_timestamp(), statement_timestamp())
     ON CONFLICT (provider_id, account_id) DO UPDATE
       SET password = EXCLUDED.password, updated_at = statement_timestamp()
     WHERE public.accounts.user_id = EXCLUDED.user_id`,
    [randomUUID(), userId, passwordHash],
  );
  if (credential.rowCount !== 1)
    throw new Error('Unable to seed administrator credential safely.');
  await client.query(
    'UPDATE public.users SET email_verified = true WHERE id = $1',
    [userId],
  );
  await client.query('DELETE FROM public.sessions WHERE user_id = $1', [
    userId,
  ]);
}

const pool = new Pool({
  connectionString: migrationUrl,
  max: 1,
  connectionTimeoutMillis: 12_000,
  application_name: 'humora-seed-super-admin',
});

async function seedSuperAdmin() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('humora:platform-super-admin-seed'))",
    );

    const existingAdmins = await client.query(
      `SELECT administrator.user_id, account.email::text AS email, administrator.status
       FROM public.system_administrators AS administrator
       JOIN public.users AS account ON account.id = administrator.user_id
       ORDER BY administrator.created_at ASC`,
    );

    if (existingAdmins.rows.length > 0) {
      if (existingAdmins.rows.length !== 1) {
        throw new Error(
          'Multiple Platform Super Admin records already exist; refusing to alter platform access.',
        );
      }
      const matching = existingAdmins.rows.find(
        (row) => row.email.toLowerCase() === superAdminEmail,
      );
      if (!matching) {
        throw new Error(
          `A Platform Super Admin is already seeded for ${existingAdmins.rows[0].email}. Refusing to duplicate or transfer privileges to ${superAdminEmail}.`,
        );
      }

      const roleAssignment = await client.query(
        `SELECT 1 FROM public.system_role_assignments
         WHERE user_id = $1 AND role_id = 'system_platform_admin'`,
        [matching.user_id],
      );
      if (roleAssignment.rowCount !== 1) {
        throw new Error(
          'The seeded administrator is missing its platform role; refusing to restore privileges automatically.',
        );
      }
      await seedCredential(client, matching.user_id);
      await client.query('COMMIT');
      console.log(
        `Platform Super Admin password seeded for ${superAdminEmail} (status: ${matching.status}).`,
      );
      return;
    }

    const existingMembership = await client.query(
      `SELECT 1
       FROM public.tenant_memberships AS membership
       JOIN public.users AS account ON account.id = membership.user_id
       WHERE account.email = $1::citext
       LIMIT 1`,
      [superAdminEmail],
    );
    if (existingMembership.rowCount > 0) {
      throw new Error(
        `SUPER_ADMIN_EMAIL (${superAdminEmail}) already belongs to a tenant membership. Use a dedicated email for the Platform Super Admin.`,
      );
    }

    const newUserId = `super_admin_${randomUUID()}`;
    await client.query(
      `INSERT INTO public.users
         (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, 'Platform Super Admin', $2::citext, false, statement_timestamp(), statement_timestamp())
       ON CONFLICT (email) DO NOTHING`,
      [newUserId, superAdminEmail],
    );

    const userResult = await client.query(
      'SELECT id FROM public.users WHERE email = $1::citext',
      [superAdminEmail],
    );
    const userId = userResult.rows[0]?.id;
    if (!userId) {
      throw new Error('Unable to resolve Platform Super Admin user record.');
    }

    await client.query(
      `INSERT INTO public.system_administrators
         (user_id, status, auth_version, created_at, updated_at)
       VALUES ($1, 'ACTIVE', 1, statement_timestamp(), statement_timestamp())
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );

    await client.query(
      `INSERT INTO public.system_role_assignments
         (user_id, role_id, granted_by_user_id, created_at)
       VALUES ($1, 'system_platform_admin', $1, statement_timestamp())
       ON CONFLICT (user_id, role_id) DO NOTHING`,
      [userId],
    );

    await client.query(
      `INSERT INTO public.system_audit_events
         (id, actor_user_id, target_tenant_id, action, target_type, target_id, metadata, created_at)
       VALUES ($1, $2, NULL, 'system.administrators.seeded', 'system_administrator', $2,
               jsonb_build_object('email', $3::text), statement_timestamp())`,
      [randomUUID(), userId, superAdminEmail],
    );

    await seedCredential(client, userId);
    await client.query('COMMIT');
    console.log(`Platform Super Admin seeded for ${superAdminEmail}.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

try {
  await seedSuperAdmin();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Super Admin seed failed.',
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
