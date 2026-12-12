# HUMORA HRMS Backend

Standalone NestJS modular-monolith API. This phase provides infrastructure
connectivity and health checks only; it does not define business or
authentication models.

## Requirements

- Node.js 24 or newer
- pnpm 10
- Docker Desktop with Docker Compose

## PowerShell workflow

Run commands from this directory:

```powershell
Set-Location 'D:\Shreya\FreeLance\Humora\backend'
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
pnpm install
pnpm infra:up
pnpm db:bootstrap
pnpm db:generate
pnpm exec prisma migrate deploy
pnpm db:migrate:test
pnpm test:rls
pnpm test:e2e
pnpm start:dev
```

In another backend PowerShell terminal:

```powershell
Set-Location 'D:\Shreya\FreeLance\Humora\backend'
pnpm infra:status
pnpm infra:down
```

`infra:down` stops and removes only this Compose project's containers and
network; named PostgreSQL and Redis data volumes are preserved. Do not use
`docker compose down --volumes` unless you intentionally want to erase local
development data.

## Development commands

```powershell
pnpm format
pnpm lint
pnpm typecheck
pnpm test
pnpm db:generate
pnpm exec prisma migrate deploy
pnpm db:migrate:test
pnpm test:e2e
pnpm build
pnpm start:prod
```

The end-to-end tests require PostgreSQL and Redis to be running. They load the
isolated `humora_test` database and require the current migrations to be
deployed there first with `pnpm db:migrate:test`.
`pnpm test:rls` exercises the migration-defined tenant boundaries, scoped
authorization functions, invitation/session binding, and append-only audit
access against synthetic fixtures in `humora_test`.

The API listens on <http://localhost:4000>. Swagger is available at
<http://localhost:4000/api/v1/docs> outside production.

## Environment

Copy `.env.example` to `.env` and adjust the local Docker settings if required.
Run `pnpm db:bootstrap` after PostgreSQL starts. It creates/reconciles the
restricted runtime roles, creates `humora_test` only if it does not exist, and
writes `.env.runtime`, `.env.runtime.test`, and `.env.migrate`. Those files are
ignored by Git. The migration administrator URL is loaded only by Prisma CLI,
while Nest loads `.env.runtime`.

Environment variables in `.env`:

- `NODE_ENV`
- `PORT`
- `CORS_ORIGINS`
- `POSTGRES_DB`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_PORT`
- `DATABASE_URL` (bootstrap administrator URL; not used by the running API)
- `REDIS_PORT`
- `REDIS_URL`

Compose binds PostgreSQL and Redis to localhost only. Override the host ports
in `.env` if those defaults are already in use, and update the corresponding
ports in `DATABASE_URL` and `REDIS_URL`. Application runtime configuration is
generated separately and contains `DATABASE_URL`, `AUTH_DATABASE_URL`,
`REDIS_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `PORT`, `NODE_ENV`, and
`CORS_ORIGINS`; do not copy the administrator credentials into that file.

## Health endpoints

- `GET /api/v1/health/live` — process liveness.
- `GET /api/v1/health/ready` — actual PostgreSQL query and Redis PING; returns
  HTTP 503 with each dependency's status when either service is unavailable.

The application runtime and migration administrator use separate PostgreSQL
roles. Both runtime roles are non-superusers and do not have `BYPASSRLS`.
Prisma CLI reads only `MIGRATION_DATABASE_URL` from `.env.migrate`.

## Database bootstrap

From this directory, run:

```powershell
pnpm infra:up
pnpm db:bootstrap
pnpm exec prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script
pnpm exec prisma migrate deploy
pnpm db:migrate:test
```

M01 establishes the case-insensitive email extension, restricted database
roles, and the tenant-context helper function. M02 adds tenant, profile,
membership, invitation, and Better Auth-compatible identity/session tables,
with tenant row-level security and constrained invitation acceptance. M03 adds
the system and tenant permission catalogues, roles and assignments, scoped
permission checks, and protected built-in tenant roles. M04 adds tenant and
system audit events; tenant events are tenant-scoped, metadata is bounded, and
runtime roles can read and insert but cannot update or delete audit rows.

The migration SQL is stored under `prisma/migrations`; custom SQL for roles,
row-level security, functions, grants, and constraints is reviewed alongside
the Prisma-generated DDL. For later schema changes, use
`pnpm exec prisma migrate dev --name <descriptive_name> --create-only`, inspect
and complete the SQL, then apply it with `pnpm exec prisma migrate deploy`.
Never use `prisma db push` or `prisma migrate reset` for this project.

## Authentication compatibility (Phase 3.1)

Better Auth `1.7.30` and its matching Prisma adapter are installed. The
reusable factory in `src/auth/better-auth.factory.ts` is intentionally not
registered in `AppModule` or mounted as an HTTP handler. No authentication
routes are active, and password authentication is explicitly disabled.
`.env.runtime` contains locally generated auth settings. Prisma defines the
native `User`, `Session`, `Account`, and `Verification` models, tenant-bound
memberships and invitations, and session bindings to tenant, membership, and
user. The email OTP plugin can reuse `Verification`. Do not expose the
Better Auth factory until OTP, invitation, membership, and authorization
request flows are implemented and verified.
