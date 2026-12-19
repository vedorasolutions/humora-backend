import { describe, it, expect } from 'vitest';
import { crc32 } from 'node:zlib';
import { attendanceDigest } from '../attendance/attendance-review.math.js';
import { reconcile, type PayrollData } from './output-math.js';
import { csv, xlsx } from './export-files.js';
import { payslipPdf, jpegInfo } from './payslip-pdf.js';

const data: PayrollData = {
  snapshotId: 'attendance',
  snapshotDigest: 'digest',
  month: '2026-12',
  employeeId: 'employee',
  currency: 'INR',
  segments: [
    {
      assignmentId: 'salary-v1',
      assignmentVersion: 1,
      from: '2026-12-01',
      to: '2026-12-31',
      denominator: 31,
      payableDays: '30.5',
      serviceDays: '31',
      lossDays: '0.5',
      policyId: 'policy',
      components: [
        {
          code: 'BASIC',
          name: 'Basic pay',
          category: 'EARNING',
          amount: '100.10',
        },
      ],
    },
  ],
  ledger: [
    { code: 'BASIC', category: 'EARNING', amount: '100.10' },
    { code: 'LOAN', category: 'EMPLOYEE_DEDUCTION', amount: '10.05' },
    { code: 'PF', category: 'EMPLOYER_CONTRIBUTION', amount: '5.00' },
  ],
  adjustments: [],
  trace: [],
  gross: '100.10',
  deductions: '10.05',
  net: '90.05',
  employerContributions: '5.00',
};
const brand = {
  companyName: 'HUMORA Fixture',
  subtitle: 'People operations',
  address: 'Head office',
  accent: '#164E63',
  footer: 'Confidential',
};
const identity = {
  employeeCode: 'E001',
  employeeName: 'Employee (Test)',
  branchName: 'HQ',
  maskedAccount: '••••7890',
  bankName: 'Bank',
  source: 'FINALIZATION',
};
function unzipStored(bytes: Buffer) {
  const result: Record<string, string> = {};
  let i = 0;
  while (bytes.readUInt32LE(i) === 0x04034b50) {
    const crc = bytes.readUInt32LE(i + 14),
      len = bytes.readUInt32LE(i + 18),
      namesize = bytes.readUInt16LE(i + 26),
      extra = bytes.readUInt16LE(i + 28),
      name = bytes.subarray(i + 30, i + 30 + namesize).toString(),
      start = i + 30 + namesize + extra,
      content = bytes.subarray(start, start + len);
    expect(crc32(content)).toBe(crc);
    result[name] = content.toString();
    i = start + len;
  }
  expect(bytes.readUInt32LE(i)).toBe(0x02014b50);
  return result;
}
describe('finalized payroll outputs', () => {
  it('reconciles independently stored totals and rejects tampering', () => {
    expect(reconcile(data, attendanceDigest(data)).net).toBe('90.05');
    expect(() =>
      reconcile({ ...data, net: '90.06' }, attendanceDigest(data)),
    ).toThrow('digest');
    const bad = { ...data, net: '90.06' };
    expect(() => reconcile(bad, attendanceDigest(bad))).toThrow('reconcile');
  });
  it('escapes dangerous CSV cells while preserving exact negative decimal amounts', () => {
    const text = csv(
      ['Name', 'Net', 'Account'],
      [{ Name: '=1+1', Net: '-90.05', Account: '001234' }],
      ['Net'],
    ).toString();
    expect(text).toContain('"\'=1+1",-90.05,"001234"');
  });
  it('writes a valid OOXML package with escaped inline text and numeric amounts', () => {
    const files = unzipStored(
      xlsx(
        ['Name', 'Net', 'Account'],
        [{ Name: '=SUM(1)&<x>', Net: '-90.05', Account: '001234' }],
        ['Net'],
      ),
    );
    expect(files['[Content_Types].xml']).toContain(
      'spreadsheetml.sheet.main+xml',
    );
    expect(files['xl/worksheets/sheet1.xml']).toContain(
      '=SUM(1)&amp;&lt;x&gt;',
    );
    expect(files['xl/worksheets/sheet1.xml']).toContain('<v>-90.05</v>');
    expect(files['xl/worksheets/sheet1.xml']).toContain('001234');
    expect(files['xl/worksheets/sheet1.xml']).not.toContain('<f>');
  });
  it('renders a paginated PDF with valid xref offsets and no full account number', () => {
    const many = {
      ...data,
      ledger: Array.from({ length: 100 }, (_, i) => ({
        code: 'E' + i,
        category: 'EARNING',
        amount: '1.00',
      })),
    };
    const bytes = payslipPdf(
      many,
      identity,
      brand,
      'payroll-reference',
      1,
      new Date('2026-12-31'),
    );
    const text = bytes.toString('latin1');
    expect(text).toMatch(/^%PDF-1.4/);
    expect(text).toContain('Net payable');
    expect(text).toContain('7890');
    expect(text).not.toContain('001234567890');
    expect(text).toMatch(/\/Count [2-9]/);
    const start = Number(text.match(/startxref\n(\d+)/)?.[1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    const offsets = text
      .slice(start)
      .split('\n')
      .filter((l) => /^\d{10} 00000 n /.test(l));
    for (const [i, line] of offsets.entries())
      expect(text.slice(Number(line.slice(0, 10)))).toMatch(
        new RegExp('^' + (i + 1) + ' 0 obj'),
      );
    expect(() => jpegInfo(Buffer.from('not a JPEG'))).toThrow();
  });
});
