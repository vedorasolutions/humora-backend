import { check } from '../people/access.js';
import { Decimal } from '../formulas/engine.js';
import { componentName, sum, type PayrollData } from './output-math.js';
export type Brand = {
  companyName: string;
  subtitle: string;
  address: string;
  accent: string;
  footer: string;
};
export type SlipIdentity = {
  employeeCode: string;
  employeeName: string;
  branchName: string;
  maskedAccount: string | null;
  bankName: string | null;
  source: string;
};
export function jpegInfo(bytes: Buffer) {
  check(
    bytes.length > 4 && bytes.readUInt16BE(0) === 0xffd8,
    'JPEG logo required',
  );
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos++] !== 0xff) break;
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (marker === 0xd9 || marker === 0xda || pos + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      check(length >= 8 && bytes[pos + 2] === 8, 'Unsupported JPEG precision');
      const height = bytes.readUInt16BE(pos + 3),
        width = bytes.readUInt16BE(pos + 5),
        channels = bytes[pos + 7];
      check(
        width > 0 &&
          height > 0 &&
          width <= 4096 &&
          height <= 4096 &&
          (channels === 1 || channels === 3),
        'Unsupported logo dimensions or colors',
      );
      return { width, height, channels };
    }
    pos += length;
  }
  check(false, 'Invalid JPEG logo');
}
function visible(value: string) {
  return [...value.normalize('NFC')]
    .map((c) => {
      const n = c.codePointAt(0)!;
      if (c === '•') return '*';
      if ((n >= 32 && n <= 126) || (n >= 160 && n <= 255)) return c;
      if (/\s/.test(c)) return ' ';
      return '[U+' + n.toString(16).toUpperCase() + ']';
    })
    .join('');
}
function literal(s: string) {
  return '(' + visible(s).replace(/[\\()]/g, '\\$&') + ')';
}
function actual(s: string) {
  const le = Buffer.from(s, 'utf16le');
  return 'FEFF' + le.swap16().toString('hex').toUpperCase();
}
function wrap(value: string, max: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of value.split(/\s+/)) {
    if (line && visible(line + ' ' + word).length > max) {
      lines.push(line);
      line = '';
    }
    if (visible(word).length > max) {
      if (line) lines.push(line);
      let part = '';
      for (const c of word) {
        if (visible(part + c).length > max) {
          lines.push(part);
          part = '';
        }
        part += c;
      }
      line = part;
    } else line += (line ? ' ' : '') + word;
  }
  if (line) lines.push(line);
  return lines;
}
function stream(data: Buffer, additional = '') {
  return Buffer.concat([
    Buffer.from(
      '<< /Length ' + data.length + ' ' + additional + ' >>\nstream\n',
    ),
    data,
    Buffer.from('\nendstream'),
  ]);
}
export function payslipPdf(
  d: PayrollData,
  identity: SlipIdentity,
  brand: Brand,
  reference: string,
  version: number,
  finalizedAt: Date,
  logo?: Buffer,
  labels: Record<string, string> = {},
  reversalNotice?: string,
) {
  const objects: Buffer[] = [];
  const add = (v: string | Buffer) => {
    objects.push(typeof v === 'string' ? Buffer.from(v, 'latin1') : v);
    return objects.length;
  };
  add('');
  add('');
  const regular = add(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ),
    bold = add(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    );
  const logoMeta = logo ? jpegInfo(logo) : null,
    logoId =
      logo && logoMeta
        ? add(
            stream(
              logo,
              '/Type /XObject /Subtype /Image /Width ' +
                logoMeta.width +
                ' /Height ' +
                logoMeta.height +
                ' /ColorSpace ' +
                (logoMeta.channels === 1 ? '/DeviceGray' : '/DeviceRGB') +
                ' /BitsPerComponent 8 /Filter /DCTDecode',
            ),
          )
        : null;
  check(/^#[0-9a-f]{6}$/i.test(brand.accent), 'Invalid brand accent');
  const color = [1, 3, 5]
    .map((i) => (parseInt(brand.accent.slice(i, i + 2), 16) / 255).toFixed(3))
    .join(' ');
  const pages: number[] = [],
    commands: string[] = [];
  let y = 0,
    page = 0;
  function text(
    x: number,
    top: number,
    value: string,
    size = 10,
    strong = false,
    fill = '0.12 0.16 0.22',
  ) {
    commands.push(
      '/Span << /ActualText <' +
        actual(value) +
        '> >> BDC BT /' +
        (strong ? 'F2' : 'F1') +
        ' ' +
        size +
        ' Tf ' +
        fill +
        ' rg 1 0 0 1 ' +
        x +
        ' ' +
        top +
        ' Tm ' +
        literal(value) +
        ' Tj ET EMC',
    );
  }
  function flush() {
    if (!commands.length) return;
    wrap(brand.footer || 'Confidential payroll document', 90)
      .slice(0, 2)
      .forEach((line, i) => text(42, 45 - i * 10, line, 8));
    text(510, 25, 'Page ' + page, 8);
    const content = add(stream(Buffer.from(commands.join('\n'), 'latin1')));
    pages.push(
      add(
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ' +
          regular +
          ' 0 R /F2 ' +
          bold +
          ' 0 R >>' +
          (logoId ? ' /XObject << /Logo ' + logoId + ' 0 R >>' : '') +
          ' >> /Contents ' +
          content +
          ' 0 R >>',
      ),
    );
    commands.length = 0;
  }
  function start() {
    flush();
    page++;
    commands.push(color + ' rg 0 782 595 60 re f');
    const company = wrap(brand.companyName, logoId ? 36 : 48).slice(0, 2);
    company.forEach((line, i) =>
      text(42, 818 - i * 17, line, 15, true, '1 1 1'),
    );
    text(42, 789, 'PAYSLIP  |  ' + d.month, 10, true, '1 1 1');
    if (logoId && logoMeta) {
      const scale = Math.min(85 / logoMeta.width, 43 / logoMeta.height);
      commands.push(
        'q ' +
          (logoMeta.width * scale).toFixed(2) +
          ' 0 0 ' +
          (logoMeta.height * scale).toFixed(2) +
          ' 467 790 cm /Logo Do Q',
      );
    }
    y = 755;
  }
  function line(label: string, value: string, strong = false) {
    const left = wrap(label, 52),
      right = wrap(value, 31);
    const count = Math.max(left.length, right.length, 1);
    if (y - count * 14 < 65) start();
    for (let i = 0; i < count; i++) {
      if (left[i]) text(42, y, left[i], 10, strong);
      if (right[i]) text(362, y, right[i], 10, strong);
      y -= 14;
    }
  }
  function heading(title: string) {
    if (y < 100) start();
    y -= 6;
    commands.push('0.92 0.94 0.96 rg 38 ' + (y - 5) + ' 519 19 re f');
    text(42, y, title, 10, true, color);
    y -= 25;
  }
  start();
  for (const t of [
    wrap(brand.companyName, logoId ? 36 : 48).length > 2
      ? brand.companyName
      : '',
    brand.subtitle,
    brand.address,
  ].filter(Boolean))
    for (const l of wrap(t, 90)) {
      text(42, y, l, 9);
      y -= 14;
    }
  if (reversalNotice) {
    heading('Payroll status');
    line('Original finalized payroll', reversalNotice, true);
  }
  heading('Employee and payroll details');
  line('Employee', identity.employeeName);
  line('Employee code', identity.employeeCode);
  line('Branch', identity.branchName);
  line('Payroll reference', reference);
  line('Payslip version', String(version));
  line('Finalized on', finalizedAt.toISOString().slice(0, 10));
  line('Currency', d.currency);
  if (identity.maskedAccount)
    line(
      'Bank account (masked)',
      (identity.bankName ?? '') + ' ' + identity.maskedAccount,
    );
  if (identity.source === 'LEGACY_CAPTURE')
    line('Identity / bank metadata', 'Captured after finalization');
  heading('Attendance and service days');
  line('Service days', sum(d.segments.map((s) => s.serviceDays)).toFixed(2));
  line('Payable days', sum(d.segments.map((s) => s.payableDays)).toFixed(2));
  line('Loss of pay days', sum(d.segments.map((s) => s.lossDays)).toFixed(2));
  const hours = sum(
    d.trace
      .filter((t) => t.code === 'PAY-008')
      .map((t) => String(t.inputs.APPROVED_OT_HOURS ?? '0')),
  );
  line('Approved paid overtime hours', hours.toFixed(2));
  for (const [category, title, total] of [
    ['EARNING', 'Earnings', d.gross],
    ['EMPLOYEE_DEDUCTION', 'Employee deductions', d.deductions],
    [
      'EMPLOYER_CONTRIBUTION',
      'Employer contributions',
      d.employerContributions,
    ],
    [
      'OTHER_CTC',
      'Other employer costs',
      sum(
        d.ledger.filter((l) => l.category === 'OTHER_CTC').map((l) => l.amount),
      ).toFixed(new Decimal(d.gross).decimalPlaces()),
    ],
  ] as const) {
    heading(title);
    for (const l of d.ledger.filter((l) => l.category === category))
      line(labels[l.code] ?? componentName(d, l.code), l.amount);
    line('Total ' + title.toLowerCase(), total, true);
  }
  heading('Net salary');
  line('Net payable', d.currency + ' ' + d.net, true);
  flush();
  objects[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>');
  objects[1] = Buffer.from(
    '<< /Type /Pages /Count ' +
      pages.length +
      ' /Kids [' +
      pages.map((p) => p + ' 0 R').join(' ') +
      '] >>',
  );
  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets = [0];
  objects.forEach((obj, i) => {
    const block = Buffer.concat([
      Buffer.from(i + 1 + ' 0 obj\n'),
      obj,
      Buffer.from('\nendobj\n'),
    ]);
    offsets.push(offset);
    chunks.push(block);
    offset += block.length;
  });
  chunks.push(
    Buffer.from(
      'xref\n0 ' +
        offsets.length +
        '\n0000000000 65535 f \n' +
        offsets
          .slice(1)
          .map((o) => String(o).padStart(10, '0') + ' 00000 n \n')
          .join('') +
        'trailer\n<< /Size ' +
        offsets.length +
        ' /Root 1 0 R >>\nstartxref\n' +
        offset +
        '\n%%EOF\n',
    ),
  );
  return Buffer.concat(chunks);
}
