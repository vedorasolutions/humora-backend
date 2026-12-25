import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceController } from './workspace.controller.js';
import { Scope, type Access, type Actor, type Tx } from './access.js';
import type { DocumentsService } from './documents.service.js';
import type { PayrollReviewService } from '../payroll/payroll-review.service.js';
import type { AttendanceReviewService } from '../attendance/attendance-review.service.js';

const actor = {
  scope: 'TENANT',
  tenantId: 'tenant-a',
  userId: 'reviewer',
  membershipId: 'member-a',
  actorId: 'member-a',
} as Actor;

function controller(
  permissions: string[],
  branches: string[] | undefined,
  delegates: object,
) {
  const scope = new Scope(
    actor,
    permissions.map((p) => 'tenant.' + p),
    branches,
    new Date('2026-12-25'),
  );
  const tx = delegates as Tx;
  const access = {
    run: vi.fn(
      async (
        _actor: Actor,
        permission: string | null,
        _write: boolean,
        fn: (tx: Tx, scope: Scope) => Promise<unknown>,
      ) => {
        if (permission) scope.need(permission);
        return fn(tx, scope);
      },
    ),
  } as unknown as Access;
  const documents = {
    pendingReviews: vi.fn(async () => []),
  } as unknown as DocumentsService;
  return new WorkspaceController(
    access,
    documents,
    {} as PayrollReviewService,
    {} as AttendanceReviewService,
  );
}

describe('Workspace workflow views', () => {
  it('does not expose company-wide setup checks to branch-scoped actors', async () => {
    const workspace = controller(
      ['organization.manage', 'salary.read'],
      ['branch-a'],
      {},
    );
    expect(await workspace.setup(actor)).toEqual([]);
  });

  it('requires employee read permission before reading assignments', async () => {
    const workspace = controller(['salary.read'], ['branch-a'], {});
    await expect(
      workspace.employeeAssignments(actor, 'invalid'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not query approval records when actor has only read permissions', async () => {
    const workspace = controller(
      ['salary.read', 'attendance.read', 'formulas.read'],
      ['branch-a'],
      {},
    );
    expect(await workspace.inbox(actor)).toEqual([]);
  });

  it('filters salary review candidates by tenant, branch and independent creator', async () => {
    const findMany = vi.fn(async () => [
      { id: 'assignment-a', employee: { code: 'E001' }, version: 2 },
    ]);
    const workspace = controller(
      ['salary.read', 'salary.approve'],
      ['branch-a'],
      { salaryAssignment: { findMany } },
    );
    expect(await workspace.inbox(actor)).toEqual([
      {
        id: 'assignment-a',
        domain: 'Salary',
        title: 'E001 · salary revision 2',
        href: '/app/salary-setup?section=approvals&assignmentId=assignment-a',
      },
    ]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: 'tenant-a',
          employee: { tenantId: 'tenant-a', branchId: { in: ['branch-a'] } },
          status: 'SUBMITTED',
          createdBy: { not: 'reviewer' },
        },
      }),
    );
  });
});
