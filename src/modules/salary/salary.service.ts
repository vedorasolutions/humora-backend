import { randomUUID } from 'node:crypto';
import {
  structureSetup,
  readStructureSetup,
  readStructureSetups,
  saveStructureSetup,
  monthlyUnits,
  preparePayrollSetup,
} from './salary-setup-profile.js';
import { invalidatePayrollFromMonth } from '../payroll/payroll-review-state.js';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  Access,
  type Actor,
  type Scope,
  type Tx,
  check,
  date,
  uuid,
} from '../people/access.js';
import { FormulaService } from '../formulas/formulas.module.js';
import {
  categories,
  code,
  object,
  plan,
  calculateSalary,
  totalSpecs,
  type Category,
  type Bindings,
  type Line,
  type TotalKey,
  type Totals,
} from './salary-calculation.js';

const structureInclude = {
  policy: true,
  lines: {
    include: { component: true },
    orderBy: { component: { code: 'asc' } },
  },
} satisfies Prisma.SalaryStructureInclude;
type Structure = Prisma.SalaryStructureGetPayload<{
  include: typeof structureInclude;
}>;
type MasterBody = { code: string; name: string; effectiveFrom: string };
export type ComponentBody = MasterBody & {
  category: Category;
  proratable: boolean;
  formulaVersionId: string;
};
export type PolicyBody = MasterBody & {
  currency: string;
  precision: number;
  salaryBasis: string;
  fixedDays?: number;
  prorationMode: string;
  totalFormulas: Record<TotalKey, string>;
};
export type StructureBody = MasterBody & {
  policyId: string;
  lines: { componentId: string; bindings: Bindings }[];
  setup?: unknown;
};
export type AssignmentBody = {
  employeeId: string;
  structureId: string;
  effectiveFrom: string;
  inputs: Record<string, unknown>;
  reason: string;
  payrollSetup?: unknown;
};
function string(value: unknown, field: string, max = 160) {
  check(
    typeof value === 'string' &&
      value.trim().length > 0 &&
      value.trim().length <= max,
    field + ' is required',
  );
  return value.trim();
}
function master(body: MasterBody, actor: Actor) {
  check(object(body), 'Master configuration required');
  return {
    tenantId: actor.tenantId,
    code: code(body.code),
    name: string(body.name, 'Name'),
    effectiveFrom: effectiveDate(body.effectiveFrom),
    createdBy: actor.userId,
  };
}
function effectiveDate(value: unknown) {
  check(typeof value === 'string', 'Effective date required');
  return date(value);
}
function json(value: unknown) {
  return value as Prisma.InputJsonValue;
}
function nextVersion(
  previous: { version: number; effectiveFrom: Date } | null,
  when: Date,
) {
  check(
    !previous || previous.effectiveFrom < when,
    'Effective date must follow previous version',
  );
  return (previous?.version ?? 0) + 1;
}
function companyWide(scope: Scope) {
  if (scope.branches !== undefined)
    throw new ForbiddenException(
      'Company-wide access required for salary masters',
    );
}
@Injectable()
export class SalaryService {
  constructor(
    private readonly access: Access,
    private readonly formulas: FormulaService,
  ) {}
  private audit(
    tx: Tx,
    actor: Actor,
    action: string,
    targetType: string,
    targetId: string,
  ) {
    return tx.tenantAuditEvent.create({
      data: {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        actorMembershipId: actor.membershipId,
        platformActorId: actor.companyPermissions ? actor.userId : null,
        action: 'salary.' + action,
        targetType,
        targetId,
      },
    });
  }
  list(actor: Actor) {
    return this.access.run(actor, 'salary.read', false, async (tx, scope) => {
      const tenantId = actor.tenantId;
      const components = await tx.salaryComponent.findMany({
        where: { tenantId },
        orderBy: [{ code: 'asc' }, { version: 'desc' }],
      });
      const policies = await tx.payrollPolicy.findMany({
        where: { tenantId },
        orderBy: [{ code: 'asc' }, { version: 'desc' }],
      });
      const structures = await tx.salaryStructure.findMany({
        where: { tenantId },
        include: structureInclude,
        orderBy: [{ code: 'asc' }, { version: 'desc' }],
      });
      const employees = await tx.employee.findMany({
        where: scope.people,
        select: {
          id: true,
          code: true,
          firstName: true,
          lastName: true,
          status: true,
          joiningDate: true,
        },
        orderBy: { code: 'asc' },
      });
      const assignments = await tx.salaryAssignment.findMany({
        where: { tenantId, employee: scope.people },
        orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
      });
      const formulas = await tx.formulaVersion.findMany({
        where: {
          tenantId,
          status: 'ACTIVE',
          approvedBy: { not: null },
          template: { statutory: false },
          OR: [
            { code: { startsWith: 'SAL-' } },
            { code: { startsWith: 'DED-' } },
          ],
        },
        select: {
          id: true,
          code: true,
          version: true,
          effectiveFrom: true,
          rule: true,
          dependencySnapshot: true,
          template: { select: { name: true } },
        },
        orderBy: [{ code: 'asc' }, { version: 'desc' }],
      });
      const setups = await readStructureSetups(tx, tenantId);
      return {
        components,
        policies,
        structures: structures.map((structure) => ({
          ...structure,
          setup: setups.get(structure.id),
        })),

        employees,
        assignments,
        formulas: formulas.filter((f) =>
          Object.keys(f.dependencySnapshot as Record<string, unknown>).every(
            (c) => /^(SAL|DED)-/.test(c),
          ),
        ),
        viewerId: actor.userId,
        companyWide: scope.branches === undefined,
      };
    });
  }
  createComponent(actor: Actor, body: ComponentBody) {
    return this.access.run(actor, 'salary.manage', true, async (tx, scope) => {
      companyWide(scope);
      const data = master(body, actor);
      check(categories.includes(body.category), 'Invalid component category');
      check(typeof body.proratable === 'boolean', 'Proration flag required');
      const formulaVersionId = uuid(body.formulaVersionId);
      await this.formulas.salaryVersion(
        tx,
        actor,
        formulaVersionId,
        data.effectiveFrom,
        true,
      );
      const previous = await tx.salaryComponent.findFirst({
        where: { tenantId: data.tenantId, code: data.code },
        orderBy: { version: 'desc' },
      });
      const row = await tx.salaryComponent.create({
        data: {
          ...data,
          version: nextVersion(previous, data.effectiveFrom),
          category: body.category,
          proratable: body.proratable,
          formulaVersionId,
        },
      });
      await this.audit(
        tx,
        actor,
        'component.create',
        'salary_component',
        row.id,
      );
      return row;
    });
  }
  private async totals(
    tx: Tx,
    actor: Actor,
    ids: unknown,
    when: Date,
    precision: number,
    currency: string,
    requireCurrent = false,
  ) {
    check(
      object(ids) && Object.keys(ids).length === Object.keys(totalSpecs).length,
      'All five total formulas required',
    );
    const totals = {} as Totals;
    for (const key of Object.keys(totalSpecs) as TotalKey[]) {
      const spec = totalSpecs[key];
      const formula = await this.formulas.salaryVersion(
        tx,
        actor,
        uuid(ids[key] as string),
        when,
        requireCurrent,
      );
      check(
        formula.version.code === spec.code,
        'Incorrect total formula: ' + key,
      );
      this.checkFormulaPrecision(
        formula.version.dependencySnapshot,
        precision,
        currency,
      );
      check(
        Object.keys(formula.inputs).length ===
          Object.keys(spec.inputs).length &&
          Object.entries(spec.inputs).every(
            ([name, type]) => formula.inputs[name] === type,
          ),
        'Invalid total formula interface: ' + key,
      );
      totals[key] = formula;
    }
    return totals;
  }
  private checkFormulaPrecision(
    snapshot: Prisma.JsonValue,
    precision: number,
    currency: string,
  ) {
    const rules = Object.values(
      snapshot as Record<string, { precision: number; currency?: string }>,
    );
    check(
      rules.every(
        (rule) =>
          rule.precision >= precision &&
          (!rule.currency || rule.currency === currency),
      ),
      'Formula precision or currency conflicts with payroll policy',
    );
  }
  createPolicy(actor: Actor, body: PolicyBody) {
    return this.access.run(actor, 'salary.manage', true, async (tx, scope) => {
      companyWide(scope);
      const data = master(body, actor);
      check(
        typeof body.currency === 'string' && /^[A-Z]{3}$/.test(body.currency),
        'Currency code required',
      );
      check(
        Number.isInteger(body.precision) &&
          body.precision >= 0 &&
          body.precision <= 6,
        'Precision must be 0–6',
      );
      check(
        ['CALENDAR', 'WORKING', 'FIXED'].includes(body.salaryBasis),
        'Invalid salary basis',
      );
      check(
        ['EARNINGS', 'LOP_DEDUCTION', 'NONE'].includes(body.prorationMode),
        'Invalid proration mode',
      );
      check(
        body.salaryBasis === 'FIXED'
          ? Number.isInteger(body.fixedDays) &&
              body.fixedDays! >= 1 &&
              body.fixedDays! <= 31
          : body.fixedDays == null,
        'Fixed salary days must be 1–31 for fixed basis only',
      );
      await this.totals(
        tx,
        actor,
        body.totalFormulas,
        data.effectiveFrom,
        body.precision,
        body.currency,
        true,
      );
      const previous = await tx.payrollPolicy.findFirst({
        where: { tenantId: data.tenantId, code: data.code },
        orderBy: { version: 'desc' },
      });
      const row = await tx.payrollPolicy.create({
        data: {
          ...data,
          version: nextVersion(previous, data.effectiveFrom),
          currency: body.currency,
          precision: body.precision,
          salaryBasis: body.salaryBasis,
          fixedDays: body.fixedDays ?? null,
          prorationMode: body.prorationMode,
          totalFormulas: json(body.totalFormulas),
        },
      });
      await this.audit(tx, actor, 'policy.create', 'payroll_policy', row.id);
      return row;
    });
  }
  private async loadLines(
    tx: Tx,
    actor: Actor,
    lines: { componentId: string; bindings: unknown }[],
    when: Date,
    policy: { precision: number; currency: string; prorationMode: string },
    requireCurrent = false,
  ): Promise<Line[]> {
    check(
      Array.isArray(lines) && lines.length > 0 && lines.length <= 100,
      'Structure requires 1–100 components',
    );
    const result: Line[] = [];
    for (const line of lines) {
      check(object(line), 'Invalid component line');
      const component = await tx.salaryComponent.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: uuid(line.componentId),
          effectiveFrom: { lte: when },
        },
      });
      if (!component)
        throw new NotFoundException('Effective component version not found');
      if (requireCurrent) {
        const latest = await tx.salaryComponent.findFirst({
          where: {
            tenantId: actor.tenantId,
            code: component.code,
            effectiveFrom: { lte: when },
          },
          orderBy: { effectiveFrom: 'desc' },
          select: { id: true },
        });
        check(
          latest?.id === component.id,
          'Select the effective component version: ' + component.code,
        );
      }
      const formula = await this.formulas.salaryVersion(
        tx,
        actor,
        component.formulaVersionId,
        when,
      );
      this.checkFormulaPrecision(
        formula.version.dependencySnapshot,
        policy.precision,
        policy.currency,
      );
      if (
        Object.hasOwn(formula.version.dependencySnapshot as object, 'DED-005')
      ) {
        check(
          policy.prorationMode === 'LOP_DEDUCTION' &&
            component.category === 'EMPLOYEE_DEDUCTION',
          'LOP formula requires deduction-based policy and employee deduction category',
        );
      }

      result.push({
        code: component.code,
        name: component.name,
        category: component.category as Category,
        proratable: component.proratable,
        componentId: component.id,
        formulaVersionId: component.formulaVersionId,
        bindings: line.bindings as Bindings,
        formula,
      });
    }
    return result;
  }
  createStructure(actor: Actor, body: StructureBody) {
    return this.access.run(actor, 'salary.manage', true, async (tx, scope) => {
      companyWide(scope);
      const data = master(body, actor);
      const policy = await tx.payrollPolicy.findFirst({
        where: {
          tenantId: actor.tenantId,
          id: uuid(body.policyId),
          effectiveFrom: { lte: data.effectiveFrom },
        },
      });
      if (!policy)
        throw new NotFoundException('Effective payroll policy not found');
      const latestPolicy = await tx.payrollPolicy.findFirst({
        where: {
          tenantId: actor.tenantId,
          code: policy.code,
          effectiveFrom: { lte: data.effectiveFrom },
        },
        orderBy: { effectiveFrom: 'desc' },
        select: { id: true },
      });
      check(
        latestPolicy?.id === policy.id,
        'Select the effective payroll policy version',
      );
      const lines = await this.loadLines(
        tx,
        actor,
        body.lines,
        data.effectiveFrom,
        policy,
        true,
      );
      plan(lines);
      const setup = structureSetup(
        body.setup,
        lines
          .filter((line) => line.category === 'EARNING')
          .map((line) => line.code),
        policy,
      );
      await this.totals(
        tx,
        actor,
        policy.totalFormulas,
        data.effectiveFrom,
        policy.precision,
        policy.currency,
      );
      const previous = await tx.salaryStructure.findFirst({
        where: { tenantId: data.tenantId, code: data.code },
        orderBy: { version: 'desc' },
      });
      const row = await tx.salaryStructure.create({
        data: {
          ...data,
          version: nextVersion(previous, data.effectiveFrom),
          policyId: policy.id,
        },
      });
      if (setup) await saveStructureSetup(tx, actor.tenantId, row.id, setup);
      await tx.salaryStructureLine.createMany({
        data: lines.map((line) => ({
          tenantId: actor.tenantId,
          structureId: row.id,
          componentId: line.componentId,
          bindings: json(line.bindings),
        })),
      });
      await this.audit(
        tx,
        actor,
        'structure.create',
        'salary_structure',
        row.id,
      );
      return row;
    });
  }
  private async structure(tx: Tx, actor: Actor, id: string, when: Date) {
    const row = await tx.salaryStructure.findFirst({
      where: {
        tenantId: actor.tenantId,
        id: uuid(id),
        effectiveFrom: { lte: when },
      },
      include: structureInclude,
    });
    if (!row)
      throw new NotFoundException('Effective salary structure not found');
    return row;
  }
  private async calculation(
    tx: Tx,
    actor: Actor,
    structure: Structure,
    when: Date,
    inputs: Record<string, unknown>,
  ) {
    const policy = structure.policy;
    const lines = await this.loadLines(
      tx,
      actor,
      structure.lines,
      when,
      policy,
    );
    const totals = await this.totals(
      tx,
      actor,
      policy.totalFormulas,
      when,
      policy.precision,
      policy.currency,
    );
    const setup = await readStructureSetup(tx, actor.tenantId, structure.id);
    const result = calculateSalary(
      lines,
      totals,
      inputs,
      policy.precision,
      actor.userId,
      monthlyUnits(setup),
    );
    return {
      ...result,
      ...(setup ? { structureSetup: setup } : {}),
      structureId: structure.id,
      policyId: policy.id,
      currency: policy.currency,
      precision: policy.precision,
      salaryBasis: policy.salaryBasis,
      fixedDays: policy.fixedDays,
      prorationMode: policy.prorationMode,
      totalFormulaVersions: policy.totalFormulas,
    };
  }
  simulate(
    actor: Actor,
    body: {
      structureId: string;
      effectiveFrom: string;
      inputs: Record<string, unknown>;
    },
  ) {
    return this.access.run(actor, 'salary.read', false, async (tx) => {
      check(object(body), 'Simulation request required');
      const when = effectiveDate(body.effectiveFrom);
      const structure = await this.structure(tx, actor, body.structureId, when);
      return this.calculation(tx, actor, structure, when, body.inputs);
    });
  }
  private async assignment(tx: Tx, scope: Scope, id: string) {
    const row = await tx.salaryAssignment.findFirst({
      where: { tenantId: scope.tenantId, id: uuid(id), employee: scope.people },
    });
    if (!row) throw new NotFoundException('Salary assignment not found');
    return row;
  }
  private async latestApproved(tx: Tx, tenantId: string, employeeId: string) {
    return tx.salaryAssignment.findFirst({
      where: { tenantId, employeeId, status: 'APPROVED' },
      orderBy: { effectiveFrom: 'desc' },
    });
  }
  createAssignment(actor: Actor, body: AssignmentBody, previousId?: string) {
    return this.access.run(actor, 'salary.manage', true, async (tx, scope) => {
      check(object(body), 'Salary assignment required');
      const employee = await scope.person(tx, body.employeeId);
      const when = effectiveDate(body.effectiveFrom);
      check(
        when >= employee.joiningDate &&
          (!employee.lastWorkingDate || when <= employee.lastWorkingDate),
        'Salary effective date outside employment',
      );
      const latest = await this.latestApproved(tx, actor.tenantId, employee.id);
      check(
        previousId ? latest?.id === uuid(previousId) : !latest,
        'Revision must reference latest approved salary',
      );
      check(
        !latest || when > latest.effectiveFrom,
        'Revision date must follow approved salary',
      );
      const pending = await tx.salaryAssignment.findFirst({
        where: {
          tenantId: actor.tenantId,
          employeeId: employee.id,
          status: { in: ['DRAFT', 'SUBMITTED'] },
        },
      });
      check(!pending, 'Resolve pending salary assignment first');
      const structure = await this.structure(tx, actor, body.structureId, when);
      const latestStructure = await tx.salaryStructure.findFirst({
        where: {
          tenantId: actor.tenantId,
          code: structure.code,
          effectiveFrom: { lte: when },
        },
        orderBy: { effectiveFrom: 'desc' },
        select: { id: true },
      });
      check(
        latestStructure?.id === structure.id,
        'Select the effective salary structure version',
      );
      const result = await this.calculation(
        tx,
        actor,
        structure,
        when,
        body.inputs,
      );
      const prior = await tx.salaryAssignment.findFirst({
        where: { tenantId: actor.tenantId, employeeId: employee.id },
        orderBy: { version: 'desc' },
      });
      const assignmentId = randomUUID();
      const setup = await readStructureSetup(tx, actor.tenantId, structure.id);
      const payrollSetup = await preparePayrollSetup(
        tx,
        scope,
        employee,
        assignmentId,
        body.payrollSetup,
        setup,
        previousId,
      );
      check(
        !setup || payrollSetup,
        'Complete payment and statutory configuration before saving the salary assignment.',
      );
      const row = await tx.salaryAssignment.create({
        data: {
          id: assignmentId,
          tenantId: actor.tenantId,
          employeeId: employee.id,
          structureId: structure.id,
          previousId: latest?.id,
          version: (prior?.version ?? 0) + 1,
          effectiveFrom: when,
          inputs: json(body.inputs),
          result: json({
            ...result,
            ...(payrollSetup ? { payrollSetup } : {}),
          }),
          reason: string(body.reason, 'Reason', 500),
          createdBy: actor.userId,
        },
      });
      await this.audit(
        tx,
        actor,
        latest ? 'revision.create' : 'assignment.create',
        'salary_assignment',
        row.id,
      );
      return row;
    });
  }
  transition(
    actor: Actor,
    id: string,
    action: 'submit' | 'approve' | 'reject' | 'withdraw',
    reason?: unknown,
  ) {
    return this.access.run(
      actor,
      action === 'submit' || action === 'withdraw'
        ? 'salary.manage'
        : 'salary.approve',
      true,
      async (tx, scope) => {
        const row = await this.assignment(tx, scope, id);
        let data: Prisma.SalaryAssignmentUpdateInput;
        if (action === 'submit') {
          check(row.status === 'DRAFT', 'Draft required');
          check(row.createdBy === actor.userId, 'Only creator can submit');
          data = { status: 'SUBMITTED', submittedAt: new Date() };
        } else if (action === 'withdraw') {
          check(
            ['DRAFT', 'SUBMITTED'].includes(row.status) &&
              row.createdBy === actor.userId,
            'Only creator can withdraw a pending salary',
          );
          data = {
            status: 'REJECTED',
            reviewedBy: actor.userId,
            reviewedAt: new Date(),
            reviewReason: string(reason, 'Withdrawal reason', 500),
          };
        } else {
          check(row.status === 'SUBMITTED', 'Submitted salary required');
          if (row.createdBy === actor.userId)
            throw new ForbiddenException(
              'Independent salary reviewer required',
            );
          if (action === 'approve') {
            const employee = await scope.person(tx, row.employeeId);
            check(
              row.effectiveFrom >= employee.joiningDate &&
                (!employee.lastWorkingDate ||
                  row.effectiveFrom <= employee.lastWorkingDate),
              'Salary effective date outside employment',
            );
            const latest = await this.latestApproved(
              tx,
              actor.tenantId,
              row.employeeId,
            );
            check(
              (latest?.id ?? null) === row.previousId &&
                (!latest || row.effectiveFrom > latest.effectiveFrom),
              'Prior approved salary changed',
            );
          }
          data = {
            status: action === 'approve' ? 'APPROVED' : 'REJECTED',
            reviewedBy: actor.userId,
            reviewedAt: new Date(),
            reviewReason:
              action === 'reject'
                ? string(reason, 'Rejection reason', 500)
                : null,
          };
        }
        const updated = await tx.salaryAssignment.update({
          where: { id: row.id },
          data,
        });
        if (action === 'submit' || action === 'approve')
          await invalidatePayrollFromMonth(
            tx,
            actor,
            row.effectiveFrom.toISOString().slice(0, 7),
            'Salary assignment ' + action,
            row.employeeId,
          );
        await this.audit(
          tx,
          actor,
          'assignment.' + action,
          'salary_assignment',
          row.id,
        );
        return updated;
      },
    );
  }
  detail(actor: Actor, id: string) {
    return this.access.run(actor, 'salary.read', false, async (tx, scope) => {
      const assignment = await this.assignment(tx, scope, id);
      const audit = await tx.tenantAuditEvent.findMany({
        where: {
          tenantId: actor.tenantId,
          targetType: 'salary_assignment',
          targetId: id,
        },
        select: { id: true, action: true, actorUserId: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      });
      return { assignment, audit };
    });
  }
  effective(actor: Actor, employeeId: string, when: string) {
    return this.access.run(actor, 'salary.read', false, async (tx, scope) => {
      const employee = await scope.person(tx, employeeId);
      const asOf = effectiveDate(when);
      if (
        asOf < employee.joiningDate ||
        (employee.lastWorkingDate && asOf > employee.lastWorkingDate)
      )
        throw new NotFoundException(
          'No effective salary outside employment dates',
        );
      const row = await tx.salaryAssignment.findFirst({
        where: {
          tenantId: actor.tenantId,
          employeeId,
          status: 'APPROVED',
          effectiveFrom: { lte: asOf },
        },
        orderBy: { effectiveFrom: 'desc' },
      });
      if (!row) throw new NotFoundException('No effective approved salary');
      return row;
    });
  }
}
