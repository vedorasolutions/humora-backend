import { existsSync } from 'node:fs';
import dotenv from 'dotenv';

if (!existsSync('.env.runtime.test')) {
  throw new Error('Missing .env.runtime.test; run pnpm db:bootstrap first.');
}

const result = dotenv.config({
  path: '.env.runtime.test',
  override: true,
  quiet: true,
});

if (result.error) {
  throw new Error('Unable to load .env.runtime.test.');
}

if (
  !result.parsed?.DATABASE_URL ||
  !result.parsed.AUTH_DATABASE_URL ||
  new URL(result.parsed.DATABASE_URL).pathname !== '/humora_test' ||
  new URL(result.parsed.AUTH_DATABASE_URL).pathname !== '/humora_test'
) {
  throw new Error(
    '.env.runtime.test must use the isolated humora_test database.',
  );
}
