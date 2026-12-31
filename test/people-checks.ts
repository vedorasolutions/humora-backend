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
    const formSettings = people + '/form-settings';
    await api
      .put(formSettings)
      .set('Cookie', cookie)
      .send({
        fields: {
          code: { label: 'Employee Code', required: false, visible: false },
        },
      })
      .expect(400);
    await api
      .put(formSettings)
      .set('Cookie', cookie)
      .send({
        fields: {
          lastName: { label: 'Family name', required: true, visible: true },
        },
      })
      .expect(200);
    expect((await get(formSettings).expect(200)).body.fields.lastName).toEqual({
      label: 'Family name',
      required: true,
      visible: true,
    });
    await post(people, { payload: JSON.stringify(form) }).expect(400);
    await api
      .put(formSettings)
      .set('Cookie', cookie)
      .send({
        fields: {
          lastName: { label: 'Family name', required: false, visible: false },
        },
      })
      .expect(200);
    const codeSettings = people + '/code-settings';
    await api
      .put(codeSettings)
      .set('Cookie', cookie)
      .send({ prefix: 'hr-', suffix: '-in', startingNumber: 1001, digits: 5 })
      .expect(200)
      .expect((response) => {
        expect(response.body.preview).toBe('HR-01001-IN');
      });
    expect((await get(people + '/code-preview').expect(200)).body.preview).toBe(
      'HR-01001-IN',
    );
    const boss: string = (
      await post(people, {
        payload: JSON.stringify(form),
      }).expect(201)
    ).body.id;
    expect((await get(people + '/' + boss).expect(200)).body.code).toBe(
      'HR-01001-IN',
    );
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
    expect(
      (await get(people + '/' + future.body.id).expect(200)).body.code,
    ).toBe('HR-01002-IN');
    await api
      .put(head)
      .set('Cookie', cookie)
      .send({ employeeId: future.body.id })
      .expect(400);
    await post(people + '/' + future.body.id + '/invite', {}).expect(400);
    await post(people, {
      payload: JSON.stringify({ ...form, code: 'HR-01001-IN' }),
    }).expect(400);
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
    const portal = '/api/v1/self-service';
    const mine = (path = '') =>
      api.get(portal + path).set('Cookie', employeeCookie);
    await api.get(portal).expect(401);
    expect((await get(portal).expect(200)).body).toEqual({ linked: false });
    const self = await mine().expect(200);
    expect(self.body.employee.id).toBe(id);
    expect(self.body.employee.masked.accountNumber).toBe('••••6789');
    expect(self.body.employee.secrets).toBeUndefined();
    for (const field of [
      'employeeId',
      'managerId',
      'officialEmail',
      'status',
      'role',
      'accountNumber',
      'firstName',
      'branchId',
    ]) {
      await api
        .put(portal)
        .set('Cookie', employeeCookie)
        .send({ payload: JSON.stringify({ [field]: boss, revision: '2' }) })
        .expect(400);
    }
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
    await mine(
      '/documents/company/' + orgId + '/versions/' + (await latest()).id,
    ).expect(200);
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
    const edit = {
      revision: '3',
      personalEmail: 'updated@example.invalid',
      preferredName: 'Mae',
      education: '["BA"]',
    };
    await api
      .put(portal)
      .set('Cookie', employeeCookie)
      .field('payload', JSON.stringify(edit))
      .attach(
        'file',
        Buffer.from('ffd8ffe000104a464946ffd9', 'hex'),
        'photo.jpg',
      )
      .expect(200);
    await mine('/photo').expect(200);
    expect((await mine().expect(200)).body.employee.profile).toMatchObject({
      preferredName: 'Mae',
      personalEmail: edit.personalEmail,
    });
    expect(
      (
        await api
          .get('/api/v1/auth/get-session')
          .set('Cookie', employeeCookie)
          .expect(200)
      ).body.user.email,
    ).toBe(email);
    const report: string = (
      await post(people, {
        payload: JSON.stringify({
          ...form,
          firstName: 'Report',
          managerId: id,
          pan: 'ABCDE1234Z',
        }),
      }).expect(201)
    ).body.id;
    const team = '/team/' + report;
    expect(
      (await mine('/team').expect(200)).body.rows.map(
        (r: { id: string }) => r.id,
      ),
    ).toEqual([report]);
    const view = await mine(team).expect(200);
    expect(Object.keys(view.body).sort()).toEqual([
      'branch',
      'canViewDocuments',
      'code',
      'department',
      'designation',
      'employmentType',
      'firstName',
      'id',
      'joiningDate',
      'lastName',
      'photo',
      'status',
    ]);
    await mine('/team/' + boss).expect(404);
    await mine(team + '/documents').expect(403);
    const own = '/documents/mine';
    expect((await mine(own).expect(200)).body.rows).toHaveLength(0);
    await mine(own + '/' + documentId + '/versions/' + versions[0].id).expect(
      404,
    );
    const publicType = await post(docs + '/types', {
      ...common,
      name: 'Certificate',
      categoryId,
      owner: 'Employee',
      verify: true,
      confidential: false,
      mandatory: true,
      issueRequired: false,
      expiryRequired: false,
    }).expect(201);
    const sendFile = () =>
      api
        .post(portal + own)
        .set('Cookie', employeeCookie)
        .field('typeId', String(publicType.body.id));
    await sendFile()
      .field('employeeId', boss)
      .attach('file', Buffer.from(pdf), 'cv.pdf')
      .expect(400);
    const myDoc: string = (
      await sendFile().attach('file', Buffer.from(pdf), 'cv.pdf').expect(201)
    ).body.id;
    await sendFile()
      .field('documentId', myDoc)
      .attach('file', Buffer.from(pdf), 'cv2.pdf')
      .expect(201);
    const myVersion = (await mine(own).expect(200)).body.rows[0]
      .versions[0] as { id: string; version: number };
    expect(myVersion.version).toBe(2);
    await mine(own + '/' + myDoc + '/versions/' + myVersion.id).expect(200);
    const otherDoc: string = (
      await api
        .post(docs)
        .set('Cookie', cookie)
        .field('employeeId', report)
        .field('typeId', String(publicType.body.id))
        .attach('file', Buffer.from(pdf), 'report.pdf')
        .expect(201)
    ).body.id;
    const otherVersion: string = (await get(docs + '?employeeId=' + report))
      .body.rows[0].versions[0].id;
    const otherPath = '/' + otherDoc + '/versions/' + otherVersion;
    await mine(own + otherPath).expect(404);
    await sendFile()
      .field('documentId', otherDoc)
      .attach('file', Buffer.from(pdf), 'cv.pdf')
      .expect(404);
    const manager = await pool.query<{
      role_id: string;
      membership_id: string;
    }>(
      `INSERT INTO tenant_membership_roles(tenant_id,membership_id,role_id,assigned_by_user_id,assigned_at)
       SELECT e.tenant_id,e.membership_id,r.id,m.user_id,now()
       FROM employees e JOIN tenant_roles r ON r.tenant_id=e.tenant_id
       JOIN tenant_memberships m ON m.tenant_id=e.tenant_id AND m.id=e.membership_id
       WHERE e.tenant_id=$1 AND e.id=$2 AND r.code='MANAGER'
       RETURNING role_id,membership_id`,
      [tenantId, id],
    );
    await mine(team + '/documents' + otherPath).expect(404);
    await api
      .post(docs + '/' + otherDoc + '/decision')
      .set('Cookie', employeeCookie)
      .send({ versionId: otherVersion, action: 'Verify' })
      .expect(201);
    // The built-in Manager can only read the direct report's verified file.
    await pool.query(
      "DELETE FROM tenant_role_permissions p USING tenant_roles r WHERE r.tenant_id=$1 AND r.code='EMPLOYEE' AND p.tenant_id=r.tenant_id AND p.role_id=r.id AND p.permission_code LIKE 'tenant.documents.%'",
      [tenantId],
    );
    await api.get(docs).set('Cookie', employeeCookie).expect(403);
    await mine(team + '/documents' + otherPath).expect(200);
    await api
      .put(people + '/' + report)
      .set('Cookie', cookie)
      .send({
        payload: JSON.stringify({ ...form, managerId: boss, revision: '1' }),
      })
      .expect(200);
    await mine(team).expect(404);
    await mine(team + '/documents' + otherPath).expect(404);
    await pool.query(
      'DELETE FROM tenant_membership_roles WHERE tenant_id=$1 AND membership_id=$2 AND role_id=$3',
      [tenantId, manager.rows[0].membership_id, manager.rows[0].role_id],
    );
    expect((await mine('/team')).body.rows).toHaveLength(0);
    const otherBranch: string = (
      await post('/api/v1/tenant-admin/branches', {
        name: 'South',
        code: 'south',
      }).expect(201)
    ).body.id;
    for (const b of [branchId, otherBranch])
      await post('/api/v1/organization/holidays', {
        name: b === branchId ? 'Local' : 'Other',
        date: b === branchId ? '2028-01-01' : '2028-01-02',
        allBranches: false,
        branchIds: [b],
      }).expect(201);
    await post('/api/v1/organization/weekly-offs', { days: [6, 7] }).expect(
      201,
    );
    await post('/api/v1/organization/weekly-offs', {
      branchId,
      days: [5],
    }).expect(201);
    const cal = (await mine().expect(200)).body.calendar[0];
    expect(cal.days).toEqual([5]);
    expect(cal.holidays).toHaveLength(1);
    expect(cal.holidays[0].name).toBe('Local');
    await api
      .post(docs)
      .set('Cookie', cookie)
      .field('typeId', String(orgType.body.id))
      .field('branches', otherBranch)
      .field('issue', '2024-01-01')
      .field('expiry', '2027-01-01')
      .attach('file', Buffer.from(pdf), 'other.pdf')
      .expect(201);
    const handout = await post(docs + '/types', {
      ...common,
      name: 'Handout',
      categoryId,
      owner: 'Organization',
      verify: false,
      confidential: false,
      mandatory: false,
      issueRequired: false,
      expiryRequired: false,
    }).expect(201);
    const hidden = await api
      .post(docs)
      .set('Cookie', cookie)
      .field('typeId', String(handout.body.id))
      .field('branches', otherBranch)
      .attach('file', Buffer.from(pdf), 'hidden.pdf')
      .expect(201);
    const hiddenVersion = (await get(docs)).body.rows.find(
      (r: { id: string }) => r.id === hidden.body.id,
    ).versions[0].id as string;
    await mine(
      '/documents/company/' + hidden.body.id + '/versions/' + hiddenVersion,
    ).expect(404);
    expect(
      (await mine('/documents/company').expect(200)).body.rows,
    ).toHaveLength(0);
    await api
      .post(docs)
      .set('Cookie', cookie)
      .field('typeId', String(handout.body.id))
      .attach('file', Buffer.from(pdf), 'global.pdf')
      .expect(201);
    expect((await mine('/documents/company')).body.rows).toHaveLength(1);
    await post(people, {
      payload: JSON.stringify({
        ...form,
        branchId: otherBranch,
        managerId: id,
      }),
    })
      .expect(201)
      .then(async (result) => {
        await mine('/team/' + result.body.id).expect(404);
        await api
          .put(people + '/' + result.body.id)
          .set('Cookie', cookie)
          .send({
            payload: JSON.stringify({
              ...form,
              branchId: otherBranch,
              revision: '1',
            }),
          })
          .expect(200);
      });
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
    await mine().expect(401);

    // Reusing an old format must skip codes already assigned to employees.
    for (const suffix of ['-ALT', '-IN'])
      await api
        .put(codeSettings)
        .set('Cookie', cookie)
        .send({ prefix: 'HR-', suffix, startingNumber: 1001, digits: 5 })
        .expect(200);
    const concurrent = await Promise.all(
      ['Concurrent one', 'Concurrent two'].map((firstName) =>
        post(people, {
          payload: JSON.stringify({ ...form, firstName }),
        }).expect(201),
      ),
    );
    const assigned = await Promise.all(
      concurrent.map((created) =>
        get(people + '/' + created.body.id).expect(200),
      ),
    );
    expect(assigned.map((response) => response.body.code).sort()).toEqual([
      'HR-01006-IN',
      'HR-01007-IN',
    ]);
    expect((await get(people + '/' + boss).expect(200)).body.code).toBe(
      'HR-01001-IN',
    );

    const designationId = (
      await post('/api/v1/organization/designations', {
        name: 'Setup Engineer',
        code: 'SETUP',
      }).expect(201)
    ).body.id;
    const employmentTypeId = (
      await post('/api/v1/organization/employment-types', {
        name: 'Setup Permanent',
        code: 'SETUP',
      }).expect(201)
    ).body.id;
    const bankId = (
      await post('/api/v1/organization/banks', {
        name: 'Setup Bank',
        code: 'SETUP',
      }).expect(201)
    ).body.id;
    const bankBranch = (
      await post('/api/v1/organization/employee-lookups/bank-branches', {
        name: 'Noida Branch',
        code: 'DEMO0000001',
        bankId,
      }).expect(201)
    ).body;
    const options = (await get(people + '/masters').expect(200)).body;
    expect(options.categoryId.length).toBeGreaterThan(0);
    expect(options.qualificationId.length).toBeGreaterThan(0);
    expect(options.bankBranchId).toContainEqual(
      expect.objectContaining({ id: bankBranch.id, bankId }),
    );
    const approvedForm = {
      ...form,
      firstName: 'Aarav',
      lastName: 'Sharma',
      setupComplete: 'yes',
      designationId,
      employmentTypeId,
      categoryId: options.categoryId[0].id,
      qualificationId: options.qualificationId.find(
        (item: { code: string }) => item.code !== 'NONE',
      ).id,
      institution: 'Example University',
      course: 'B.Tech',
      specialization: 'Computer Science',
      passingYear: '2022',
      academicScoreType: 'CGPA',
      academicScoreScale: '10',
      academicScore: '8.9',
      experienceLevel: 'Experienced',
      experienceYears: '3',
      experienceMonths: '6',
      previousEmployer: 'Example Software',
      probationPeriod: '3',
      confirmationDate: '2020-04-01',
      bankId,
      bankBranchId: bankBranch.id,
      accountHolder: 'Aarav Sharma',
      accountNumber: '00000000001',
    };
    for (const invalid of [
      { designationId: '' },
      { academicScore: '11' },
      { ifsc: 'TEST0000001' },
      { experienceMonths: '12' },
      { firstName: '123' },
    ])
      await post(people, {
        payload: JSON.stringify({ ...approvedForm, ...invalid }),
      }).expect(400);
    const approved = await post(people, {
      payload: JSON.stringify(approvedForm),
    }).expect(201);
    const detail = (await get(people + '/' + approved.body.id).expect(200))
      .body;
    expect(detail.profile).toMatchObject({
      categoryId: approvedForm.categoryId,
      qualificationId: approvedForm.qualificationId,
      experienceYears: '3',
      experienceMonths: '6',
      bankBranchId: bankBranch.id,
    });
    expect(detail.bankBranch.name).toBe('Noida Branch');
    expect(detail.masked.ifsc).toBe('••••0001');
    await api
      .delete(
        '/api/v1/organization/employee-lookups/bank-branches/' + bankBranch.id,
      )
      .set('Cookie', cookie)
      .expect(409);
    const deletedId = concurrent[0].body.id;
    await api
      .delete(people + '/' + deletedId)
      .set('Cookie', cookie)
      .expect(200);
    await get(people + '/' + deletedId).expect(404);
    await api
      .delete(people + '/' + boss)
      .set('Cookie', cookie)
      .expect(409);
  } finally {
    if (previous) process.env.EMPLOYEE_ENCRYPTION_KEY = previous;
    else delete process.env.EMPLOYEE_ENCRYPTION_KEY;
    const files = await pool.query<{ id: string }>(
      'DELETE FROM document_versions WHERE tenant_id=$1 RETURNING id',
      [tenantId],
    );
    const photos = await pool.query<{ id: string }>(
      'SELECT photo_id as id FROM employees WHERE tenant_id=$1 AND photo_id IS NOT NULL',
      [tenantId],
    );
    for (const { id } of [...files.rows, ...photos.rows])
      await unlink(
        resolve(process.env.PRIVATE_STORAGE_DIR || '.private', tenantId, id),
      );
    await pool.query(
      "DELETE FROM tenant_settings WHERE tenant_id=$1 AND (key IN ('employee_code', 'employee_form') OR key LIKE 'employee_lookup:%')",
      [tenantId],
    );
    for (const table of [
      'weekly_offs',
      'holidays',
      'document_branches',
      'documents',
      'document_types',
      'document_categories',
      'employment_events',
      'employees',
      'departments',
      'designations',
      'employment_types',
      'banks',
    ])
      await pool.query('DELETE FROM ' + table + ' WHERE tenant_id=$1', [
        tenantId,
      ]);
  }
}
