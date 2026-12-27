import { createHmac } from 'node:crypto';
import type { Employee, Prisma } from '@prisma/client';
import { check, type Scope, type Tx } from '../people/access.js';
import { masked, seal, unseal, type Fields } from '../people/employee.dto.js';

export type SalaryType = 'Monthly' | 'Daily' | 'Hourly';
export type StructureSetup = {
  salaryType: SalaryType;
  standardDays: number;
  hoursPerDay: number;
  cashAllowed: boolean;
  components: {
    basic: string;
    hra: string;
    conveyance: string;
    specialAllowance: string;
  };
};
export type PayrollSetup = {
  paymentMode: 'Bank Transfer' | 'Cash';
  pfApplicable: boolean;
  esicApplicable: boolean;
  professionalTax: boolean;
  tdsApplicable: boolean;
  taxRegime: 'Old' | 'New' | '';
  policyReason: string;
  identifiers: Fields;
};

const structurePrefix = 'salary_structure:';
const identifiersPrefix = 'salary_identifiers:';

export function structureSetup(
  raw: unknown,
  earningCodes: string[],
  policy: { salaryBasis: string; prorationMode: string },
): StructureSetup | undefined {
  if (raw == null) return undefined;
  check(
    typeof raw === 'object' && !Array.isArray(raw),
    'Invalid salary structure setup.',
  );
  const setup = raw as StructureSetup;
  check(
    ['Monthly', 'Daily', 'Hourly'].includes(setup.salaryType),
    'Select salary type.',
  );
  check(typeof setup.cashAllowed === 'boolean', 'Specify cash payment policy.');
  const standardDays = setup.salaryType === 'Monthly' ? 1 : setup.standardDays;
  const hoursPerDay = setup.salaryType === 'Hourly' ? setup.hoursPerDay : 1;
  check(
    Number.isInteger(standardDays) && standardDays >= 1 && standardDays <= 31,
    'Standard paid days must be 1–31.',
  );
  check(
    Number.isFinite(hoursPerDay) && hoursPerDay > 0 && hoursPerDay <= 24,
    'Enter standard paid hours per day.',
  );
  if (setup.salaryType !== 'Monthly')
    check(
      policy.salaryBasis === 'WORKING' && policy.prorationMode === 'EARNINGS',
      'Daily and hourly rates require a working-day policy with earnings proration.',
    );
  check(
    setup.components && typeof setup.components === 'object',
    'Map the salary components.',
  );
  const components = Object.fromEntries(
    ['basic', 'hra', 'conveyance', 'specialAllowance'].map((key) => {
      const value = setup.components[key as keyof StructureSetup['components']];
      check(
        typeof value === 'string' && (!value || earningCodes.includes(value)),
        'Select an earning component for ' + key + '.',
      );
      return [key, value];
    }),
  ) as StructureSetup['components'];
  check(components.basic, 'Basic Salary component is required.');
  const assigned = Object.values(components).filter(Boolean);
  check(
    new Set(assigned).size === assigned.length,
    'Salary fields must use distinct earning components.',
  );
  return {
    salaryType: setup.salaryType,
    standardDays,
    hoursPerDay,
    cashAllowed: setup.cashAllowed,
    components,
  };
}

export async function readStructureSetup(
  tx: Tx,
  tenantId: string,
  structureId: string,
) {
  const row = await tx.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key: structurePrefix + structureId } },
  });
  return row?.value as StructureSetup | undefined;
}
export async function readStructureSetups(tx: Tx, tenantId: string) {
  const rows = await tx.tenantSetting.findMany({
    where: { tenantId, key: { startsWith: structurePrefix } },
  });
  return new Map(
    rows.map((row) => [
      row.key.slice(structurePrefix.length),
      row.value as StructureSetup,
    ]),
  );
}
export async function saveStructureSetup(
  tx: Tx,
  tenantId: string,
  structureId: string,
  setup: StructureSetup,
) {
  await tx.tenantSetting.create({
    data: { tenantId, key: structurePrefix + structureId, value: setup },
  });
}
export function monthlyUnits(setup?: StructureSetup) {
  return setup && setup.salaryType !== 'Monthly'
    ? setup.standardDays *
        (setup.salaryType === 'Hourly' ? setup.hoursPerDay : 1)
    : undefined;
}

type IdentifierRecord = {
  employeeId: string;
  encrypted: string;
  fingerprints: Fields;
};
const identifierKeys = ['pfNumber', 'uan', 'esic', 'pan'] as const;

