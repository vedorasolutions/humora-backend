import type { LeaveApplication, LeaveEvent, Employee } from '@prisma/client';
import {
  check,
  eligible,
  requireAccess,
  uuid,
  type Scope,
  type Tx,
} from './access.js';
import { flag, label, type Input } from './leave.math.js';

export type ApprovalStage = { primary: string; fallback: string };
type Stage = ApprovalStage;
type Flow = {
  name: string;
  stages: Stage[];
  index: number;
  override: string;
  assigned: string[];
  by: string;
  previous: string[];
  previousIds?: string[];
  assignedIds?: string[];
};
type Subject = Pick<
  Employee,
  'membershipId' | 'managerId' | 'branchId' | 'departmentId'
>;
type App = LeaveApplication & { leaveEvents: LeaveEvent[] };
const manager = 'Reporting manager',
  head = 'Department head',
  hr = 'HR role',
  admin = 'Tenant Admin';
const standard = [manager, head, hr, admin];
const approve = 'tenant.leave.approve';
export const eventOrder = [
  { revision: { sort: 'asc', nulls: 'first' } },
  { created: 'asc' },
] as const;
export function monitor(s: Scope) {
  return s.has('leave.manage') && s.has('leave.approve');
}

export async function directory(tx: Tx, s: Scope, permission = approve) {
  const tenantId = s.tenantId;
  const roles = await tx.tenantRole.findMany({
    where: { tenantId },
    include: { permissions: true },
  });
  const members = await tx.tenantMembership.findMany({
    where: { tenantId, status: 'ACTIVE' },
    select: {
      id: true,
      userId: true,
      branches: { select: { branchId: true } },
      roleAssignments: { select: { roleId: true } },
      employee: {
        select: {
          id: true,
          status: true,
          joiningDate: true,
          headsDepartmentId: true,
          firstName: true,
          lastName: true,
          code: true,
          branchId: true,
        },
      },
    },
  });
  const users = members.flatMap((m) => {
    const e = m.employee;
    if (e && (!eligible.includes(e.status) || e.joiningDate > s.today))
      return [];
    const grants = roles.filter((r) =>
      m.roleAssignments.some((a) => a.roleId === r.id),
    );
    const has = (p: string) =>
      grants.some((r) => r.permissions.some((g) => g.permissionCode === p));
    const all = has('tenant.members.read_all') || has('tenant.branches.manage');
    const covers = (branch: string) =>
      all || m.branches.some((b) => b.branchId === branch);
    if (e && !covers(e.branchId)) return [];
    const name = e
      ? [e.code, e.firstName, e.lastName].filter(Boolean).join(' ')
      : (grants[0]?.name ?? 'Member') + ' / ' + m.id.slice(-8);
    return [
      {
        id: m.id,
        userId: m.userId,
        name,
        e,
        covers,
        authorized: has(permission),
        grants,
      },
    ];
  });
  const options = [
    ...standard.map((name) => ({ id: name, name })),
    ...roles
      .filter(
        (r) =>
          !r.isSystem &&
          r.permissions.some((p) => p.permissionCode === permission),
      )
      .map((r) => ({ id: 'role/' + r.id, name: 'Role / ' + r.name })),
    ...users
      .filter(
        (u) =>
          u.authorized &&
          (!u.e || !s.branches || s.branches.includes(u.e.branchId)),
      )
      .map((u) => ({ id: 'user/' + u.id, name: 'User / ' + u.name })),
  ];
  return { users, options };
}
type Directory = Awaited<ReturnType<typeof directory>>;
export async function workflows(tx: Tx, s: Scope, b?: Input) {
  requireAccess(monitor(s) && !s.branches);
  const tenantId = s.tenantId;
  const { options } = await directory(tx, s);
  if (!b)
    return {
      options,
      rows: await tx.leaveWorkflow.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
      }),
    };
  const active = flag(b.active),
    isDefault = flag(b.isDefault),
    kind = label(b.kind);
  check(
    ['Application', 'Cancellation'].includes(kind) && (!isDefault || active),
    'Select a valid type and an active default.',
  );
  check(
    Array.isArray(b.stages) && b.stages.length >= 1 && b.stages.length <= 5,
    'Use one to five stages.',
  );
  const stages = b.stages.map((v: Input) => {
    check(v && typeof v === 'object', 'Invalid stage.');
    const primary = label(v.primary),
      fallback = label(v.fallback ?? '', 256, true);
    const valid = (id: string) => options.some((o) => o.id === id);
    check(
      valid(primary) && (!fallback || valid(fallback)) && primary !== fallback,
      'Choose distinct authorized approvers for primary and fallback.',
    );
    return { primary, fallback };
  });
  const data = {
    name: label(b.name, 120),
    description: label(b.description ?? '', 1000, true),
    active,
    isDefault,
    kind,
    stages,
  };
  if (isDefault)
    await tx.leaveWorkflow.updateMany({
      where: { tenantId, kind, isDefault: true },
      data: { isDefault: false },
    });
  return b.id
    ? tx.leaveWorkflow.update({
        where: { tenantId_id: { tenantId, id: uuid(label(b.id)) } },
        data,
      })
    : tx.leaveWorkflow.create({ data: { tenantId, ...data } });
}

