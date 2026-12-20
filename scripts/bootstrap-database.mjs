import { randomBytes } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool } from 'pg';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const environmentPath = join(backendDirectory, process.env.HUMORA_ENV_FILE || '.env');
function urlWithCredentials(baseUrl, username, password) {
  const url = new URL(baseUrl);
  url.username = username;
  url.password = password;
  return url.toString();
}

function validateRuntimeUrl(connectionString, roleName, databaseName, host) {
  const url = new URL(connectionString);
  if (
    url.username !== roleName ||
    url.pathname !== `/${databaseName}` ||
    url.host !== host
  ) {
    throw new Error(
      `${roleName} must connect to ${databaseName} on the migration database host.`,
    );
  }

  return url;
}

function passwordFromUrl(connectionString, name) {
  const password = new URL(connectionString).password;
  if (!password) {
    throw new Error(`${name} must include a password.`);
  }

  return password;
}

async function configureLoginRole(client, roleName, password) {
  const role = await client.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1', [
    roleName,
  ]);
  if (role.rows.some((row) => row.rolsuper || row.rolbypassrls)) {
    throw new Error(`${roleName} must not have superuser or BYPASSRLS privileges.`);
  }
  const statement = await client.query(
    `SELECT format(
      '${role.rows.length === 0 ? 'CREATE' : 'ALTER'} ROLE %I WITH LOGIN NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
      $1::text,
      $2::text
    ) AS sql`,
    [roleName, password],
  );
  await client.query(statement.rows[0].sql);
}

async function grantDatabaseConnect(client, databaseName, roleName) {
  const statement = await client.query(
    `SELECT format('GRANT CONNECT ON DATABASE %I TO %I', $1::text, $2::text) AS sql`,
    [databaseName, roleName],
  );
  await client.query(statement.rows[0].sql);
}

async function ensureTestDatabase(client, databaseName, ownerName) {
  const result = await client.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [databaseName],
  );
  if (result.rows.length === 0) {
    const statement = await client.query(
      `SELECT format('CREATE DATABASE %I OWNER %I', $1::text, $2::text) AS sql`,
      [databaseName, ownerName],
    );
    await client.query(statement.rows[0].sql);
  }
}

async function appendMissingEnvironment(path, existing, values) {
  const missing = Object.entries(values).filter(
    ([key]) => !Object.hasOwn(existing, key),
  );
  if (missing.length === 0) {
    return;
  }

  const body = missing.map(([key, value]) => `${key}=${value}`).join('\n');
  await appendFile(path, `\n${body}\n`, { mode: 0o600 });
}

async function bootstrap() {
  if (!existsSync(environmentPath)) {
    throw new Error(`Create ${environmentPath} from config.example first.`);
  }
  const settings = dotenv.parse(await readFile(environmentPath));
  const migrationUrl = settings.MIGRATION_DATABASE_URL;
  if (!migrationUrl)
    throw new Error('Set MIGRATION_DATABASE_URL in backend/.env.');
  const runtimeUrl =
    settings.DATABASE_URL ??
    urlWithCredentials(
      migrationUrl,
      'humora_runtime',
      randomBytes(32).toString('base64url'),
    );
  const authUrl =
    settings.AUTH_DATABASE_URL ??
    urlWithCredentials(
      migrationUrl,
      'humora_auth_runtime',
      randomBytes(32).toString('base64url'),
    );
  const migrationDatabase = new URL(migrationUrl);
  validateRuntimeUrl(
    runtimeUrl,
    'humora_runtime',
    decodeURIComponent(migrationDatabase.pathname.slice(1)),
    migrationDatabase.host,
  );
  validateRuntimeUrl(
    authUrl,
    'humora_auth_runtime',
    decodeURIComponent(migrationDatabase.pathname.slice(1)),
    migrationDatabase.host,
  );
  const runtimePassword = passwordFromUrl(runtimeUrl, 'DATABASE_URL');
  const authPassword = passwordFromUrl(authUrl, 'AUTH_DATABASE_URL');
  const pool = new Pool({
    connectionString: migrationUrl,
    max: 1,
    connectionTimeoutMillis: 5_000,
    application_name: 'humora-database-bootstrap',
  });

  try {
    const administrator = await pool.query(
      `SELECT rolsuper OR rolcreaterole AS can_manage_roles
       FROM pg_roles
       WHERE rolname = current_user`,
    );
    if (!administrator.rows[0]?.can_manage_roles) {
      throw new Error(
        'The migration connection must be a PostgreSQL superuser or have CREATEROLE.',
      );
    }

    await configureLoginRole(pool, 'humora_runtime', runtimePassword);
    await configureLoginRole(pool, 'humora_auth_runtime', authPassword);
    const databaseNames = [decodeURIComponent(migrationDatabase.pathname.slice(1))];
    if (settings.NODE_ENV !== 'production') {
      await ensureTestDatabase(
        pool,
        'humora_test',
        decodeURIComponent(new URL(migrationUrl).username),
      );
      databaseNames.push('humora_test');
    }

    for (const databaseName of databaseNames) {
      for (const roleName of ['humora_runtime', 'humora_auth_runtime']) {
        await grantDatabaseConnect(pool, databaseName, roleName);
      }
    }
  } finally {
    await pool.end();
  }

  await appendMissingEnvironment(environmentPath, settings, {
    DATABASE_URL: runtimeUrl,
    AUTH_DATABASE_URL: authUrl,
    BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
    TEST_BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
    EMPLOYEE_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  });
  console.log('Restricted database roles and backend/.env are ready.');
}

bootstrap().catch((error) => {
  console.error(
    error instanceof Error ? error.message : 'Database bootstrap failed.',
  );
  process.exitCode = 1;
});
