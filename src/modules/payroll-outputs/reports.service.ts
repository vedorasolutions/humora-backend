import { Injectable, StreamableFile } from '@nestjs/common';
import type {
  FinalizedPayroll,
  PayrollOutputContext,
  PayrollPeriod,
  AttendanceSnapshot,
  PayrollReversal,
} from '@prisma/client';
import {
  Access,
  check,
  uuid,
  type Actor,
  type Scope,
  type Tx,
} from '../people/access.js';
import { type Row } from '../people/reports.js';
import { attendanceDigest } from '../attendance/attendance-review.math.js';
import { reversalData } from '../payroll/payroll-review-math.js';
import { Decimal } from '../formulas/engine.js';
import { bankDetails } from './output-context.js';
import {
  reconcile,
  sum,
  componentName,
  type PayrollData,
} from './output-math.js';
import { csv, xlsx } from './export-files.js';

type Evidence = {
  employeeCode: string;
  branchId: string;
  daily: {
    workDate: string;
    revision: number;
    status: string;
    verification: { status: string };
    result: {
      presentFraction: string;
      absentFraction: string;
      paidLeaveFraction: string;
      unpaidLeaveFraction: string;
      eligibleOvertimeMinutes: string | null;
      lateMinutes: string | null;
      earlyMinutes: string | null;
      paidOff: boolean;
    };
  }[];
  summary: {
    presentDays: string;
    halfDays: string;
    paidLeaveDays: string;
    unpaidLeaveDays: string;
    recordedAbsenceDays: string;
    holidayDays: string;
    weeklyOffDays: string;
    eligibleOvertimeMinutes: string;
  };
};
type RecordData = {
  final: FinalizedPayroll;
  data: PayrollData;
  period: PayrollPeriod;
  attendance: AttendanceSnapshot;
  days: Evidence;
  context: PayrollOutputContext | undefined;
  reversal: PayrollReversal | undefined;
  pendingReversal: boolean;
};
const kinds = [
  'register',
  'summary',
  'history',
  'earnings',
  'deductions',
  'attendance',
  'lop',
  'overtime',
  'adjustments',
  'revisions',
  'bank',
  'statutory',
  'statutory-summary',
] as const;
type Kind = (typeof kinds)[number];
const moneyColumns = [
  'Gross',
  'Deductions',
  'Net',
  'Employer contributions',
  'Amount',
  'LOP deduction',
  'Service days',
  'Payable days',
  'LOP days',
  'Present fraction',
  'Absent fraction',
  'Paid leave fraction',
  'Unpaid leave fraction',
  'Overtime minutes',
  'Late minutes',
  'Early minutes',
  'Paid overtime hours',
  'Nominal gross',
  'Salary days',
  'Revision',
  'Employees',
  'Reversed',
  'Finalized',
];
const fixed = (v: InstanceType<typeof Decimal>, precision = 6) =>
  v
    .toFixed(precision)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
const fmt = (v: InstanceType<typeof Decimal>, source: string) =>
  v.toFixed(source.split('.')[1]?.length ?? 0);
function base(r: RecordData): Row {
  return {
    Month: r.period.month,
    Employee: r.context?.employeeCode ?? r.days.employeeCode,
    Name: r.context?.employeeName ?? 'Identity not captured',
    Branch: r.context?.branchName ?? r.days.branchId,
    Currency: r.data.currency,
    'Payroll reference': r.final.id,
    'Snapshot digest': r.final.digest,
    'Identity source': r.context?.source ?? 'NOT CAPTURED',
    'Metadata captured at': r.context?.createdAt.toISOString() ?? '',
    Status: r.reversal
      ? 'REVERSED'
      : r.pendingReversal
        ? 'REVERSAL PENDING'
        : 'FINALIZED',
  };
}
function signed(
  record: RecordData,
  negative: boolean,
): Pick<
  PayrollData,
  'gross' | 'deductions' | 'net' | 'employerContributions' | 'ledger'
