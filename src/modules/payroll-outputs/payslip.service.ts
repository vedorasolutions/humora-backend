import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PayslipBranding } from '@prisma/client';
import {
  Access,
  check,
  uuid,
  type Actor,
  type Scope,
  type Tx,
} from '../people/access.js';
import { label } from '../people/leave.math.js';
import { Storage, type Upload } from '../people/storage.js';
import { captureOutputContext } from './output-context.js';
import { reconcile } from './output-math.js';
import { jpegInfo, payslipPdf } from './payslip-pdf.js';

type Body = Record<string, unknown>;
const id = (v: unknown) => uuid(label(v, 64));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const active = ['DRAFT', 'REVIEWED', 'PUBLISHED'];
@Injectable()
export class PayslipService {
  constructor(
    private access: Access,
    private storage: Storage,
  ) {}
  private async audit(
    tx: Tx,
    a: Actor,
    action: string,
    targetId: string,
    metadata: Record<string, string | number> = {},
  ) {
    await tx.tenantAuditEvent.create({
      data: {
        tenantId: a.tenantId,
        actorUserId: a.userId,
        actorMembershipId: a.membershipId,
        platformActorId: a.companyPermissions ? a.userId : null,
        action: 'payroll.payslip.' + action,
        targetType: 'payslip',
        targetId,
        metadata,
      },
    });
  }
  private async finalized(tx: Tx, s: Scope, v: unknown) {
    const f = await tx.finalizedPayroll.findFirst({
      where: { tenantId: s.tenantId, id: id(v) },
    });
    if (!f) throw new NotFoundException('Finalized payroll not found');
    const employee = await s.person(tx, f.employeeId);
    return { f, employee, data: reconcile(f.data, f.digest) };
  }
  private async defaultBrand(tx: Tx, s: Scope): Promise<PayslipBranding> {
    const prior = await tx.payslipBranding.findFirst({
      where: { tenantId: s.tenantId },
      orderBy: { version: 'desc' },
    });
    if (prior) return prior;
    const profile = await tx.tenantProfile.findUnique({
      where: { tenantId: s.tenantId },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: s.tenantId },
      select: { name: true },
    });
    const row = await tx.payslipBranding.create({
      data: {
        tenantId: s.tenantId,
        version: 1,
        companyName: profile?.legalName ?? profile?.displayName ?? tenant.name,
        subtitle: '',
        address: profile?.address ?? '',
        accent: '#164E63',
        footer: 'Confidential payroll document',
        createdBy: s.actor.userId,
      },
    });
    await this.audit(tx, s.actor, 'branding.create', row.id, {
      version: row.version,
    });
    return row;
  }
  branding(a: Actor) {
    return this.access.run(a, 'payroll.read', false, async (tx, s) =>
      tx.payslipBranding.findMany({
        where: { tenantId: s.tenantId },
        orderBy: { version: 'desc' },
      }),
    );
  }
  configure(a: Actor, payload: unknown, file?: Upload) {
    let b: Body;
    try {
      b = typeof payload === 'string' ? JSON.parse(payload) : (payload as Body);
    } catch {
      throw new BadRequestException('Invalid branding form');
    }
    check(
      b && typeof b === 'object' && !Array.isArray(b),
      'Branding form required',
    );
    const data = {
      companyName: label(b.companyName, 160),
      subtitle: label(b.subtitle ?? '', 160, true),
      address: label(b.address ?? '', 500, true),
      footer: label(b.footer ?? '', 160, true),
      accent: label(b.accent, 7),
    };
    check(
      /^#[0-9a-f]{6}$/i.test(data.accent),
      'Choose a hexadecimal accent color',
    );
    const commit = (logoId?: string) =>
      this.access.run(a, 'payroll.payslip_manage', true, async (tx, s) => {
        check(!s.branches, 'Company-wide branding permission required');
        const prior = await tx.payslipBranding.findFirst({
          where: { tenantId: s.tenantId },
          orderBy: { version: 'desc' },
        });
        const row = await tx.payslipBranding.create({
          data: {
            ...data,
            tenantId: s.tenantId,
            version: (prior?.version ?? 0) + 1,
            createdBy: a.userId,
            logoId:
              logoId ??
              (b.removeLogo === true ? null : (prior?.logoId ?? null)),
          },
        });
        await this.audit(tx, a, 'branding.create', row.id, {
          version: row.version,
        });
        return row;
      });
    if (!file) return commit();
    check(file.mimetype === 'image/jpeg', 'Logo must be a JPEG image');
    jpegInfo(file.buffer);
    return this.storage.save(a.tenantId, file, true, (meta) => commit(meta.id));
  }
  list(a: Actor, periodId?: string) {
    return this.access.run(
      a,
      'payroll.read',
      false,
      async (tx, s) => {
        const periods = await tx.payrollPeriod.findMany({
          where: { tenantId: s.tenantId },
          orderBy: { month: 'desc' },
        });
        if (!periodId) return { periods, rows: [] };
        check(
          periods.some((p) => p.id === uuid(periodId)),
          'Unknown payroll period',
        );
        const employees = await tx.employee.findMany({
          where: s.people,
          select: { id: true, code: true, firstName: true, lastName: true },
        });
        const finals = await tx.finalizedPayroll.findMany({
          where: {
            tenantId: s.tenantId,
            periodId,
            employeeId: { in: employees.map((e) => e.id) },
          },
          orderBy: { finalizedAt: 'desc' },
          take: 2001,
        });
        check(finals.length <= 2000, 'Payroll period exceeds listing limit');
        const ids = finals.map((f) => f.id);
        const slips = await tx.payslip.findMany({
          where: { tenantId: s.tenantId, finalizedId: { in: ids } },
          orderBy: { version: 'desc' },
          select: {
            id: true,
            finalizedId: true,
            version: true,
            status: true,
            filename: true,
            createdAt: true,
            createdBy: true,
            reviewedBy: true,
            reviewedAt: true,
            reviewReason: true,
            publishedBy: true,
            publishedAt: true,
          },
        });
        const contexts = await tx.payrollOutputContext.findMany({
          where: { tenantId: s.tenantId, finalizedId: { in: ids } },
          select: {
            finalizedId: true,
            employeeCode: true,
            employeeName: true,
            source: true,
            maskedAccount: true,
            createdAt: true,
          },
        });
        const reversals = await tx.payrollReversal.findMany({
          where: {
            tenantId: s.tenantId,
            finalizedId: { in: ids },
            status: { in: ['PENDING', 'APPROVED'] },
          },
          select: { finalizedId: true, status: true },
        });
        return {
          periods,
          rows: finals.map((f) => {
            const d = reconcile(f.data, f.digest),
              e = employees.find((e) => e.id === f.employeeId)!,
              context = contexts.find((c) => c.finalizedId === f.id);
            return {
              id: f.id,
              employeeId: f.employeeId,
              employeeCode: context?.employeeCode ?? e.code,
              employeeName:
                context?.employeeName ??
                [e.firstName, e.lastName].filter(Boolean).join(' '),
              currency: d.currency,
              net: d.net,
              gross: d.gross,
              deductions: d.deductions,
              finalizedAt: f.finalizedAt,
              contextSource: context?.source ?? null,
              maskedAccount: context?.maskedAccount ?? null,
              reversal:
                reversals.find((r) => r.finalizedId === f.id)?.status ?? null,
              slips: slips.filter((x) => x.finalizedId === f.id),
            };
          }),
        };
      },
      30000,
    );
  }
  private ids(b: Body) {
    check(
      Array.isArray(b.finalizedIds) &&
        b.finalizedIds.length >= 1 &&
        b.finalizedIds.length <= 25,
      'Select 1–25 finalized payrolls',
    );
    const ids = b.finalizedIds.map(id);
    check(new Set(ids).size === ids.length, 'Duplicate payroll selection');
    return ids;
  }
  capture(a: Actor, b: Body) {
    return this.access.run(
      a,
      'payroll.payslip_manage',
      true,
      async (tx, s) => {
        const results = [];
        for (const v of this.ids(b)) {
          const { f } = await this.finalized(tx, s, v);
          const context = await captureOutputContext(
            tx,
            a,
            f,
            'LEGACY_CAPTURE',
          );
          results.push({
            finalizedId: f.id,
            source: context.source,
            maskedAccount: context.maskedAccount,
          });
        }
        return results;
      },
      30000,
    );
  }
  private async generateOne(a: Actor, v: string) {
    const prepared = await this.access.run(
      a,
      'payroll.payslip_manage',
      true,
      async (tx, s) => {
        const { f, data } = await this.finalized(tx, s, v);
        const existing = await tx.payslip.findFirst({
          where: {
            tenantId: s.tenantId,
            finalizedId: f.id,
            status: { in: active },
          },
        });
        if (existing) return { existing };
        const context = await captureOutputContext(tx, a, f, 'LEGACY_CAPTURE'),
          brand = await this.defaultBrand(tx, s);
        const latest = await tx.payslip.findFirst({
          where: { tenantId: s.tenantId, finalizedId: f.id },
          orderBy: { version: 'desc' },
        });
        const adjustments = await tx.payrollAdjustment.findMany({
          where: {
            tenantId: s.tenantId,
            id: { in: data.adjustments },
            employeeId: f.employeeId,
            periodId: f.periodId,
            status: 'APPROVED',
          },
        });
        check(
          adjustments.length === data.adjustments.length,
          'Missing finalized adjustment evidence',
        );
        const labels = Object.fromEntries(
          adjustments.map((x) => [
            x.id,
            (x.kind === 'DEDUCTION' ? 'Recovery: ' : 'Adjustment: ') + x.reason,
          ]),
        );
        for (const template of await tx.formulaTemplate.findMany({
          where: { statutory: true },
          select: { code: true, name: true },
        }))
          labels[template.code] = template.name;
        Object.assign(labels, { LOP: 'Loss of pay', OVERTIME: 'Overtime' });
        const version = (latest?.version ?? 0) + 1;
        const reversal = await tx.payrollReversal.findFirst({
          where: {
            tenantId: s.tenantId,
            finalizedId: f.id,
            status: { in: ['PENDING', 'APPROVED'] },
          },
        });
        return {
          f,
          data,
          context,
          brand,
          version,
          labels,
          reversalNotice:
            reversal?.status === 'APPROVED'
              ? 'Reversed'
              : reversal
                ? 'Reversal pending'
                : undefined,
        };
      },
      30000,
    );
    if ('existing' in prepared) return prepared.existing;
    const { f, data, context, brand, version, labels, reversalNotice } =
      prepared;
    const logo = brand.logoId
      ? await this.storage.read(a.tenantId, brand.logoId)
      : undefined;
    const bytes = payslipPdf(
      data,
      context,
      brand,
      f.id,
      version,
      f.finalizedAt,
      logo,
      labels,
      reversalNotice,
    );
    const filename =
      'payslip-' +
      data.month +
      '-' +
      context.employeeCode.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) +
      '-v' +
      version +
      '.pdf';
    try {
      return await this.storage.save(
        a.tenantId,
        { buffer: bytes, originalname: filename, mimetype: 'application/pdf' },
        false,
        (meta) =>
          this.access.run(a, 'payroll.payslip_manage', true, async (tx, s) => {
            await this.finalized(tx, s, v);
            if (
              await tx.payslip.findFirst({
                where: {
                  tenantId: s.tenantId,
                  finalizedId: f.id,
                  status: { in: active },
                },
              })
            )
              throw new ConflictException('Payslip already generated');
            const latest = await tx.payslip.findFirst({
              where: { tenantId: s.tenantId, finalizedId: f.id },
              orderBy: { version: 'desc' },
            });
            if ((latest?.version ?? 0) + 1 !== version)
              throw new ConflictException('Payslip version changed; retry');
            const row = await tx.payslip.create({
              data: {
                tenantId: s.tenantId,
                finalizedId: f.id,
                brandingId: brand.id,
                version,
                fileId: meta.id,
                filename: meta.filename,
                size: meta.size,
                fileDigest: sha(bytes),
                payrollDigest: f.digest,
                createdBy: a.userId,
              },
            });
            await this.audit(tx, a, 'generate', row.id, {
              finalizedId: f.id,
              version,
            });
            return row;
          }),
      );
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const existing = await this.access.run(
        a,
        'payroll.payslip_manage',
        false,
        async (tx, s) => {
          await this.finalized(tx, s, v);
          return tx.payslip.findFirst({
            where: {
              tenantId: s.tenantId,
              finalizedId: f.id,
              status: { in: active },
            },
          });
        },
      );
      if (existing) return existing;
      throw error;
    }
  }
  async generate(a: Actor, b: Body) {
    const ids = this.ids(b);
    // Validate scope before starting the individually committed file operations.
    await this.access.run(
      a,
      'payroll.payslip_manage',
      false,
      async (tx, s) => {
        for (const v of ids) await this.finalized(tx, s, v);
      },
      30000,
    );
    const results = [];
    for (const v of ids) {
      try {
        results.push(await this.generateOne(a, v));
      } catch (error) {
        if (!(
          error instanceof BadRequestException ||
          error instanceof ConflictException
        ))
          throw error;
        results.push({ finalizedId: v, exception: error.message });
      }
    }
    return results;
  }
  private async slip(tx: Tx, s: Scope, v: string, own = false) {
    const slip = await tx.payslip.findFirst({
      where: {
        tenantId: s.tenantId,
        id: uuid(v),
        ...(own ? { status: 'PUBLISHED' } : {}),
      },
    });
    if (!slip) throw new NotFoundException('Payslip not found');
    const f = await tx.finalizedPayroll.findFirstOrThrow({
      where: { tenantId: s.tenantId, id: slip.finalizedId },
    });
    if (own) {
      const me = await s.self(tx);
      if (me.id !== f.employeeId)
        throw new NotFoundException('Payslip not found');
    }
    const employee = await s.person(tx, f.employeeId);
    check(
      f.digest === slip.payrollDigest,
      'Payslip payroll integrity check failed',
    );
    return { slip, f, employee };
  }
  decide(
    a: Actor,
    v: string,
    b: Body,
    action: 'review' | 'reject' | 'publish',
  ) {
    return this.access.run(
      a,
      action === 'publish'
        ? 'payroll.payslip_publish'
        : 'payroll.payslip_review',
      true,
      async (tx, s) => {
        const { slip, f, employee } = await this.slip(tx, s, v);
        if (slip.createdBy === a.userId || (await s.ownsEmployee(tx, employee)))
          throw new ForbiddenException('Independent payslip reviewer required');
        const reason = label(
          b.reason ??
            (action === 'review'
              ? 'Reviewed payslip'
              : action === 'publish'
                ? 'Published payslip'
                : ''),
          500,
        );
        if (action === 'publish') {
          check(slip.status === 'REVIEWED', 'Reviewed payslip required');
          check(
            !(await tx.payrollReversal.findFirst({
              where: {
                tenantId: s.tenantId,
                finalizedId: f.id,
                status: { in: ['PENDING', 'APPROVED'] },
              },
            })),
            'Payroll reversal prevents publication',
          );
        } else
          check(
            slip.status === 'DRAFT' ||
              (action === 'reject' && slip.status === 'REVIEWED'),
            'Payslip already reviewed',
          );
        // Verify the stored PDF before review/publication, preserving the immutable file.
        check(
          sha(await this.storage.read(s.tenantId, slip.fileId)) ===
            slip.fileDigest,
          'File integrity check failed',
        );
        const updated = await tx.payslip.update({
          where: { id: slip.id },
          data:
            action === 'publish'
              ? {
                  status: 'PUBLISHED',
                  publishedBy: a.userId,
                  publishedAt: new Date(),
                }
              : {
                  status: action === 'review' ? 'REVIEWED' : 'REJECTED',
                  reviewedBy: a.userId,
                  reviewedAt: new Date(),
                  reviewReason: reason,
                },
        });
        await this.audit(tx, a, action, slip.id, { reason, finalizedId: f.id });
        return updated;
      },
    );
  }
  history(a: Actor, v: string) {
    return this.access.run(a, 'payroll.read', false, async (tx, s) => {
      const { slip } = await this.slip(tx, s, v);
      return tx.tenantAuditEvent.findMany({
        where: {
          tenantId: s.tenantId,
          targetType: 'payslip',
          targetId: slip.id,
        },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          action: true,
          actorUserId: true,
          createdAt: true,
          metadata: true,
        },
      });
    });
  }
  download(a: Actor, v: string, own = false) {
    return this.access.run(
      a,
      own ? null : 'payroll.read',
      true,
      async (tx, s) => {
        const { slip } = await this.slip(tx, s, v, own);
        const file = await this.storage.open(
          s.tenantId,
          slip.fileId,
          'application/pdf',
          slip.filename,
          false,
          slip.fileDigest,
        );
        await this.audit(
          tx,
          a,
          own ? 'employee.download' : 'download',
          slip.id,
        );
        return file;
      },
    );
  }
  self(a: Actor) {
    return this.access.run(a, null, false, async (tx, s) => {
      const me = await s.self(tx);
      const finals = await tx.finalizedPayroll.findMany({
        where: { tenantId: s.tenantId, employeeId: me.id },
        orderBy: { finalizedAt: 'desc' },
      });
      const ids = finals.map((f) => f.id),
        slips = await tx.payslip.findMany({
          where: {
            tenantId: s.tenantId,
            finalizedId: { in: ids },
            status: 'PUBLISHED',
          },
          select: {
            id: true,
            finalizedId: true,
            filename: true,
            publishedAt: true,
            version: true,
          },
        });
      const reversals = await tx.payrollReversal.findMany({
        where: {
          tenantId: s.tenantId,
          finalizedId: { in: ids },
          status: { in: ['PENDING', 'APPROVED'] },
        },
        select: { finalizedId: true, status: true },
      });
      return finals.flatMap((f) => {
        const slip = slips.find((x) => x.finalizedId === f.id);
        if (!slip) return [];
        const d = reconcile(f.data, f.digest);
        return [
          {
            ...slip,
            month: d.month,
            currency: d.currency,
            net: d.net,
            reversal:
              reversals.find((r) => r.finalizedId === f.id)?.status ?? null,
          },
        ];
      });
    });
  }
}
