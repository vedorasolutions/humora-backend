import { describe, it, expect } from 'vitest';
import {
  reversalData,
  payrollReviewFingerprint,
} from './payroll-review-math.js';
describe('finalized payroll reversal', () => {
  const original = {
    currency: 'INR',
    gross: '100.10',
    deductions: '10.05',
    net: '90.05',
    employerContributions: '5.00',
    ledger: [
      { code: 'BASE', category: 'EARNING', amount: '100.10' },
      { code: 'LOAN', category: 'EMPLOYEE_DEDUCTION', amount: '10.05' },
    ],
  };
  it('produces an exact compensating record and preserves the original', () => {
    const result = reversalData(original, 'digest');
    expect(result).toMatchObject({
      originalDigest: 'digest',
      gross: '-100.10',
      deductions: '-10.05',
      net: '-90.05',
      employerContributions: '-5.00',
    });
    expect(result.ledger.map((x) => x.amount)).toEqual(['-100.10', '-10.05']);
    expect(original.net).toBe('90.05');
  });
  it('rejects inconsistent original totals', () =>
    expect(() =>
      reversalData({ ...original, net: '100' }, 'digest'),
    ).toThrow());
});

describe('review evidence fingerprint', () => {
  const input = {
    draftId: 'draft1',
    data: { net: '90.05', snapshotId: 'attendance1', formulaVersion: 'v1' },
    branchId: 'branch1',
    joiningDate: new Date('2026-12-01'),
    lastWorkingDate: null,
    requiredCodes: ['STAT-001'],
    statutoryAssessment: 'verified',
  };
  it('detects changed attendance, formulas, salary results, statutory configuration and branch', () => {
    const original = payrollReviewFingerprint(input);
    for (const changed of [
      { data: { ...input.data, snapshotId: 'attendance2' } },
      { data: { ...input.data, formulaVersion: 'v2' } },
      { data: { ...input.data, net: '90.06' } },
      { requiredCodes: [] },
      { branchId: 'branch2' },
      { draftId: 'draft2' },
    ]) {
      expect(payrollReviewFingerprint({ ...input, ...changed })).not.toBe(
        original,
      );
    }
    expect(
      payrollReviewFingerprint({
        ...input,
        data: { formulaVersion: 'v1', snapshotId: 'attendance1', net: '90.05' },
      }),
    ).toBe(original);
  });
});
