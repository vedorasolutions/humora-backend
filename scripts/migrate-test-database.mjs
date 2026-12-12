import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import dotenv from 'dotenv';

const backendDirectory = fileURLToPath(new URL('../', import.meta.url));
const migrationEnvironment = dotenv.parse(
  await readFile(join(backendDirectory, '.env.migrate')),
);
const migrationUrl = new URL(migrationEnvironment.MIGRATION_DATABASE_URL);
migrationUrl.pathname = '/humora_test';

const result = spawnSync(
  process.execPath,
  [
    join(backendDirectory, 'node_modules', 'prisma', 'build', 'index.js'),
    'migrate',
    'deploy',
  ],
  {
    cwd: backendDirectory,
    env: {
      ...process.env,
      MIGRATION_DATABASE_URL: migrationUrl.toString(),
    },
    stdio: 'inherit',
  },
);

if (result.error) {
  throw result.error;
}

process.exitCode = result.status ?? 1;
