// Isolated migration and service smoke test. Uses Prisma CLI's bundled dev database.
// A single PostgreSQL connection exercises ordering, not parallel server sessions.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const cli = createRequire(import.meta.resolve('prisma/package.json'));
const dev = createRequire(cli.resolve('@prisma/dev'));
const { PGlite } = dev('@electric-sql/pglite');
const { citext } = dev('@electric-sql/pglite/contrib/citext');
const { PGLiteSocketServer } = dev('@electric-sql/pglite-socket');
const db = new PGlite({ extensions: { citext } });
for (const name of fs
  .readdirSync('prisma/migrations')
  .filter((s) => s.startsWith('20'))) {
  try {
    await db.exec(
      fs.readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'),
    );
    console.log(name);
  } catch (e) {
    console.error(name, e.message, e.detail, e.position);
    process.exit(1);
  }
}
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Access } from '../dist/modules/people/access.js';
import { LeaveService } from '../dist/modules/people/leave.service.js';
import assert from 'node:assert/strict';
const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1' });
try {
  await server.start();
  const client = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        'postgres://postgres:postgres@' + server.getServerConn() + '/postgres',
      max: 1,
    }),
  });
  const { id: tenantId } = await client.tenant.create({
    data: { slug: 'test', name: 'Test', status: 'ACTIVE' },
  });
  const { id: branchId } = await client.branch.create({
    data: { tenantId, name: 'HQ', code: 'HQ' },
  });
  const person = async (code, managerId) => {
    const { id: userId } = await client.user.create({
      data: { name: code, email: code + '@example.com' },
    });
    const { id: membershipId } = await client.tenantMembership.create({
      data: { userId, tenantId, status: 'ACTIVE' },
    });
    const { id } = await client.employee.create({
      data: {
        tenantId,
        code,
        firstName: code,
        status: 'Active',
        profile: {},
        revision: 1,
        joiningDate: new Date('2020-01-01'),
        membershipId,
        branchId,
        managerId,
      },
    });
    await client.tenantMembershipBranch.create({
      data: { tenantId, branchId, membershipId, assignedByUserId: userId },
    });
    if (code === 'hr') {
      const role = await client.tenantRole.findFirstOrThrow({
        where: { tenantId, code: 'HR_ADMIN' },
      });
      await client.tenantMembershipRole.create({
        data: {
          tenantId,
          roleId: role.id,
          membershipId,
          assignedByUserId: userId,
        },
      });
    }
    return { id, membershipId, tenantId };
  };
  const mgr = await person('manager'),
    emp = await person('employee', mgr.id),
    other = await person('other'),
    hr = await person('hr');
  const withTenant = (tenant, fn) =>
    client.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL ROLE humora_runtime');
        await tx.$queryRawUnsafe(
          "SELECT set_config('humora.tenant_id',$1,true)",
          tenant,
        );
        return fn(tx);
      },
      { timeout: 20000, maxWait: 20000 },
    );
  const service = new LeaveService(
    new Access(
      { withTenant },
      {
        context: async (actor) => ({
          permissions: [
            'tenant.members.read_all',
            ...(actor === hr
              ? ['tenant.leave.manage', 'tenant.leave.approve']
              : []),
          ],
        }),
      },
    ),
    {},
  );
  const type = await service.saveType(hr, {
    name: 'Leave',
    code: 'AB',
    paid: true,
    active: true,
    allocated: true,
    description: '',
  });
  const typeId = type.id;
  const rule = {
    typeId,
    annual: '1',
    frequency: 'Annual',
    rounding: 'Exact',
    threshold: 50,
    min: '0.5',
    max: '2',
    advance: 0,
    back: 0,
    full: true,
    half: true,
    sandwich: false,
    attachment: false,
    prorate: false,
  };
  const policy = await service.publish(hr, { name: 'Standard', rules: [rule] });
  await service.configure(hr, { month: 1, policyId: policy.id });
  const balance = async () =>
    (await service.workspace(emp, 'self', true)).employees[0].balances[0];
  assert.equal(String((await balance()).available), '1');
  assert.equal(String((await balance()).available), '1');
  console.log('Allocation and repeated catch-up passed');
  const now = new Date(),
    start = now.toISOString().slice(0, 10),
    end = start;
  const request = { start, end, typeId, part: 'Full', reason: 'Break' };
  const { id } = await service.apply(emp, request, false);
  // Simulate a pre-migration event in the disposable fixture only.
  await client.leaveEvent.updateMany({
    where: { applicationId: id },
    data: { flow: Prisma.DbNull, revision: null },
  });
  await assert.rejects(
    withTenant(tenantId, (tx) =>
      tx.leaveEvent.updateMany({ data: { reason: 'edit' } }),
    ),
  );
  assert.equal(String((await balance()).reserved), '1');
  await assert.rejects(service.apply(emp, request, false), /overlap/);
  assert.equal(
    (await service.workspace(mgr, 'team', false)).applications.length,
    1,
  );
  assert.equal(
    (await service.workspace(other, 'team', false)).applications.length,
    0,
  );
  const decision = { action: 'Approve', cancelling: false, version: 1 };
  for (const actor of [emp, other])
    await assert.rejects(service.decide(actor, id, decision), /Forbidden/);
  await service.decide(mgr, id, decision);
  await assert.rejects(service.decide(mgr, id, decision), /changed/);
  assert.equal(String((await balance()).used), '1');
  await service.decide(emp, id, {
    ...decision,
    action: 'Request cancellation',
    version: 2,
  });
  assert.equal(String((await balance()).available), '0');
  await service.decide(hr, id, { ...decision, cancelling: true, version: 3 });
  assert.equal(String((await balance()).available), '1');
  console.log(
    'Reservation, overlap, scope, approval, duplicate, cancellation passed',
  );
  const am = await service.apply(emp, { ...request, part: 'AM' }, false);
  const pm = await service.apply(emp, { ...request, part: 'PM' }, false);
  await service.decide(emp, am.id, { ...decision, action: 'Withdraw' });
  await service.decide(mgr, pm.id, {
    ...decision,
    action: 'Reject',
    reason: 'Conflict',
  });
  assert.equal(String((await balance()).available), '1');
  const config = {
    name: 'Two reviewers',
    kind: 'Application',
    active: true,
    isDefault: true,
    stages: [{ primary: 'Reporting manager' }, { primary: 'HR role' }],
  };
  await assert.rejects(service.workflows(emp, config));
  await assert.rejects(service.workflows(hr, { ...config, stages: [] }));
  const workflow = await service.workflows(hr, config);
  assert.equal(
    (await service.workspace(mgr, 'history', false)).applications.find(
      (a) => a.id === id,
    ).history.length,
    2,
  );
  const multi = await service.apply(emp, request, false);
  await service.workflows(hr, {
    ...config,
    id: workflow.id,
    stages: [{ primary: 'HR role' }],
  });
  await assert.rejects(service.decide(hr, multi.id, decision), /Forbidden/);
  const changeManager = (managerId) =>
    client.employee.update({ where: { id: emp.id }, data: { managerId } });
  await changeManager(other.id);
  await assert.rejects(service.decide(mgr, multi.id, decision), /Forbidden/);
  await changeManager(mgr.id);
  const race = await Promise.allSettled(
    [1, 2].map(() => service.decide(mgr, multi.id, decision)),
  );
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(String((await balance()).reserved), '1');
  assert.equal(String((await balance()).used), '0');
  assert.equal(
    (await service.workspace(hr, 'inbox', false)).applications[0].progress
      .stage,
    2,
  );
  await assert.rejects(
    service.decide(hr, multi.id, { ...decision, version: 2, action: 'Reject' }),
  );
  const suspend = (status) =>
    client.tenantMembership.update({
      where: { id: hr.membershipId },
      data: { status },
    });
  await suspend('SUSPENDED');
  await assert.rejects(
    service.decide(hr, multi.id, { ...decision, version: 2 }),
    /Forbidden/,
  );
  await suspend('ACTIVE');
  const finals = await Promise.allSettled(
    [1, 2].map(() => service.decide(hr, multi.id, { ...decision, version: 2 })),
  );
  assert.equal(
    finals.filter((result) => result.status === 'fulfilled').length,
    1,
  );
  assert.equal(String((await balance()).used), '1');
  await service.decide(emp, multi.id, {
    ...decision,
    version: 3,
    action: 'Request cancellation',
  });
  await service.decide(hr, multi.id, {
    ...decision,
    cancelling: true,
    version: 4,
    action: 'Reject',
    reason: 'Keep',
  });
  assert.equal(String((await balance()).used), '1');
  await service.decide(emp, multi.id, {
    ...decision,
    version: 5,
    action: 'Request cancellation',
  });
  await service.decide(hr, multi.id, {
    ...decision,
    cancelling: true,
    version: 6,
  });
  await service.workflows(hr, {
    ...config,
    id: workflow.id,
    stages: [{ primary: 'Department head' }],
  });
  const all = (
    await service.workspace(hr, 'monitor', false)
  ).applications.filter((a) => a.id === multi.id);
  assert.deepEqual(
    all.map((a) => a.progress.outcome),
    ['Completed', 'Rejected', 'Completed'],
  );
  const orphan = await service.apply(emp, request, false);
  assert.deepEqual(
    (await service.workspace(hr, 'monitor', false)).applications.find(
      (a) => a.id === orphan.id,
    ).progress.assigned,
    [],
  );
  const assign = { ...decision, action: 'Reassign', target: hr.membershipId };
  await assert.rejects(service.decide(hr, orphan.id, assign));
  await service.decide(hr, orphan.id, { ...assign, reason: 'Cover' });
  await service.decide(hr, orphan.id, {
    ...decision,
    version: 2,
    action: 'Reject',
    reason: 'Conflict',
  });
  await service.workflows(hr, {
    ...config,
    id: workflow.id,
    stages: [{ primary: 'Department head', fallback: 'HR role' }],
  });
  const backup = await service.apply(emp, request, false);
  assert.ok(
    (await service.workspace(hr, 'inbox', false)).applications.some(
      (a) => a.id === backup.id,
    ),
  );
  await service.decide(emp, backup.id, { ...decision, action: 'Withdraw' });
  await assert.rejects(
    service.decide(hr, backup.id, { ...decision, version: 2 }),
  );
  assert.equal(
    await withTenant(crypto.randomUUID(), (tx) => tx.leaveWorkflow.count()),
    0,
  );
  console.log(
    'Snapshot, manager changes, stages, cancellation rejection, fallback, reassignment and isolation passed',
  );
  const cancelConfig = await service.workflows(hr, {
    ...config,
    name: 'Cancellation stages',
    kind: 'Cancellation',
    stages: [
      { primary: 'Reporting manager' },
      { primary: 'user/' + hr.membershipId },
    ],
  });
  const late = await service.apply(emp, request, false);
  await service.decide(hr, late.id, decision);
  await service.decide(emp, late.id, {
    ...decision,
    version: 2,
    action: 'Request cancellation',
  });
  await service.decide(mgr, late.id, {
    ...decision,
    cancelling: true,
    version: 3,
  });
  assert.equal(String((await balance()).used), '1');
  await service.decide(hr, late.id, {
    ...decision,
    cancelling: true,
    version: 4,
  });
  assert.equal(String((await balance()).available), '1');
  await service.workflows(hr, {
    ...cancelConfig,
    active: false,
    isDefault: false,
  });
  await service.adjust(hr, {
    employeeId: emp.id,
    typeId,
    amount: '-0.5',
    reason: 'Fix',
  });
  await assert.rejects(service.apply(emp, request, false), /Insufficient/);
  await assert.rejects(service.remove(hr, typeId));
  assert.equal(
    await withTenant(crypto.randomUUID(), (tx) => tx.leaveEntry.count()),
    0,
  );
  await assert.rejects(
    withTenant(tenantId, (tx) => tx.leaveEntry.deleteMany()),
  );
  console.log(
    'Split slots, release, debit, insufficient, FK, RLS and immutability passed',
  );
  const competing = await Promise.allSettled(
    ['AM', 'PM'].map((part) => service.apply(emp, { ...request, part }, false)),
  );
  assert.equal(competing.filter((x) => x.status === 'fulfilled').length, 1);
  assert.match(
    competing.find((x) => x.status === 'rejected').reason.message,
    /Insufficient/,
  );
  assert.equal(String((await balance()).available), '0');
  await assert.rejects(
    service.configure(hr, { employeeId: emp.id, policyId: policy.id }),
    /locked/,
  );
  const unlimited = await service.saveType(hr, {
    name: 'Unallocated',
    code: 'U',
    paid: false,
    active: true,
    allocated: false,
    description: '',
  });
  const nextPolicy = await service.publish(hr, {
    name: 'Alternative',
    rules: [{ ...rule, typeId: unlimited.id, annual: '0' }],
  });
  await service.configure(hr, {
    employeeId: other.id,
    policyId: nextPolicy.id,
  });
  await service.apply(other, { ...request, typeId: unlimited.id }, false);
  assert.equal(
    (await service.workspace(other, 'self', true)).employees[0].balances[0]
      .available,
    null,
  );
  assert.equal(
    (await service.workspace(mgr, 'team', false)).applications.some((a) =>
      a.employee.includes('other'),
    ),
    false,
  );
  console.log(
    'Competing submissions, locked assignments and unallocated leave passed',
  );
  await client.$disconnect();
  await server.stop();
  await db.close();
  process.exit(0);
} catch (e) {
  console.error(e.message, e.stack?.slice(-600));
  process.exit(1);
}
