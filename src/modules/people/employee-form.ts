import { IsObject } from 'class-validator';
import { check, type Tx } from './access.js';

const key = 'employee_form';
// The configuration describes only the approved Employee Master fields.
// Historical profile keys stay in the employee payload for backward compatibility.
const requiredFields = new Set([
  'code',
  'firstName',
  'mobile',
  'joiningDate',
  'branchId',
  'departmentId',
  'designationId',
  'employmentTypeId',
  'categoryId',
  'qualificationId',
  'status',
]);
const conditionalFields = new Set([
  'shiftId',
  'bankId',
  'bankBranchId',
  'managerId',
  'officialEmail',
  'confirmationDate',
  'institution',
  'passingYear',
  'academicScore',
  'totalExperience',
  'previousEmployer',
  'accountHolder',
  'accountNumber',
  'ifsc',
]);
const systemFields = new Set([
  'status',
  'lastWorkingDate',
  'separationType',
  'reason',
  'departmentHead',
  'photo',
  'profile',
  'secrets',
  'revision',
  'id',
  'reportingManager',
  'bankName',
]);
const fieldKeys = new Set([
  ...requiredFields,
  ...conditionalFields,
  ...systemFields,
  'lastName',
  'telephoneNumbers',
  'countryId',
  'stateId',
  'cityId',
  'postalCode',
  'currentAddress',
  'permanentAddress',
  'gradeId',
  'probationPeriod',
  'course',
  'specialization',
  'previousEmployer',
]);
export type FieldSettings = {
  label: string;
  required: boolean;
  visible: boolean;
};

export type FormSettings = Record<string, FieldSettings>;

export class EmployeeFormDto {
  @IsObject()
  fields!: Record<string, unknown>;
}

export async function employeeFormSettings(tx: Tx, tenantId: string) {
  const row = await tx.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key } },
  });
  const saved = (row?.value ?? {}) as FormSettings;
  return {
    fields: Object.fromEntries(
      Object.entries(saved).filter(
        ([field, value]) =>
          fieldKeys.has(field) &&
          (!requiredFields.has(field) || (value.required && value.visible)) &&
          (!conditionalFields.has(field) || !value.required),
      ),
    ),
  };
}

export async function saveEmployeeForm(
  tx: Tx,
  tenantId: string,
  input: EmployeeFormDto,
) {
  const fields: FormSettings = {};
  for (const [field, value] of Object.entries(input.fields)) {
    check(fieldKeys.has(field), 'Unknown employee field.');
    check(
      value && typeof value === 'object' && !Array.isArray(value),
      'Invalid field configuration.',
    );
    const { label, required, visible } = value as Partial<FieldSettings>;
    check(
      typeof label === 'string' &&
        label.trim().length > 0 &&
        label.trim().length <= 80,
      'Field label is required and must be at most 80 characters.',
    );
    check(
      typeof required === 'boolean' && typeof visible === 'boolean',
      'Invalid field requirement or visibility.',
    );
    check(
      !requiredFields.has(field) || (required && visible),
      'System-required fields must be visible and required.',
    );
    check(
      !conditionalFields.has(field) || !required,
      'Conditional fields follow their employee setup requirements.',
    );
    check(!required || visible, 'Required fields must be visible.');
    check(
      !systemFields.has(field) || field === 'status' || !required,
      'System-managed fields cannot be mandatory inputs.',
    );
    fields[field] = { label: label.trim(), required, visible };
  }
  await tx.tenantSetting.upsert({
    where: { tenantId_key: { tenantId, key } },
    create: { tenantId, key, value: fields },
    update: { value: fields },
  });
  return { fields };
}

export function employeeFieldRequiredDuringSave(field: string) {
  return !systemFields.has(field) && !conditionalFields.has(field);
}
