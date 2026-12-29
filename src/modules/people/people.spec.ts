import { randomBytes } from 'node:crypto';
import { seal, unseal, masked, parseEmployee } from './employee.dto.js';
import { transition } from './employees.service.js';
import { validateFile } from './storage.js';
import { date } from './access.js';

it('binds encrypted values to the employee and authenticates the ciphertext', () => {
  const previous = process.env.EMPLOYEE_ENCRYPTION_KEY;
  try {
    process.env.EMPLOYEE_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    const fields = { accountNumber: '123456789', pan: 'ABCDE1234Z' };
    const encrypted = seal(fields, 'tenant-A-employee-A');
    expect(unseal(encrypted, 'tenant-A-employee-A')).toEqual(fields);
    expect(() => unseal(encrypted, 'tenant-A-employee-B')).toThrow();
    const bytes = Buffer.from(encrypted, 'base64');
    bytes[29] ^= 1;
    expect(() =>
      unseal(bytes.toString('base64'), 'tenant-A-employee-A'),
    ).toThrow();
    expect(masked(fields)).toEqual({
      accountNumber: '••••6789',
      pan: '••••234Z',
    });
  } finally {
    if (previous) process.env.EMPLOYEE_ENCRYPTION_KEY = previous;
    else delete process.env.EMPLOYEE_ENCRYPTION_KEY;
  }
});
it('rejects unknown identifiers and invalid dates', () => {
  expect(() =>
    parseEmployee(
      JSON.stringify({
        firstName: 'Lee',
        mobile: '123456789',
        aadhaar: 'unwanted',
      }),
    ),
  ).toThrow();
  expect(() => date('2026-02-29')).toThrow();
});
it('disallows notice before activation and rehire after separation', () => {
  expect(() => transition('Upcoming', 'Notice Period')).toThrow();
  expect(() => transition('Separated', 'Active')).toThrow();
  transition('Notice Period', 'Active');
});
it('validates employee login passwords without trimming or exposing them as profile fields', () => {
  const payload = { firstName: 'Lee', mobile: '123456789' };
  expect(
    parseEmployee(JSON.stringify({ ...payload, password: ' valid123 ' }))
      .password,
  ).toBe(' valid123 ');
  expect(() =>
    parseEmployee(JSON.stringify({ ...payload, password: 'short' })),
  ).toThrow('Password must be');
  expect(() =>
    parseEmployee(JSON.stringify({ ...payload, password: 'x'.repeat(129) })),
  ).toThrow('Password must be');
});
it('checks extensions, size, MIME, signatures and photo restrictions', () => {
  const pdf = {
    originalname: 'file.pdf',
    mimetype: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n%%EOF'),
  };
  expect(validateFile(pdf, false).mime).toBe('application/pdf');
  expect(() => validateFile(pdf, true)).toThrow();
  for (const override of [
    { originalname: '../file.pdf' },
    { originalname: 'file.exe' },
    { mimetype: 'image/png' },
    { buffer: Buffer.from('bad') },
    { buffer: Buffer.alloc(10485761) },
  ])
    expect(() => validateFile({ ...pdf, ...override }, false)).toThrow();
  const image = {
    originalname: 'photo.jpg',
    mimetype: 'image/jpeg',
    buffer: Buffer.from('ffd8ffe000104a464946ffd9', 'hex'),
  };
  expect(validateFile(image, true).mime).toBe('image/jpeg');
  expect(() =>
    validateFile(
      {
        ...image,
        buffer: Buffer.concat([image.buffer, Buffer.alloc(2097152)]),
      },
      true,
    ),
  ).toThrow();
});
