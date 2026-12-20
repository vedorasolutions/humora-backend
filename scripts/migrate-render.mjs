import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

if (!process.env.HUMORA_ENV_FILE && !process.env.MIGRATION_DATABASE_URL) {
  throw new Error('Set HUMORA_ENV_FILE or MIGRATION_DATABASE_URL for the Render database.');
}

const backend = fileURLToPath(new URL('../', import.meta.url));
const source = join(backend, 'prisma', 'migrations');
const foundation = '20261212165156_m01_database_foundation';

// Preserve the original Prisma history for existing self-managed databases.
// On managed PostgreSQL, use explicit policies for the already privileged
// migration administrator and the NOLOGIN security-definer function owner.
const managedRoleSetup = `DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['humora_runtime', 'humora_auth_runtime', 'humora_auth_bootstrap'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT', role_name);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name
      AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole
        OR (role_name = 'humora_auth_bootstrap' AND rolcanlogin))) THEN
      RAISE EXCEPTION 'Unexpected privileges for role %', role_name;
    END IF;
  END LOOP;
  GRANT humora_auth_bootstrap TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
END
$$;

`;

function managedSql(name, sql) {
  if (name === foundation) {
    const start = sql.indexOf('DO $$');
    const end = sql.indexOf('REVOKE CREATE ON SCHEMA public');
    if (start < 0 || end < start) throw new Error('Unexpected foundation migration');
    sql = sql.slice(0, start) + managedRoleSetup + sql.slice(end);
  }

  // These policies preserve FORCE RLS even for table owners. The function
  // owner still needs the existing per-table/column grants to access data.
  sql = sql.replace(
    /ALTER TABLE ([\w.]+) FORCE ROW LEVEL SECURITY;/g,
    (statement, table) => `${statement}\nCREATE POLICY humora_maintenance ON ${table} FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);\nCREATE POLICY humora_definer ON ${table} FOR ALL TO humora_auth_bootstrap USING (true) WITH CHECK (true);`,
  );
  sql = sql.replace(
    /EXECUTE format\('ALTER TABLE %I FORCE ROW LEVEL SECURITY',\s*(\w+)\);/g,
    (statement, table) => `${statement}\n    EXECUTE format('CREATE POLICY humora_maintenance ON %I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', ${table});\n    EXECUTE format('CREATE POLICY humora_definer ON %I FOR ALL TO humora_auth_bootstrap USING (true) WITH CHECK (true)', ${table});`,
  );
  return sql;
}

const directory = await mkdtemp(join(tmpdir(), 'humora-render-migrations-'));
try {
  await cp(source, directory, { recursive: true });
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(directory, entry.name, 'migration.sql');
    const original = await readFile(path, 'utf8');
    await writeFile(path, managedSql(entry.name, original));
  }
  const result = spawnSync(process.execPath, [
    join(backend, 'node_modules', 'prisma', 'build', 'index.js'),
    'migrate', 'deploy',
  ], {
    cwd: backend,
    env: { ...process.env, HUMORA_MIGRATIONS_PATH: directory },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
