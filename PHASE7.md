# Self-service access

The employee and manager pages live at `/app/self-service` and `/app/team`. They share the existing tenant login and Phase 6 storage and encryption settings. No migration, role seed or new environment variable is required.

## API

All routes below use `/api/v1/self-service`. The authenticated tenant membership must link to an active or notice-period employee whose joining date has arrived in the tenant timezone. Existing branch restrictions apply. The two dashboards return `{ "linked": false }` when the link is unavailable. No employee is created on login.

- GET the base path for the employee profile, masked banking and identifiers, and branch calendar. PUT accepts a JSON string field named `payload` with the displayed revision and permitted personal fields, plus an optional multipart photograph named `file`. GET `/photo` retrieves the current photograph.
- GET `/documents/mine` or `/documents/company` to list current files. POST multipart data to `/documents/mine` to upload or replace a document. Ownership comes from the session. Exclude employee and branch IDs.
- GET `/team` for direct reports and calendars grouped by branch. GET `/team/:id`, `/team/:id/photo` or `/team/:id/documents` for a direct report. Every request rechecks reporting assignments. Department head status confers no reporting access.
- Append `/:id/versions/:version` to a document list path to download the current permitted version. Add `?preview=1` for inline images or PDF.

## Visibility

Only active, nonconfidential types in active categories are available. Confidential and archived files and previous versions stay out of self-service. Treat employee types that should remain HR-only as confidential.

Employees can upload nonconfidential employee types and replace their own uploads or rejected files. Company documents must be verified or exempt from verification and cover the employee's branch. Manager access requires a verified file, a current direct report in scope, `tenant.members.read`, and either the system Manager role or an existing `tenant.documents.read` grant. Assigning the Manager role does not require granting the wider HR document library.

The existing HR endpoints keep their own permission checks. A manager or employee who separately holds HR responsibilities may still have administrative access through those endpoints. Profile edits never modify the user account, invitations, or membership. Leave and approval tabs are previews without transactions.