export function resolveApprovalStage(
  d: Directory,
  e: Subject,
  excluded: string[],
  stage: ApprovalStage,
  permission: string,
  options: {
    allowManagerWithoutPermission?: boolean;
    defaultAdminFallback?: boolean;
    override?: string;
  } = {},
) {
  const pool = d.users.filter(
    (u) =>
      !excluded.includes(u.id) &&
      u.id !== e.membershipId &&
      u.covers(e.branchId),
  );
  const manual = pool.filter((u) => u.authorized);
  const pick = (key: string) =>
    pool.filter((u) => {
      if (key === manager)
        return (
          (u.authorized || options.allowManagerWithoutPermission) &&
          !!u.e &&
          u.e.id === e.managerId
        );
      if (key === head)
        return (
          (u.authorized || options.allowManagerWithoutPermission) &&
          !!e.departmentId &&
          u.e?.headsDepartmentId === e.departmentId
        );
      if (!u.authorized) return false;
      if (key === 'user/' + u.id) return true;
      return u.grants.some((r) =>
        r.isSystem
          ? (key === hr && r.code === 'HR_ADMIN') ||
            (key === admin && r.code === 'TENANT_ADMIN')
          : key === 'role/' + r.id &&
            r.permissions.some((p) => p.permissionCode === permission),
      );
    });
  const keys = [
    options.override ? 'user/' + options.override : stage.primary,
    stage.fallback,
    ...(options.defaultAdminFallback ? [admin] : []),
  ].filter(Boolean);
  const match = keys
    .map((key) => ({ key, users: pick(key) }))
    .find((group) => group.users.length);
  const assigned = match?.users ?? [];
  const adminRoute = match?.key === admin || (!match && keys.includes(admin));
  return {
    assigned,
    manual,
    adminRoute,
    canReview: (s: Scope) => {
      const actor = s.actor.actorId;
      if (excluded.includes(actor) || actor === e.membershipId) return false;
      if (s.actor.companyPermissions)
        return adminRoute && s.has(permission.replace(/^tenant\./, ''));
      return assigned.some((u) => u.id === actor);
    },
  };
}
function resolve(d: Directory, e: Subject, a: LeaveApplication, f: Flow) {
  return resolveApprovalStage(d, e, [a.actor], f.stages[f.index], approve, {
    allowManagerWithoutPermission: true,
    defaultAdminFallback: true,
    override: f.override,
  });
}
function fresh(cancellation: boolean): Flow {
  return {
    name: 'Standard review',
    index: 0,
    override: '',
    assigned: [],
    previous: [],
    by: '',
    stages: [
      {
        primary: cancellation ? hr : manager,
        fallback: cancellation ? manager : hr,
      },
    ],
  };
}
function actorName(d: Directory, id: string) {
  if (id.startsWith('platform:')) return 'Super Admin / ' + id.slice(-8);
  return d.users.find((u) => u.id === id)?.name ?? 'Member / ' + id.slice(-8);
}
export async function startFlow(
  tx: Tx,
  s: Scope,
  e: Subject,
  a: LeaveApplication,
  cancellation: boolean,
) {
  const snapshot = a.snapshot as {
    applicationApproval?: Stage[];
    cancellationApproval?: Stage[];
    applicationBands?: { maximum: string | null; stages: Stage[] }[];
    cancellationBands?: { maximum: string | null; stages: Stage[] }[];
  };
  const bands = cancellation
    ? snapshot.cancellationBands
    : snapshot.applicationBands;
  const embedded =
    bands?.find((band) => band.maximum === null || a.days.lte(band.maximum))
      ?.stages ??
    (cancellation
      ? snapshot.cancellationApproval
      : snapshot.applicationApproval);
  const config = embedded
    ? null
    : await tx.leaveWorkflow.findFirst({
        where: {
          tenantId: s.tenantId,
          active: true,
          isDefault: true,
          kind: cancellation ? 'Cancellation' : 'Application',
        },
      });
  const flow = fresh(cancellation);
  if (embedded) {
    flow.name = cancellation
      ? 'Leave policy cancellation approval'
      : 'Leave policy application approval';
    flow.stages = embedded;
  } else if (config) {
    flow.name = config.name;
    flow.stages = config.stages as Stage[];
  }
  const d = await directory(tx, s);
  const { assigned } = resolve(d, e, a, flow);
  flow.assigned = assigned.map((u) => u.name);
  flow.assignedIds = assigned.map((u) => u.id);
  flow.by = actorName(d, s.actor.actorId);
  return { workflowId: config?.id, flow };
}
// Each cancellation starts a separate review. A decision on one request
// does not grant access to subsequent cancellation requests.
export function requests(a: App, split: boolean) {
  if (!split) return [{ ...a, version: a.leaveEvents.length }];
  const groups: LeaveEvent[][] = [];
  for (const event of a.leaveEvents) {
    if (!groups.length || event.action === 'Request cancellation')
      groups.push([]);
    groups.at(-1)!.push(event);
  }
  return groups.map((leaveEvents, i) => ({
    ...a,
    leaveEvents,
    version: a.leaveEvents.length,
    ...(i === groups.length - 1
      ? {}
      : { status: 'Approved', cancelling: false }),
  }));
}

