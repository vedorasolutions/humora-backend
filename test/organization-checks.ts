import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { DatabaseService } from '../src/database/database.service.js';

// Reuse the real OTP-authenticated tenant admin from the provisioning test.
export async function verifyOrganization(
  server: App,
  cookie: string,
  db: DatabaseService,
  tenantId: string,
  otherTenant: string,
  foreignBranch: string,
) {
  const api = request(server);
  const org = '/api/v1/organization/';
  const branches = '/api/v1/tenant-admin/branches';
  const get = (url: string) => api.get(url).set('Cookie', cookie);
  const post = (url: string, body: object) =>
    api.post(url).set('Cookie', cookie).send(body);
  const put = (url: string, body: object) =>
    api.put(url).set('Cookie', cookie).send(body);
  const remove = (url: string) => api.delete(url).set('Cookie', cookie);
  try {
    await api.get(org + 'profile').expect(401);
    const profile = {
      name: 'Updated company',
      locale: 'en',
      timeZone: 'Asia/Kolkata',
      contactEmail: 'office@example.org',
      address: 'Central office',
    };
    await put(org + 'profile', profile).expect(200);
    expect((await get(org + 'profile').expect(200)).body).toMatchObject({
      name: profile.name,
      profile: { timeZone: profile.timeZone, address: profile.address },
    });
    await put(org + 'profile', { ...profile, timeZone: 'Invalid/zone' }).expect(
      400,
    );
    for (const kind of [
      'departments',
      'designations',
      'grades',
      'employment-types',
      'banks',
      'shifts',
    ]) {
      const url = org + kind;
      const formUrl = org + 'form-settings/' + kind;
      expect((await get(formUrl).expect(200)).body.fields).toEqual({});
      await put(formUrl, {
        fields: { name: { label: 'Name', required: false, visible: false } },
      }).expect(400);
      const optionalField = kind === 'banks' ? 'code' : 'description';
      const field = {
        label: 'Custom ' + optionalField,
        required: true,
        visible: true,
      };
      await put(formUrl, { fields: { [optionalField]: field } }).expect(200);
      expect(
        (await get(formUrl).expect(200)).body.fields[optionalField],
      ).toEqual(field);
      await post(url, {
        name: 'Missing required field',
        ...(kind === 'banks' ? {} : { code: 'MISSING' }),
        ...(kind === 'shifts' ? { startTime: '09:00', endTime: '17:00' } : {}),
      }).expect(400);
      await put(formUrl, { fields: {} }).expect(200);
      const info = {
        name: ' Test  Record ',
        code: 'test',
        ...(kind === 'shifts' ? { startTime: '22:00', endTime: '06:00' } : {}),
      };
      const created = await post(url, info).expect(201);
      const id: string = created.body.id;
      expect(created.body).toMatchObject({
        name: 'Test Record',
        code: 'TEST',
        active: true,
      });
      await post(url, { ...info, name: 'test record', code: 'NEW' }).expect(
        409,
      );
      await post(url, { ...info, name: 'other' }).expect(409);
      await put(url + '/' + id, {
        ...info,
        name: 'Edited',
        active: false,
      }).expect(200);
      expect((await get(url).expect(200)).body).toContainEqual(
        expect.objectContaining({ id, name: 'Edited', active: false }),
      );
      if (kind === 'departments') {
        expect(
          await db.withTenant(otherTenant, (tx) =>
            tx.department.findMany({ where: { id } }),
          ),
        ).toEqual([]);
        expect(
          await db.withTenant(otherTenant, (tx) =>
            tx.department.updateMany({ where: { id }, data: { active: true } }),
          ),
        ).toEqual({ count: 0 });
      }
      const reactivated = await put(url + '/' + id, {
        ...info,
        active: true,
      }).expect(200);
      expect(reactivated.body).toMatchObject({ id, active: true });
      await remove(url + '/' + id).expect(200);
      await remove(url + '/' + id).expect(404);
    }
    await post(org + 'banks', { name: 'No code', code: null }).expect(201);
    await post(org + 'banks', { name: 'Another bank' }).expect(201);
    await post(org + 'grades', {
      name: 'Invalid',
      code: 'A',
      tenantId: otherTenant,
    }).expect(400);
    await post(org + 'shifts', {
      name: 'Invalid',
      code: 'BAD',
      startTime: '09:00',
      endTime: '09:00',
    }).expect(400);
    const branchForm = branches + '/form-settings';
    await put(branchForm, {
      fields: {
        address: { label: 'Office address', required: true, visible: true },
      },
    }).expect(200);
    expect((await get(branchForm).expect(200)).body.fields.address.label).toBe(
      'Office address',
    );
    await post(branches, { name: 'Missing address', code: 'MISSING' }).expect(
      400,
    );
    await put(branchForm, { fields: {} }).expect(200);
    const branch = { name: 'East', code: 'east', address: '100 Main Street' };
    const id: string = (await post(branches, branch).expect(201)).body.id;
    const branchUrl = branches + '/' + id;
    await post(branches, { ...branch, code: 'west' }).expect(409);
    await put(branches + '/' + foreignBranch, branch).expect(404);
    const holiday = {
      name: 'Spring',
      date: '2027-03-01',
      allBranches: false,
      branchIds: [id],
    };
    const holidays = org + 'holidays';
    await post(holidays, { ...holiday, branchIds: [foreignBranch] }).expect(
      400,
    );
    await post(holidays, { ...holiday, date: '2027-02-29' }).expect(400);
    const attempts = await Promise.all([
      post(holidays, holiday),
      post(holidays, holiday),
    ]);
    expect(attempts.map((r) => r.status).sort()).toEqual([201, 409]);
    const createdHoliday = attempts.find((r) => r.status === 201)!;

    expect(
      (await get(holidays + '?year=2027').expect(200)).body[0].branches,
    ).toEqual([{ branchId: id }]);
    expect((await get(holidays + '?year=2026').expect(200)).body).toEqual([]);
    await post(holidays, {
      ...holiday,
      allBranches: true,
      branchIds: [],
    }).expect(409);
    await remove(branchUrl).expect(409);
    await put(branchUrl, { ...branch, status: 'INACTIVE' }).expect(409);
    await put(holidays + '/' + createdHoliday.body.id, {
      ...holiday,
      allBranches: true,
      branchIds: [],
    }).expect(200);
    await remove(holidays + '/' + createdHoliday.body.id).expect(200);
    const weekly = org + 'weekly-offs';
    const standard = await post(weekly, { days: [6, 7] }).expect(201);
    await post(weekly, { days: [1] }).expect(409);
    await post(weekly, { days: [8] }).expect(400);
    const special = await post(weekly, { branchId: id, days: [5] }).expect(201);
    await post(weekly, { branchId: id, days: [6] }).expect(409);
    await remove(branchUrl).expect(409);
    await put(weekly + '/' + special.body.id, {
      branchId: id,
      days: [5, 6],
    }).expect(200);
    expect((await get(weekly).expect(200)).body).toContainEqual(
      expect.objectContaining({ branchId: id, days: [5, 6] }),
    );
    await remove(weekly + '/' + special.body.id).expect(200);
    await remove(weekly + '/' + standard.body.id).expect(200);
    await put(branchUrl, { ...branch, status: 'INACTIVE' }).expect(200);
    expect((await get(branches + '/manage').expect(200)).body).toContainEqual(
      expect.objectContaining({ id, status: 'INACTIVE' }),
    );
    await remove(branchUrl).expect(200);
  } finally {
    await db.withTenant(tenantId, async (tx) => {
      await tx.tenantSetting.deleteMany({
        where: { tenantId, key: { startsWith: 'reference_form:' } },
      });
      await tx.holiday.deleteMany({ where: { tenantId } });
      await tx.weeklyOff.deleteMany({ where: { tenantId } });
      await tx.department.deleteMany({ where: { tenantId } });
      await tx.designation.deleteMany({ where: { tenantId } });
      await tx.grade.deleteMany({ where: { tenantId } });
      await tx.employmentType.deleteMany({ where: { tenantId } });
      await tx.bank.deleteMany({ where: { tenantId } });
      await tx.shift.deleteMany({ where: { tenantId } });
    });
  }
}
