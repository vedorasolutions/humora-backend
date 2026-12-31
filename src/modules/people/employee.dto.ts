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
  'middleName preferredName mobile telephoneNumbers countryId stateId cityId postalCode personalEmail officialEmail alternatePhone birthDate gender maritalStatus bloodGroup nationality workMode probationDate confirmationDate contractStart contractEnd currentAddress permanentAddress emergencyName relationship emergencyPhone emergencyName2 relationship2 emergencyPhone2 education experience categoryId qualificationId institution course specialization passingYear academicScore academicScoreType academicScoreScale previousEmployer experienceLevel experienceYears experienceMonths probationPeriod setupComplete bankBranchId'.split(
    ' ',
  );
export const privateKeys =
  'accountHolder accountNumber ifsc accountType pan uan esic'.split(' ');
const allowed = new Set([
  ...profileKeys,
  ...privateKeys,
  ...'firstName lastName joiningDate code branchId departmentId designationId employmentTypeId gradeId shiftId managerId bankId head invite revision password'.split(
    ' ',
  ),
]);
export type Fields = Record<string, string>;
export function telephoneNumbers(value?: string): string[] {
  if (!value) return [];
  try {
    const numbers: unknown = JSON.parse(value);
    return Array.isArray(numbers)
      ? numbers.filter((number): number is string => typeof number === 'string')
      : [];
  } catch {
    return [];
  }
}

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
    obj = {
      ...current,
      mobile: current.mobile?.replace(/^\+91(?=[0-9]{10}$)/, ''),
      ...obj,
    };
  }
  const data: Fields = {};
  for (const [k, v] of Object.entries(obj as object)) {
    check(
      allowed.has(k) &&
        typeof v === 'string' &&
        v.length <= (['education', 'experience'].includes(k) ? 4000 : 500),
      'Invalid or oversized field.',
    );
    if (k === 'password') {
      if (v.length) {
        check(
          v.length >= 8 && v.length <= 128,
          'Password must be 8–128 characters.',
        );
        data[k] = v;
      }
    } else if (v.trim()) data[k] = v.trim();
  }
  check(
    data.firstName && data.firstName.length <= 100 && data.mobile,
    'First name and mobile are required.',
  );
  for (const name of ['firstName', 'lastName']) {
    if (data[name])
      check(
        data[name].length <= 100 &&
          /\p{L}/u.test(data[name]) &&
          /^[\p{L}\p{M} .’'-]+$/u.test(data[name]),
        'Enter a valid employee name.',
      );
  }
  for (const key of ['alternatePhone', 'emergencyPhone', 'emergencyPhone2'])
    if (data[key])
      check(
        /^\+?[0-9 ()-]{7,22}$/.test(data[key]) &&
          data[key].replace(/\D/g, '').length >= 7,
        'Enter a valid phone number.',
      );
  check(
    /^[0-9]{10}$/.test(data.mobile),
    'Enter exactly 10 digits for the mobile number without country code.',
  );
  if (data.postalCode)
    check(
      data.postalCode.length <= 20,
      'Postal code must be at most 20 characters.',
    );
  if (data.telephoneNumbers) {
    let numbers: unknown;
    try {
      numbers = JSON.parse(data.telephoneNumbers);
    } catch {
      check(false, 'Invalid telephone numbers.');
    }
    check(
      Array.isArray(numbers) &&
        numbers.every(
          (number: unknown) =>
            typeof number === 'string' && /^\+?[0-9]{7,15}$/.test(number),
        ),
      'Each telephone number must contain 7–15 digits, with an optional leading +.',
    );
    if (numbers.length) data.telephoneNumbers = JSON.stringify(numbers);
    else delete data.telephoneNumbers;
  }
  for (const key of ['personalEmail', 'officialEmail'])
    if (data[key]) {
      check(isEmail(data[key]), 'Invalid email.');
      data[key] = data[key].toLowerCase();
    }
  if (data.accountNumber)
    check(
      /^\d{1,34}$/.test(data.accountNumber),
      'Account number must contain digits.',
    );
  if (data.ifsc) {
    data.ifsc = data.ifsc.toUpperCase();
    check(
      /^[A-Z]{4}0[A-Z0-9]{6}$/.test(data.ifsc),
      'Enter a valid 11-character IFSC.',
    );
  }
  for (const [field, max] of [
    ['probationPeriod', 120],
    ['experienceYears', 80],
    ['experienceMonths', 11],
  ] as const)
    if (data[field])
      check(
        /^\d+$/.test(data[field]) && Number(data[field]) <= max,
        'Enter a valid non-negative duration.',
      );
  if (data.passingYear)
    check(
      /^\d{4}$/.test(data.passingYear) &&
        Number(data.passingYear) >= 1900 &&
        Number(data.passingYear) <= new Date().getUTCFullYear(),
      'Enter a valid passing year.',
    );
  if (data.academicScoreType)
    check(
      ['Percentage', 'CGPA', 'Not applicable'].includes(data.academicScoreType),
      'Select a valid score type.',
    );
  if (data.academicScore) {
    check(
      /^\d+(?:\.\d+)?$/.test(data.academicScore),
      'Enter a valid academic score.',
    );
    const max =
      data.academicScoreType === 'CGPA'
        ? Number(data.academicScoreScale || '10')
        : 100;
    check(
      Number.isFinite(max) &&
        max > 0 &&
        max <= 100 &&
        Number(data.academicScore) <= max,
      'Academic score is outside the selected scale.',
    );
  }
  if (data.experienceLevel)
    check(
      ['Fresher', 'Experienced'].includes(data.experienceLevel),
      'Select valid experience type.',
    );
  if (data.setupComplete)
    check(data.setupComplete === 'yes', 'Invalid employee setup state.');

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
