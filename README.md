# HUMORA HRMS Backend

Standalone NestJS modular-monolith API. The prototype includes tenant-bound
authentication, tenant access administration, and minimal platform company
provisioning. HR business modules remain out of scope.

## Requirements

- Node.js 24 or newer
- pnpm 10
- Docker Desktop with Docker Compose

## PowerShell workflow

Run commands from this directory:

```powershell
Set-Location 'D:\Shreya\FreeLance\Humora\backend'
if (-not (Test-Path .env)) { Copy-Item config.example .env }
# Configure SMTP credentials and SUPER_ADMIN_EMAIL in .env before continuing.
pnpm install
pnpm infra:up
pnpm db:bootstrap
pnpm db:generate
pnpm exec prisma migrate deploy
pnpm db:migrate:test
pnpm test:rls
pnpm test:e2e
pnpm db:seed:super-admin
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
access against synthetic fixtures in `humora_test`. End-to-end tests replace
the mail provider with a test double; they do not send real emails.

The API listens on <http://localhost:4000>. Swagger is available at
<http://localhost:4000/api/v1/docs> outside production.

## Environment

Copy `config.example` to `.env` and adjust the local Docker settings if required.
Run `pnpm db:bootstrap` after PostgreSQL starts. It creates/reconciles the
restricted runtime roles, creates `humora_test` only if it does not exist, and
appends missing restricted connection URLs, authentication secrets and the
employee encryption key to the same ignored file. Back up the key before
storing sensitive employee data. Keep the existing key on upgrades.
The frontend reads only NEXT_PUBLIC_API_URL from this file at build time.
Tests derive their connections to humora_test and use a separate auth secret.

Environment variables in `.env`:

- `NODE_ENV`
- `PORT`
- `CORS_ORIGINS`
- `POSTGRES_DB`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_PORT`
- `MIGRATION_DATABASE_URL` (PostgreSQL administrator connection for bootstrap and migrations)
- `DATABASE_URL` and `AUTH_DATABASE_URL` (restricted runtime roles)
- `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and `TEST_BETTER_AUTH_SECRET`
- `EMPLOYEE_ENCRYPTION_KEY` and `PRIVATE_STORAGE_DIR`
- `NEXT_PUBLIC_API_URL`
- `REDIS_PORT`
- `REDIS_URL`
- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_SECURE`
- `SMTP_USER`
- `SMTP_PASSWORD`
- `SMTP_FROM`
- `SUPER_ADMIN_EMAIL`

Compose binds PostgreSQL and Redis to localhost only. Override the host ports
in `.env` if those defaults are already in use, and update the corresponding
ports in the database URLs and `REDIS_URL`. Keep administrator credentials out of the restricted runtime URLs.

For Gmail, use `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, and
`SMTP_SECURE=false` (STARTTLS). Set `SMTP_USER` to the sending Gmail address,
`SMTP_PASSWORD` to its Google App Password, and `SMTP_FROM` to a sender
authorized for that account. Configure real values only in ignored `.env`.

## Health endpoints

- `GET /api/v1/health/live` — process liveness.
- `GET /api/v1/health/ready` — actual PostgreSQL query and Redis PING; returns
  HTTP 503 with each dependency's status when either service is unavailable.

The application runtime and migration administrator use separate PostgreSQL
roles. Both runtime roles are non-superusers and do not have `BYPASSRLS`.
Prisma CLI reads only `MIGRATION_DATABASE_URL` from `.env`.

## Database bootstrap

From this directory, run:

```powershell
pnpm infra:up
pnpm db:bootstrap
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
runtime roles can read and insert but cannot update or delete audit rows. M05
adds a narrowly scoped security-definer function for tenant-bound OTP lookup;
the authentication role does not receive direct access to membership or
invitation tables. M06 adds a restricted session-validity function that
invalidates sessions when a tenant or membership becomes inactive or the
membership authentication version changes. M07 adds tenant-scoped branches and
branch assignments plus four built-in roles. M08 provisions those roles when a
tenant is created. M09 adds a distinct platform session scope and restricted
database functions for the seeded Platform Super Admin to provision companies
with default roles and an initial Tenant Admin invitation. M10 and M11 add a
restricted tenant-selection session used when one email has multiple active
company memberships. M12 grants only the database privileges needed to bind
that session, M13 binds membership discovery to a verified selection session,
and M14 prevents a platform principal from sharing an email identity with any
tenant membership.

The migration SQL is stored under `prisma/migrations`; custom SQL for roles,
row-level security, functions, grants, and constraints is reviewed alongside
the Prisma-generated DDL. For later schema changes, use
`pnpm exec prisma migrate dev --name <descriptive_name> --create-only`, inspect
and complete the SQL, then apply it with `pnpm exec prisma migrate deploy`.
Never use `prisma db push` or `prisma migrate reset` for this project.

## Authentication (Phase 3)

Better Auth `1.7.30` and its matching Prisma adapter are installed. The
authentication module uses the separate `humora_auth_runtime` database role
and sends email OTPs and invitation links through the configured SMTP service.
Platform Super Admin signs in with an email and password. Company users use an
email or registered mobile number and OTP. Implicit user sign-up is disabled. The
public auth handler exposes password sign-in, OTP request, OTP sign-in, session lookup, sign-out, and the two
tenant-selection routes; other Better Auth plugin endpoints return 404.