> {
  if (!negative) return record.data;
  check(record.reversal?.reversalData, 'Approved compensating record required');
  return record.reversal.reversalData as unknown as ReturnType<
    typeof reversalData
  >;
}
@Injectable()
export class PayrollReportsService {
  constructor(private access: Access) {}
  private async records(
    tx: Tx,
    s: Scope,
    periodId?: string,
    employeeId?: string,
  ): Promise<RecordData[]> {
    const employees = employeeId
      ? [await s.person(tx, uuid(employeeId))]
      : await tx.employee.findMany({ where: s.people, select: { id: true } });
    if (periodId)
      check(
        await tx.payrollPeriod.findFirst({
          where: { tenantId: s.tenantId, id: uuid(periodId) },
        }),
        'Unknown payroll period',
      );
    const finals = await tx.finalizedPayroll.findMany({
      where: {
        tenantId: s.tenantId,
        employeeId: { in: employees.map((e) => e.id) },
        ...(periodId ? { periodId } : {}),
      },
      orderBy: [{ finalizedAt: 'desc' }, { id: 'asc' }],
      take: 2001,
    });
    check(finals.length <= 2000, 'Select a smaller payroll period or employee');
    const periods = await tx.payrollPeriod.findMany({
      where: {
        tenantId: s.tenantId,
        id: { in: finals.map((f) => f.periodId) },
      },
    });
    const snapshots = await tx.attendanceSnapshot.findMany({
      where: {
        tenantId: s.tenantId,
        id: { in: finals.map((f) => f.snapshotId) },
      },
    });
    const contexts = await tx.payrollOutputContext.findMany({
      where: {
        tenantId: s.tenantId,
        finalizedId: { in: finals.map((f) => f.id) },
      },
    });
    const reversals = await tx.payrollReversal.findMany({
      where: {
        tenantId: s.tenantId,
        finalizedId: { in: finals.map((f) => f.id) },
        status: { in: ['APPROVED', 'PENDING'] },
      },
    });
    return finals.map((final) => {
      const data = reconcile(final.data, final.digest),
        period = periods.find((p) => p.id === final.periodId),
        attendance = snapshots.find((a) => a.id === final.snapshotId);
      check(
        period &&
          attendance &&
          data.month === period.month &&
          data.employeeId === final.employeeId &&
          data.snapshotId === attendance.id &&
          data.snapshotDigest === attendance.digest &&
          attendanceDigest(attendance.data) === attendance.digest,
        'Finalized payroll source evidence mismatch',
      );
      const days = attendance.data as unknown as Evidence;
      check(
        Array.isArray(days.daily) && days.summary,
        'Missing locked attendance evidence',
      );
      const reversal = reversals.find(
        (r) => r.finalizedId === final.id && r.status === 'APPROVED',
      );
      if (reversal)
        check(
          attendanceDigest(reversal.reversalData) ===
            attendanceDigest(reversalData(data, final.digest)),
          'Reversal does not reconcile',
        );
      return {
        final,
        data,
        period,
        attendance,
        days,
        context: contexts.find((c) => c.finalizedId === final.id),
        reversal,
        pendingReversal: reversals.some(
          (r) => r.finalizedId === final.id && r.status === 'PENDING',
        ),
      };
    });
  }
  report(
    a: Actor,
    kindValue: string,
    periodId: string | undefined,
    employeeId: string | undefined,
    format: string | undefined,
    pageValue: string | undefined,
  ) {
    check(
      (kinds as readonly string[]).includes(kindValue),
      'Unknown payroll report',
    );
    const kind = kindValue as Kind;
    check(!format || ['csv', 'xlsx'].includes(format), 'Invalid export format');
    const page = Number(pageValue ?? 1);
    check(Number.isInteger(page) && page >= 1 && page <= 10000, 'Invalid page');
    check(kind === 'history' || !!periodId, 'Select a payroll period');
    return this.access.run(
      a,
      kind === 'bank' ? 'payroll.bank_export' : 'payroll.reports',
      !!format,
      async (tx, s) => {
        const records = await this.records(tx, s, periodId, employeeId);
        const rows: Row[] = [];
        const groups = new Map<
          string,
          {
            month: string;
            currency: string;
            gross: InstanceType<typeof Decimal>;
            deductions: InstanceType<typeof Decimal>;
            net: InstanceType<typeof Decimal>;
            employer: InstanceType<typeof Decimal>;
            finalized: number;
            reversed: number;
          }
        >();
        const adjustmentIds = [
          ...new Set(records.flatMap((r) => r.data.adjustments)),
        ];
        const adjustments = await tx.payrollAdjustment.findMany({
          where: {
            tenantId: s.tenantId,
            id: { in: adjustmentIds },
            status: 'APPROVED',
          },
        });
        const labels = Object.fromEntries(
          adjustments.map((x) => [
            x.id,
            x.kind === 'EARNING'
              ? 'Adjustment – ' + x.reason
              : x.kind === 'DEDUCTION'
                ? 'Recovery – ' + x.reason
                : 'Overtime rate',
          ]),
        );
        const templates = await tx.formulaTemplate.findMany({
          where: { statutory: true },
          select: { code: true, name: true },
        });
        for (const t of templates) labels[t.code] = t.name;
        Object.assign(labels, { LOP: 'Loss of pay', OVERTIME: 'Overtime' });
        for (const r of records) {
          const d = r.data,
            common = base(r);
          if (kind === 'register' || kind === 'summary') {
            for (const negative of r.reversal ? [false, true] : [false]) {
              const values = signed(r, negative);
              rows.push({
                ...common,
                Entry: negative ? 'REVERSAL' : 'ORIGINAL',
                Gross: values.gross,
                Deductions: values.deductions,
                Net: values.net,
                'Employer contributions': values.employerContributions,
                'Finalized at': r.final.finalizedAt.toISOString(),
              });
              const key = r.period.month + '|' + d.currency,
                g = groups.get(key) ?? {
                  month: r.period.month,
                  currency: d.currency,
                  gross: new Decimal(0),
                  deductions: new Decimal(0),
                  net: new Decimal(0),
                  employer: new Decimal(0),
                  finalized: 0,
                  reversed: 0,
                };
              g.gross = g.gross.plus(values.gross);
              g.deductions = g.deductions.plus(values.deductions);
              g.net = g.net.plus(values.net);
              g.employer = g.employer.plus(values.employerContributions);
              if (negative) g.reversed++;
              else g.finalized++;
              groups.set(key, g);
            }
          } else if (kind === 'history') {
            rows.push({
              ...common,
              'Draft reference': r.final.draftId,
              'Approval reference': r.final.reviewId,
              'Attendance reference': r.attendance.id,
              'Finalized by': r.final.finalizedBy,
              'Finalized at': r.final.finalizedAt.toISOString(),
              Net: d.net,
              'Reversal reference': r.reversal?.id ?? '',
              'Reversal reviewed at':
                r.reversal?.reviewedAt?.toISOString() ?? '',
            });
          } else if (
            kind === 'earnings' ||
            kind === 'deductions' ||
            kind === 'statutory' ||
            kind === 'statutory-summary'
          ) {
            for (const negative of r.reversal ? [false, true] : [false]) {
              const values = signed(r, negative);
              for (const line of values.ledger) {
                const statutory = d.trace.find(
                  (t) => t.code === line.code && t.ruleId,
                );
                if (
                  (kind === 'earnings' && line.category !== 'EARNING') ||
                  (kind === 'deductions' &&
                    !['EMPLOYEE_DEDUCTION', 'EMPLOYER_CONTRIBUTION'].includes(
                      line.category,
                    )) ||
                  ((kind === 'statutory' || kind === 'statutory-summary') &&
                    !statutory)
                )
                  continue;
                rows.push({
                  ...common,
                  Entry: negative ? 'REVERSAL' : 'ORIGINAL',
                  Component: labels[line.code] ?? componentName(d, line.code),
                  Code: line.code,
                  Category: line.category,
                  Amount: line.amount,
                  ...(kind === 'statutory' || kind === 'statutory-summary'
                    ? {
                        'Formula version': statutory?.versionId ?? '',
                        'Verified configuration': statutory?.ruleId ?? '',
                      }
                    : {}),
                });
              }
            }
          } else if (kind === 'attendance') {
            for (const day of r.days.daily)
              rows.push({
                ...common,
                Date: day.workDate,
                Revision: day.revision,
                Classification: day.status,
                Verification: day.verification.status,
                'Present fraction': day.result.presentFraction,
                'Absent fraction': day.result.absentFraction,
                'Paid leave fraction': day.result.paidLeaveFraction,
                'Unpaid leave fraction': day.result.unpaidLeaveFraction,
                'Paid off': day.result.paidOff ? 'Yes' : 'No',
                'Overtime minutes': day.result.eligibleOvertimeMinutes ?? '0',
                'Late minutes': day.result.lateMinutes ?? '0',
                'Early minutes': day.result.earlyMinutes ?? '0',
              });
          } else if (kind === 'lop') {
            rows.push({
              ...common,
              'Service days': fixed(sum(d.segments.map((x) => x.serviceDays))),
              'Payable days': fixed(sum(d.segments.map((x) => x.payableDays))),
              'LOP days': fixed(sum(d.segments.map((x) => x.lossDays))),
              'LOP deduction': fmt(
                sum(
                  d.ledger
                    .filter(
                      (l) =>
                        l.code === 'LOP' && l.category === 'EMPLOYEE_DEDUCTION',
                    )
                    .map((l) => l.amount),
                ),
                d.gross,
              ),
            });
          } else if (kind === 'overtime') {
            rows.push({
              ...common,
              'Overtime minutes': r.days.summary.eligibleOvertimeMinutes,
              'Paid overtime hours': fixed(
                sum(
                  d.trace
                    .filter((t) => t.code === 'PAY-008')
                    .map((t) => String(t.inputs.APPROVED_OT_HOURS ?? '0')),
                ),
              ),
              Amount: fmt(
                sum(
                  d.ledger
                    .filter((l) => l.code === 'OVERTIME')
                    .map((l) => l.amount),
                ),
                d.gross,
              ),
            });
          } else if (kind === 'adjustments') {
            for (const id of d.adjustments) {
              const item = adjustments.find(
                (x) =>
                  x.id === id &&
                  x.employeeId === r.final.employeeId &&
                  x.periodId === r.final.periodId,
              );
              check(item, 'Missing finalized adjustment evidence');
              rows.push({
                ...common,
                'Adjustment reference': id,
                Type: item.kind,
                Amount: item.amount.toString(),
                Reason: item.reason,
                'Reviewed by': item.reviewedBy ?? '',
                'Corrects finalized payroll': item.sourceFinalizedId ?? '',
              });
            }
            if (r.reversal)
              rows.push({
                ...common,
                'Adjustment reference': r.reversal.id,
                Type: 'FULL REVERSAL',
                Amount: String(
                  (r.reversal.reversalData as { net: string }).net,
                ),
                Reason: r.reversal.reason,
                'Reviewed by': r.reversal.reviewedBy ?? '',
                'Corrects finalized payroll': r.final.id,
              });
          } else if (kind === 'revisions') {
            for (const segment of d.segments)
              rows.push({
                ...common,
                'Assignment reference': segment.assignmentId,
                Revision: segment.assignmentVersion,
                From: segment.from,
                To: segment.to,
                'Salary days': segment.denominator,
                'Service days': fixed(new Decimal(segment.serviceDays)),
                'Payable days': fixed(new Decimal(segment.payableDays)),
                'LOP days': fixed(new Decimal(segment.lossDays)),
                'Nominal gross': fmt(
                  sum(
                    segment.components
                      .filter((c) => c.category === 'EARNING')
                      .map((c) => c.amount),
                  ),
                  d.gross,
                ),
                'Policy reference': segment.policyId,
              });
          } else if (kind === 'bank') {
            if (
              d.paymentMode === 'Cash' ||
              r.reversal ||
              r.pendingReversal ||
              new Decimal(d.net).eq(0)
            )
              continue;
            let details:
              | {
                  accountNumber: string;
                  accountHolder: string;
                  ifsc: string;
                  accountType: string;
                }
              | undefined;
            if (r.context?.bankCiphertext) {
              try {
                details = bankDetails(s.tenantId, r.context);
              } catch {
                details = undefined;
              }
            }
            if (format)
              check(
                details,
                'Missing captured bank details for ' + common.Employee,
              );
            rows.push({
              Month: r.period.month,
              Employee: common.Employee,
              Name: common.Name,
              Bank: r.context?.bankName ?? '',
              Account: format
                ? (details?.accountNumber ?? '')
                : (r.context?.maskedAccount ?? ''),
              'Account holder': format
                ? (details?.accountHolder ?? '')
                : 'Masked',
              'Routing code': format ? (details?.ifsc ?? '') : 'Masked',
              'Account type': format ? (details?.accountType ?? '') : '',
              Currency: d.currency,
              Net: d.net,
              Readiness: details ? 'READY' : 'MISSING BANK DETAILS',
              'Payroll reference': r.final.id,
              'Bank metadata source': r.context?.source ?? 'NOT CAPTURED',
              'Metadata captured at': r.context?.createdAt.toISOString() ?? '',
            });
          }
        }
        const summary = [...groups.values()].map((g) => {
          check(
            g.gross.minus(g.deductions).eq(g.net),
            'Report totals do not reconcile',
          );
          return {
            Month: g.month,
            Currency: g.currency,
            Finalized: g.finalized,
            Reversed: g.reversed,
            Gross: fixed(g.gross),
            Deductions: fixed(g.deductions),
            Net: fixed(g.net),
            'Employer contributions': fixed(g.employer),
          };
        });
        const categoryTotals = new Map<string, Row>();
        if (
          ['earnings', 'deductions', 'statutory', 'statutory-summary'].includes(
            kind,
          )
        )
          for (const row of rows) {
            const key = [row.Month, row.Currency, row.Code, row.Category].join(
                '|',
              ),
              current = categoryTotals.get(key) ?? {
                Month: row.Month,
                Currency: row.Currency,
                Code: row.Code,
                Component: row.Component,
                Category: row.Category,
                Amount: '0',
              };
            current.Amount = fixed(
              new Decimal(current.Amount).plus(row.Amount),
            );
            categoryTotals.set(key, current);
          }
        const output =
          kind === 'summary'
            ? summary
            : kind === 'statutory-summary'
              ? [...categoryTotals.values()]
              : rows;
        check(
          output.length <= 100000,
          'Report is too large; filter by employee',
        );
        const commonColumns = [
          'Month',
          'Employee',
          'Name',
          'Branch',
          'Currency',
          'Payroll reference',
          'Snapshot digest',
          'Identity source',
          'Metadata captured at',
          'Status',
        ];
        const suffix: Record<string, string[]> = {
          register: [
            'Entry',
            'Gross',
            'Deductions',
            'Net',
            'Employer contributions',
            'Finalized at',
          ],
          history: [
            'Draft reference',
            'Approval reference',
            'Attendance reference',
            'Finalized by',
            'Finalized at',
            'Net',
            'Reversal reference',
            'Reversal reviewed at',
          ],
          earnings: ['Entry', 'Component', 'Code', 'Category', 'Amount'],
          deductions: ['Entry', 'Component', 'Code', 'Category', 'Amount'],
          statutory: [
            'Entry',
            'Component',
            'Code',
            'Category',
            'Amount',
            'Formula version',
            'Verified configuration',
          ],
          attendance: [
            'Date',
            'Revision',
            'Classification',
            'Verification',
            'Present fraction',
            'Absent fraction',
            'Paid leave fraction',
            'Unpaid leave fraction',
            'Paid off',
            'Overtime minutes',
            'Late minutes',
            'Early minutes',
          ],
          lop: ['Service days', 'Payable days', 'LOP days', 'LOP deduction'],
          overtime: ['Overtime minutes', 'Paid overtime hours', 'Amount'],
          adjustments: [
            'Adjustment reference',
            'Type',
            'Amount',
            'Reason',
            'Reviewed by',
            'Corrects finalized payroll',
          ],
          revisions: [
            'Assignment reference',
            'Revision',
            'From',
            'To',
            'Salary days',
            'Service days',
            'Payable days',
            'LOP days',
            'Nominal gross',
            'Policy reference',
          ],
        };
        const columns =
          kind === 'summary'
            ? [
                'Month',
                'Currency',
                'Finalized',
                'Reversed',
                'Gross',
                'Deductions',
                'Net',
                'Employer contributions',
              ]
            : kind === 'statutory-summary'
              ? ['Month', 'Currency', 'Code', 'Component', 'Category', 'Amount']
              : kind === 'bank'
                ? [
                    'Month',
                    'Employee',
                    'Name',
                    'Bank',
                    'Account',
                    'Account holder',
                    'Routing code',
                    'Account type',
                    'Currency',
                    'Net',
                    'Readiness',
                    'Payroll reference',
                    'Bank metadata source',
                    'Metadata captured at',
                  ]
                : [...commonColumns, ...suffix[kind]];

        if (format) {
          await tx.tenantAuditEvent.create({
            data: {
              tenantId: s.tenantId,
              actorUserId: a.userId,
              actorMembershipId: a.membershipId,
              platformActorId: a.companyPermissions ? a.userId : null,
              action:
                kind === 'bank'
                  ? 'payroll.bank.export'
                  : 'payroll.report.export',
              targetType: 'payroll_period',
              targetId: periodId,
              metadata: { kind, format, count: output.length },
            },
          });
          const bytes =
            format === 'csv'
              ? csv(columns, output, moneyColumns)
              : xlsx(columns, output, moneyColumns);
          return new StreamableFile(bytes, {
            type:
              format === 'csv'
                ? 'text/csv; charset=utf-8'
                : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            disposition:
              'attachment; filename="payroll-' + kind + '.' + format + '"',
          });
        }
        const locked = periodId
          ? !!(await tx.payrollPeriodLock.findFirst({
              where: { tenantId: s.tenantId, periodId },
            }))
          : false;
        const bankTotals =
          kind === 'bank'
            ? [...new Set(rows.map((x) => String(x.Currency)))].map(
                (currency) => ({
                  Currency: currency,
                  Net: fixed(
                    sum(
                      rows
                        .filter((x) => x.Currency === currency)
                        .map((x) => String(x.Net)),
                    ),
                  ),
                }),
              )
            : [];
        return {
          columns,
          rows: output.slice((page - 1) * 100, page * 100),
          count: output.length,
          page,
          limit: 100,
          summary:
            kind === 'bank'
              ? bankTotals
              : categoryTotals.size
                ? [...categoryTotals.values()]
                : summary,
          excludedBankCount: kind === 'bank' ? records.length - rows.length : 0,
          periodLocked: locked,
          finalizedCount: records.length,
        };
      },
      60000,
    );
  }
}
