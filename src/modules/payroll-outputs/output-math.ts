import { Decimal } from '../formulas/engine.js';
import { check } from '../people/access.js';
import { attendanceDigest } from '../attendance/attendance-review.math.js';
export type LedgerLine = { code: string; category: string; amount: string };
export type PayrollData = {
  paymentMode?: 'Bank Transfer' | 'Cash';
  snapshotId: string;
  snapshotDigest: string;
  month: string;
  employeeId: string;
  currency: string;
  segments: {
    assignmentId: string;
    assignmentVersion: number;
    from: string;
    to: string;
    denominator: number;
    payableDays: string;
    serviceDays: string;
    lossDays: string;
    policyId: string;
    components: {
      code: string;
      name: string;
      category: string;
      amount: string;
    }[];
  }[];
  ledger: LedgerLine[];
  adjustments: string[];
  corrections?: { adjustmentId: string; sourceFinalizedId: string }[];
  trace: {
    code: string;
    versionId: string;
    ruleId?: string;
    inputs: Record<string, unknown>;
    amount: string;
  }[];
  gross: string;
  deductions: string;
  net: string;
  employerContributions: string;
};
export function sum(values: string[]) {
  return values.reduce((a, b) => a.plus(b), new Decimal(0));
}
export function reconcile(data: unknown, digest: string): PayrollData {
  const d = data as PayrollData;
  check(attendanceDigest(data) === digest, 'Finalized payroll digest mismatch');
  check(
    Array.isArray(d.ledger) &&
      Array.isArray(d.segments) &&
      Array.isArray(d.trace) &&
      Array.isArray(d.adjustments) &&
      /^[A-Z]{3}$/.test(d.currency),
    'Invalid payroll snapshot',
  );
  const decimal = (v: unknown) =>
    typeof v === 'string' && /^\d{1,30}(\.\d{1,6})?$/.test(v);
  check(
    [
      d.gross,
      d.deductions,
      d.net,
      d.employerContributions,
      ...d.ledger.map((l) => l.amount),
    ].every(decimal),
    'Invalid finalized monetary values',
  );
  check(
    d.ledger.every((l) =>
      [
        'EARNING',
        'EMPLOYEE_DEDUCTION',
        'EMPLOYER_CONTRIBUTION',
        'OTHER_CTC',
      ].includes(l.category),
    ),
    'Unknown ledger category',
  );
  const category = (c: string) =>
    sum(d.ledger.filter((l) => l.category === c).map((l) => l.amount));
  check(
    category('EARNING').eq(d.gross) &&
      category('EMPLOYEE_DEDUCTION').eq(d.deductions) &&
      category('EMPLOYER_CONTRIBUTION').eq(d.employerContributions) &&
      new Decimal(d.gross).minus(d.deductions).eq(d.net),
    'Finalized payroll does not reconcile',
  );
  return d;
}
export function componentName(d: PayrollData, code: string) {
  return (
    d.segments.flatMap((s) => s.components).find((c) => c.code === code)
      ?.name ?? code
  );
}
