import { attendanceDigest } from '../attendance/attendance-review.math.js';
import { Decimal } from '../formulas/engine.js';
import { check } from '../people/access.js';
/** A full compensating record preserves the original finalized payroll. */
export function reversalData(value: unknown, digest: string) {
  const data = value as {
    currency: string;
    gross: string;
    deductions: string;
    net: string;
    employerContributions: string;
    ledger: { code: string; category: string; amount: string }[];
  };
  check(
    Array.isArray(data.ledger) &&
      new Decimal(data.gross).minus(data.deductions).eq(data.net),
    'Invalid finalized payroll totals',
  );
  const negate = (amount: string) => {
    check(
      typeof amount === 'string' && /^\d+(\.\d+)?$/.test(amount),
      'Invalid finalized amount',
    );
    return new Decimal(amount)
      .negated()
      .toFixed(amount.split('.')[1]?.length ?? 0);
  };
  return {
    originalDigest: digest,
    currency: data.currency,
    gross: negate(data.gross),
    deductions: negate(data.deductions),
    net: negate(data.net),
    employerContributions: negate(data.employerContributions),
    ledger: data.ledger.map((line) => ({
      ...line,
      amount: negate(line.amount),
    })),
  };
}

export function payrollReviewFingerprint(input: {
  draftId: string;
  data: unknown;
  branchId: string;
  joiningDate: Date;
  lastWorkingDate: Date | null;
  requiredCodes: string[];
  statutoryAssessment: string;
}) {
  return attendanceDigest(input);
}
