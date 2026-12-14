// Local-only fixture. All business records are created in one transaction.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Access } from '../dist/modules/people/access.js';
import { LeaveService } from '../dist/modules/people/leave.service.js';
import { DocumentsService } from '../dist/modules/people/documents.service.js';
import { Storage } from '../dist/modules/people/storage.js';

const url = new URL(
  parseEnv(readFileSync('.env.migrate', 'utf8')).MIGRATION_DATABASE_URL,
);
const runtime = parseEnv(readFileSync('.env.runtime', 'utf8'));
if (
  !['localhost', '127.0.0.1'].includes(url.hostname) ||
  url.pathname !== '/humora_dev' ||
  runtime.NODE_ENV === 'production' ||
  process.env.NODE_ENV === 'production'
)
  throw Error('Use a local humora_dev database only.');
if (runtime.PRIVATE_STORAGE_DIR)
  process.env.PRIVATE_STORAGE_DIR = runtime.PRIVATE_STORAGE_DIR;
const inbox = process.env.DEMO_INBOX;
if (inbox && !/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]+$/i.test(inbox))
  throw Error('Choose a mailbox supporting plus aliases.');
const slug = inbox ? 'northstar-live-demo' : 'northstar-demo';
const client = new PrismaClient({
  adapter: new PrismaPg({ connectionString: url.href }),
});
const now = new Date(),
  day = (n) => new Date(+now + n * 86400000).toISOString().slice(0, 10);

