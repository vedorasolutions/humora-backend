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
pnpm db:generate
pnpm infra:up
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
pnpm test:e2e
pnpm db:generate
pnpm build
pnpm start:prod
```

The end-to-end tests require PostgreSQL and Redis to be running.

The API listens on <http://localhost:4000>. Swagger is available at
<http://localhost:4000/api/v1/docs> outside production.

## Environment

Copy `.env.example` to `.env` and adjust values if required. The actual `.env`
is ignored by Git. Environment variables:

- `NODE_ENV`
- `PORT`
- `CORS_ORIGINS`
- `POSTGRES_DB`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_PORT`
- `DATABASE_URL`
- `REDIS_PORT`
- `REDIS_URL`

Compose binds PostgreSQL and Redis to localhost only. Override the host ports
in `.env` if those defaults are already in use, and update the corresponding
ports in `DATABASE_URL` and `REDIS_URL`.

## Health endpoints

- `GET /api/v1/health/live` — process liveness.
- `GET /api/v1/health/ready` — actual PostgreSQL query and Redis PING; returns
  HTTP 503 with each dependency's status when either service is unavailable.

The database schema is intentionally empty apart from the PostgreSQL provider.

## Authentication compatibility (Phase 3.1)

Better Auth `1.7.30` and its matching Prisma adapter are installed. The
reusable factory in `src/auth/better-auth.factory.ts` is intentionally not
registered in `AppModule` or mounted as an HTTP handler. No authentication
routes or authentication environment variables are active, and password
authentication is explicitly disabled. Do not expose the factory until tenant,
invitation, membership, and authorization controls are implemented.

The Better Auth CLI generated a disposable schema for inspection only. It
requires the native `User`, `Session`, `Account`, and `Verification` models;
the Email OTP plugin reuses `Verification`. Session extensions for tenant,
membership, authorization version, and absolute expiry are supported. The
generated defaults use singular table mappings, non-explicit timestamp
database types, and cascading user relations. These must be reconciled with
the approved plural table names, `TIMESTAMPTZ`, and restrictive deletion
policy in reviewed Prisma schema and SQL migrations. No generated models were
added to `prisma/schema.prisma`, and no migration was created or applied.
