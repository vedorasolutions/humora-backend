# HUMORA prototype release guide

## Local setup

Run commands inside the indicated repository. Use Node 24 or newer, pnpm 10 and Docker Compose. The existing stack provides PostgreSQL 17 with citext and Redis 7. Leave the administrator connection in the migration environment. The API uses separate restricted application and authentication connections.

In backend, copy .env.example to .env only on a fresh installation. Use a unique password and match its URL-encoded value in DATABASE_URL. Keep POSTGRES_DB set to humora_dev for local work. Configure SUPER_ADMIN_EMAIL with a controlled address distinct from tenant identities. For Gmail use smtp.gmail.com on port 587 with SMTP_SECURE=false for STARTTLS, SMTP_USER set to the sender and SMTP_PASSWORD set to its app password. Match SMTP_FROM to the authorized sender. Keep all environment files private.

```powershell
pnpm install --frozen-lockfile
pnpm infra:up
pnpm infra:status
# Wait for healthy PostgreSQL and Redis
pnpm db:bootstrap
pnpm exec prisma migrate deploy
pnpm db:generate
pnpm exec prisma validate
pnpm exec prisma migrate status
pnpm db:seed:super-admin
```

Bootstrap creates .env.migrate, .env.runtime, .env.runtime.test and humora_test. It synchronizes SMTP and the admin address from .env on subsequent runs. In .env.runtime set PRIVATE_STORAGE_DIR to a private persistent path. The default .private is relative to backend. Before storing bank or government identifiers, generate EMPLOYEE_ENCRYPTION_KEY once with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep it backed up separately. Never replace a key already used to encrypt records. Start with `pnpm start:dev`. The API uses port 4000.

In frontend, copy .env.example to .env.local on a fresh installation. Set NEXT_PUBLIC_API_URL to http://localhost:4000/api/v1 before building. Run `pnpm install --frozen-lockfile`, then `pnpm dev`. Open http://localhost:3000/login. Use the same hostname for the browser and API, and include the frontend origin in CORS_ORIGINS.

## Optional fictional tenant

Run from backend after migration and client generation.

```powershell
pnpm build
pnpm db:seed:demo
```

The default northstar-demo uses deliberately undeliverable addresses ending in @northstar.example.invalid. This permits database inspection without accidental email. For an interactive rehearsal choose a controlled mailbox that accepts plus tags and has no conflicting accounts. The following creates a separate northstar-live-demo tenant on localhost. Replace the example mailbox.

```powershell
$env:DEMO_INBOX = 'yourmailbox@example.invalid'
pnpm db:seed:demo
Remove-Item Env:DEMO_INBOX
```

Sign in through normal OTP using the local part followed by +northstar-admin, +northstar-hr, +northstar-manager, +northstar-employee or +northstar-teammate before the domain. The seed itself sends no mail. Both variants are creation-only and skip an existing slug. They refuse to reuse an existing email. Use separate browser profiles for each role. Demo users are fictional and pre-provisioned. Test invitation delivery separately.

Northstar starts with five staff, two branches, two departments, two designations, a studio holiday, a training certificate type, two private PDFs, one leave type with 18 days, two workflows and three applications. Dates are relative to the original seed day in UTC. A rerun never refreshes dates or undoes decisions. The first day of the seed month starts the annual cycle. See the frontend PHASE10.md for the rehearsal.

## Reporting contract

GET /api/v1/reports/{name} requires tenant.employees.read with the existing branch scope. Add csv=1 to request a CSV, which also requires tenant.employees.export. The server repeats all permission and filter checks on download. No additional role grants or tables are required.

| Reports | Additional permissions |
| --- | --- |
| register, headcount, departments, branches, statuses, movements | None |
| balances, applications, utilization, away | tenant.leave.manage |
| documents, missing, expiry, verification | tenant.documents.read, plus tenant.documents.confidential for confidential metadata |
| pending, history, unassigned | tenant.leave.manage and tenant.leave.approve |

The optional parameters search, Employee, Branch, Department, Status, from, to, sort and desc=1 apply before CSV output. Dates use YYYY-MM-DD and inclusive bounds. Leave intervals overlap the requested range. Employee distributions use directory records and filter by joining date. Movements count actual joins and separations through today. Current-cycle balances preview the same entitlement catch-up as ESS without posting credits. Utilization sums net used days for currently eligible employees. Away includes approved date ranges while cancellation is pending. Document reports use the latest version of unarchived employee records. Missing follows the ESS rule for active mandatory types without a non-rejected version. Expiry includes overdue records and the next 30 days. Decision timestamps use UTC. Approval reports reuse monitoring. The table pages through the filtered result locally and exports every matching row. This design targets prototype volumes.

## Verification

```powershell
pnpm db:migrate:test
pnpm lint
pnpm typecheck
pnpm test --pool=threads
pnpm test:rls
pnpm test:e2e --pool=threads
pnpm build
node scripts/test-leave.mjs
```

The end-to-end suite uses PostgreSQL humora_test, Redis and a captured mail adapter. The release scenario runs within the platform company creation test. Only the synthetic company fixtures are cleaned up. The separate leave check replays migrations in PGlite. In frontend run `pnpm lint`, `pnpm typecheck` and `pnpm build`. Production bundle launch commands are `pnpm start:prod` in backend and `pnpm start` in frontend.

## Release limits

Use HTTPS, explicit allowed origins, the public BETTER_AUTH_URL, a protected BETTER_AUTH_SECRET, authenticated SMTP and restricted runtime roles. Keep database migrations separate from API startup. Back up and restore-test PostgreSQL, the private files and the encryption key together. Ephemeral hosts lose uploads on replacement. Multiple API replicas require coordinated private shared storage. File validation checks signatures and size, with no malware scanner. Review retention, recovery, monitoring, load capacity, session controls and privacy before any real deployment. Do not seed demo identities in production.

The verification workspace includes previously uncommitted tenant-selection changes and migrations M10 through M14. Reconcile those changes before cutting a release from fresh checkouts. Phase 10 adds no migration. Do not reset an existing database to resolve migration history differences.
