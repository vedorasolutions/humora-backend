import { isEmail, IsString, IsOptional, MaxLength } from 'class-validator';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { check, date } from './access.js';
export class EmployeeDto {
  @IsString() payload!: string;
}
export class StatusDto {
  @IsString() status!: string;
  @IsOptional() @IsString() lastWorkingDate?: string;
  @IsOptional() @IsString() @MaxLength(80) separationType?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export const profileKeys =
  'middleName preferredName mobile personalEmail officialEmail alternatePhone birthDate gender maritalStatus bloodGroup nationality workMode probationDate confirmationDate contractStart contractEnd currentAddress permanentAddress emergencyName relationship emergencyPhone emergencyName2 relationship2 emergencyPhone2 education experience'.split(
    ' ',
  );
export const privateKeys =
  'accountHolder accountNumber ifsc accountType pan uan esic'.split(' ');
const allowed = new Set([
  ...profileKeys,
  ...privateKeys,
  ...'firstName lastName joiningDate code branchId departmentId designationId employmentTypeId gradeId shiftId managerId bankId head invite revision'.split(
    ' ',
  ),
]);
export type Fields = Record<string, string>;
export function parseEmployee(payload: string, current?: Fields) {
  let obj: unknown;
  try {
    obj = JSON.parse(payload);
  } catch {
    check(false, 'Invalid form.');
  }
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'Invalid form.');
  if (current) {
    const editable = new Set(
      'revision preferredName personalEmail mobile alternatePhone bloodGroup currentAddress permanentAddress emergencyName relationship emergencyPhone emergencyName2 relationship2 emergencyPhone2 education experience'.split(
        ' ',
      ),
    );
    check(
      Object.keys(obj).every((k) => editable.has(k)),
      'Only personal contact and background fields can be changed.',
    );
    obj = { ...current, ...obj };
  }
  const data: Fields = {};
  for (const [k, v] of Object.entries(obj as object)) {
    check(
      allowed.has(k) &&
        typeof v === 'string' &&
        v.length <= (['education', 'experience'].includes(k) ? 4000 : 500),
      'Invalid or oversized field.',
    );
    if (v.trim()) data[k] = v.trim();
  }
  check(
    data.firstName && data.firstName.length <= 100 && data.mobile,
    'First name and mobile are required.',
  );
  for (const key of [
    'mobile',
    'alternatePhone',
    'emergencyPhone',
    'emergencyPhone2',
  ])
    if (data[key])
      check(
        /^\+?[0-9 ()-]{7,22}$/.test(data[key]) &&
          data[key].replace(/\D/g, '').length >= 7,
        'Enter a valid phone number.',
      );
  for (const key of ['personalEmail', 'officialEmail'])
    if (data[key]) check(isEmail(data[key]), 'Invalid email.');
  for (const key of [
    'birthDate',
    'probationDate',
    'confirmationDate',
    'contractStart',
    'contractEnd',
  ])
    if (data[key]) date(data[key]);
  check(
    !data.contractStart ||
      !data.contractEnd ||
      data.contractStart <= data.contractEnd,
    'Invalid contract range.',
  );
  check(
    !data.workMode || ['Office', 'Remote', 'Hybrid'].includes(data.workMode),
    'Invalid work mode.',
  );
  check(
    !data.code || /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(data.code),
    'Invalid employee code.',
  );
  for (const k of ['education', 'experience'])
    if (data[k]) {
      let rows: unknown;
      try {
        rows = JSON.parse(data[k]);
      } catch {
        check(false, 'Invalid entries.');
      }
      check(
        Array.isArray(rows) &&
          rows.every((r: unknown) => typeof r === 'string' && r.length <= 500),
        'Invalid entries.',
      );
    }
  return data;
}
function key() {
  const value = process.env.EMPLOYEE_ENCRYPTION_KEY;
  check(
    value && /^[\da-f]{64}$/i.test(value),
    'Configure EMPLOYEE_ENCRYPTION_KEY before storing bank or identifier data.',
  );
  return Buffer.from(value, 'hex');
}
export function seal(fields: Fields, context: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(context));
  const bytes = Buffer.concat([
    cipher.update(JSON.stringify(fields)),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
}
export function unseal(value: string | null, context: string): Fields {
  if (!value) return {};
  const b = Buffer.from(value, 'base64'),
    cipher = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(b.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString(),
  ) as Fields;
}
export function masked(fields: Fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [
      k,
      '••••' + (v.length > 4 ? v.slice(-4) : ''),
    ]),
  );
}
