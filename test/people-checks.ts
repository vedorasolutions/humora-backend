import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { Pool } from 'pg';
import { randomBytes } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DatabaseService } from '../src/database/database.service.js';

export async function verifyPeople(
  server: App,
  cookie: string,
  db: DatabaseService,
  pool: Pool,
  tenantId: string,
  otherTenant: string,
  foreignBranch: string,
  email: string,
  login: () => Promise<string>,
) {
  const api = request(server),
    people = '/api/v1/employees',
    docs = '/api/v1/documents';
  const get = (url: string) => api.get(url).set('Cookie', cookie);
  const post = (url: string, data: object) =>
    api.post(url).set('Cookie', cookie).send(data);
  const previous = process.env.EMPLOYEE_ENCRYPTION_KEY;
  process.env.EMPLOYEE_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  try {
    await api.get(people).expect(401);
    const branchId: string = (
      await post('/api/v1/tenant-admin/branches', {
        name: 'West',
        code: 'west',
      }).expect(201)
    ).body.id;
    const departmentId: string = (
      await post('/api/v1/organization/departments', {
        name: 'Sales',
        code: 'sales',
        active: true,
      }).expect(201)
    ).body.id;
    const form = {
      branchId,
      departmentId,
      firstName: 'June',
      mobile: '9876543210',
      joiningDate: '2020-01-01',
    };
    const boss: string = (
      await post(people, {
        payload: JSON.stringify({ ...form, code: 'boss' }),
      }).expect(201)
    ).body.id;
    const head = people + '/departments/' + departmentId + '/head';
    await api
      .put(head)
      .set('Cookie', cookie)
      .send({ employeeId: boss })
      .expect(200);
    await post(people + '/' + boss + '/status', { status: 'Inactive' }).expect(
      409,
    );
    const future = await post(people, {
      payload: JSON.stringify({
        ...form,
        joiningDate: '2099-01-01',
        firstName: 'Future',
      }),
    }).expect(201);
    await api
      .put(head)
      .set('Cookie', cookie)
      .send({ employeeId: future.body.id })
      .expect(400);
    await post(people + '/' + future.body.id + '/invite', {}).expect(400);
    await post(people, {
      payload: JSON.stringify({ ...form, code: 'BOSS' }),
    }).expect(409);
    await post(people, {
      payload: JSON.stringify({ ...form, branchId: foreignBranch }),
    }).expect(400);
    const create = await post(people, {
      payload: JSON.stringify({
        ...form,
        managerId: boss,
        firstName: 'May',
        accountNumber: '123456789',
        officialEmail: email,
        invite: 'yes',
      }),
    }).expect(201);
    expect(create.body.inviteFailed).toBeUndefined();
    const id: string = create.body.id;
    const employeeCookie = await login();
    await api.get(people).set('Cookie', employeeCookie).expect(403);
    await api.get(docs).set('Cookie', employeeCookie).expect(403);
    expect((await get(people).expect(200)).body).toHaveLength(3);
    await get(people + '/export')
      .expect(200)
      .expect('Content-Type', /text\/csv/);
    expect(
      (await get(people + '/' + id).expect(200)).body.masked.accountNumber,
    ).toBe('••••6789');
    expect(
      await db.withTenant(otherTenant, (tx) =>
        tx.employee.count({ where: { id } }),
      ),
    ).toBe(0);
    await api
      .put(people + '/' + boss)
      .set('Cookie', cookie)
      .send({
        payload: JSON.stringify({ ...form, revision: '2', managerId: id }),
      })
      .expect(400);
    await post(people + '/' + boss + '/status', { status: 'Inactive' }).expect(
      409,
    );
    await api
      .put(people + '/' + id)
      .set('Cookie', cookie)
      .send({
        payload: JSON.stringify({
          ...form,
          firstName: 'Mary',
          revision: '2',
          managerId: boss,
        }),
      })
      .expect(200);
    const common = { active: true, name: 'Proof', description: '' };
    const categoryId: string = (
      await post(docs + '/categories', common).expect(201)
    ).body.id;
    const typeId: string = (
      await post(docs + '/types', {
        ...common,
        categoryId,
        owner: 'Employee',
        verify: true,
        confidential: true,
        mandatory: true,
        issueRequired: false,
        expiryRequired: false,
      }).expect(201)
    ).body.id;
    const upload = (file: string, ref?: string) =>
      api
        .post(docs)
        .set('Cookie', cookie)
        .field('typeId', typeId)
        .field('employeeId', id)
        .field(ref ? 'documentId' : 'issue', ref || '2021-01-01')
        .attach('file', Buffer.from(file), 'proof.pdf');
    await upload('invalid').expect(400);
    const pdf = '%PDF-1.4\n%%EOF';
    const documentId: string = (await upload(pdf).expect(201)).body.id;
    await upload(pdf, documentId).expect(201);
    const versions: { id: string; status: string }[] = (
      await get(docs + '?employeeId=' + id).expect(200)
    ).body.rows[0].versions;
    expect(versions).toHaveLength(2);
    expect(versions[0].status).toBe('Pending');
    await post(docs + '/' + documentId + '/decision', {
      versionId: versions[0].id,
      action: 'Verify',
    }).expect(403);
    const url = docs + '/' + documentId + '/versions/' + versions[0].id;
    await get(url)
      .expect(200)
      .expect('content-disposition', /attachment/);
    await get(url + '?preview=1')
      .expect(200)
      .expect('content-disposition', /inline/);
    // Give the isolated fixture's employee role branch-scoped document review rights.
    const grant = async (code: string) =>
      pool.query(
        "INSERT INTO tenant_role_permissions(tenant_id,role_id,permission_code,permission_scope,created_at) SELECT tenant_id,id,$2,'TENANT',now() FROM tenant_roles WHERE tenant_id=$1 AND code='EMPLOYEE'",
        [tenantId, 'tenant.documents.' + code],
      );
    await grant('read');
    await grant('verify');
    await api.get(url).set('Cookie', employeeCookie).expect(404);
    await grant('confidential');
    await api
      .post(docs + '/' + documentId + '/decision')
      .set('Cookie', employeeCookie)
      .send({ versionId: versions[0].id, action: 'Verify' })
      .expect(403);
    const orgType = await post(docs + '/types', {
      ...common,
      name: 'Policy',
      categoryId,
      owner: 'Organization',
      verify: true,
      confidential: false,
      mandatory: false,
      issueRequired: true,
      expiryRequired: true,
    }).expect(201);
    const orgFile = (ref?: string) => {
      const req = api
        .post(docs)
        .set('Cookie', cookie)
        .field('typeId', String(orgType.body.id))
        .field('branches', branchId)
        .field('issue', '2024-01-01')
        .field('expiry', '2027-01-01');
      if (ref) req.field('documentId', ref);
      return req.attach('file', Buffer.from(pdf), 'policy.pdf');
    };
    const orgId: string = (await orgFile().expect(201)).body.id;
    const latest = async () =>
      (await api.get(docs).set('Cookie', employeeCookie).expect(200)).body
        .rows[0].versions[0] as { id: string; status: string };
    const orgAction = docs + '/' + orgId + '/decision';
    await api
      .post(orgAction)
      .set('Cookie', employeeCookie)
      .send({ versionId: (await latest()).id, action: 'Verify' })
      .expect(201);
    expect((await latest()).status).toBe('Verified');
    await orgFile(orgId).expect(201);
    const replacement = await latest();
    expect(replacement.status).toBe('Pending');
    await api
      .post(orgAction)
      .set('Cookie', employeeCookie)
      .send({
        versionId: replacement.id,
        action: 'Reject',
        rejection: 'Incomplete',
      })
      .expect(201);
    for (const action of ['Archive', 'Restore'])
      await post(orgAction, { action, versionId: replacement.id }).expect(201);
    await post(people + '/' + id + '/status', {
      status: 'Notice Period',
      lastWorkingDate: '2099-01-01',
    }).expect(201);
    await post(people + '/' + id + '/status', { status: 'Active' }).expect(201);
    await post(people + '/' + id + '/status', {
      status: 'Separated',
      separationType: 'Resignation',
      lastWorkingDate: '2021-01-01',
    }).expect(201);
    await api.get(people).set('Cookie', employeeCookie).expect(401);
  } finally {
    if (previous) process.env.EMPLOYEE_ENCRYPTION_KEY = previous;
    else delete process.env.EMPLOYEE_ENCRYPTION_KEY;
    const files = await pool.query<{ id: string }>(
      'DELETE FROM document_versions WHERE tenant_id=$1 RETURNING id',
      [tenantId],
    );
    for (const { id } of files.rows)
      await unlink(
        resolve(process.env.PRIVATE_STORAGE_DIR || '.private', tenantId, id),
      );
    for (const table of [
      'document_branches',
      'documents',
      'document_types',
      'document_categories',
      'employment_events',
      'employees',
      'departments',
    ])
      await pool.query('DELETE FROM ' + table + ' WHERE tenant_id=$1', [
        tenantId,
      ]);
  }
}
