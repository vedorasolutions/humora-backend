import { assertAttendanceOpen } from '../attendance/attendance-lock.js';
import {
  requests,
  workflows,
  directory,
  eventOrder,
  progress,
  startFlow,
  advance,
  monitor,
} from './workflow.js';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  Access,
  check,
  date,
  eligible,
  requireAccess,
  uuid,
  type Actor,
  type Tx,
  type Scope,
} from './access.js';
import { Storage, type Upload } from './storage.js';
import { calendar } from './portal.service.js';
import {
  credits,
  cycleStart,
  decimal,
  duration,
  flag,
  integer,
  iso,
  label,
  monthAt,
  parseRule,
  totals,
  transition,
  type Input,
  type Rule,
} from './leave.math.js';

export const employeeFields = {
  id: true,
  firstName: true,
  lastName: true,
  code: true,
  branchId: true,
  departmentId: true,
  department: { select: { name: true } },
  managerId: true,
  membershipId: true,
  joiningDate: true,
  branch: { select: { id: true, name: true } },
} as const;
type Person = Prisma.EmployeeGetPayload<{ select: typeof employeeFields }>;
async function settings(tx: Tx, s: Scope) {
  const config = await tx.leaveConfig.findUnique({
    where: { tenantId: s.tenantId },
  });
  const month = config?.month ?? 1;
  return {
    month,
    policyId: config?.policyId ?? null,
    cycle: cycleStart(s.today, month),
  };
}
const identity = (tenantId: string, id: string) => ({
  tenantId_id: { tenantId, id: uuid(id) },
});
export async function account(
  tx: Tx,
  s: Scope,
  people: Person[],
  sync: boolean | 'preview',
) {
  const { tenantId, today } = s,
    config = await settings(tx, s),
    { cycle } = config;
  const scope = {
    tenantId,
    cycle,
    employeeId: { in: people.map((e) => e.id) },
  };
  const assignments = await tx.leaveAssignment.findMany({ where: scope });
  const policies = await tx.leavePolicy.findMany({
    where: { tenantId },
    include: { leaveRules: { include: { type: true } } },
    orderBy: { created: 'desc' },
  });
  const entries = sync ? await tx.leaveEntry.findMany({ where: scope }) : [];
  const pins: Prisma.LeaveAssignmentCreateManyInput[] = [],
    posts: Prisma.LeaveEntryCreateManyInput[] = [];
  const employees = people.map((e) => {
    const assignment = assignments.find((a) => a.employeeId === e.id);
    const policy = policies.find(
      (p) => p.id === (assignment?.policyId ?? config.policyId),
    );
    const joined = assignment?.joined ?? e.joiningDate;
    const employeeId = e.id;
    const balances = (!sync ? [] : (policy?.leaveRules ?? [])).map((r) => {
      const typeId = r.typeId,
        rule = r.config as Rule;
      const existing = entries.filter(
        (a) => a.employeeId === employeeId && a.typeId === typeId,
      );
      const missing = credits(rule, cycle, joined, today)
        .filter((c) => !existing.some((a) => a.period?.getTime() === +c.period))
        .map((c) => ({
          ...c,
          tenantId,
          employeeId,
          cycle,
          typeId,
          kind: 'Credit',
          actor: s.actor.actorId,
          reason: 'Scheduled entitlement',
        }));
      posts.push(...missing);
      return {
        type: r.type,
        rule,
        ...totals([...existing, ...missing], r.type.allocated),
      };
    });
    if (sync && policy && !assignment)
      pins.push({ tenantId, employeeId, policyId: policy.id, cycle, joined });
    return {
      id: e.id,
      name: [e.code, e.firstName, e.lastName].filter(Boolean).join(' '),
      policyId: policy?.id,
      assigned: !!assignment || !!(sync && policy),
      own: e.membershipId === s.actor.actorId,
      balances,
    };
  });
  if (sync === true && pins.length)
    await tx.leaveAssignment.createMany({ data: pins });
  if (sync === true && posts.length)
    await tx.leaveEntry.createMany({ data: posts });
  return { config, employees, policies };
}
async function active(tx: Tx, s: Scope, id: string) {
  return tx.employee.findFirstOrThrow({
    where: {
      ...s.people,
      id: uuid(id),
      status: { in: eligible },
      joiningDate: { lte: s.today },
    },
    select: employeeFields,
  });
}
@Injectable()
export class LeaveService {
  constructor(
    private access: Access,
    private storage: Storage,
  ) {}
  workflows(p: Actor, b?: Input) {
    return this.access.run(p, null, !!b, (tx, s) => workflows(tx, s, b));
  }
  workspace(p: Actor, mode: string, sync: boolean) {
    return this.access.run(p, null, sync, async (tx, s) => {
      const { tenantId, today } = s,
        admin = mode === 'admin',
        team = mode === 'team';
      const queue = ['inbox', 'history', 'monitor'].includes(mode);
      if (mode === 'monitor') requireAccess(monitor(s));
      check(queue || admin || team || mode === 'self', 'Unknown scope.');
      if (admin) requireAccess(s.has('leave.manage') || s.has('leave.approve'));
      const me = admin || queue ? await s.linked(tx) : await s.self(tx);
      const manage = admin && s.has('leave.manage');
      const people = await tx.employee.findMany({
        where: {
          ...s.people,
          ...(admin || queue
            ? {}
            : team
              ? { managerId: me!.id }
              : { id: me!.id }),
          ...(queue || admin || team ? {} : { status: { in: eligible } }),
        },
        select: { ...employeeFields, status: true },
        orderBy: { code: 'asc' },
      });
      const apps = await tx.leaveApplication.findMany({
        where: { tenantId, employeeId: { in: people.map((e) => e.id) } },
        include: { leaveEvents: { orderBy: [...eventOrder] } },
        orderBy: { created: 'desc' },
      });
      const d = await directory(tx, s);
      const accounts =
        manage || mode === 'self'
          ? await account(
              tx,
              s,
              people.filter(
                (e) => eligible.includes(e.status) && e.joiningDate <= today,
              ),
              sync,
            )
          : null;
      const branches = [
        ...new Map(people.map((e) => [e.branch.id, e.branch])).values(),
      ];
      return {
        today,
        manage,
        config: accounts?.config,
        employees: accounts?.employees ?? [],
        types: manage
          ? await tx.leaveType.findMany({
              where: { tenantId },
              orderBy: { name: 'asc' },
            })
          : [],
        policies: manage ? accounts?.policies : [],
        calendar: queue ? [] : await calendar(tx, s, branches),
        applications: apps
          .flatMap((a) => requests(a, mode === 'monitor' || mode === 'history'))
          .flatMap((a) => {
            const e = people.find((x) => x.id === a.employeeId)!;
            const own = e.membershipId === p.actorId;
            const { review, history, progress: state } = progress(d, s, e, a);
            const decided = a.leaveEvents.some(
              (h) =>
                h.actor === p.actorId && /^(Approve|Reject)/.test(h.action),
            );
            if (
              (mode === 'inbox' && !review) ||
              (mode === 'history' && !decided) ||
              (team && !review && a.status !== 'Approved') ||
              (admin && !manage && !review && !own)
            )
              return [];
            return [
              {
                branch: e.branch.name,
                department: e.department?.name ?? 'Unassigned',
                version: a.version,
                redacted: team && !review,
                progress:
                  team && !review
                    ? {
                        ...state,
                        pending: false,
                        assigned: [],
                        choices: [],
                        name: '',
                        labels: [],
                        request: 'Application',
                        outcome: 'Completed',
                        total: 1,
                        stage: 1,
                      }
                    : state,
                professional: [e.branch.name, e.department?.name]
                  .filter(Boolean)
                  .join(' / '),
                id: a.id,
                employee: [e.code, e.firstName, e.lastName]
                  .filter(Boolean)
                  .join(' '),
                type:
                  team && !review
                    ? 'Leave'
                    : (a.snapshot as { name: string }).name,
                start: a.start,
                end: a.end,
                days: a.days,
                part: a.part,
                status: a.status,
                cancelling: team && !review ? false : a.cancelling,
                reason: team && !review ? '' : a.reason,
                created: a.created,
                history: team && !review ? [] : history,
                own,
                review,
                filename:
                  own ||
                  review ||
                  ((admin || mode === 'monitor') && s.has('leave.approve'))
                    ? a.filename
                    : null,
              },
            ];
          }),
      };
    });
  }
  saveType(p: Actor, b: Input) {
    return this.access.run(p, 'leave.manage', true, async (tx, s) => {
      const tenantId = s.tenantId,
        code = label(b.code, 32).toUpperCase();
      check(
        /^[A-Z0-9_-]+$/.test(code),
        'Use letters, digits, underscores or hyphens for the code.',
      );
      const data = {
        name: label(b.name, 120),
        description: label(b.description, 1000, true),
        code,
        paid: flag(b.paid),
        active: flag(b.active),
        allocated: flag(b.allocated),
      };
      if (!b.id) return tx.leaveType.create({ data: { tenantId, ...data } });
      const where = identity(tenantId, label(b.id)),
        old = await tx.leaveType.findUniqueOrThrow({
          where,
          include: { _count: { select: { leaveRules: true } } },
        });
      check(
        old.allocated === data.allocated || !old._count.leaveRules,
        'Referenced allocation mode cannot change.',
      );
      return tx.leaveType.update({ where, data });
    });
  }
  remove(p: Actor, id: string) {
    return this.access.run(p, 'leave.manage', true, (tx, s) =>
      tx.leaveType.delete({ where: identity(s.tenantId, id) }),
    );
  }
  publish(p: Actor, b: Input) {
    return this.access.run(
      p,
      'leave.manage',
      true,
      async (tx, { tenantId }) => {
        check(
          Array.isArray(b.rules) && b.rules.length > 0 && b.rules.length <= 100,
          'Choose 1 to 100 rules.',
        );
        const types = await tx.leaveType.findMany({
          where: { tenantId, active: true },
        });
        const rules = b.rules.map((r: Input) => {
          const type = types.find((t) => t.id === r?.typeId);
          check(type, 'Choose an active leave type.');
          return parseRule(r, type.allocated);
        });
        const policy = await tx.leavePolicy.create({
          data: { tenantId, name: label(b.name, 120) },
        });
        await tx.leaveRule.createMany({
          data: rules.map((config) => ({
            tenantId,
            policyId: policy.id,
            typeId: config.typeId,
            config,
          })),
        });
        return policy;
      },
    );
  }
  configure(p: Actor, b: Input) {
    return this.access.run(p, 'leave.manage', true, async (tx, s) => {
      const { tenantId } = s,
        policyId = b.policyId ? uuid(label(b.policyId)) : null;
      const { month, cycle } = await settings(tx, s);
      if (b.employeeId) {
        const e = await active(tx, s, label(b.employeeId));
        const key = { tenantId, employeeId: e.id, cycle };
        check(policyId, 'Choose a policy.');
        check(
          !(await tx.leaveEntry.count({ where: key })),
          'Policy locked by cycle activity.',
        );
        const data = { policyId, joined: e.joiningDate };
        return tx.leaveAssignment.upsert({
          where: { tenantId_employeeId_cycle: key },
          create: { ...key, ...data },
          update: data,
        });
      }
      const data = { month: integer(b.month, 1, 12), policyId };
      check(
        month === data.month ||
          !(await tx.leaveAssignment.count({ where: { tenantId } })),
        'Cycle locked after assignment.',
      );
      return tx.leaveConfig.upsert({
        where: { tenantId },
        create: { tenantId, ...data },
        update: data,
      });
    });
  }
  adjust(p: Actor, b: Input) {
    return this.access.run(p, 'leave.manage', true, async (tx, s) => {
      const e = await active(tx, s, label(b.employeeId)),
        amount = decimal(b.amount);
      requireAccess(e.membershipId !== p.actorId);
      const { employees, config } = await account(tx, s, [e], true);
      const balance = employees[0].balances.find((x) => x.type.id === b.typeId);
      check(
        balance?.available && balance.type.active && !amount.isZero(),
        'Choose allocated leave and a nonzero amount.',
      );
      check(
        balance.available.plus(amount).gte(0),
        'Insufficient available leave.',
      );
      return tx.leaveEntry.create({
        data: {
          tenantId: s.tenantId,
          cycle: config.cycle,
          employeeId: e.id,
          typeId: balance.type.id,
          kind: 'Adjustment',
          amount,
          reason: label(b.reason),
          actor: p.actorId,
        },
      });
    });
  }

