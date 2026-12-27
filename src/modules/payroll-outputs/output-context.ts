import type { FinalizedPayroll } from '@prisma/client';
import type { Actor, Tx } from '../people/access.js';
import { check } from '../people/access.js';
import { seal, unseal, masked } from '../people/employee.dto.js';

/** Captures non-calculation metadata without modifying an existing finalized snapshot. */
export async function captureOutputContext(
  tx: Tx,
  actor: Actor,
  f: FinalizedPayroll,
  source: 'FINALIZATION' | 'LEGACY_CAPTURE',
) {
  const previous = await tx.payrollOutputContext.findFirst({
    where: { tenantId: actor.tenantId, finalizedId: f.id },
  });
  if (previous) return previous;
  const employee = await tx.employee.findFirstOrThrow({
    where: { tenantId: actor.tenantId, id: f.employeeId },
    include: { bank: true, branch: true },
  });
  const attendance = await tx.attendanceSnapshot.findFirstOrThrow({
    where: { tenantId: actor.tenantId, id: f.snapshotId },
  });
  const evidence = attendance.data as {
    employeeCode?: string;
    branchId?: string;
  };
  const branch = evidence.branchId
    ? await tx.branch.findFirst({
        where: { tenantId: actor.tenantId, id: evidence.branchId },
      })
    : employee.branch;
  const fields = unseal(employee.secrets, actor.tenantId + employee.id);
  const bank = Object.fromEntries(
    ['accountHolder', 'accountNumber', 'ifsc', 'accountType']
      .filter((k) => fields[k])
      .map((k) => [k, fields[k]]),
  );
  const context = await tx.payrollOutputContext.create({
    data: {
      tenantId: actor.tenantId,
      finalizedId: f.id,
      employeeCode: evidence.employeeCode ?? employee.code,
      employeeName: [employee.firstName, employee.lastName]
        .filter(Boolean)
        .join(' '),
      branchName: branch?.name ?? employee.branch.name,
      bankName: employee.bank?.name ?? null,
      bankCiphertext: Object.keys(bank).length
        ? seal(bank, actor.tenantId + f.id)
        : null,
      maskedAccount: masked(bank).accountNumber ?? null,
      source,
      createdBy: actor.userId,
    },
  });
  await tx.tenantAuditEvent.create({
    data: {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      actorMembershipId: actor.membershipId,
      platformActorId: actor.companyPermissions ? actor.userId : null,
      action: 'payroll.context.capture',
      targetType: 'finalized_payroll',
      targetId: f.id,
      metadata: { source },
    },
  });
  return context;
}
export function bankDetails(
  tenantId: string,
  context: {
    finalizedId: string;
    bankCiphertext: string | null;
    bankName: string | null;
  },
) {
  const fields = unseal(context.bankCiphertext, tenantId + context.finalizedId);
  check(
    context.bankName &&
      fields.accountNumber &&
      fields.ifsc &&
      fields.accountHolder,
    'Missing captured bank, account, holder or routing code',
  );
  return {
    accountNumber: fields.accountNumber,
    accountHolder: fields.accountHolder,
    ifsc: fields.ifsc,
    accountType: fields.accountType ?? '',
  };
}
