import { crc32 } from 'node:zlib';
import { csvCell, type Row } from '../people/reports.js';

export function csv(
  columns: string[],
  rows: Row[],
  numericColumns: string[] = [],
) {
  const safeDecimal = (key: string, value: string | number) =>
    numericColumns.includes(key) && /^-?\d+(\.\d+)?$/.test(String(value))
      ? String(value)
      : csvCell(value);
  return Buffer.from(
    [
      columns.map(csvCell).join(','),
      ...rows.map((r) =>
        columns.map((k) => safeDecimal(k, r[k] ?? '')).join(','),
      ),
    ].join('\r\n'),
    'utf8',
  );
}
function xml(value: unknown) {
  return [...String(value ?? '')]
    .filter((c) => {
      const n = c.codePointAt(0)!;
      return (
        n === 9 ||
        n === 10 ||
        n === 13 ||
        (n >= 0x20 && n <= 0xd7ff) ||
        (n >= 0xe000 && n <= 0xfffd) ||
        (n >= 0x10000 && n <= 0x10ffff)
      );
    })
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
function column(index: number) {
  let result = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}
/** Small standards-compliant ZIP container for uncompressed OOXML documents. */
function zip(files: Record<string, string>) {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0,
    centralSize = 0;
  for (const [name, content] of Object.entries(files)) {
    const filename = Buffer.from(name),
      data = Buffer.from(content),
      crc = crc32(data),
      header = Buffer.alloc(30),
      entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(filename.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, filename, data);
    central.push(entry, filename);
    offset += header.length + filename.length + data.length;
    centralSize += entry.length + filename.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}
export function xlsx(
  columns: string[],
  rows: Row[],
  numericColumns: string[] = [],
) {
  const sheetRows = [
    columns,
    ...rows.map((r) => columns.map((k) => r[k] ?? '')),
  ]
    .map(
      (values, i) =>
        '<row r="' +
        (i + 1) +
        '">' +
        values
          .map((value, j) => {
            const address = column(j) + (i + 1),
              v = String(value);
            // Preserve bank account identifiers and high-precision amounts verbatim.
            const numeric =
              i > 0 &&
              numericColumns.includes(columns[j]) &&
              /^-?\d+(\.\d+)?$/.test(v) &&
              v.replace(/[^0-9]/g, '').length <= 15;
            return numeric
              ? '<c r="' + address + '"><v>' + v + '</v></c>'
              : '<c r="' +
                  address +
                  '" t="inlineStr"><is><t xml:space="preserve">' +
                  xml(v) +
                  '</t></is></c>';
          })
          .join('') +
        '</row>',
    )
    .join('');
  return zip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':
      '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Payroll" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>' +
      sheetRows +
      '</sheetData></worksheet>',
  });
}