  apply(p: Actor, b: Input, preview: boolean, file?: Upload) {
    const commit = (meta?: { id: string; filename: string; mime: string }) =>
      this.access.run(p, null, true, async (tx, s) => {
        const tenantId = s.tenantId,
          actor = p.actorId,
          employeeId = (await s.self(tx)).id;
        const e = await active(tx, s, employeeId),
          { employees, config } = await account(tx, s, [e], true);
        const { cycle } = config,
          { policyId, balances } = employees[0],
          balance = balances.find((x) => x.type.id === b.typeId);
        check(
          policyId && balance?.type.active,
          'Leave is unavailable for this employee.',
        );
        const { type, rule, available } = balance,
          typeId = type.id;
        const start = date(label(b.start)),
          end = date(label(b.end)),
          part = label(b.part);
        check(
          start >= cycle && end < monthAt(cycle, 12) && start >= e.joiningDate,
          'Use dates in the current cycle after joining.',
        );
        const [schedule] = await calendar(tx, s, [e.branch]);
        const days = duration(
          rule,
          start,
          end,
          part,
          s.today,
          schedule.days,
          new Set(schedule.holidays.map((h) => iso(h.date))),
        );
        const parts = part === 'Full' ? ['AM', 'PM'] : [part];
        check(
          !(await tx.leaveSlot.count({
            where: {
              tenantId,
              employeeId,
              day: { gte: start, lte: end },
              part: { in: parts },
            },
          })),
          'Dates overlap another application.',
        );
        if (preview) return { days, available };
        await assertAttendanceOpen(tx, tenantId, employeeId, start, end);
        check(
          !available || available.gte(days),
          'Insufficient available leave.',
        );
        check(!rule.attachment || meta, 'Supporting file required.');
        const app = await tx.leaveApplication.create({
          data: {
            tenantId,
            employeeId,
            policyId,
            typeId,
            cycle,
            start,
            end,
            part,
            days,
            actor,
            reason: label(b.reason),
            snapshot: {
              ...rule,
              name: type.name,
              paid: type.paid,
              allocated: type.allocated,
            },
            fileId: meta?.id,
            filename: meta?.filename,
            mime: meta?.mime,
            status: 'Pending',
            cancelling: false,
          },
        });
        const applicationId = app.id,
          slots: Prisma.LeaveSlotCreateManyInput[] = [];
        for (let t = +start; t <= +end; t += 86400000)
          for (const slot of parts)
            slots.push({
              tenantId,
              employeeId,
              applicationId,
              day: new Date(t),
              part: slot,
            });
        await tx.leaveSlot.createMany({ data: slots });
        await tx.leaveEntry.create({
          data: {
            tenantId,
            employeeId,
            cycle,
            typeId,
            applicationId,
            actor,
            amount: days,
            kind: 'Reserve',
            reason: 'Submitted',
          },
        });
        await tx.leaveEvent.create({
          data: {
            tenantId,
            applicationId,
            actor,
            action: 'Submitted',
            revision: 1,
            ...(await startFlow(tx, s, e, app, false)),
            reason: '',
          },
        });
        return { id: applicationId, days };
      });
    return file ? this.storage.save(p.tenantId, file, false, commit) : commit();
  }
  decide(p: Actor, id: string, b: Input) {
    return this.access.run(p, null, true, async (tx, s) => {
      const { tenantId } = s,
        actor = p.actorId,
        where = identity(tenantId, id);
      const a = await tx.leaveApplication.findUniqueOrThrow({
          where,
          include: { leaveEvents: { orderBy: [...eventOrder] } },
        }),
        { employeeId, cycle, typeId } = a;
      const e = await s.person(tx, employeeId),
        me = await s.linked(tx);
      const action = label(b.action),
        reason = label(
          b.reason ?? '',
          1000,
          action !== 'Reject' && action !== 'Reassign',
        );
      check(
        a.cancelling === flag(b.cancelling) &&
          integer(b.version, 1, 100000) === a.leaveEvents.length,
        'Application changed. Refresh before deciding.',
      );
      if (action === 'Withdraw' || action === 'Request cancellation') {
        requireAccess(me?.id === e.id);
        if (action === 'Request cancellation')
          check(a.start >= s.today, 'Only upcoming leave may be cancelled.');
      } else {
        check(
          ['Approve', 'Reject', 'Reassign'].includes(action),
          'Invalid action.',
        );
        if (action === 'Approve' && !a.cancelling)
          check(
            eligible.includes(e.status) && e.joiningDate <= a.start,
            'Ineligible employee.',
          );
      }
      await assertAttendanceOpen(tx, tenantId, employeeId, a.start, a.end);
      const revision = a.leaveEvents.length + 1;
      const step =
        action === 'Request cancellation'
          ? null
          : await advance(tx, s, e, a, action, b);
      const metadata = step?.metadata ?? (await startFlow(tx, s, e, a, true));
      if (step?.intermediate || step?.reassign) {
        check(a.status === 'Pending' || a.cancelling, 'Already decided.');
        await tx.leaveEvent.create({
          data: {
            tenantId,
            applicationId: id,
            actor,
            reason,
            action: step.reassign
              ? 'Reassign'
              : a.cancelling
                ? 'Approve cancellation stage'
                : 'Approve stage',
            revision,
            ...metadata,
          },
        });
        return { status: a.status, cancelling: a.cancelling };
      }
      const { entries, release, ...data } = transition(
        a.status,
        a.cancelling,
        action,
        a.days,
      );
      const event = a.cancelling ? action + ' cancellation' : action;
      for (const entry of entries)
        await tx.leaveEntry.create({
          data: {
            tenantId,
            employeeId,
            cycle,
            typeId,
            applicationId: id,
            actor,
            reason: event,
            ...entry,
          },
        });
      if (release)
        await tx.leaveSlot.deleteMany({
          where: { tenantId, applicationId: id },
        });
      await tx.leaveEvent.create({
        data: {
          tenantId,
          applicationId: id,
          actor,
          action: event,
          reason,
          revision,
          ...metadata,
        },
      });
      await tx.leaveApplication.update({ where, data });
      return data;
    });
  }
  file(p: Actor, id: string) {
    return this.access.run(p, null, false, async (tx, s) => {
      const a = await tx.leaveApplication.findUniqueOrThrow({
        where: identity(s.tenantId, id),
        include: { leaveEvents: { orderBy: [...eventOrder] } },
      });
      const e = await s.person(tx, a.employeeId);
      requireAccess(
        monitor(s) ||
          progress(await directory(tx, s), s, e, a).review ||
          e.id === (await s.self(tx)).id,
      );
      check(a.fileId && a.mime && a.filename, 'No attachment.');
      return this.storage.open(s.tenantId, a.fileId, a.mime, a.filename, false);
    });
  }
}
