import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { EmployeeLookupDto } from './organization.dto.js';
import { validateReferenceForm } from './reference-form.js';

const defaults = {
  'employee-categories': ['Staff', 'Worker', 'Management'],
  qualifications: [
    'No formal qualification',
    'High school',
    'Diploma',
    'Bachelor’s degree',
    'Master’s degree',
    'Doctorate',
    'Other',
  ],
  'separation-types': ['Resignation', 'Termination', 'Retirement', 'Other'],
  'bank-branches': [],
  countries: [],
  states: [],
  cities: [],
} as const;
export type EmployeeLookupKind = keyof typeof defaults;
type Tx = Prisma.TransactionClient;
export type Lookup = {
  id: string;
  name: string;
  code: string;
  description: string | null;
  active: boolean;
  bankId?: string;
  parentId?: string;
};

export function employeeLookupKind(kind: string): EmployeeLookupKind {
  if (!Object.hasOwn(defaults, kind))
    throw new BadRequestException('Unknown employee master.');
  return kind as EmployeeLookupKind;
}

function lookupKey(kind: EmployeeLookupKind) {
  return 'employee_lookup:' + kind;
}

export async function employeeLookups(
  tx: Tx,
  tenantId: string,
  kind: EmployeeLookupKind,
): Promise<Lookup[]> {
  const row = await tx.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key: lookupKey(kind) } },
  });
  if (row) return row.value as Lookup[];
  return defaults[kind].map((name, index) => ({
    id:
      '00000000-0000-4000-8000-' +
      String(
        (Object.keys(defaults).indexOf(kind) + 1) * 100 + index + 1,
      ).padStart(12, '0'),
    name,
    code:
      kind === 'qualifications' && index === 0
        ? 'NONE'
        : name.toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
    description: null,
    active: true,
  }));
}

async function write(
  tx: Tx,
  tenantId: string,
  kind: EmployeeLookupKind,
  rows: Lookup[],
) {
  const key = lookupKey(kind);
  await tx.tenantSetting.upsert({
    where: { tenantId_key: { tenantId, key } },
    create: { tenantId, key, value: rows },
    update: { value: rows },
  });
}

export async function saveEmployeeLookup(
  tx: Tx,
  tenantId: string,
  kind: EmployeeLookupKind,
  input: EmployeeLookupDto,
  id?: string,
) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId},6))`;
  await validateReferenceForm(tx, tenantId, kind, input);
  const rows = await employeeLookups(tx, tenantId, kind);
  const old = rows.find((row) => row.id === id);
  if (id && !old) throw new NotFoundException('Master record not found.');
  if (kind === 'bank-branches') {
    if (!input.bankId || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(input.code))
      throw new BadRequestException('Select a bank and enter a valid IFSC.');
    if (
      !(await tx.bank.count({
        where: { tenantId, id: input.bankId, active: true },
      }))
    )
      throw new BadRequestException('Select an active bank.');
    if (
      old &&
      (old.bankId !== input.bankId || old.code !== input.code) &&
      (await tx.employee.count({
        where: { tenantId, profile: { path: ['bankBranchId'], equals: id } },
      }))
    )
      throw new ConflictException(
        'Bank or IFSC cannot change while this branch is assigned to employees.',
      );
  } else if (input.bankId)
    throw new BadRequestException('Bank applies only to bank branches.');

  const parentKind =
    kind === 'states' ? 'countries' : kind === 'cities' ? 'states' : undefined;
  if (parentKind) {
    const parent = (await employeeLookups(tx, tenantId, parentKind)).find(
      (row) => row.id === input.parentId,
    );
    if (!parent || (!parent.active && old?.parentId !== parent.id))
      throw new BadRequestException('Select an active parent location.');
    if (
      old &&
      old.parentId !== input.parentId &&
      (await tx.employee.count({
        where: {
          tenantId,
          profile: {
            path: [kind === 'states' ? 'stateId' : 'cityId'],
            equals: old.id,
          },
        },
      }))
    )
      throw new ConflictException('Location is assigned to employees.');
  } else if (input.parentId)
    throw new BadRequestException('This master has no parent location.');

  if (
    kind === 'qualifications' &&
    old?.code === 'NONE' &&
    (input.code !== 'NONE' || input.active === false)
  )
    throw new BadRequestException(
      'The no formal qualification option must remain active.',
    );

  if (
    rows.some(
      (row) =>
        row.id !== id &&
        (!parentKind || row.parentId === input.parentId) &&
        (row.code === input.code ||
          (row.name.toLowerCase() === input.name.toLowerCase() &&
            (kind !== 'bank-branches' || row.bankId === input.bankId))),
    )
  )
    throw new ConflictException('Name or code already in use.');
  const record = {
    id: id ?? randomUUID(),
    name: input.name,
    code: input.code,
    description: input.description?.trim() || null,
    active: input.active ?? old?.active ?? true,
    ...(kind === 'bank-branches' ? { bankId: input.bankId } : {}),
    ...(parentKind ? { parentId: input.parentId } : {}),
  };
  await write(
    tx,
    tenantId,
    kind,
    [...rows.filter((row) => row.id !== id), record].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
  );
  return record;
}

export async function deleteEmployeeLookup(
  tx: Tx,
  tenantId: string,
  kind: EmployeeLookupKind,
  id: string,
) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId},6))`;
  const rows = await employeeLookups(tx, tenantId, kind);
  if (
    kind === 'qualifications' &&
    rows.some((row) => row.id === id && row.code === 'NONE')
  )
    throw new BadRequestException(
      'The no formal qualification option must remain active.',
    );
  if (!rows.some((row) => row.id === id))
    throw new NotFoundException('Master record not found.');
  const childKind =
    kind === 'countries' ? 'states' : kind === 'states' ? 'cities' : undefined;
  if (
    childKind &&
    (await employeeLookups(tx, tenantId, childKind)).some(
      (row) => row.parentId === id,
    )
  )
    throw new ConflictException(
      'Remove dependent locations before deleting this record.',
    );
  const fields: Partial<Record<EmployeeLookupKind, string>> = {
    'employee-categories': 'categoryId',
    qualifications: 'qualificationId',
    'bank-branches': 'bankBranchId',
    countries: 'countryId',
    states: 'stateId',
    cities: 'cityId',
  };
  const field = fields[kind];
  if (
    field &&
    (await tx.employee.count({
      where: { tenantId, profile: { path: [field], equals: id } },
    }))
  )
    throw new ConflictException('Master record is assigned to employees.');
  await write(
    tx,
    tenantId,
    kind,
    rows.filter((row) => row.id !== id),
  );
  return { id };
}
