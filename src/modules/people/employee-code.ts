import { IsInt, IsString, Matches, Max, Min } from 'class-validator';
import { check, type Tx } from './access.js';

const key = 'employee_code';
const maxNumber = 999_999_999_999;

export class EmployeeCodeDto {
  @IsString()
  @Matches(/^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,13})?$/)
  prefix!: string;

  @IsString()
  @Matches(/^[A-Za-z0-9_-]{0,14}$/)
  suffix!: string;

  @IsInt()
  @Min(1)
  @Max(maxNumber)
  startingNumber!: number;

  @IsInt()
  @Min(1)
  @Max(12)
  digits!: number;
}

type CodeSettings = {
  prefix: string;
  suffix: string;
  startingNumber: number;
  digits: number;
  nextNumber: number;
};

const defaults: CodeSettings = {
  prefix: 'EMP-',
  suffix: '',
  startingNumber: 1,
  digits: 5,
  nextNumber: 1,
};

export async function readCodeSettings(tx: Tx, tenantId: string) {
  const setting = await tx.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId, key } },
  });
  return setting ? (setting.value as CodeSettings) : { ...defaults };
}

function format(settings: CodeSettings, number: number) {
  check(number <= maxNumber, 'Employee code sequence is exhausted.');
  return (
    settings.prefix +
    String(number).padStart(settings.digits, '0') +
    settings.suffix
  );
}

async function nextAvailable(tx: Tx, tenantId: string, settings: CodeSettings) {
  let number = settings.nextNumber;
  let code = format(settings, number);
  if (
    await tx.employee.findUnique({
      where: { tenantId_code: { tenantId, code } },
      select: { id: true },
    })
  ) {
    // Existing employees may already use this pattern. Read matching codes
    // once so a new sequence does not issue one query per occupied number.
    const existing = await tx.employee.findMany({
      where: {
        tenantId,
        code: { startsWith: settings.prefix, endsWith: settings.suffix },
      },
      select: { code: true },
    });
    const occupied = new Set(existing.map((row) => row.code));
    do {
      code = format(settings, ++number);
    } while (occupied.has(code));
  }
  return { code, number };
}

async function writeSettings(tx: Tx, tenantId: string, settings: CodeSettings) {
  await tx.tenantSetting.upsert({
    where: { tenantId_key: { tenantId, key } },
    create: { tenantId, key, value: settings },
    update: { value: settings },
  });
}

export async function codeSettings(tx: Tx, tenantId: string) {
  const settings = await readCodeSettings(tx, tenantId);
  const next = await nextAvailable(tx, tenantId, settings);
  return { ...settings, nextNumber: next.number, preview: next.code };
}

// Both settings updates and employee creation run under the same
// tenant-scoped transaction lock supplied by Access.run.
export async function configureCode(
  tx: Tx,
  tenantId: string,
  input: EmployeeCodeDto,
) {
  const previous = await readCodeSettings(tx, tenantId);
  const prefix = input.prefix.toUpperCase();
  const suffix = input.suffix.toUpperCase();
  const sameFormat =
    prefix === previous.prefix &&
    suffix === previous.suffix &&
    input.digits === previous.digits;
  const settings: CodeSettings = {
    prefix,
    suffix,
    startingNumber: input.startingNumber,
    digits: input.digits,
    nextNumber: sameFormat
      ? Math.max(input.startingNumber, previous.nextNumber)
      : input.startingNumber,
  };
  const next = await nextAvailable(tx, tenantId, settings);
  settings.nextNumber = next.number;
  await writeSettings(tx, tenantId, settings);
  return { ...settings, preview: next.code };
}

export async function allocateCode(tx: Tx, tenantId: string) {
  const settings = await readCodeSettings(tx, tenantId);
  const next = await nextAvailable(tx, tenantId, settings);
  await writeSettings(tx, tenantId, {
    ...settings,
    nextNumber: next.number + 1,
  });
  return next.code;
}
