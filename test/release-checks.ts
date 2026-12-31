import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { unlink } from 'node:fs/promises';
import type { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';

export async function verifyRelease(
  server: App,
  admin: string,
  platform: string,
  headers: Record<string, string>,
  tenant: string,
  pool: Pool,
  login: (email: string) => Promise<string>,
) {
  const api = request(server);
  const get = (cookie: string, path: string) =>
    api.get('/api/v1/' + path).set('Cookie', cookie);
  const post = (cookie: string, path: string, body: object) =>
    api
      .post('/api/v1/' + path)
      .set('Cookie', cookie)
      .send(body);
  const manage = (path: string, body: object) =>
    post(platform, path, body).set(headers);
  const address = () => randomUUID() + '@example.invalid';
  try {
    await get(platform, 'reports/register').expect(403);
    await get(platform, 'self-service')
      .set(headers)
      .expect(200, { linked: false });
    await get(platform, 'reports/register?csv=1').set(headers).expect(200);
    await api.get('/api/v1/reports/register?csv=1').expect(401);
    const branchId: string = (
      await manage('tenant-admin/branches', {
        name: 'Central',
        code: 'CEN',
      }).expect(201)
    ).body.id;
    const departmentId: string = (
      await manage('organization/departments', {
        name: 'Research',
        code: 'RD',
        active: true,
      }).expect(201)
    ).body.id;
    const hrEmail = address();
    const invite = await manage('tenant-admin/invitations', {
      name: 'HR reviewer',
      email: hrEmail,
      branchIds: [branchId],
    }).expect(201);
    const hr = await login(hrEmail);
    const roles = (await get(admin, 'tenant-admin/roles').expect(200)).body as {
      code: string;
      id: string;
    }[];
    await api
      .put(
        '/api/v1/tenant-admin/members/' + invite.body.membershipId + '/roles',
      )
      .set('Cookie', platform)
      .set(headers)
      .send({ roleIds: [roles.find((r) => r.code === 'HR_ADMIN')!.id] })
      .expect(200);
    const hire = async (firstName: string, managerId?: string) => {
      const email = address();
      const created = await post(hr, 'employees', {
        payload: JSON.stringify({
          firstName,
          managerId,
          branchId,
          departmentId,
          joiningDate: '2020-01-01',
          mobile: '0000000000',
          officialEmail: email,
          invite: 'yes',
        }),
      }).expect(201);
      expect(created.body.inviteFailed).toBeUndefined();
      return { id: created.body.id as string, cookie: await login(email) };
    };
    const manager = await hire('Taylor');
    const { cookie: emp, id } = await hire('Riley', manager.id);
    await get(emp, 'reports/register?csv=1').expect(403);
    await get(manager.cookie, 'reports/history').expect(403);
    const common = { active: true, description: '', name: 'Qualification' };
    const categoryId: string = (
      await post(hr, 'documents/categories', common).expect(201)
    ).body.id;
    const docType = await post(hr, 'documents/types', {
      ...common,
      owner: 'Employee',
      categoryId,
      verify: true,
      confidential: false,
      mandatory: true,
      issueRequired: false,
      expiryRequired: false,
    }).expect(201);
    const file = await api
      .post('/api/v1/documents')
      .set('Cookie', hr)
      .field('typeId', String(docType.body.id))
      .field('employeeId', id)
      .field('expiry', '2021-01-01')
      .attach('file', Buffer.from('%PDF-1.4\n%%EOF'), 'record.pdf')
      .expect(201);
    const versionId: string = (
      await get(platform, 'documents?employeeId=' + id)
        .set(headers)
        .expect(200)
    ).body.rows[0].versions[0].id;
    await manage('documents/' + file.body.id + '/decision', {
      action: 'Verify',
      versionId,
    }).expect(201);
    const profile = await get(emp, 'self-service').expect(200);
    expect(profile.body.employee.id).toBe(id);
    await api
      .put('/api/v1/self-service')
      .set('Cookie', emp)
      .send({
        payload: JSON.stringify({
          preferredName: 'Ray',
          revision: String(profile.body.employee.revision),
        }),
      })
      .expect(200);
    expect(
      (await get(emp, 'self-service')).body.employee.profile.preferredName,
    ).toBe('Ray');
    const typeId: string = (
      await post(hr, 'leave/types', {
        name: 'Annual',
        code: 'AL',
        paid: true,
        active: true,
        allocated: true,
        description: '',
      }).expect(201)
    ).body.id;
    const targetTypeId = (
      await post(hr, 'leave/types', {
        name: 'Converted leave',
        code: 'CONV',
        paid: true,
        active: true,
        allocated: true,
        description: '',
      }).expect(201)
    ).body.id as string;
    const earnedTypeId = (
      await post(hr, 'leave/types', {
        name: 'Earned service leave',
        code: 'ESL',
        paid: true,
        active: true,
        allocated: true,
        description: '',
      }).expect(201)
    ).body.id as string;
    const rule = {
      typeId,
      annual: '12',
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
    const policy = await manage('leave/policies', {
      name: 'Regular',
      rules: [
        {
          ...rule,
          conversionTargetId: targetTypeId,
          conversionSourceQuantity: '2',
          conversionTargetQuantity: '1',
          conversionMaximum: '4',
          conversionEmployeeAllowed: true,
          conversionHrAllowed: true,
          conversionApproval: [{ primary: 'HR role' }],
        },
        { ...rule, typeId: targetTypeId, annual: '0', frequency: 'Manual' },
        {
          ...rule,
          typeId: earnedTypeId,
          annual: '4',
          frequency: 'Service duration',
          earningThreshold: '3',
          earningQuantity: '1',
          proportional: false,
          includeHoliday: false,
          includeWeeklyOff: false,
          accrualApproval: [{ primary: 'HR role' }],
        },
      ],
    }).expect(201);
    await post(
      admin,
      'leave/policies/' + policy.body.id + '/approve',
      {},
    ).expect(201);
    await post(hr, 'leave/assignments', {
      month: 1,
      policyId: policy.body.id,
    }).expect(201);
    await manage('leave/workflows/save', {
      name: 'Team review',
      kind: 'Application',
      active: true,
      isDefault: true,
      stages: [{ primary: 'Reporting manager' }, { primary: 'HR role' }],
    }).expect(201);
    const self = async () =>
      (await post(emp, 'leave/workspace/self', { sync: true }).expect(201))
        .body as {
        today: string;
        employees: {
          balances: {
            type: { id: string };
            reserved: string;
            used: string;
            available: string;
          }[];
        }[];
        applications: { status: string }[];
      };
    const balance = async () =>
      (await self()).employees[0].balances.find(
        (row) => row.type.id === typeId,
      )!;
    const today = (await self()).today.slice(0, 10);
    const submit = async () =>
      (
        await post(emp, 'leave/applications', {
          start: today,
          end: today,
          part: 'Full',
          typeId,
          reason: 'Private reason',
        }).expect(201)
      ).body.id as string;
    const act = (
      app: string,
      cookie: string,
      version: number,
      action = 'Approve',
      cancelling = false,
    ) =>
      post(cookie, 'leave/applications/' + app + '/decision', {
        action,
        version,
        cancelling,
        reason: 'Review',
      });
    const report = async (name: string) =>
      (await get(hr, 'reports/' + name).expect(200)).body as {
        rows: Record<string, unknown>[];
        count: number;
      };
    expect((await balance()).available).toBe('12');
    expect(
      (await self()).employees[0].balances.find(
        (row) => row.type.id === earnedTypeId,
      )?.available,
    ).toBe('0');
    const accrual = (
      await get(emp, 'leave/accrual-requests').expect(200)
    ).body.find(
      (row: { type: { id: string } }) => row.type.id === earnedTypeId,
    );
    expect(accrual.status).toBe('Pending');
    await post(emp, 'leave/accrual-requests/' + accrual.id + '/decision', {
      action: 'Approve',
      stage: 0,
    }).expect(403);
    await post(hr, 'leave/accrual-requests/' + accrual.id + '/decision', {
      action: 'Approve',
      stage: 0,
    }).expect(201);
    expect(
      (await self()).employees[0].balances.find(
        (row) => row.type.id === earnedTypeId,
      )?.available,
    ).toBe('4');
    const app = await submit();
    expect((await balance()).reserved).toBe('1');
    expect((await report('pending')).count).toBe(1);
    await act(app, platform, 1).set(headers).expect(403);
    await act(app, hr, 1).expect(403);
    expect(
      (await post(manager.cookie, 'leave/workspace/inbox', {})).body
        .applications[0].id,
    ).toBe(app);
    await act(app, manager.cookie, 1).expect(201);
    expect((await balance()).used).toBe('0');
    await act(app, platform, 2).set(headers).expect(403);
    const race = await Promise.all([act(app, hr, 2), act(app, hr, 2)]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await balance()).used).toBe('1');
    expect((await self()).applications[0].status).toBe('Approved');
    expect((await report('away')).count).toBe(1);
    expect((await report('utilization')).rows[0].Used).toBe(1);
    await act(app, emp, 3, 'Request cancellation').expect(201);
    expect((await report('away')).count).toBe(1);
    await act(app, hr, 4, 'Approve', true).expect(201);
    expect((await balance()).available).toBe('12');
    expect((await report('away')).count).toBe(0);
    await act(await submit(), emp, 1, 'Withdraw').expect(201);
    await act(await submit(), manager.cookie, 1, 'Reject').expect(201);
    expect((await balance()).reserved).toBe('0');
    const decisions = await report('history');
    expect(decisions.count).toBe(4);
    expect(
      decisions.rows.find((r) => r.Status === 'Approve stage')?.Stage,
    ).toBe(1);
    expect(decisions.rows.find((r) => r.Status === 'Approve')?.Stage).toBe(2);
    expect((await report('missing')).count).toBe(1);
    expect((await report('expiry')).count).toBe(1);
    expect((await report('verification')).rows[0].Status).toBe('Verified');
    for (const name of [
      'register',
      'headcount',
      'departments',
      'branches',
      'statuses',
      'movements',
      'balances',
      'documents',
      'unassigned',
      'applications',
    ]) {
      const result = await report(name);
      expect(JSON.stringify(result)).not.toMatch(
        /Private reason|officialEmail|mobile|accountNumber|record.pdf/,
      );
    }
    const csv = await get(hr, 'reports/register?search=Riley&csv=1').expect(
      200,
    );
    expect(csv.text).toContain('Riley');
    expect(csv.text).not.toContain('Taylor');
    await manage('leave/workflows/save', {
      name: 'Administrative review',
      kind: 'Application',
      active: true,
      isDefault: true,
      stages: [{ primary: 'Tenant Admin' }],
    }).expect(201);
    await act(await submit(), platform, 1, 'Reject')
      .set(headers)
      .expect(201);
    expect((await balance()).reserved).toBe('0');
    const conversion = (
      await post(emp, 'leave/conversions', {
        sourceTypeId: typeId,
        amount: '2',
        reason: 'Convert balance',
      }).expect(201)
    ).body;
    expect((await balance()).available).toBe('10');
    await post(emp, 'leave/conversions/' + conversion.id + '/decision', {
      action: 'Approve',
      stage: 0,
    }).expect(403);
    await post(hr, 'leave/conversions/' + conversion.id + '/decision', {
      action: 'Approve',
      stage: 0,
    }).expect(201);
    expect((await balance()).reserved).toBe('0');
    expect((await balance()).available).toBe('10');
    expect(
      (await self()).employees[0].balances.find(
        (row) => row.type.id === targetTypeId,
      )?.available,
    ).toBe('1');
    // Change the same reviewer to branch-only HR and recheck both report paths.
    const outside = await manage('tenant-admin/branches', {
      name: 'Satellite',
      code: 'SAT',
    }).expect(201);
    await manage('employees', {
      payload: JSON.stringify({
        branchId: outside.body.id,
        firstName: 'Outside',
        mobile: '0000000000',
        joiningDate: '2020-01-01',
      }),
    }).expect(201);
    expect((await report('register')).count).toBe(3);
    const scoped = await manage('tenant-admin/roles', {
      code: 'BRANCH_HR',
      name: 'Local HR',
      permissionCodes: ['tenant.employees.read'],
    }).expect(201);
    await api
      .put(
        '/api/v1/tenant-admin/members/' + invite.body.membershipId + '/roles',
      )
      .set('Cookie', admin)
      .send({ roleIds: [scoped.body.id] })
      .expect(200);
    expect((await report('register')).count).toBe(2);
    await get(hr, 'reports/register?csv=1').expect(403);
    for (const name of ['documents', 'balances', 'pending'])
      await get(hr, 'reports/' + name).expect(403);
    await api
      .patch('/api/v1/tenant-admin/roles/' + scoped.body.id + '/permissions')
      .set('Cookie', admin)
      .send({
        permissionCodes: ['tenant.employees.read', 'tenant.employees.export'],
      })
      .expect(200);
    const restricted = await get(hr, 'reports/register?csv=1').expect(200);
    expect(restricted.text).toContain('Riley');
    expect(restricted.text).not.toContain('Outside');
    expect((await report('register?Branch=Satellite')).count).toBe(0);
  } finally {
    const files = await pool.query<{ id: string }>(
      'DELETE FROM document_versions WHERE tenant_id=$1 RETURNING id',
      [tenant],
    );
    for (const f of files.rows)
      await unlink(
        resolve(process.env.PRIVATE_STORAGE_DIR || '.private', tenant, f.id),
      );
    for (const table of [
      'leave_event',
      'leave_slot',
      'leave_entry',
      'leave_accrual_event',
      'leave_accrual_request',
      'leave_conversion_event',
      'leave_conversion',
      'leave_application',
      'leave_assignment',
      'leave_config',
      'leave_rule',
      'leave_policy',
      'leave_type',
      'leave_workflow',
      'documents',
      'document_types',
      'document_categories',
      'employment_events',
      'employees',
      'departments',
    ])
      await pool.query('DELETE FROM ' + table + ' WHERE tenant_id=$1', [
        tenant,
      ]);
  }
}
