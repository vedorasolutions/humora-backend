import { invalidatePayrollFromMonth } from '../payroll/payroll-review-state.js';
import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  Query,
  Module,
  UseGuards,
  Injectable,
  NotFoundException,
  ForbiddenException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthModule } from '../../auth/auth.module.js';
import { AuthGuard } from '../../auth/auth.guard.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import { RequireTenantPermission } from '../../auth/permission.decorator.js';
import { DatabaseService } from '../../database/database.service.js';
import {
  Principal,
  type Actor,
  type Tx,
  date,
  serialize,
} from '../people/access.js';
import {
  ensure,
  evaluate,
  validate,
  validateGraph,
  type Rule,
} from './engine.js';

@Injectable()
export class FormulaService {
  constructor(private readonly db: DatabaseService) {}
  list(actor: Actor) {
    return this.db.withTenant(actor.tenantId, async (tx) => ({
      templates: await tx.formulaTemplate.findMany({
        orderBy: { code: 'asc' },
      }),
      versions: await tx.formulaVersion.findMany({
        where: { tenantId: actor.tenantId },
        orderBy: { version: 'desc' },
      }),
    }));
  }
  private async audit(tx: Tx, actor: Actor, id: string, action: string) {
    await tx.tenantAuditEvent.create({
      data: {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        actorMembershipId: actor.membershipId,
        platformActorId: actor.companyPermissions ? actor.userId : null,
        action: 'formula.' + action,
        targetType: 'formula_version',
        targetId: id,
      },
    });
  }
  private async graph(
    tx: Tx,
    actor: Actor,
    code: string,
    rule: Rule,
    when: Date,
  ) {
    const versions = await tx.formulaVersion.findMany({
      where: {
        tenantId: actor.tenantId,
        status: 'ACTIVE',
        effectiveFrom: { lte: when },
      },
      orderBy: { effectiveFrom: 'desc' },
    });
    const graph: Record<string, Rule> = Object.create(null);
    const ids: Record<string, string> = Object.create(null);
    for (const v of versions) {
      if (!Object.hasOwn(graph, v.code)) {
        graph[v.code] = v.rule as unknown as Rule;
        ids[v.code] = v.id;
      }
    }
    graph[code] = rule;
    validateGraph(graph);
    return { graph, ids };
  }
  create(
    actor: Actor,
    code: string,
    body: { rule: Rule; effectiveFrom: string },
  ) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      await serialize(tx, actor.tenantId);
      const template = await tx.formulaTemplate.findUnique({ where: { code } });
      if (!template) throw new NotFoundException('Formula not found');
      ensure(
        body && typeof body.effectiveFrom === 'string',
        'Effective date required',
      );
      const when = date(body.effectiveFrom);
      validate(body.rule);
      const { graph, ids } = await this.graph(tx, actor, code, body.rule, when);
      const snapshot: Record<string, Rule> = Object.create(null);
      function capture(key: string) {
        if (Object.hasOwn(snapshot, key)) return;
        snapshot[key] = graph[key];
        Object.values(graph[key].dependencies).forEach(capture);
      }
      capture(code);
      const dependencyVersionIds = Object.fromEntries(
        Object.keys(snapshot)
          .filter((key) => key !== code)
          .map((key) => [key, ids[key]]),
      );
      const previous = await tx.formulaVersion.findFirst({
        where: { tenantId: actor.tenantId, code },
        orderBy: { version: 'desc' },
      });
      const version = await tx.formulaVersion.create({
        data: {
          tenantId: actor.tenantId,
          code,
          version: (previous?.version ?? 0) + 1,
          rule: body.rule as unknown as Prisma.InputJsonValue,
          effectiveFrom: when,
          createdBy: actor.userId,
          dependencySnapshot: snapshot as unknown as Prisma.InputJsonValue,
          dependencyVersionIds,
        },
      });
      await this.audit(tx, actor, version.id, 'create');
      return version;
    });
  }
  private async find(tx: Tx, actor: Actor, id: string) {
    const version = await tx.formulaVersion.findFirst({
      where: { tenantId: actor.tenantId, id },
      include: { template: true },
    });
    if (!version) throw new NotFoundException('Formula version not found');
    return version;
  }
  private calculate(
    graph: Record<string, Rule>,
    code: string,
    inputs: Record<string, unknown>,
    memo = new Map<string, string>(),
  ): string {
    const cached = memo.get(code);
    if (cached !== undefined) return cached;
    const rule = graph[code];
    const resolved: Record<string, string> = {};
    for (const [key, dependency] of Object.entries(rule.dependencies))
      resolved[key] = this.calculate(graph, dependency, inputs, memo);
    ensure(
      inputs && typeof inputs === 'object' && !Array.isArray(inputs),
      'Invalid simulation inputs',
    );
    const own = Object.fromEntries(
      Object.entries(inputs).filter(
        ([key]) =>
          (rule.kind === 'manual' &&
            ['manualAuthorizer', 'manualReason'].includes(key)) ||
          (Object.hasOwn(rule.variables, key) &&
            !Object.hasOwn(rule.dependencies, key) &&
            !Object.hasOwn(rule.parameters, key)),
      ),
    );
    const result = evaluate(rule, own, resolved);
    memo.set(code, result);
    return result;
  }
  simulateTemplate(
    actor: Actor,
    code: string,
    inputs: Record<string, unknown>,
  ) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      const template = await tx.formulaTemplate.findUnique({ where: { code } });
      if (!template) throw new NotFoundException('Formula not found');
      return {
        code,
        result: evaluate(template.rule as unknown as Rule, inputs),
      };
    });
  }
  salaryVersion(
    tx: Tx,
    actor: Actor,
    id: string,
    when: Date,
    requireCurrent = false,
  ) {
    return this.resolveVersion(
      tx,
      actor,
      id,
      when,
      /^(SAL|DED)-/,
      requireCurrent,
    );
  }
  async verifiedStatutory(tx: Tx, actor: Actor, id: string, when: Date) {
    const v = await this.find(tx, actor, id);
    ensure(
      v.template.statutory &&
        v.status === 'APPROVED' &&
        !!v.approvedBy &&
        v.effectiveFrom <= when,
      'Approved effective statutory rule required',
    );
    const graph = v.dependencySnapshot as unknown as Record<string, Rule>;
    ensure(
      Object.keys(graph).length === 1 && graph[v.code].kind === 'formula',
      'Verified standalone statutory formula required',
    );
    return {
      version: v,
      calculate: (inputs: Record<string, unknown>) =>
        this.calculate(graph, v.code, inputs),
    };
  }
  payrollVersion(tx: Tx, actor: Actor, id: string, when: Date) {
    return this.resolveVersion(tx, actor, id, when, /^(PAY|SAL|DED)-/);
  }
  attendanceVersion(
    tx: Tx,
    actor: Actor,
    id: string,
    when: Date,
    requireCurrent = false,
  ) {
    return this.resolveVersion(
      tx,
      actor,
      id,
      when,
      /^(ATT|MAT)-/,
      requireCurrent,
    );
  }
  /** Resolve an activated formula and its immutable dependency snapshot. */
  private async resolveVersion(
    tx: Tx,
    actor: Actor,
    id: string,
    when: Date,
    allowed: RegExp,
    requireCurrent = false,
  ) {
    const version = await this.find(tx, actor, id);
    ensure(
      version.status === 'ACTIVE' &&
        version.approvedBy &&
        version.effectiveFrom <= when,
      'An approved, effective formula version is required',
    );
    if (requireCurrent) {
      const latest = await tx.formulaVersion.findFirst({
        where: {
          tenantId: actor.tenantId,
          code: version.code,
          status: 'ACTIVE',
          effectiveFrom: { lte: when },
        },
        orderBy: { effectiveFrom: 'desc' },
        select: { id: true },
      });
      ensure(
        latest?.id === version.id,
        'Select the effective formula version for the master date',
      );
    }
    const graph = version.dependencySnapshot as unknown as Record<string, Rule>;
    ensure(
      Object.keys(graph).every((code) => allowed.test(code)),
      'Formula or dependency is outside the permitted domain',
    );
    ensure(!version.template.statutory, 'Statutory formula is inactive');
    validateGraph(graph);
    const inputs: Record<string, 'decimal' | 'list' | 'text'> =
      Object.create(null);
    for (const rule of Object.values(graph)) {
      validate(rule);
      for (const [name, type] of Object.entries(rule.variables)) {
        if (
          Object.hasOwn(rule.parameters, name) ||
          Object.hasOwn(rule.dependencies, name)
        )
          continue;
        ensure(
          !Object.hasOwn(inputs, name) || inputs[name] === type,
          'Incompatible formula input types: ' + name,
        );
        inputs[name] = type;
      }
      if (rule.kind === 'manual') {
        inputs.manualAuthorizer = 'text';
        inputs.manualReason = 'text';
      }
    }
    return {
      version,
      inputs,
      calculate: (values: Record<string, unknown>) => {
        ensure(
          Object.keys(values).every((name) => Object.hasOwn(inputs, name)),
          'Unexpected formula input',
        );
        return this.calculate(graph, version.code, values);
      },
    };
  }
  simulate(actor: Actor, id: string, inputs: Record<string, unknown>) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      const v = await this.find(tx, actor, id);
      const graph = v.dependencySnapshot as unknown as Record<string, Rule>;
      ensure(
        inputs && typeof inputs === 'object' && !Array.isArray(inputs),
        'Invalid simulation inputs',
      );
      const accepted = new Set(
        Object.values(graph).flatMap((r) =>
          Object.keys(r.variables).filter(
            (k) =>
              !Object.hasOwn(r.parameters, k) &&
              !Object.hasOwn(r.dependencies, k),
          ),
        ),
      );
      if (Object.values(graph).some((r) => r.kind === 'manual')) {
        accepted.add('manualAuthorizer');
        accepted.add('manualReason');
      }
      ensure(
        Object.keys(inputs).every((k) => accepted.has(k)),
        'Unexpected simulation input',
      );
      return { versionId: id, result: this.calculate(graph, v.code, inputs) };
    });
  }
  transition(
    actor: Actor,
    id: string,
    action: 'test' | 'approve' | 'activate',
  ) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      await serialize(tx, actor.tenantId);
      const v = await this.find(tx, actor, id);
      const rule = v.rule as unknown as Rule;
      const graph = v.dependencySnapshot as unknown as Record<string, Rule>;
      let data: Prisma.FormulaVersionUpdateInput;
      if (action === 'test') {
        ensure(v.status === 'DRAFT', 'Draft required');
        ensure(rule.tests.length > 0, 'At least one test required');
        for (const test of rule.tests)
          ensure(
            this.calculate(graph, v.code, test.inputs) === test.expected,
            'Test assertion failed',
          );
        data = { status: 'TESTED' };
      } else if (action === 'approve') {
        ensure(v.status === 'TESTED', 'Tested version required');
        if (v.createdBy === actor.userId)
          throw new ForbiddenException('Independent reviewer required');
        data = {
          status: 'APPROVED',
          approvedBy: actor.userId,
          approvedAt: new Date(),
        };
      } else {
        ensure(v.status === 'APPROVED', 'Approved version required');
        ensure(
          !v.template.statutory,
          'Statutory verification unavailable in Phase 1',
        );
        const current = await this.graph(
          tx,
          actor,
          v.code,
          rule,
          v.effectiveFrom,
        );
        for (const [key, versionId] of Object.entries(
          v.dependencyVersionIds as Record<string, string>,
        ))
          ensure(
            current.ids[key] === versionId,
            'Dependency version changed; create and test a new draft',
          );
        ensure(
          v.code !== 'ATT-013' ||
            (rule.parameters.PENALTY_DAY_VALUE &&
              rule.parameters.PENALTY_DAY_VALUE !== '0'),
          'Late penalty disabled',
        );
        const existing = await tx.formulaVersion.findFirst({
          where: {
            tenantId: actor.tenantId,
            code: v.code,
            status: 'ACTIVE',
            effectiveFrom: { gte: v.effectiveFrom },
          },
        });
        ensure(!existing, 'Activation date must follow existing versions');
        data = { status: 'ACTIVE' };
      }
      const updated = await tx.formulaVersion.update({ where: { id }, data });
      if (
        action === 'activate' &&
        (/^(PAY-)/.test(v.code) || v.code === 'DED-005')
      )
        await invalidatePayrollFromMonth(
          tx,
          actor,
          v.effectiveFrom.toISOString().slice(0, 7),
          'Effective payroll formula changed: ' + v.code,
          undefined,
          v.code,
        );

      await this.audit(tx, actor, id, action);
      return updated;
    });
  }
  effective(actor: Actor, code: string, when: string) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      const version = await tx.formulaVersion.findFirst({
        where: {
          tenantId: actor.tenantId,
          code,
          status: 'ACTIVE',
          effectiveFrom: { lte: date(when) },
        },
        orderBy: { effectiveFrom: 'desc' },
      });
      if (!version) throw new NotFoundException('No effective formula');
      return version;
    });
  }
}
@Controller('formulas')
@UseGuards(AuthGuard, PermissionGuard)
@RequireTenantPermission('tenant.formulas.read')
export class FormulaController {
  constructor(private readonly service: FormulaService) {}
  @Get() list(@Principal() actor: Actor) {
    return this.service.list(actor);
  }
  @Post(':code/versions')
  @RequireTenantPermission('tenant.formulas.manage')
  create(
    @Principal() actor: Actor,
    @Param('code') code: string,
    @Body() body: { rule: Rule; effectiveFrom: string },
  ) {
    return this.service.create(actor, code, body);
  }
  @Post(':code/simulate')
  simulateTemplate(
    @Principal() actor: Actor,
    @Param('code') code: string,
    @Body() inputs: Record<string, unknown>,
  ) {
    return this.service.simulateTemplate(actor, code, inputs);
  }
  @Post('versions/:id/simulate')
  simulate(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() inputs: Record<string, unknown>,
  ) {
    return this.service.simulate(actor, id, inputs);
  }
  @Post('versions/:id/test')
  @RequireTenantPermission('tenant.formulas.manage')
  test(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.transition(actor, id, 'test');
  }
  @Post('versions/:id/approve')
  @RequireTenantPermission('tenant.formulas.approve')
  approve(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.transition(actor, id, 'approve');
  }
  @Post('versions/:id/activate')
  @RequireTenantPermission('tenant.formulas.approve')
  activate(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.transition(actor, id, 'activate');
  }
  @Get(':code/effective')
  effective(
    @Principal() actor: Actor,
    @Param('code') code: string,
    @Query('date') when: string,
  ) {
    return this.service.effective(actor, code, when);
  }
}
@Module({
  imports: [AuthModule],
  controllers: [FormulaController],
  providers: [FormulaService],
  exports: [FormulaService],
})
export class FormulaModule {}
