import { randomBytes } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool } from 'pg';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const composeEnvironmentPath = join(backendDirectory, '.env');
const runtimeEnvironmentPath = join(backendDirectory, '.env.runtime');
const testRuntimeEnvironmentPath = join(backendDirectory, '.env.runtime.test');
const migrationEnvironmentPath = join(backendDirectory, '.env.migrate');

async function readEnvironment(path, required) {
  if (!existsSync(path)) {
    if (required) {
      throw new Error(`Missing ${path}. Copy .env.example to .env first.`);
    }

    return {};
  }

  return dotenv.parse(await readFile(path));
}

function urlWithCredentials(baseUrl, username, password) {
  const url = new URL(baseUrl);
  url.username = username;
  url.password = password;
  return url.toString();
}

function urlForDatabase(baseUrl, databaseName) {
  const url = new URL(baseUrl);
  url.pathname = `/${databaseName}`;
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
  const role = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [
    roleName,
  ]);
  const statement = await client.query(
    `SELECT format(
      '${role.rows.length === 0 ? 'CREATE' : 'ALTER'} ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD %L',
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

async function writeEnvironment(path, values) {
  const body = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  await writeFile(path, `${body}\n`, { flag: 'wx', mode: 0o600 });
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

async function synchronizeEnvironment(path, values, keys) {
  const source = await readFile(path, 'utf8');
  const updates = new Map(keys.map((key) => [key, values[key]]));
  const updated = new Set();
  const lines = source.split(/\r?\n/).map((line) => {
    const match = /^([A-Z_][A-Z0-9_]*)=/.exec(line);
    if (!match || !updates.has(match[1])) {
      return line;
    }

    const key = match[1];
    updated.add(key);
    return `${key}=${updates.get(key)}`;
  });
  for (const [key, value] of updates) {
    if (!updated.has(key)) {
      lines.push(`${key}=${value}`);
    }
  }
  const output = `${lines.join('\n').replace(/\n+$/, '')}\n`;
  if (output !== source) {
    await writeFile(path, output, { mode: 0o600 });
  }
}

async function bootstrap() {
  const composeEnvironment = await readEnvironment(
    composeEnvironmentPath,
    true,
  );
  const existingRuntime = await readEnvironment(runtimeEnvironmentPath, false);
  const existingTestRuntime = await readEnvironment(
    testRuntimeEnvironmentPath,
    false,
  );
  const existingMigration = await readEnvironment(
    migrationEnvironmentPath,
    false,
  );
  if (
    existsSync(runtimeEnvironmentPath) &&
    (!existingRuntime.DATABASE_URL ||
      !existingRuntime.AUTH_DATABASE_URL ||
      !existingRuntime.BETTER_AUTH_SECRET)
  ) {
    throw new Error(
      '.env.runtime exists but is incomplete; complete it using .env.runtime.example before bootstrapping.',
    );
  }
  if (
    existsSync(testRuntimeEnvironmentPath) &&
    (!existingTestRuntime.DATABASE_URL ||
      !existingTestRuntime.AUTH_DATABASE_URL ||
      !existingTestRuntime.BETTER_AUTH_SECRET)
  ) {
    throw new Error(
      '.env.runtime.test exists but is incomplete; complete it before bootstrapping.',
    );
  }
  if (
    existsSync(migrationEnvironmentPath) &&
    !existingMigration.MIGRATION_DATABASE_URL
  ) {
    throw new Error(
      '.env.migrate exists but lacks MIGRATION_DATABASE_URL; complete it using .env.migrate.example.',
    );
  }

  const migrationUrl =
    existingMigration.MIGRATION_DATABASE_URL ?? composeEnvironment.DATABASE_URL;

  if (!migrationUrl) {
    throw new Error(
      'Set DATABASE_URL in .env to the local PostgreSQL administrator connection.',
    );
  }

  const runtimeUrl =
    existingRuntime.DATABASE_URL ??
    urlWithCredentials(
      migrationUrl,
      'humora_runtime',
      randomBytes(32).toString('base64url'),
    );
  const authUrl =
    existingRuntime.AUTH_DATABASE_URL ??
    urlWithCredentials(
      migrationUrl,
      'humora_auth_runtime',
      randomBytes(32).toString('base64url'),
    );
  const migrationDatabase = new URL(migrationUrl);
  const runtimeDatabase = validateRuntimeUrl(
    runtimeUrl,
    'humora_runtime',
    decodeURIComponent(migrationDatabase.pathname.slice(1)),
    migrationDatabase.host,
  );
  const authDatabase = validateRuntimeUrl(
    authUrl,
    'humora_auth_runtime',
    decodeURIComponent(migrationDatabase.pathname.slice(1)),
    migrationDatabase.host,
  );
  const runtimePassword = passwordFromUrl(runtimeUrl, 'DATABASE_URL');
  const authPassword = passwordFromUrl(authUrl, 'AUTH_DATABASE_URL');
  if (existsSync(testRuntimeEnvironmentPath)) {
    const testRuntimeDatabase = validateRuntimeUrl(
      existingTestRuntime.DATABASE_URL,
      'humora_runtime',
      'humora_test',
      migrationDatabase.host,
    );
    const testAuthDatabase = validateRuntimeUrl(
      existingTestRuntime.AUTH_DATABASE_URL,
      'humora_auth_runtime',
      'humora_test',
      migrationDatabase.host,
    );
    if (
      testRuntimeDatabase.password !== runtimeDatabase.password ||
      testAuthDatabase.password !== authDatabase.password
    ) {
      throw new Error(
        '.env.runtime.test must use the runtime role credentials from .env.runtime.',
      );
    }
  }
  const pool = new Pool({
    connectionString: migrationUrl,
    max: 1,
    connectionTimeoutMillis: 1_000,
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
    await ensureTestDatabase(
      pool,
      'humora_test',
      decodeURIComponent(new URL(migrationUrl).username),
    );

    for (const databaseName of [
      decodeURIComponent(migrationDatabase.pathname.slice(1)),
      'humora_test',
    ]) {
      for (const roleName of ['humora_runtime', 'humora_auth_runtime']) {
        await grantDatabaseConnect(pool, databaseName, roleName);
      }
    }
  } finally {
    await pool.end();
  }

  if (!existsSync(migrationEnvironmentPath)) {
    await writeEnvironment(migrationEnvironmentPath, {
      MIGRATION_DATABASE_URL: migrationUrl,
    });
  }

  const runtimeSettings = {
    NODE_ENV: composeEnvironment.NODE_ENV ?? 'development',
    PORT: composeEnvironment.PORT ?? '4000',
    CORS_ORIGINS:
      composeEnvironment.CORS_ORIGINS ??
      'http://localhost:3000,http://127.0.0.1:3000',
    DATABASE_URL: runtimeUrl,
    AUTH_DATABASE_URL: authUrl,
    REDIS_URL: composeEnvironment.REDIS_URL ?? 'redis://localhost:6379',
    BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
    BETTER_AUTH_URL: 'http://localhost:4000',
    SMTP_HOST: composeEnvironment.SMTP_HOST ?? 'smtp.gmail.com',
    SMTP_PORT: composeEnvironment.SMTP_PORT ?? '587',
    SMTP_SECURE: composeEnvironment.SMTP_SECURE ?? 'false',
    SMTP_USER: composeEnvironment.SMTP_USER ?? '',
    SMTP_PASSWORD: composeEnvironment.SMTP_PASSWORD ?? '',
    SMTP_FROM:
      composeEnvironment.SMTP_FROM ??
      'HUMORA HRMS <your-gmail-address@gmail.com>',
    SUPER_ADMIN_EMAIL: composeEnvironment.SUPER_ADMIN_EMAIL ?? '',
  };
  if (!existsSync(runtimeEnvironmentPath)) {
    await writeEnvironment(runtimeEnvironmentPath, runtimeSettings);
  } else {
    await appendMissingEnvironment(
      runtimeEnvironmentPath,
      existingRuntime,
      runtimeSettings,
    );
    await synchronizeEnvironment(runtimeEnvironmentPath, runtimeSettings, [
      'SMTP_HOST',
      'SMTP_PORT',
      'SMTP_SECURE',
      'SMTP_USER',
      'SMTP_PASSWORD',
      'SMTP_FROM',
      'SUPER_ADMIN_EMAIL',
    ]);
  }

  const testRuntimeSettings = {
    NODE_ENV: 'test',
    PORT: composeEnvironment.PORT ?? '4000',
    CORS_ORIGINS:
      composeEnvironment.CORS_ORIGINS ??
      'http://localhost:3000,http://127.0.0.1:3000',
    DATABASE_URL: urlForDatabase(runtimeUrl, 'humora_test'),
    AUTH_DATABASE_URL: urlForDatabase(authUrl, 'humora_test'),
    REDIS_URL: composeEnvironment.REDIS_URL ?? 'redis://localhost:6379',
    BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
    BETTER_AUTH_URL: 'http://localhost:4000',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    SMTP_FROM: 'HUMORA HRMS <no-reply@humora.local>',
  };
  if (!existsSync(testRuntimeEnvironmentPath)) {
    await writeEnvironment(testRuntimeEnvironmentPath, testRuntimeSettings);
  } else {
    await appendMissingEnvironment(
      testRuntimeEnvironmentPath,
      existingTestRuntime,
      testRuntimeSettings,
    );
  }

  console.log(
    'Restricted database roles are configured; local runtime, test, and migration environment files are ready.',
  );
}

bootstrap().catch((error) => {
  console.error(
    error instanceof Error ? error.message : 'Database bootstrap failed.',
  );
  process.exitCode = 1;
});
