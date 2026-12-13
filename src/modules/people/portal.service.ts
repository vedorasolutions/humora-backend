import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  Access,
  check,
  uuid,
  type Actor,
  type Tx,
  type Scope,
} from './access.js';
import {
  masked,
  unseal,
  parseEmployee,
  profileKeys,
  type Fields,
} from './employee.dto.js';
import { Storage, type Upload } from './storage.js';

const name = { select: { id: true, name: true } };
const professional = {
  id: true,
  firstName: true,
  lastName: true,
  code: true,
  status: true,
  joiningDate: true,
  branch: name,
  designation: name,
  department: name,
  employmentType: name,
  photoId: true,
} as const;
type Professional = Prisma.EmployeeGetPayload<{ select: typeof professional }>;
function work({ photoId, ...fields }: Professional) {
  return { ...fields, photo: !!photoId };
}
function personal(profile: Prisma.JsonValue) {
  const fields = profile as Fields;
  return Object.fromEntries(
    profileKeys
      .filter((k) => typeof fields[k] === 'string')
      .map((k) => [k, fields[k]]),
  );
}
export async function calendar(
  tx: Tx,
  s: Scope,
  branches: { id: string; name: string }[],
) {
  if (!branches.length) return [];
  const ids = branches.map((b) => b.id),
    tenantId = s.tenantId;
  const holidays = await tx.holiday.findMany({
    where: {
      tenantId,
      OR: [
        { allBranches: true },
        { branches: { some: { branchId: { in: ids } } } },
      ],
    },
    select: {
      date: true,
      name: true,
      description: true,
      allBranches: true,
      branches: { select: { branchId: true } },
    },
    orderBy: { date: 'asc' },
  });
  const rules = await tx.weeklyOff.findMany({
    where: { tenantId, OR: [{ branchId: null }, { branchId: { in: ids } }] },
    select: { branchId: true, days: true },
  });
  return branches.map((branch) => ({
    branch,
    days:
      (
        rules.find((r) => r.branchId === branch.id) ??
        rules.find((r) => !r.branchId)
      )?.days ?? [],
    holidays: holidays
      .filter(
        (h) =>
          h.allBranches || h.branches.some((b) => b.branchId === branch.id),
      )
      .map(({ name, date, description }) => ({ name, date, description })),
  }));
}
@Injectable()
export class PortalService {
  constructor(
    private access: Access,
    private storage: Storage,
  ) {}
  profile(p: Actor) {
    return this.access.run(p, null, false, async (tx, s) => {
      const me = await s.linked(tx);
      if (!me) return { linked: false };
      const e = await tx.employee.findFirstOrThrow({
        where: { ...s.people, id: me.id, membershipId: p.membershipId },
        select: {
          ...professional,
          profile: true,
          revision: true,
          grade: name,
          shift: name,
          bank: name,
          secrets: true,
          manager: { select: { firstName: true, lastName: true } },
        },
      });
      const {
        profile,
        secrets,
        revision,
        grade,
        shift,
        bank,
        manager,
        ...row
      } = e;
      return {
        employee: {
          ...work(row),
          grade,
          shift,
          bank,
          manager,
          revision,
          profile: personal(profile),
          masked: masked(unseal(secrets, p.tenantId + me.id)),
        },
        today: s.today,
        calendar: await calendar(tx, s, [e.branch]),
      };
    });
  }
  update(p: Actor, payload: string, file?: Upload) {
    const commit = (photo?: { id: string; mime: string; size: number }) =>
      this.access.run(p, null, true, async (tx, s) => {
        const { id } = await s.self(tx);
        const where = { ...s.people, id, membershipId: p.membershipId };
        const e = await tx.employee.findFirstOrThrow({
          where,
          select: { firstName: true, profile: true, revision: true },
        });
        const data = parseEmployee(payload, {
          ...personal(e.profile),
          firstName: e.firstName,
        });
        check(
          data.revision === String(e.revision),
          'Profile changed. Reload before editing.',
        );
        await tx.employee.update({
          where: { ...where, revision: e.revision },
          data: {
            revision: { increment: 1 },
            profile: personal(data),
            ...(photo
              ? {
                  photoId: photo.id,
                  photoMime: photo.mime,
                  photoSize: photo.size,
                }
              : {}),
          },
        });
        await tx.employmentEvent.create({
          data: {
            tenantId: p.tenantId,
            employeeId: id,
            actor: p.membershipId,
            summary: 'Personal profile updated by employee',
          },
        });
        return { id };
      });
    return file ? this.storage.save(p.tenantId, file, true, commit) : commit();
  }
  team(p: Actor) {
    return this.access.run(p, null, false, async (tx, s) => {
      const me = await s.linked(tx);
      if (!me) return { linked: false };
      const rows = await tx.employee.findMany({
        where: { ...s.people, managerId: me.id },
        select: professional,
        orderBy: { firstName: 'asc' },
      });
      const branches = [
        ...new Map(rows.map((r) => [r.branch.id, r.branch])).values(),
      ];
      return {
        rows: rows.map(work),
        today: s.today,
        calendar: await calendar(tx, s, branches),
      };
    });
  }
  report(p: Actor, id: string) {
    return this.access.run(p, null, false, async (tx, s) => {
      const me = await s.self(tx);
      const e = await tx.employee.findFirstOrThrow({
        where: { ...s.people, id: uuid(id), managerId: me.id },
        select: professional,
      });
      return { ...work(e), canViewDocuments: await s.teamDocuments(tx) };
    });
  }
  async photo(p: Actor, report?: string) {
    const e = await this.access.run(p, null, false, async (tx, s) => {
      const me = await s.self(tx);
      return tx.employee.findFirstOrThrow({
        where: {
          ...s.people,
          ...(report
            ? { id: uuid(report), managerId: me.id }
            : { id: me.id, membershipId: p.membershipId }),
        },
        select: { photoId: true, photoMime: true },
      });
    });
    if (!e.photoId || !e.photoMime) throw new NotFoundException();
    return this.storage.open(p.tenantId, e.photoId, e.photoMime, 'photo', true);
  }
}
