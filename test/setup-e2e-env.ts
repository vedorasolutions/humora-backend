import { readFileSync } from 'node:fs';
import dotenv from 'dotenv';

const env = dotenv.parse(readFileSync(process.env.HUMORA_ENV_FILE || '.env'));
function testDatabase(value: string, role: string) {
  const url = new URL(value);
  if (url.username !== role) throw new Error('Unexpected test database role.');
  url.pathname = '/humora_test';
  return url.href;
}
if (!env.TEST_BETTER_AUTH_SECRET)
  throw new Error('Run pnpm db:bootstrap first.');

Object.assign(process.env, {
  NODE_ENV: 'test',
  PORT: env.PORT,
  CORS_ORIGINS: env.CORS_ORIGINS,
  DATABASE_URL: testDatabase(env.DATABASE_URL, 'humora_runtime'),
  AUTH_DATABASE_URL: testDatabase(env.AUTH_DATABASE_URL, 'humora_auth_runtime'),
  REDIS_URL: env.REDIS_URL,
  BETTER_AUTH_SECRET: env.TEST_BETTER_AUTH_SECRET,
  BETTER_AUTH_URL: env.BETTER_AUTH_URL,
  SMTP_HOST: 'localhost',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: '',
  SMTP_PASSWORD: '',
  SMTP_FROM: 'HUMORA HRMS <no-reply@humora.local>',
  PRIVATE_STORAGE_DIR: '.private/test',
});