function certificate() {
  const text =
    'BT /F1 18 Tf 60 720 Td (Northstar Studio - Fictional training certificate) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return {
    originalname: 'training.pdf',
    mimetype: 'application/pdf',
    buffer: Buffer.from(
      pdf +
        xref +
        'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
        pdf.length +
        '\n%%EOF',
    ),
  };
}
async function seed(tx) {
  if (await tx.tenant.findUnique({ where: { slug } })) {
    console.log(slug + ' already exists. No changes.');
    return;
  }
  const name = 'Northstar Studio (Demo)';
  const { id: tenantId } = await tx.tenant.create({
    data: { slug, status: 'ACTIVE', name },
  });
  await tx.tenantProfile.create({ data: { tenantId, displayName: name } });
  const teams = [];
  for (const [code, city, team, title] of [
    ['W', 'West Studio', 'Design', 'Designer'],
    ['E', 'East Studio', 'Operations', 'Coordinator'],
  ]) {
    const branch = await tx.branch.create({
      data: { tenantId, code, name: city },
    });
    const department = await tx.department.create({
      data: { tenantId, name: team, code },
    });
    const designation = await tx.designation.create({
      data: { tenantId, name: title, code },
    });
    teams.push({
      branchId: branch.id,
      departmentId: department.id,
      designationId: designation.id,
    });
  }
  await tx.holiday.create({
    data: {
      tenantId,
      name: 'Studio day',
      date: new Date(day(15)),
      allBranches: true,
    },
  });
  const staff = [];
  async function person(alias, firstName, lastName, role, team, managerId) {
    const email = inbox
      ? inbox.replace('@', '+northstar-' + alias + '@')
      : alias + '@northstar.example.invalid';
    if (await tx.user.findUnique({ where: { email } }))
      throw Error(
        'An email is already used. Existing accounts cannot be reused.',
      );
    const user = await tx.user.create({
      data: { email, name: firstName + ' ' + lastName },
    });
    const { id: membershipId } = await tx.tenantMembership.create({
      data: { tenantId, userId: user.id, status: 'ACTIVE' },
    });
    const { id: roleId } = await tx.tenantRole.findFirstOrThrow({
      where: { tenantId, isSystem: true, code: role },
    });
    const grant = { tenantId, membershipId, assignedByUserId: user.id };
    await tx.tenantMembershipRole.create({ data: { ...grant, roleId } });
    await tx.tenantMembershipBranch.create({
      data: { ...grant, branchId: team.branchId },
    });
    const { id } = await tx.employee.create({
      data: {
        tenantId,
        ...team,
        code: 'NS00' + (staff.length + 1),
        membershipId,
        managerId,
        firstName,
        lastName,
        status: 'Active',
        profile: { officialEmail: email, mobile: '0000000000' },
        portalEmail: email,
        joiningDate: new Date('2024-01-01'),
        revision: 1,
      },
    });
    const actor = {
      scope: 'TENANT',
      tenantId,
      membershipId,
      userId: user.id,
      id,
    };
    staff.push(actor);
    return actor;
  }
  const admin = await person('admin', 'Aria', 'Lane', 'TENANT_ADMIN', teams[1]);
  const hr = await person('hr', 'Mira', 'Vale', 'HR_ADMIN', teams[1], admin.id);
  const manager = await person('manager', 'Ellis', 'Ray', 'MANAGER', teams[0]);
  const employee = await person(
    'employee',
    'Sam',
    'Quinn',
    'EMPLOYEE',
    teams[0],
    manager.id,
  );
  const teammate = await person(
    'teammate',
    'Noa',
    'Reed',
    'EMPLOYEE',
    teams[0],
    manager.id,
  );
  await tx.employee.update({
    where: { id: manager.id },
    data: { headsDepartmentId: teams[0].departmentId },
  });
  const db = {
    withTenant: async (id, fn) => {
      if (id !== tenantId) throw Error('Unexpected tenant');
      return fn(tx);
    },
  };
  const access = new Access(db, {
    context: async (p) => ({
      permissions: (
        await tx.tenantRolePermission.findMany({
          where: {
            tenantId,
            role: { memberships: { some: { membershipId: p.membershipId } } },
          },
        })
      ).map((row) => row.permissionCode),
    }),
  });
  const storage = new Storage(db),
    leave = new LeaveService(access, storage),
    docs = new DocumentsService(access, storage);
  const type = await leave.saveType(hr, {
    name: 'Annual leave',
    code: 'AL',
    paid: true,
    active: true,
    allocated: true,
    description: '',
  });
  const rule = {
    typeId: type.id,
    annual: '18',
    frequency: 'Annual',
    rounding: 'Exact',
    threshold: 50,
    min: '0.5',
    max: '10',
    advance: 0,
    back: 0,
    full: true,
    half: true,
    sandwich: false,
    attachment: false,
    prorate: false,
  };
  const policy = await leave.publish(hr, {
    name: 'Studio standard',
    rules: [rule],
  });
  await leave.configure(hr, {
    month: now.getUTCMonth() + 1,
    policyId: policy.id,
  });
  await leave.workspace(hr, 'admin', true);
  const flow = {
    name: 'Manager and HR',
    kind: 'Application',
    active: true,
    isDefault: true,
    stages: [{ primary: 'Reporting manager' }, { primary: 'HR role' }],
  };
  await leave.workflows(hr, flow);
  await leave.workflows(hr, {
    ...flow,
    name: 'Cancellation review',
    kind: 'Cancellation',
    stages: [{ primary: 'HR role' }],
  });
  async function submit(actor, offset, steps) {
    const { id } = await leave.apply(
      actor,
      {
        typeId: type.id,
        start: day(offset),
        end: day(offset),
        part: 'Full',
        reason: 'Family visit',
      },
      false,
    );
    for (const [index, reviewer] of steps.entries())
      await leave.decide(reviewer, id, {
        version: index + 1,
        cancelling: false,
        action: 'Approve',
        reason: 'Coverage confirmed',
      });
  }
  await submit(teammate, 0, [manager, hr]);
  await submit(employee, 3, [manager]);
  await submit(employee, 7, []);
  const category = await docs.category(hr, {
    name: 'Training',
    description: '',
    active: true,
  });
  const doc = await docs.type(hr, {
    categoryId: category.id,
    name: 'Training certificate',
    owner: 'Employee',
    active: true,
    description: '',
    mandatory: true,
    verify: true,
    confidential: false,
    issueRequired: false,
    expiryRequired: true,
  });
  for (const [owner, expiry] of [
    [employee, 12],
    [teammate, -2],
  ]) {
    const file = await docs.upload(
      hr,
      { employeeId: owner.id, typeId: doc.id, expiry: day(expiry) },
      certificate(),
    );
    const version = await tx.documentVersion.findFirstOrThrow({
      where: { tenantId, documentId: file.id },
    });
    if (owner === employee)
      await docs.decision(admin, file.id, {
        versionId: version.id,
        action: 'Verify',
      });
  }
}
try {
  await client.$transaction(seed, { timeout: 30000 });
  console.log('Demo tenant ' + slug + '. No mail sent.');
} finally {
  await client.$disconnect();
}