export function progress(d: Directory, s: Scope, e: Subject, a: App) {
  const last = a.leaveEvents.at(-1);
  const cancellation =
    a.leaveEvents[0]?.action === 'Request cancellation' ||
    a.cancelling ||
    !!last?.action.includes('cancellation');
  const flow = (last?.flow as Flow | null) ?? fresh(cancellation);
  const pending = a.status === 'Pending' || a.cancelling;
  const { assigned, manual, canReview } = resolve(d, e, a, flow);
  const review = pending && canReview(s);
  const names = pending ? assigned.map((u) => u.name) : [];
  const history = a.leaveEvents.map((h) => {
    const f = h.flow as Flow | null;
    return {
      id: h.id,
      action: h.action,
      created: h.created,
      reason: h.reason,
      actor: f?.by || actorName(d, h.actor),
      assigned: f?.assigned,
      previous: f?.previous,
      stage: f ? f.index + 1 : undefined,
    };
  });
  return {
    review,
    history,
    progress: {
      request: cancellation ? 'Cancellation' : 'Application',
      outcome: pending
        ? 'Pending'
        : last?.action === 'Withdraw'
          ? 'Withdrawn'
          : last?.action.startsWith('Reject')
            ? 'Rejected'
            : 'Completed',
      labels: flow.stages.map(({ primary }) =>
        standard.includes(primary)
          ? primary
          : primary.startsWith('user/')
            ? 'Specific user'
            : 'Custom role',
      ),
      name: flow.name,
      stage: flow.index + 1,
      total: flow.stages.length,
      assigned: names,
      pending,
      choices:
        pending && monitor(s)
          ? manual
              .filter((u) => !assigned.some((x) => x.id === u.id))
              .map(({ id, name }) => ({ id, name }))
          : [],
    },
  };
}
export async function advance(
  tx: Tx,
  s: Scope,
  e: Subject,
  a: App,
  action: string,
  b: Input,
) {
  const d = await directory(tx, s),
    last = a.leaveEvents.at(-1);
  const flow = (last?.flow as Flow | null) ?? fresh(a.cancelling);
  const { assigned, manual, canReview } = resolve(d, e, a, flow);
  const actor = s.actor.actorId;
  flow.by = actorName(d, actor);
  flow.previous = assigned.map((u) => u.name);
  flow.previousIds = assigned.map((u) => u.id);
  const reassign = action === 'Reassign';
  if (reassign) {
    requireAccess(monitor(s) && actor !== a.actor && actor !== e.membershipId);
    check(a.status === 'Pending' || a.cancelling, 'Already decided.');
    const target = label(b.target);
    check(
      manual.some((u) => u.id === target) &&
        !assigned.some((u) => u.id === target),
      'Choose another eligible approver.',
    );
    flow.override = target;
  } else if (action !== 'Withdraw') {
    requireAccess(canReview(s));
  }
  const intermediate =
    action === 'Approve' && flow.index + 1 < flow.stages.length;
  if (intermediate) {
    flow.index++;
    flow.override = '';
  }
  const next = resolve(d, e, a, flow).assigned;
  flow.assigned = next.map((u) => u.name);
  flow.assignedIds = next.map((u) => u.id);
  return {
    intermediate,
    reassign,
    metadata: { flow, workflowId: last?.workflowId },
  };
}
