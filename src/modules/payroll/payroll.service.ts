import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Prisma, type Employee, type PayrollPeriod } from '@prisma/client';
import {
  Access,
  check,
  uuid,
  type Actor,
  type Scope,
  type Tx,
} from '../people/access.js';
import { label, iso } from '../people/leave.math.js';
import { calendar } from '../people/portal.service.js';
import {
  attendanceDigest,
  eligibleDates,
  monthRange,
} from '../attendance/attendance-review.math.js';
import { FormulaService } from '../formulas/formulas.module.js';
import { Decimal } from '../formulas/engine.js';
import { money, object, type Category } from '../salary/salary-calculation.js';
import {
  assertPayrollOpen,
  invalidatePayrollReviews,
} from './payroll-review-state.js';
import {
  serviceDays,
  hourlyPayableUnits,
  type PayDay,
} from './payroll-math.js';
import type {
  PayrollSetup,
  StructureSetup,
} from '../salary/salary-setup-profile.js';
import { unseal } from '../people/employee.dto.js';
type Body = Record<string, unknown>;
const json = (v: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(v));
const id = (v: unknown) => uuid(label(v, 64));
const total = (v: string[]) => v.reduce((n, x) => n.plus(x), new Decimal(0));
@Injectable()
export class PayrollService {
  constructor(
    private access: Access,
    private formulas: FormulaService,
  ) {}
  private audit(tx: Tx, a: Actor, action: string, targetId: string) {
    return tx.tenantAuditEvent.create({
      data: {
        tenantId: a.tenantId,
        actorUserId: a.userId,
        actorMembershipId: a.membershipId,
        platformActorId: a.companyPermissions ? a.userId : null,
        action: 'payroll.' + action,
        targetType: 'payroll',
        targetId,
      },
    });
  }
  private async period(tx: Tx, s: Scope, v: unknown) {
    const p = await tx.payrollPeriod.findFirst({
      where: { id: id(v), tenantId: s.tenantId },
    });
    check(p, 'Unknown payroll period');
    return p;
  }
  create(a: Actor, b: Body) {
    return this.access.run(a, 'payroll.configure', true, async (tx, s) => {
      check(!s.branches, 'Company-wide permission required');
      const { month } = monthRange(b.month);
      check(
        Array.isArray(b.requiredCodes) &&
          b.requiredCodes.every(
            (c) => typeof c === 'string' && /^STAT-\d{3}$/.test(c),
          ),
        'Declare applicable statutory codes',
      );
      const codes = [...new Set<string>(b.requiredCodes)];
      check(
        (await tx.formulaTemplate.count({
          where: { code: { in: codes }, statutory: true },
        })) === codes.length,
        'Unknown statutory code',
      );
      const p = await tx.payrollPeriod.create({
        data: {
          tenantId: s.tenantId,
          month,
          requiredCodes: codes,
          statutoryReview: codes.length ? 'REQUIRED' : 'NONE_APPLICABLE',
          reason: label(b.reason, 500),
          createdBy: a.userId,
        },
      });
      await this.audit(tx, a, 'period.create', p.id);
      return p;
    });
  }
  list(a: Actor, periodId?: string) {
    return this.access.run(a, 'payroll.read', false, async (tx, s) => {
      const periods = await tx.payrollPeriod.findMany({
        where: { tenantId: s.tenantId },
        orderBy: { month: 'desc' },
      });
      if (!periodId) return { periods };
      const p = await this.period(tx, s, periodId),
        r = monthRange(p.month);
      const employees = await tx.employee.findMany({
        where: {
          ...s.people,
          joiningDate: { lte: r.end },
          OR: [
            { lastWorkingDate: null },
            { lastWorkingDate: { gte: r.start } },
          ],
        },
        select: { id: true, code: true, firstName: true, lastName: true },
        orderBy: { code: 'asc' },
      });
      const where = {
        tenantId: s.tenantId,
        periodId: p.id,
        employeeId: { in: employees.map((e) => e.id) },
      };
      return {
        periods,
        employees,
        adjustments: await tx.payrollAdjustment.findMany({ where }),
        rules: await tx.payrollStatRule.findMany({ where }),
        drafts: await tx.payrollDraft.findMany({
          where,
          orderBy: { revision: 'desc' },
          select: {
            id: true,
            employeeId: true,
            revision: true,
            createdAt: true,
          },
        }),
      };
    });
  }
  detail(a: Actor, draftId: string) {
    return this.access.run(a, 'payroll.read', false, async (tx, s) => {
      const row = await tx.payrollDraft.findFirst({
        where: { tenantId: s.tenantId, id: id(draftId) },
      });
      check(row, 'Unknown draft');
      await s.person(tx, row.employeeId);
      return row;
    });
  }
  proposal(a: Actor, b: Body, stat: boolean) {
    return this.access.run(
      a,
      stat ? 'payroll.configure' : 'payroll.adjust',
      true,
      async (tx, s) => {
        const p = await this.period(tx, s, b.periodId),
          e = await s.person(tx, id(b.employeeId));
        check(
          eligibleDates(monthRange(p.month), e).length,
          'Employee outside period',
        );
        await assertPayrollOpen(tx, s.tenantId, p.id, e.id);
        const base = {
          tenantId: s.tenantId,
          periodId: p.id,
          employeeId: e.id,
          createdBy: a.userId,
        };
        let row;
        if (stat) {
          const formulaId = id(b.formulaId),
            f = await this.formulas.verifiedStatutory(
              tx,
              a,
              formulaId,
              monthRange(p.month).start,
            );
          check(
            p.requiredCodes.includes(f.version.code) &&
              object(b.bindings) &&
              ['EMPLOYEE_DEDUCTION', 'EMPLOYER_CONTRIBUTION'].includes(
                String(b.category),
              ),
            'Invalid statutory configuration',
          );
          row = await tx.payrollStatRule.create({
            data: {
              ...base,
              formulaId,
              category: String(b.category),
              evidence: label(b.reason, 500),
              bindings: json(b.bindings),
            },
          });
        } else {
          check(
            typeof b.amount === 'string' &&
              /^\d{1,23}(\.\d{1,6})?$/.test(b.amount) &&
              new Decimal(b.amount).gt(0) &&
              ['EARNING', 'DEDUCTION', 'OT_RATE'].includes(String(b.kind)),
            'Invalid payroll adjustment',
          );
          const sourceFinalizedId = b.sourceFinalizedId
            ? id(b.sourceFinalizedId)
            : null;
          if (sourceFinalizedId) {
            check(
              b.kind !== 'OT_RATE',
              'A correction must be an earning or deduction',
            );
            const finalized = await tx.finalizedPayroll.findFirst({
              where: {
                tenantId: s.tenantId,
                id: sourceFinalizedId,
                employeeId: e.id,
              },
            });
            check(finalized, 'Unknown finalized payroll for this employee');
            const sourcePeriod = await this.period(tx, s, finalized.periodId);
            check(
              sourcePeriod.month < p.month,
              'Correction must reference an earlier payroll period',
            );
          }
          row = await tx.payrollAdjustment.create({
            data: {
              ...base,
              sourceFinalizedId,
              kind: String(b.kind),
              amount: b.amount,
              reason: label(b.reason, 500),
            },
          });
        }
        await invalidatePayrollReviews(
          tx,
          a,
          p.id,
          e.id,
          'Payroll input proposed',
        );
        await this.audit(
          tx,
          a,
          stat ? 'statutory.propose' : 'adjustment.propose',
          row.id,
        );
        return row;
      },
    );
  }
  decide(a: Actor, v: string, stat: boolean, approve: boolean) {
    return this.access.run(
      a,
      stat ? 'payroll.verify_statutory' : 'payroll.review_adjustment',
      true,
      async (tx, s) => {
        const where = { tenantId: s.tenantId, id: id(v) },
          row = stat
            ? await tx.payrollStatRule.findFirst({ where })
            : await tx.payrollAdjustment.findFirst({ where });
        check(row, 'Unknown request');
        const e = await s.person(tx, row.employeeId);
        if (row.createdBy === a.userId || (await s.ownsEmployee(tx, e)))
          throw new ForbiddenException('Independent reviewer required');
        await assertPayrollOpen(tx, s.tenantId, row.periodId, e.id);
        const changed = stat
          ? await tx.payrollStatRule.updateMany({
              where: { ...where, verifiedBy: null },
              data: { verifiedBy: a.userId },
            })
          : await tx.payrollAdjustment.updateMany({
              where: { ...where, status: 'PENDING' },
              data: {
                reviewedBy: a.userId,
                status: approve ? 'APPROVED' : 'REJECTED',
              },
            });
        check(changed.count === 1, 'Request already decided');
        await invalidatePayrollReviews(
          tx,
          a,
          row.periodId,
          e.id,
          'Payroll input decision',
        );
        await this.audit(
          tx,
          a,
          stat
            ? 'statutory.verify'
            : approve
              ? 'adjustment.approve'
              : 'adjustment.reject',
          where.id,
        );
        return { id: where.id };
      },
    );
  }
  async calculate(tx: Tx, s: Scope, p: PayrollPeriod, e: Employee) {
    const r = monthRange(p.month),
      eligible = eligibleDates(r, e),
      tenantId = s.tenantId,
      actor = s.actor;
    check(eligible.length, 'Employee outside period');
    const snap = await tx.attendanceSnapshot.findFirst({
      where: {
        tenantId,
        employeeId: e.id,
        monthStart: r.start,
        review: { status: 'LOCKED' },
      },
    });
    check(snap, 'Locked monthly attendance snapshot required');
    const days = (snap.data as unknown as { daily: PayDay[] }).daily;
    check(
      days.length === eligible.length &&
        days.every(
          (d, i) =>
            d.workDate === iso(eligible[i]) &&
            d.verification?.status === 'VERIFIED' &&
            d.result &&
            d.result.status !== 'PENDING',
        ),
      'Unresolved or stale attendance',
    );
    const assignments = await tx.salaryAssignment.findMany({
      where: {
        tenantId,
        employeeId: e.id,
        status: 'APPROVED',
        effectiveFrom: { lte: r.end },
      },
      orderBy: { effectiveFrom: 'desc' },
      include: { structure: { include: { policy: true } } },
    });
    check(
      !(await tx.salaryAssignment.count({
        where: {
          tenantId,
          employeeId: e.id,
          status: 'SUBMITTED',
          effectiveFrom: { lte: r.end },
        },
      })),
      'Unresolved salary revision',
    );
    const groups = new Map<(typeof assignments)[number], PayDay[]>();
    for (const d of days) {
      const a = assignments.find((v) => iso(v.effectiveFrom) <= d.workDate);
      check(a, 'Missing approved salary on ' + d.workDate);
      const group = groups.get(a) ?? [];
      group.push(d);
      groups.set(a, group);
    }
    const where = { tenantId, periodId: p.id, employeeId: e.id },
      adjustments = await tx.payrollAdjustment.findMany({
        where: { ...where, status: { not: 'REJECTED' } },
        orderBy: { id: 'asc' },
      });
    check(
      adjustments.every((x) => x.status === 'APPROVED'),
      'Pending payroll adjustment',
    );
    const rates = adjustments.filter((x) => x.kind === 'OT_RATE');
    check(rates.length <= 1, 'Multiple approved overtime rates');
    const profiles = [...groups.keys()].flatMap((assignment) => {
      const result = assignment.result as unknown as {
        payrollSetup?: PayrollSetup;
      };
      return result.payrollSetup ? [result.payrollSetup] : [];
    });
    const payrollSetup = profiles.at(-1);
    if (payrollSetup) {
      check(
        profiles.every(
          (profile) =>
            profile.paymentMode === payrollSetup.paymentMode &&
            profile.pfApplicable === payrollSetup.pfApplicable &&
            profile.esicApplicable === payrollSetup.esicApplicable &&
            profile.professionalTax === payrollSetup.professionalTax &&
            profile.tdsApplicable === payrollSetup.tdsApplicable &&
            profile.taxRegime === payrollSetup.taxRegime,
        ),
        'Resolve payment or statutory setup changes within this payroll month.',
      );
      if (payrollSetup.paymentMode === 'Bank Transfer') {
        const bank = e.bankId
          ? await tx.bank.findFirst({
              where: { tenantId, id: e.bankId, active: true },
            })
          : null;
        const fields = unseal(e.secrets, tenantId + e.id);
        check(
          bank && fields.accountNumber && fields.accountHolder && fields.ifsc,
          'Valid bank transfer details required before payroll.',
        );
      }
      check(
        !payrollSetup.tdsApplicable ||
          (payrollSetup.taxRegime && payrollSetup.identifiers.pan),
        'PAN and tax regime are required for TDS payroll.',
      );
      check(
        !payrollSetup.pfApplicable || payrollSetup.identifiers.pfNumber,
        'PF member number is required for applicable payroll.',
      );
      check(
        !payrollSetup.esicApplicable || payrollSetup.identifiers.esic,
        'ESIC number is required for applicable payroll.',
      );
    }
    const applicable = [
      {
        enabled: payrollSetup?.pfApplicable,
        codes: ['STAT-001', 'STAT-002', 'STAT-003', 'STAT-004'],
        required: ['STAT-001', 'STAT-002'],
      },
      {
        enabled: payrollSetup?.esicApplicable,
        codes: ['STAT-005', 'STAT-006'],
        required: ['STAT-005', 'STAT-006'],
      },
      {
        enabled: payrollSetup?.professionalTax,
        codes: ['STAT-007'],
        required: ['STAT-007'],
      },
      {
        enabled: payrollSetup?.tdsApplicable,
        codes: ['STAT-009', 'STAT-010', 'STAT-011'],
        required: ['STAT-011'],
      },
    ];
    let requiredCodes = p.requiredCodes;
    if (payrollSetup) {
      for (const group of applicable) {
        if (group.enabled)
          check(
            group.required.every((code) => p.requiredCodes.includes(code)),
            'Payroll period is missing an applicable statutory rule: ' +
              group.required.join(', '),
          );
      }
      requiredCodes = p.requiredCodes.filter(
        (code) =>
          !applicable.some(
            (group) => group.enabled === false && group.codes.includes(code),
          ),
      );
    }
    const allRules = await tx.payrollStatRule.findMany({
      where,
      orderBy: { id: 'asc' },
    });
    const ruleVersions = payrollSetup
      ? await tx.formulaVersion.findMany({
          where: {
            tenantId,
            id: { in: allRules.map((rule) => rule.formulaId) },
          },
          select: { id: true, code: true },
        })
      : [];
    const rules = payrollSetup
      ? allRules.filter((rule) =>
          requiredCodes.includes(
            ruleVersions.find((version) => version.id === rule.formulaId)
              ?.code ?? '',
          ),
        )
      : allRules;
    check(
      rules.length === requiredCodes.length &&
        rules.every((rule) => rule.verifiedBy),
      'Verified statutory configuration required for every applicable rule',
    );
    const ledger: { code: string; category: string; amount: string }[] = [],
      trace: object[] = [],
      segments: object[] = [];
    const first = [...groups.keys()][0].structure.policy;
    const call = async (
      code: string,
      inputs: Record<string, unknown>,
      date: Date,
    ) => {
      const version = await tx.formulaVersion.findFirst({
        where: {
          tenantId,
          code,
          status: 'ACTIVE',
          effectiveFrom: { lte: date },
        },
        orderBy: { effectiveFrom: 'desc' },
      });
      check(version, 'Missing active formula ' + code);
      const f = await this.formulas.payrollVersion(tx, actor, version.id, date);
      const values = Object.fromEntries(
        Object.keys(f.inputs).map((k) => {
          check(
            Object.hasOwn(inputs, k),
            'Missing approved input ' + k + ' for ' + code,
          );
          return [k, inputs[k]];
        }),
      );
      const amount = money(f.calculate(values), first.precision);
      trace.push({
        code,
        versionId: version.id,
        dependencies: version.dependencyVersionIds,
        inputs: values,
        amount,
      });
      return amount;
    };
    for (const [a, segment] of groups) {
      const policy = a.structure.policy,
        when = new Date(segment[0].workDate);
      check(
        policy.currency === first.currency &&
          policy.precision === first.precision,
        'Incompatible salary revision currency or precision',
      );
      let denominator = policy.fixedDays ?? r.days.length;
      if (policy.salaryBasis === 'WORKING') {
        const [cal] = await calendar(tx, s, [{ id: e.branchId, name: '' }]);
        denominator = r.days.filter((date) => {
          const locked = days.find((d) => d.workDate === iso(date));
          return locked
            ? locked.result.scheduledWorking
            : !cal.days.includes(date.getUTCDay() || 7) &&
                !cal.holidays.some((h) => +h.date === +date);
        }).length;
      }
      const basis = serviceDays(
        segment,
        policy.salaryBasis,
        denominator,
        r.days.length,
      );
      const result = a.result as unknown as {
        structureSetup?: StructureSetup;
        components: {
          code: string;
          category: Category;
          proratable: boolean;
          formulaVersionId: string;
          amount: string;
          unitAmount?: string;
        }[];
      };
      segments.push({
        assignmentId: a.id,
        assignmentVersion: a.version,
        structureId: a.structureId,
        policyId: policy.id,
        from: segment[0].workDate,
        to: segment.at(-1)!.workDate,
        denominator,
        payableDays: basis.payable.toString(),
        serviceDays: basis.service.toString(),
        lossDays: basis.loss.toString(),
        components: result.components,
      });
      let lopBase = new Decimal(0);
      for (const line of result.components) {
        const fv = await tx.formulaVersion.findUniqueOrThrow({
          where: { id: line.formulaVersionId },
        });
        const graph = fv.dependencySnapshot as object;
        if (Object.hasOwn(graph, 'DED-005')) {
          check(
            policy.prorationMode === 'LOP_DEDUCTION' && fv.code === 'DED-005',
            'Ambiguous LOP salary component',
          );
          continue;
        }
        check(
          !Object.hasOwn(graph, 'SAL-010'),
          'Remove simulated overtime from salary structure before processing actual overtime',
        );
        const reduce = policy.prorationMode === 'EARNINGS' && line.proratable;
        const unitType = result.structureSetup?.salaryType;
        const units =
          unitType === 'Hourly' ? hourlyPayableUnits(segment) : basis.payable;
        const unitRated =
          reduce &&
          unitType !== undefined &&
          unitType !== 'Monthly' &&
          line.unitAmount !== undefined;
        const amount = unitRated
          ? await call(
              'PAY-019',
              {
                MONTHLY_SALARY: line.unitAmount,
                PAYABLE_DAYS: units.toFixed(20),
                SALARY_DAYS: '1',
              },
              when,
            )
          : await call(
              'PAY-019',
              {
                MONTHLY_SALARY: line.amount,
                PAYABLE_DAYS: (reduce ? basis.payable : basis.service).toFixed(
                  20,
                ),
                SALARY_DAYS: String(denominator),
              },
              when,
            );
        ledger.push({ code: line.code, category: line.category, amount });
        if (line.proratable && line.category === 'EARNING')
          lopBase = lopBase.plus(line.amount);
      }
      if (policy.prorationMode === 'LOP_DEDUCTION' && basis.loss.gt(0))
        ledger.push({
          code: 'LOP',
          category: 'EMPLOYEE_DEDUCTION',
          amount: await call(
            'DED-005',
            {
              PRORATABLE_SALARY: lopBase.toString(),
              SALARY_DAYS: String(denominator),
              LOP_DAYS: basis.loss.toFixed(20),
            },
            when,
          ),
        });
      const hours = total(
        segment.map((d) => d.result.eligibleOvertimeMinutes ?? '0'),
      ).div(60);
      if (hours.gt(0)) {
        const inputs = a.inputs as Record<string, unknown>;
        ledger.push({
          code: 'OVERTIME',
          category: 'EARNING',
          amount: await call(
            'PAY-008',
            {
              ...inputs,
              ...(rates.length
                ? { HOURLY_RATE: rates[0].amount.toString() }
                : {}),
              APPROVED_OT_HOURS: hours.toFixed(20),
            },
            when,
          ),
        });
      }
    }
    for (const x of adjustments.filter((x) => x.kind !== 'OT_RATE'))
      ledger.push({
        code: x.id,
        category: x.kind === 'EARNING' ? 'EARNING' : 'EMPLOYEE_DEDUCTION',
        amount: money(x.amount.toString(), first.precision),
      });
    const amounts = (category: string) =>
      ledger.filter((l) => l.category === category).map((l) => l.amount);
    const gross = await call(
      'PAY-007',
      { PAYABLE_EARNING_COMPONENTS: amounts('EARNING') },
      r.end,
    );
    const used = new Set<string>();
    for (const rule of rules) {
      const f = await this.formulas.verifiedStatutory(
        tx,
        actor,
        rule.formulaId,
        r.start,
      );
      check(
        requiredCodes.includes(f.version.code) && !used.has(f.version.code),
        'Statutory coverage mismatch',
      );
      used.add(f.version.code);
      const bindings = rule.bindings as Record<string, unknown>;
      const inputs = Object.fromEntries(
        Object.entries(bindings).map(([k, v]) => [
          k,
          v === 'GROSS' ? gross : v,
        ]),
      );
      const amount = money(f.calculate(inputs), first.precision);
      ledger.push({ code: f.version.code, category: rule.category, amount });
      trace.push({
        code: f.version.code,
        versionId: rule.formulaId,
        ruleId: rule.id,
        verifiedBy: rule.verifiedBy,
        inputs,
        amount,
      });
    }
    const deductions = await call(
        'PAY-011',
        { APPLICABLE_DEDUCTIONS: amounts('EMPLOYEE_DEDUCTION') },
        r.end,
      ),
      net = await call(
        'PAY-012',
        { TOTAL_EARNINGS: gross, TOTAL_DEDUCTIONS: deductions },
        r.end,
      );
    check(
      total(amounts('EARNING')).eq(gross) &&
        total(amounts('EMPLOYEE_DEDUCTION')).eq(deductions) &&
        new Decimal(gross).minus(deductions).eq(net),
      'Payroll totals do not reconcile',
    );
    return {
      snapshotId: snap.id,
      snapshotDigest: snap.digest,
      month: p.month,
      employeeId: e.id,
      currency: first.currency,
      ...(payrollSetup ? { paymentMode: payrollSetup.paymentMode } : {}),
      segments,
      ledger,
      adjustments: adjustments.map((x) => x.id),
      ...(adjustments.some((x) => x.sourceFinalizedId)
        ? {
            corrections: adjustments
              .filter((x) => x.sourceFinalizedId)
              .map((x) => ({
                adjustmentId: x.id,
                sourceFinalizedId: x.sourceFinalizedId,
              })),
          }
        : {}),
      trace,
      gross,
      deductions,
      net,
      employerContributions: total(amounts('EMPLOYER_CONTRIBUTION')).toFixed(
        first.precision,
      ),
    };
  }
  run(a: Actor, b: Body, mode: 'preview' | 'process' | 'recalculate') {
    return this.access.run(
      a,
      mode === 'preview' ? 'payroll.read' : 'payroll.process',
      mode !== 'preview',
      async (tx, s) => {
        const p = await this.period(tx, s, b.periodId);
        check(
          Array.isArray(b.employeeIds) &&
            b.employeeIds.length > 0 &&
            b.employeeIds.length <= 50,
          'Select 1–50 employees',
        );
        const ids = b.employeeIds.map(id);
        check(new Set(ids).size === ids.length, 'Duplicate employee selection');
        const results = [];
        for (const employeeId of ids) {
          const e = await s.person(tx, employeeId);
          try {
            if (mode === 'preview') {
              const finalized = await tx.finalizedPayroll.findFirst({
                where: { tenantId: a.tenantId, periodId: p.id, employeeId },
              });
              if (finalized) {
                results.push({
                  employeeId,
                  ready: false,
                  exception: 'Finalized payroll is locked',
                  data: finalized.data,
                  finalizedId: finalized.id,
                });
                continue;
              }
            } else await assertPayrollOpen(tx, a.tenantId, p.id, employeeId);
            const data = await this.calculate(tx, s, p, e);
            if (mode === 'preview') {
              results.push({ employeeId, ready: true, data });
              continue;
            }
            const where = { tenantId: a.tenantId, periodId: p.id, employeeId },
              last = await tx.payrollDraft.findFirst({
                where,
                orderBy: { revision: 'desc' },
              }),
              digest = attendanceDigest(data);
            check(mode === 'recalculate' || !last, 'Draft already exists');
            check(mode !== 'recalculate' || last, 'No draft to recalculate');
            if (last?.digest === digest) {
              results.push(last);
              continue;
            }
            const row = await tx.payrollDraft.create({
              data: {
                ...where,
                snapshotId: data.snapshotId,
                data: json(data),
                digest,
                revision: (last?.revision ?? 0) + 1,
                createdBy: a.userId,
              },
            });
            await invalidatePayrollReviews(
              tx,
              a,
              p.id,
              employeeId,
              'Payroll draft changed',
            );
            await this.audit(tx, a, 'draft.' + mode, row.id);
            results.push(row);
          } catch (error) {
            if (!(error instanceof BadRequestException)) throw error;
            results.push({
              employeeId,
              ready: false,
              exception: error.message,
            });
          }
        }
        return results;
      },
      120000,
    );
  }
}
