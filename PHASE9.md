# Phase 9 leave approvals

Apply forward migrations with `pnpm exec prisma migrate deploy` and regenerate with `pnpm db:generate`. M18 adds tenant-scoped leave_workflow and nullable metadata on leave_event. No leave data needs rewriting.

## Configuration

Use Approvals > Workflow Configuration. A tenant-wide user with both tenant.leave.manage and tenant.leave.approve can configure defaults. Monitoring and reassignment require both grants within branch scope. No role grants are changed. Choose Active and Default to route new requests through a workflow. Saving a replacement default clears the old default in the same transaction. Deactivate through Edit. There is no delete route.

Applications without a default use manager then HR as fallback. Cancellations without a default use HR then manager as fallback. The same one-stage rules handle Phase 8 requests without snapshots. Each configured stage tries the primary, its optional fallback, then Tenant Admin. If none qualify, monitoring shows Unassigned.

Manager and department head authority follows live employee links. Role, named and manual approvers require tenant.leave.approve. All routes check active membership, linked employment eligibility and branch scope. A manual assignment applies to one stage. Ineligible overrides fall back to the configured fallback or Tenant Admin. Use monitoring to assign a replacement.

## Execution

POST under /api/v1/leave

- workflows returns definitions and eligible selector options. workflows/save accepts name, description, kind (Application or Cancellation), active, isDefault, stages (primary and optional fallback selector IDs), and id for edits.
- workspace/inbox, workspace/history and workspace/monitor return scoped data for the existing leave table. History and monitoring separate each cancellation from the initial request.
- applications/{id}/decision uses the application-wide version and cancelling flag. Reassign also requires target membership ID and reason. Reject requires reason.

Each submission or cancellation starts a new snapshot in append-only leave events. Each later event copies the configuration, stage position and assignment information. The live approver list is recomputed on read and decision. The existing tenant transaction lock, event count and unique revision protect the accounting transition. Only final outcomes pass through Phase 8 accounting.

## Verification

Run `pnpm build` then `node scripts/test-leave.mjs`. The disposable PGlite fixture uses one connection. For parallel verification use separate PostgreSQL connections to submit the same version twice. Confirm one decision and one final usage entry. In a browser use separate employee, manager and HR sessions to verify protected attachments, manager changes and cancellation timelines.