Company-member sign-in accepts an email address or registered mobile number. Mobile numbers are resolved to the account email for OTP delivery; the fixed demo code can be used without SMTP. If it has one active
company membership, the session is bound to it automatically. If it has
multiple, a verified email OTP creates a restricted tenant-selection session;
the user sees only their own active companies and must choose one before any
tenant API is accessible. Tenant selection is enforced by restricted
security-definer functions, and pending selection sessions are rejected by
tenant and platform authorization guards. OTP verification creates company sessions only. Password verification creates Platform Super Admin sessions only.
Platform principals cannot have tenant memberships, and the two session scopes
remain isolated.

Invitation links retain the tenant slug internally so an invited user can
accept the correct invitation without entering a slug. Accepting an invitation
also requires the one-time raw invitation token in the
`x-humora-invitation` header during OTP delivery and as `invitationToken`
during verification. The database stores only the SHA-256 token hash. OTPs
expire after five minutes, are stored hashed, and are limited to three attempts.

Sessions are bound to one tenant membership, expire after 30 minutes of
inactivity, and are capped at a 12-hour absolute lifetime. Session creation
fails closed if the tenant or membership cannot be resolved. Tenant membership
and invitation eligibility is checked by a restricted security-definer
functions; the auth runtime role cannot directly read tenant membership or
invitation tables. Protected tenant APIs use the session and permission
guards, and tenant-scoped database operations must use
`DatabaseService.withTenant()` so PostgreSQL row-level security receives a
transaction-local tenant context. Authentication routes remain limited to the
documented endpoints listed above.

## Tenant administration

There is no platform tenant. Set `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in `.env`, run
`pnpm db:bootstrap`, apply migrations, then seed the single Platform Super
Admin:

```powershell
pnpm db:seed:super-admin
```

The seed command uses `MIGRATION_DATABASE_URL` and sets or rotates the administrator password, storing only its hash and revoking existing administrator sessions. It refuses
to transfer platform privileges if an administrator already exists for a
different email. At `/login`, select Super Admin and sign in using the seeded email and password. Company
creation provisions the tenant, four default roles, an HQ branch, and an
initial Tenant Admin invitation in one database transaction. The internal
`pnpm tenant:provision` script remains available for recovery/testing only.

Tenant APIs are under `/api/v1/tenant-admin` and require the tenant session
cookie plus the relevant tenant permission. They provide member invitations
and resend/revoke, member listing and activation/suspension/revocation, branch
listing/creation and member branch assignments, and built-in/custom role and
permission management. Manager member and branch lists are filtered to the
manager's active branch assignments. Custom role permissions cannot exceed
the caller's own permissions. Suspending or revoking a membership increments
its auth version and deletes its sessions; the last active Tenant Admin cannot
be deactivated.

Built-in roles are Tenant Admin, HR Admin, Manager, and Employee. Built-in role
permissions are migration-managed; create a custom role to configure a
different permission set. Invitation links expire after seven days and are
one-time; accepting one still requires email OTP. Session cookies are
HttpOnly and SameSite=Lax; production requires HTTPS for the authentication
URL and all CORS origins.

Platform APIs are under `/api/v1/platform-admin/companies` and require the
platform session plus the relevant system permission. They list companies,
create a company and invite its initial Tenant Admin, activate/suspend a
company, invite an initial Tenant Admin for a company without one, and resend a
pending Tenant Admin invitation. Platform sessions have
no tenant ID or membership and are rejected by tenant-scoped APIs. They do not
grant access to tenant business records.


## Render PostgreSQL deployment

Render's managed database administrator cannot create a role with `BYPASSRLS`.
Use `pnpm db:migrate:render` for a fresh Render database. It stages a
managed-PostgreSQL version of the migrations and applies it using Prisma.
The original migration history is retained for self-managed development databases.
The managed version keeps forced row-level security and grants explicit row
policies to the migration administrator and the non-login security-definer role.
Existing table and column grants still constrain the function owner, and the two
runtime roles retain their tenant-scoped policies.

From the backend directory, create a separate ignored `.env.render` containing
`NODE_ENV=production`, `MIGRATION_DATABASE_URL` (Render's external database URL)
and `SUPER_ADMIN_EMAIL`. Provide `SUPER_ADMIN_PASSWORD` when seeding the administrator. Use the same database administrator for later migrations.
Do not reuse a development encryption key or runtime database credentials for a
fresh production database.

```bash
export HUMORA_ENV_FILE=.env.render
pnpm install --frozen-lockfile
pnpm db:bootstrap
pnpm db:generate
pnpm db:migrate:render
pnpm db:seed:super-admin
pnpm build
unset HUMORA_ENV_FILE
```

Bootstrap writes the restricted runtime URLs and secrets to `.env.render` and
skips creating the test database in production. Copy the generated credentials
into Render's environment settings, replacing the external database hostname
with the internal database hostname for the deployed service. Set the remaining
application variables from `config.example`, including SMTP credentials, CORS,
Redis and persistent storage. Keep the generated encryption and authentication
secrets across deployments.

Use `pnpm install --frozen-lockfile --prod=false && pnpm db:generate && pnpm build`
as the Render build command, `pnpm db:migrate:render` as the pre-deploy command,
and `pnpm start:prod` as the start command. The pre-deploy command reads
`MIGRATION_DATABASE_URL` from the Render service environment. Continue using
`pnpm db:migrate:render` for subsequent deployments of this database so Prisma
uses the same managed migration history.
