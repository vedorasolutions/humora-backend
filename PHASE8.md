# Phase 8 leave management

## Setup

Apply pending forward migrations with `pnpm exec prisma migrate deploy` and regenerate the client with `pnpm db:generate`. M17 adds leave configuration, applications, slots, ledger and events. It grants tenant.leave.manage and tenant.leave.approve to built-in HR and tenant administrators, preserving custom roles.

1. In Leave Management, create active types and publish a policy with at least one rule.
2. Under Policy Assignments, choose the first month and a default version. The annual cycle starts on day one of that month, January by default. Choose this before assigning or processing balances. The month locks after any assignment.
3. Set employee overrides before processing leave. Active and notice-period employees inherit the default on eligibility, including new joiners. First balance processing fixes the policy and joining date for the cycle. Publishing creates a new version. Changing the default affects employees without a fixed assignment. Overrides last for one cycle and cannot change after ledger activity.
4. Opening Leave Balances processes eligible employees in scope. Employee dashboard, preview, application and adjustment requests also catch up that employee. No background worker is required. A ledger adjustment needs a signed decimal amount and a reason. HR cannot adjust their own balance.

## Calculation and state

- Dates are inclusive civil dates. Tenant time determines today. UTC date-only arithmetic avoids daylight saving shifts. Applications must fall inside the active cycle and start on or after joining.
- Annual allocation posts once. Monthly allocation posts at the beginning of the month or on joining, including the current month. Without proration the target is annual entitlement times elapsed months divided by 12, including prior months on joining. With proration it is entitlement times eligible calendar days from joining or cycle start through period end divided by actual cycle days. For annual allocation, period end is cycle end.
- Exact targets use four decimal places. Up and down round to whole days. Threshold rounds up when the fractional percentage meets or exceeds the configured percentage. Each credit is the increase in the rounded cumulative target, capped at annual entitlement. A unique employee, cycle, type and period key prevents repeats.
- Full-day requests occupy both slots across the requested range. AM or PM occupies one slot on one working day. Branch weekly offs override the tenant default. Holidays and weekly offs are excluded unless sandwich is enabled, which includes nonworking days strictly between the first and last working dates. Notice and backdating use calendar days.
- Available equals credits plus signed adjustments minus net usage and reservations. Unallocated types track usage without checking a limit. The ledger is append-only. The cycle groups all credits with the same validity. There is no carry-forward or year-end reconciliation.
- Submission reserves, approval releases the reservation and records use, and rejection or withdrawal releases it. Cancellation can be requested on or before the first day. Approval reverses use and frees slots. Rejection keeps leave effective. Application snapshots preserve the original rules. Event count and cancellation state protect against stale decisions. All writes use the existing tenant advisory transaction lock.
- The current direct manager within branch scope or an HR approver may decide. Self-approval is blocked. Only the eligible owner or an in-scope HR approver may download the single private file. No configurable approval stages are included.

## API and checks

All routes use /api/v1/leave. POST workspace/{admin,self,team} loads scoped data and accepts a boolean sync for balance processing. POST types, types/{id}/delete, policies, assignments and adjustments manage leave. POST preview and multipart applications calculate and submit. POST applications/{id}/decision accepts action, reason, version and cancelling. GET applications/{id}/file downloads the attachment.

Run `pnpm exec vitest run --pool=threads`, then `pnpm build` and `node scripts/test-leave.mjs`. The isolated check replays migrations on Prisma CLI's bundled PGlite, supplies test identities and permissions, and runs the service with the runtime database role. It does not connect to development data.

For live acceptance, test authenticated employee, manager and HR sessions in separate browsers, including upload and forbidden download. In PostgreSQL run two simultaneous submissions for distinct half-day slots with only half a day available. Exactly one should succeed. Repeat with the same slot and sufficient balance. Confirm one reservation, no orphan slots and no cross-tenant visibility.