export async function preparePayrollSetup(
  tx: Tx,
  scope: Scope,
  employee: Employee,
  assignmentId: string,
  raw: unknown,
  setup?: StructureSetup,
  previousId?: string,
) {
  if (raw == null) return undefined;
  check(
    typeof raw === 'object' && !Array.isArray(raw),
    'Invalid payroll setup.',
  );
  const input = raw as Record<string, unknown>;
  check(
    input.paymentMode === 'Bank Transfer' ||
      (input.paymentMode === 'Cash' && setup?.cashAllowed),
    'Select an authorized payment mode.',
  );
  for (const field of [
    'pfApplicable',
    'esicApplicable',
    'tdsApplicable',
    'professionalTax',
  ])
    check(
      typeof input[field] === 'boolean',
      'Confirm statutory applicability: ' + field,
    );
  check(
    input.taxRegime === '' ||
      input.taxRegime === 'Old' ||
      input.taxRegime === 'New',
    'Select a valid tax regime.',
  );
  check(
    !input.tdsApplicable || input.taxRegime,
    'Tax regime is required when TDS applies.',
  );
  check(
    typeof input.policyReason === 'string' &&
      input.policyReason.trim().length > 0 &&
      input.policyReason.length <= 500,
    'Record the applicable statutory policy or approved exception.',
  );

  const tenantId = scope.tenantId;
  const previous = previousId
    ? await tx.tenantSetting.findUnique({
        where: {
          tenantId_key: { tenantId, key: identifiersPrefix + previousId },
        },
      })
    : null;
  const legacy = employee.secrets
    ? unseal(employee.secrets, tenantId + employee.id)
    : {};
  const stored: Fields = previous
    ? unseal(
        (previous.value as IdentifierRecord).encrypted,
        tenantId + previousId,
      )
    : legacy;
  const values: Fields = {};
  for (const field of identifierKeys) {
    const supplied = input[field];
    if (supplied !== undefined && supplied !== '') {
      scope.need('employees.private');
      check(typeof supplied === 'string', 'Invalid statutory identifier.');
      values[field] = supplied.trim().toUpperCase();
    } else if (stored[field]) values[field] = stored[field];
  }
  if (!input.pfApplicable) {
    delete values.pfNumber;
    delete values.uan;
  }
  if (!input.esicApplicable) delete values.esic;
  if (values.pfNumber)
    check(
      /^[A-Z]{2}\/[A-Z]{3}\/\d{1,7}\/\d{1,3}\/\d{1,7}$/.test(values.pfNumber),
      'Invalid PF member number.',
    );
  if (values.uan)
    check(/^\d{12}$/.test(values.uan), 'UAN must contain 12 digits.');
  if (values.esic)
    check(/^\d{10}$/.test(values.esic), 'ESIC number must contain 10 digits.');
  if (values.pan)
    check(/^[A-Z]{5}\d{4}[A-Z]$/.test(values.pan), 'Invalid PAN format.');
  if (Object.keys(values).length) {
    const encryptionKey = process.env.EMPLOYEE_ENCRYPTION_KEY;
    check(
      encryptionKey && /^[\da-f]{64}$/i.test(encryptionKey),
      'Employee encryption key is required.',
    );
    const fingerprints = Object.fromEntries(
      Object.entries(values).map(([field, value]) => [
        field,
        createHmac('sha256', Buffer.from(encryptionKey, 'hex'))
          .update(tenantId + ':' + field + ':' + value)
          .digest('hex'),
      ]),
    );
    const existing = await tx.tenantSetting.findMany({
      where: { tenantId, key: { startsWith: identifiersPrefix } },
    });
    for (const row of existing) {
      const record = row.value as IdentifierRecord;
      if (record.employeeId === employee.id) continue;
      for (const [field, fingerprint] of Object.entries(fingerprints))
        check(
          record.fingerprints[field] !== fingerprint,
          field.toUpperCase() + ' is already assigned to another employee.',
        );
    }
    const record: IdentifierRecord = {
      employeeId: employee.id,
      encrypted: seal(values, tenantId + assignmentId),
      fingerprints,
    };
    await tx.tenantSetting.create({
      data: {
        tenantId,
        key: identifiersPrefix + assignmentId,
        value: record as Prisma.InputJsonValue,
      },
    });
  }
  return {
    paymentMode: input.paymentMode,
    pfApplicable: input.pfApplicable,
    esicApplicable: input.esicApplicable,
    professionalTax: input.professionalTax,
    tdsApplicable: input.tdsApplicable,
    taxRegime: input.taxRegime,
    policyReason: input.policyReason.trim(),
    identifiers: masked(values),
  } as PayrollSetup;
}
