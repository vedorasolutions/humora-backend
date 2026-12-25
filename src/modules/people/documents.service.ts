import { Injectable, NotFoundException } from '@nestjs/common';
import {
  IsString,
  IsBoolean,
  IsOptional,
  IsIn,
  MaxLength,
  IsUUID,
  Matches,
} from 'class-validator';
import type { Prisma } from '@prisma/client';
import {
  Access,
  check,
  date,
  requireAccess,
  uuid,
  type Actor,
  type Scope,
  type Tx,
} from './access.js';
import { Storage, type Upload } from './storage.js';
export class CategoryDto {
  @IsOptional() @IsUUID() id?: string;
  @IsString() @Matches(/\S/) @MaxLength(120) name!: string;
  @IsString() @MaxLength(500) description!: string;
  @IsBoolean() active!: boolean;
}
export class TypeDto extends CategoryDto {
  @IsUUID() categoryId!: string;
  @IsIn(['Employee', 'Organization']) owner!: string;
  @IsBoolean() confidential!: boolean;
  @IsBoolean() mandatory!: boolean;
  @IsBoolean() verify!: boolean;
  @IsBoolean() issueRequired!: boolean;
  @IsBoolean() expiryRequired!: boolean;
}
export class FileDto {
  @IsOptional() @IsUUID() documentId?: string;
  @IsOptional() @IsUUID() employeeId?: string;
  @IsOptional() @IsUUID() typeId?: string;
  @IsOptional() @IsString() branches?: string;
  @IsOptional() @IsString() issue?: string;
  @IsOptional() @IsString() expiry?: string;
}
export class DecisionDto {
  @IsIn(['Verify', 'Reject', 'Archive', 'Restore']) action!: string;
  @IsUUID() versionId!: string;
  @IsOptional() @IsString() @MaxLength(500) rejection?: string;
}
const include = {
  type: true,
  branches: { select: { branchId: true } },
  employee: { select: { membershipId: true } },
  versions: { orderBy: { version: 'desc' } },
} as const;
type Row = Prisma.DocumentGetPayload<{ include: typeof include }>;
export type Audience = 'mine' | 'company' | { report: string };
function replaceable(row: Row, p: Actor) {
  const latest = row.versions[0];
  return latest.uploader === p.actorId || latest.status === 'Rejected';
}
async function portalRows(tx: Tx, s: Scope, audience: Audience, id?: string) {
  const me = await s.self(tx);
  const team = typeof audience === 'object';
  if (team) {
    requireAccess(await s.teamDocuments(tx));
    await tx.employee.findFirstOrThrow({
      where: { ...s.people, id: uuid(audience.report), managerId: me.id },
      select: { id: true },
    });
  }
  const owner = audience === 'company' ? 'Organization' : 'Employee';
  const where: Prisma.DocumentWhereInput = {
    tenantId: s.tenantId,
    archived: false,
    id: id ? uuid(id) : undefined,
    type: {
      owner,
      confidential: false,
      active: true,
      category: { active: true },
    },
    ...(team
      ? {
          employee: {
            is: { ...s.people, id: audience.report, managerId: me.id },
          },
        }
      : audience === 'mine'
        ? { employeeId: me.id }
        : {
            employeeId: null,
            OR: [
              { allBranches: true },
              { branches: { some: { branchId: me.branchId } } },
            ],
          }),
  };
  const rows = await tx.document.findMany({
    where,
    include: { ...include, versions: { ...include.versions, take: 1 } },
  });
  return rows.filter(
    (r) =>
      r.versions.length &&
      (audience === 'mine' ||
        r.versions[0].status === 'Verified' ||
        (audience === 'company' && r.versions[0].status === 'Not required')),
  );
}
export function visible(s: Scope): Prisma.DocumentWhereInput {
  return {
    tenantId: s.tenantId,
    type: s.has('documents.confidential') ? {} : { confidential: false },
    OR: [
      { employee: { is: s.people } },
      {
        employeeId: null,
        ...(s.branches
          ? {
              OR: [
                { allBranches: true },
                { branches: { some: { branchId: { in: s.branches } } } },
              ],
            }
          : {}),
      },
    ],
  };
}
function canChange(s: Scope, row: Row) {
  return (
    !!row.employeeId ||
    !s.branches ||
    (!row.allBranches &&
      row.branches.every((b) => s.branches?.includes(b.branchId)))
  );
}
function canVerify(s: Scope, row: Row) {
  return (
    canChange(s, row) &&
    !row.archived &&
    row.versions[0]?.status === 'Pending' &&
    row.employee?.membershipId !== s.actor.actorId &&
    row.versions[0].uploader !== s.actor.actorId &&
    s.has('documents.verify')
  );
}
async function find(tx: Tx, s: Scope, id: string) {
  const row = await tx.document.findFirst({
    where: { ...visible(s), id: uuid(id) },
    include,
  });
  if (!row) throw new NotFoundException();
  return row;
}
@Injectable()
export class DocumentsService {
  constructor(
    private access: Access,
    private storage: Storage,
  ) {}
  pendingReviews(p: Actor) {
    return this.access.run(p, 'documents.read', false, async (tx, s) => {
      if (!s.has('documents.verify')) return [];
      const rows = await tx.document.findMany({
        where: {
          ...visible(s),
          archived: false,
          versions: { some: { status: 'Pending' } },
        },
        include,
      });
      return rows
        .filter((row) => canVerify(s, row))
        .map((row) => ({
          id: row.id,
          domain: 'Documents',
          title: row.versions[0].filename,
          href:
            '/app/documents' +
            (row.employeeId ? '?employeeId=' + row.employeeId : ''),
        }));
    });
  }
  list(p: Actor, employeeId?: string) {
    return this.access.run(p, 'documents.read', false, async (tx, s) => {
      if (employeeId) await s.person(tx, employeeId);
      const { tenantId } = p;
      const rows = await tx.document.findMany({
        where: { ...visible(s), employeeId: employeeId || null },
        include,
      });
      const types = await tx.documentType.findMany({
        where: {
          tenantId,
          confidential: s.has('documents.confidential') ? undefined : false,
        },
        orderBy: { name: 'asc' },
      });
      const categories = await tx.documentCategory.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
      });
      const branches = await tx.branch.findMany({
        where: { tenantId, status: 'ACTIVE', id: { in: s.branches } },
        select: { name: true, id: true },
      });
      return {
        types,
        categories,
        branches,
        global: !s.branches,
        today: s.today,
        rows: rows.map((r) => ({
          id: r.id,
          typeId: r.typeId,
          archived: r.archived,
          allBranches: r.allBranches,
          branches: r.branches
            .map((b) => b.branchId)
            .filter((id) => !s.branches || s.branches.includes(id)),
          manage: canChange(s, r) && s.has('documents.manage'),
          verify: canVerify(s, r),
          versions: r.versions.map((v) => ({
            id: v.id,
            version: v.version,
            filename: v.filename,
            mime: v.mime,
            size: v.size,
            issue: v.issue,
            expiry: v.expiry,
            createdAt: v.createdAt,
            status: v.status,
            rejection: v.rejection,
          })),
        })),
      };
    });
  }
  category(p: Actor, d: CategoryDto) {
    return this.access.run(p, 'documents.configure', true, async (tx, s) => {
      requireAccess(!s.branches);
      const { id, name, ...rest } = d,
        data = { name: name.trim(), ...rest },
        tenantId = p.tenantId;
      return id
        ? tx.documentCategory.update({ where: { tenantId, id }, data })
        : tx.documentCategory.create({ data: { tenantId, ...data } });
    });
  }
  type(p: Actor, d: TypeDto) {
    return this.access.run(p, 'documents.configure', true, async (tx, s) => {
      requireAccess(!s.branches);
      const { id, name, ...rest } = d,
        data = { name: name.trim(), ...rest },
        tenantId = p.tenantId;
      if (d.confidential) s.need('documents.confidential');
      if (id) {
        const old = await tx.documentType.findFirstOrThrow({
          where: { tenantId, id },
        });
        if (old.confidential) s.need('documents.confidential');
        if (
          old.owner !== d.owner ||
          old.verify !== d.verify ||
          old.confidential !== d.confidential
        )
          check(
            !(await tx.document.count({ where: { tenantId, typeId: id } })),
            'Ownership, verification and sensitivity are locked after upload.',
          );
        return tx.documentType.update({ where: { id, tenantId }, data });
      }
      return tx.documentType.create({ data: { tenantId, ...data } });
    });
  }
  portal(p: Actor, audience: Audience) {
    return this.access.run(p, null, false, async (tx, s) => {
      const rows = await portalRows(tx, s, audience);
      const types = await tx.documentType.findMany({
        where: {
          tenantId: p.tenantId,
          owner: audience === 'company' ? 'Organization' : 'Employee',
          active: true,
          confidential: false,
          category: { active: true },
          ...(audience === 'mine'
            ? {}
            : { id: { in: rows.map((r) => r.typeId) } }),
        },
        select: {
          id: true,
          name: true,
          owner: true,
          active: true,
          categoryId: true,
          mandatory: true,
          issueRequired: true,
          expiryRequired: true,
        },
      });
      return {
        types,
        categories: types.map((t) => ({ id: t.categoryId, active: true })),
        branches: [],
        today: s.today,
        global: false,
        rows: rows.map((row) => {
          const {
            id,
            version,
            filename,
            mime,
            size,
            issue,
            expiry,
            createdAt,
            status,
            rejection,
          } = row.versions[0];
          return {
            id: row.id,
            typeId: row.typeId,
            archived: false,
            branches: [],
            allBranches: row.allBranches,
            verify: false,
            manage: audience === 'mine' && replaceable(row, p),
            versions: [
              {
                id,
                version,
                filename,
                mime,
                size,
                issue,
                expiry,
                createdAt,
                status,
                ...(audience === 'mine' ? { rejection } : {}),
              },
            ],
          };
        }),
      };
    });
  }
  async portalFile(
    p: Actor,
    audience: Audience,
    id: string,
    version: string,
    preview: boolean,
  ) {
    const v = await this.access.run(p, null, false, async (tx, s) => {
      const [row] = await portalRows(tx, s, audience, id);
      if (!row || row.versions[0].id !== version) throw new NotFoundException();
      return row.versions[0];
    });
    return this.storage.open(p.tenantId, v.id, v.mime, v.filename, preview);
  }
  upload(p: Actor, input: FileDto, file: Upload, self = false) {
    const { tenantId } = p;
    return this.storage.save(tenantId, file, false, (meta) =>
      this.access.run(
        p,
        self ? null : 'documents.manage',
        true,
        async (tx, s) => {
          if (!self) s.need('documents.read');
          else
            check(
              input.employeeId === undefined && input.branches === undefined,
              'Document owner is determined by your session.',
            );
          const d = self
            ? { ...input, employeeId: (await s.self(tx)).id }
            : input;
          const current = d.documentId
            ? self
              ? (await portalRows(tx, s, 'mine', d.documentId))[0]
              : await find(tx, s, d.documentId)
            : null;
          if (self && d.documentId) {
            if (!current) throw new NotFoundException();
            requireAccess(replaceable(current, p));
          }
          if (current) {
            requireAccess(canChange(s, current));
            check(!current.archived, 'Restore before replacing.');
          }
          const type = await tx.documentType.findFirstOrThrow({
            where: {
              tenantId,
              id: uuid(current?.typeId || d.typeId || ''),
              ...(self ? { owner: 'Employee', confidential: false } : {}),
              active: true,
              category: { active: true },
            },
          });
          if (type.confidential) s.need('documents.confidential');
          const issue = d.issue ? date(d.issue) : null,
            expiry = d.expiry ? date(d.expiry) : null;
          check(!type.issueRequired || issue, 'Issue date required.');
          check(!type.expiryRequired || expiry, 'Expiry date required.');
          check(
            !issue || !expiry || issue <= expiry,
            'Expiry precedes issue date.',
          );
          let documentId = current?.id;
          if (!documentId) {
            check(
              (type.owner === 'Employee') === !!d.employeeId,
              'Incorrect owner.',
            );
            if (d.employeeId) await s.person(tx, d.employeeId);
            const ids = d.branches ? d.branches.split(',').map(uuid) : [];
            check(
              !d.employeeId || !ids.length,
              'Employee visibility follows branch.',
            );
            if (!d.employeeId && !ids.length) requireAccess(!s.branches);
            for (const id of ids) s.branch(id);
            if (ids.length)
              check(
                (await tx.branch.count({
                  where: { tenantId, id: { in: ids }, status: 'ACTIVE' },
                })) === ids.length,
                'Invalid branches.',
              );
            const doc = await tx.document.create({
              data: {
                tenantId,
                typeId: type.id,
                employeeId: d.employeeId,
                archived: false,
                allBranches: !d.employeeId && !ids.length,
              },
            });
            documentId = doc.id;
            if (ids.length)
              await tx.documentBranch.createMany({
                data: ids.map((branchId) => ({
                  tenantId,
                  documentId: doc.id,
                  branchId,
                })),
              });
          }
          await tx.documentVersion.create({
            data: {
              ...meta,
              tenantId,
              documentId,
              version: (current?.versions[0].version ?? 0) + 1,
              issue,
              expiry,
              uploader: p.actorId,
              status: type.verify ? 'Pending' : 'Not required',
            },
          });
          return { id: documentId };
        },
      ),
    );
  }
  decision(p: Actor, id: string, d: DecisionDto) {
    return this.access.run(p, 'documents.read', true, async (tx, s) => {
      const row = await find(tx, s, id);
      check(
        row.versions[0].id === d.versionId,
        'Document changed. Refresh before continuing.',
      );
      const tenantId = p.tenantId;
      if (['Archive', 'Restore'].includes(d.action)) {
        s.need('documents.manage');
        requireAccess(canChange(s, row));
        await tx.document.update({
          where: { tenantId, id },
          data: { archived: d.action === 'Archive' },
        });
      } else {
        requireAccess(canVerify(s, row));
        const reject = d.action === 'Reject';
        check(!reject || d.rejection?.trim(), 'Provide a rejection reason.');
        await tx.documentVersion.update({
          where: { tenantId, id: d.versionId },
          data: {
            status: reject ? 'Rejected' : 'Verified',
            reviewer: p.actorId,
            rejection: reject ? d.rejection : null,
          },
        });
      }
      return { id };
    });
  }
  async file(p: Actor, id: string, version: string, preview: boolean) {
    const v = await this.access.run(
      p,
      'documents.read',
      false,
      async (tx, s) => {
        const row = await find(tx, s, id);
        const selected = row.versions.find((v) => v.id === version);
        if (!selected) throw new NotFoundException();
        return selected;
      },
    );
    return this.storage.open(p.tenantId, v.id, v.mime, v.filename, preview);
  }
}
