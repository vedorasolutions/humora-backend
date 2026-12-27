import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { IsObject } from 'class-validator';

const forms = {
  branches: ['name', 'code', 'address', 'status'],
  departments: ['name', 'code', 'description', 'head', 'status'],
  designations: ['name', 'code', 'description', 'status'],
  grades: ['name', 'code', 'description', 'status'],
  'employment-types': ['name', 'code', 'description', 'status'],
  banks: ['name', 'code', 'status'],
  shifts: ['name', 'code', 'startTime', 'endTime', 'description', 'status'],
  'employee-categories': ['name', 'code', 'description', 'status'],
  qualifications: ['name', 'code', 'description', 'status'],
  'separation-types': ['name', 'code', 'description', 'status'],
  'bank-branches': ['name', 'code', 'bankId', 'description', 'status'],
  countries: ['name', 'code', 'description', 'status'],
  states: ['name', 'code', 'parentId', 'description', 'status'],
  cities: ['name', 'code', 'parentId', 'description', 'status'],
} as const;

export type ReferenceKind = keyof typeof forms;
type Settings = Record<
  string,
  { label: string; required: boolean; visible: boolean }
>;
type Tx = Prisma.TransactionClient;

export class ReferenceFormDto {
  @IsObject()
  fields!: Record<string, unknown>;
}

export function referenceKind(
  kind: string,
): Exclude<ReferenceKind, 'branches'> {
  if (kind === 'branches' || !Object.hasOwn(forms, kind))
    throw new BadRequestException('Unknown reference master.');
  return kind as Exclude<ReferenceKind, 'branches'>;
}

function settingsKey(kind: ReferenceKind) {
  return 'reference_form:' + kind;
}

async function lock(tx: Tx, tenantId: string, kind: ReferenceKind) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId + ':' + kind}, 7))`;
}

export async function readReferenceForm(
  tx: Tx,
  tenantId: string,
  kind: ReferenceKind,
) {
  const row = await tx.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key: settingsKey(kind) } },
  });
  return { fields: (row?.value ?? {}) as Settings };
}

export async function saveReferenceForm(
  tx: Tx,
  tenantId: string,
  kind: ReferenceKind,
  input: ReferenceFormDto,
) {
  await lock(tx, tenantId, kind);
  const fields: Settings = {};
  for (const [field, raw] of Object.entries(input.fields)) {
    if (
      !(forms[kind] as readonly string[]).includes(field) ||
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw)
    )
      throw new BadRequestException('Unknown or invalid master field.');
    const { label, required, visible } = raw as Partial<Settings[string]>;
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 80)
      throw new BadRequestException(
        'Field label must contain 1 to 80 characters.',
      );
    if (typeof required !== 'boolean' || typeof visible !== 'boolean')
      throw new BadRequestException('Invalid field requirement or visibility.');
    const mandatory =
      ['name', 'status', 'startTime', 'endTime', 'bankId', 'parentId'].includes(
        field,
      ) ||
      (field === 'code' && kind !== 'banks' && kind !== 'employment-types');
    if (mandatory && (!required || !visible))
      throw new BadRequestException(
        'System-required fields must be visible and required.',
      );
    if (field === 'head' && required)
      throw new BadRequestException(
        'Department head assignment must remain optional.',
      );
    if (required && !visible)
      throw new BadRequestException('Required fields must be visible.');
    fields[field] = { label: label.trim(), required, visible };
  }
  const key = settingsKey(kind);
  await tx.tenantSetting.upsert({
    where: { tenantId_key: { tenantId, key } },
    create: { tenantId, key, value: fields },
    update: { value: fields },
  });
  return { fields };
}

export async function validateReferenceForm(
  tx: Tx,
  tenantId: string,
  kind: ReferenceKind,
  input: {
    code?: string | null;
    description?: string | null;
    address?: string | null;
  },
) {
  await lock(tx, tenantId, kind);
  const { fields } = await readReferenceForm(tx, tenantId, kind);
  for (const key of ['code', 'description', 'address'] as const) {
    if (fields[key]?.required && !input[key]?.trim())
      throw new BadRequestException(fields[key].label + ' is required.');
  }
}
