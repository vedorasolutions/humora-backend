import {
  Controller,
  Get,
  Param,
  Query,
  UseGuards,
  Header,
  StreamableFile,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard.js';
import {
  Access,
  Principal,
  check,
  eligible,
  type Actor,
  type Scope,
  type Tx,
} from './access.js';
import { account, employeeFields, LeaveService } from './leave.service.js';
import { iso } from './leave.math.js';
import { visible } from './documents.service.js';

import { csvCell, summarize, type Row } from './reports.js';
const day = iso;
async function source(tx: Tx, s: Scope, name: string): Promise<Row[]> {
  const { tenantId, today } = s;
  const people = await tx.employee.findMany({
    where: s.people,
    select: {
      ...employeeFields,
      status: true,
      lastWorkingDate: true,
      designation: { select: { name: true } },
    },
    orderBy: { code: 'asc' },
  });
  const base = new Map(
    people.map((e) => [
      e.id,
      {
        Employee: [e.code, e.firstName, e.lastName].filter(Boolean).join(' '),
        Branch: e.branch.name,
        Department: e.department?.name ?? 'Unassigned',
      },
    ]),
  );
  if (
    ['register', 'headcount', 'departments', 'branches', 'statuses'].includes(
      name,
    )
  )
    return people.map((e) => ({
      ...base.get(e.id)!,
      Designation: e.designation?.name ?? 'Unassigned',
      Status: e.status,
      Joined: day(e.joiningDate),
      Separated:
        e.status === 'Separated' && e.lastWorkingDate
          ? day(e.lastWorkingDate)
          : '',
    }));
  if (name === 'movements')
    return people.flatMap((e) => {
      const info = { ...base.get(e.id)!, Status: e.status };
      return [
        { ...info, Event: 'Joined', Date: day(e.joiningDate) },
        ...(e.status === 'Separated' && e.lastWorkingDate
          ? [{ ...info, Event: 'Separated', Date: day(e.lastWorkingDate) }]
          : []),
      ].filter((r) => r.Date <= day(today));
    });
  const current = people.filter(
    (e) => eligible.includes(e.status) && e.joiningDate <= today,
  );
  if (['balances', 'utilization'].includes(name)) {
    s.need('leave.manage');
    // Use the same cycle and credits as ESS without posting ledger entries from a report.
    const { employees } = await account(tx, s, current, 'preview');
    return employees.flatMap((e) =>
      e.balances.map((b) => ({
        ...base.get(e.id)!,
        Leave: b.type.name,
        Allocated: Number(b.entitlement),
        Adjustments: Number(b.adjustments),
        Reserved: Number(b.reserved),
        Used: Number(b.used),
        Available: b.available === null ? 'Unallocated' : Number(b.available),
      })),
    );
  }
  if (['applications', 'away'].includes(name)) {
    s.need('leave.manage');
    const apps = await tx.leaveApplication.findMany({
      where: {
        tenantId,
        employee: { is: s.people },
        ...(name === 'away'
          ? { status: 'Approved', start: { lte: today }, end: { gte: today } }
          : {}),
      },
      select: {
        employeeId: true,
        snapshot: true,
        status: true,
        start: true,
        end: true,
        part: true,
        days: true,
        cancelling: true,
      },
    });
    return apps.map((a) => ({
      ...base.get(a.employeeId)!,
      Leave: (a.snapshot as { name: string }).name,
      Start: day(a.start),
      End: day(a.end),
      Part: a.part,
      Days: Number(a.days),
      Status: a.status,
      Cancellation: a.cancelling ? 'Pending' : '',
    }));
  }
  check(
    ['documents', 'missing', 'expiry', 'verification'].includes(name),
    'Unknown report.',
  );
  s.need('documents.read');
  const docs = await tx.document.findMany({
    where: { ...visible(s), archived: false, employeeId: { not: null } },
    select: {
      employeeId: true,
      typeId: true,
      type: { select: { name: true } },
      versions: {
        orderBy: { version: 'desc' },
        take: 1,
        select: { status: true, expiry: true, createdAt: true },
      },
    },
  });
  if (name === 'missing') {
    const required = await tx.documentType.findMany({
      where: {
        tenantId,
        mandatory: true,
        active: true,
        category: { active: true },
        owner: 'Employee',
        confidential: s.has('documents.confidential') ? undefined : false,
      },
      select: { id: true, name: true },
    });
    return current.flatMap((e) =>
      required
        .filter(
          (t) =>
            !docs.some(
              (d) =>
                d.employeeId === e.id &&
                d.typeId === t.id &&
                d.versions[0] &&
                d.versions[0].status !== 'Rejected',
            ),
        )
        .map((t) => ({
          ...base.get(e.id)!,
          Document: t.name,
          Status: 'Missing',
        })),
    );
  }
  return docs.flatMap<Row>((d) => {
    const v = d.versions[0];
    if (!v) return [];
    const info = {
      ...base.get(d.employeeId!)!,
      Document: d.type.name,
      Expiry: v.expiry ? day(v.expiry) : '',
    };
    if (name === 'expiry') {
      if (!v.expiry || +v.expiry > +today + 30 * 86400000) return [];
      return [
        {
          ...info,
          Status: v.expiry < today ? 'Expired' : 'Expiring',
          Verification: v.status,
        },
      ];
    }
    return [{ ...info, Date: day(v.createdAt), Status: v.status }];
  });
}

@Controller('reports')
@UseGuards(AuthGuard)
export class ReportsController {
  constructor(
    private access: Access,
    private leave: LeaveService,
  ) {}
  @Get(':name')
  @Header('Cache-Control', 'private, no-store')
  async report(
    @Principal() p: Actor,
    @Param('name') name: string,
    @Query() q: Record<string, string>,
  ) {
    check(
      Object.values(q).every((v) => typeof v === 'string' && v.length <= 500),
      'Invalid filters.',
    );
    const approval = ['pending', 'history', 'unassigned'].includes(name);
    const { rows, today } = await this.access.run(
      p,
      'employees.read',
      false,
      async (tx, s) => {
        if (q.csv === '1') s.need('employees.export');
        return {
          rows: approval ? [] : await source(tx, s, name),
          today: iso(s.today),
        };
      },
    );
    if (approval) {
      const { applications } = await this.leave.workspace(p, 'monitor', false);
      for (const a of applications) {
        const progress = a.progress;
        const info = {
          Employee: a.employee,
          Branch: a.branch,
          Department: a.department,
          Request: progress.request,
          Leave: a.type,
          Workflow: progress.name,
        };
        if (name === 'history') {
          for (const h of a.history)
            if (/^(Approve|Reject)/.test(h.action))
              rows.push({
                ...info,
                Date: iso(h.created),
                Time: h.created.toISOString().slice(11, 19) + ' UTC',
                // Intermediate events store the stage activated by the decision.
                Stage:
                  h.action.endsWith(' stage') && h.stage
                    ? h.stage - 1
                    : (h.stage ?? 1),
                Approver: h.actor,
                Status: h.action,
              });
        } else if (
          progress.pending &&
          (name === 'pending' || !progress.assigned.length)
        )
          rows.push({
            ...info,
            Date: iso(a.history[0].created),
            Stage: progress.stage,
            Approver: progress.assigned.join(', ') || 'Unassigned',
            Status: progress.assigned.length ? 'Pending' : 'Unassigned',
          });
      }
    }
    const result = summarize(name, rows, q);
    if (q.csv !== '1') return { ...result, today };
    const lines = [
      result.columns,
      ...result.rows.map((r) => result.columns.map((k) => r[k])),
    ];
    return new StreamableFile(
      Buffer.from(
        lines.map((line) => line.map(csvCell).join(',')).join('\r\n'),
      ),
      {
        type: 'text/csv; charset=utf-8',
        disposition: 'attachment; filename="report.csv"',
      },
    );
  }
}
