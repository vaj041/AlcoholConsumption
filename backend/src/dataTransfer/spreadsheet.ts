import { SaxesParser, SaxesTagNS } from 'saxes';
import { z } from 'zod';

export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_ROWS = 10000;
const NS = 'urn:schemas-microsoft-com:office:spreadsheet';
const invalidXmlCharacter = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const headers = {
  Metadata: ['key', 'value'],
  Drinks: ['exportId', 'name', 'volumeMl', 'alcoholPct', 'createdAt'],
  Entries: ['exportId', 'drinkExportId', 'date', 'quantity', 'createdAt'],
} as const;
type SheetName = keyof typeof headers;
type Cell = { type: string; value: string };
type Row = { number: number; cells: Cell[] };

const uuid = z.string().uuid().transform((value) => value.toLowerCase());
const instant = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  .refine((value) => {
    const date = new Date(value);
    return !Number.isNaN(date.valueOf()) && date.toISOString() === value;
  });
const int = z.number().int().min(-2147483648).max(2147483647);
const drinkSchema = z.object({
  exportId: uuid, name: z.string(), volumeMl: int,
  alcoholPct: z.number().finite(), createdAt: instant,
});
const entrySchema = z.object({
  exportId: uuid, drinkExportId: uuid, date: instant, quantity: int, createdAt: instant,
});
export type DrinkData = z.infer<typeof drinkSchema>;
export type EntryData = z.infer<typeof entrySchema>;
export type TransferData = { drinks: DrinkData[]; entries: EntryData[] };

export class TransferError extends Error {}
const fail = (message: string): never => { throw new TransferError(message); };
const attr = (tag: SaxesTagNS, name: string) =>
  Object.values(tag.attributes).find((a) => a.uri === NS && a.local === name)?.value;
const index = (value: string | undefined, previous: number) => {
  if (value === undefined) return previous + 1;
  if (!/^[1-9]\d*$/.test(value)) return fail('Invalid SpreadsheetML index');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= previous || parsed > 100000) return fail('Invalid SpreadsheetML index');
  return parsed;
};

function canonicalDecimal(value: string): string | null {
  if (value.length > 1024) return null;
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) return null;
  const fraction = match[3] ?? match[4] ?? '';
  let digits = `${match[2] ?? ''}${fraction}`.replace(/^0+/, '');
  if (!digits) return '0';
  const exponent = Number(match[5] ?? '0') - fraction.length;
  if (!Number.isSafeInteger(exponent)) return null;
  const withoutTrailingZeros = digits.replace(/0+$/, '');
  const scale = exponent + digits.length - withoutTrailingZeros.length;
  if (!Number.isSafeInteger(scale)) return null;
  digits = withoutTrailingZeros;
  return `${match[1] === '-' ? '-' : ''}${digits}e${scale}`;
}

export function parseSpreadsheet(buffer: Buffer): TransferData {
  if (buffer.length > MAX_BYTES) return fail('File exceeds the 4 MB limit');
  let xml: string;
  try { xml = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return fail('File must be valid UTF-8'); }

  const sheets = new Map<SheetName, Row[]>();
  const stack: SaxesTagNS[] = [];
  let sheet: SheetName | undefined;
  let tableSeen = false;
  let row: Row | undefined;
  let cell: Cell | undefined;
  let rowNumber = 0;
  let cellNumber = 0;
  let dataSeen = false;
  let dataRows = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => fail('DTD is not allowed'));
  parser.on('opentag', (tag) => {
    if (stack.length >= 32) fail('XML nesting is too deep');
    const parent = stack[stack.length - 1];
    if (Object.values(tag.attributes).some((a) => a.uri === NS && a.local === 'Formula')) {
      fail(`${sheet && row ? `${sheet} row ${row.number}: ` : ''}formulas are not allowed`);
    }
    if (stack.length === 0 && (tag.uri !== NS || tag.local !== 'Workbook')) fail('Expected a SpreadsheetML workbook');
    if (cell && parent?.uri === NS && parent.local === 'Data') fail('Nested cell data is not supported');
    if (tag.uri === NS && tag.local === 'Worksheet' && parent?.uri === NS && parent.local === 'Workbook') {
      const name = attr(tag, 'Name');
      if (!name || !Object.prototype.hasOwnProperty.call(headers, name) || sheets.has(name as SheetName)) fail('Unknown or duplicate worksheet');
      sheet = name as SheetName;
      sheets.set(sheet, []);
      tableSeen = false;
      rowNumber = 0;
    } else if (sheet && tag.uri === NS && tag.local === 'Table' && parent?.local === 'Worksheet' && parent.uri === NS) {
      if (tableSeen) fail(`${sheet}: duplicate table`);
      tableSeen = true;
    } else if (sheet && tag.uri === NS && tag.local === 'Row' && parent?.local === 'Table' && parent.uri === NS) {
      rowNumber = index(attr(tag, 'Index'), rowNumber);
      row = { number: rowNumber, cells: [] };
      if (sheets.get(sheet)!.length > 0 && sheet !== 'Metadata' && ++dataRows > MAX_ROWS) fail('File exceeds the 10000 row limit');
      if (sheet === 'Metadata' && sheets.get(sheet)!.length >= 5) fail('Too many metadata rows');
      cellNumber = 0;
    } else if (row && tag.uri === NS && tag.local === 'Cell' && parent?.local === 'Row' && parent.uri === NS) {
      cellNumber = index(attr(tag, 'Index'), cellNumber);
      if (cellNumber > headers[sheet!].length) fail(`${sheet} row ${row.number}: unknown column`);
      cell = { type: '', value: '' };
      dataSeen = false;
      row.cells[cellNumber - 1] = cell;
    } else if (cell && tag.uri === NS && tag.local === 'Data' && parent?.local === 'Cell' && parent.uri === NS) {
      if (dataSeen) fail(`${sheet} row ${row!.number}: duplicate cell data`);
      dataSeen = true;
      cell.type = attr(tag, 'Type') || '';
      if (cell.type !== 'String' && cell.type !== 'Number') fail(`${sheet} row ${row!.number}: unsupported cell type`);
    }
    if (parent?.uri === NS && ['Table', 'Row', 'Cell'].includes(parent.local)) {
      const allowed: Record<string, string[]> = { Table: ['Column', 'Row'], Row: ['Cell'], Cell: ['Data', 'NamedCell'] };
      if (tag.uri !== NS || !allowed[parent.local].includes(tag.local)) fail(`${sheet} row ${rowNumber}: unsupported XML structure`);
    }
    stack.push(tag);
  });
  const text = (value: string) => {
    const current = stack[stack.length - 1];
    if (cell && current?.uri === NS && current.local === 'Data') cell.value += value;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', (tag) => {
    if (tag.uri === NS && tag.local === 'Cell' && cell) cell = undefined;
    if (tag.uri === NS && tag.local === 'Row' && row) {
      sheets.get(sheet!)!.push(row);
      row = undefined;
    }
    if (tag.uri === NS && tag.local === 'Worksheet' && sheet) {
      if (!tableSeen) fail(`${sheet}: missing table`);
      sheet = undefined;
    }
    stack.pop();
  });
  try { parser.write(xml).close(); }
  catch (error) {
    if (error instanceof TransferError) throw error;
    return fail('Invalid XML');
  }
  if (sheets.size !== 3) return fail('Missing worksheet');

  function records(name: SheetName): { number: number; values: Record<string, Cell> }[] {
    const rows = sheets.get(name)!;
    if (!rows.length) return fail(`${name}: missing header`);
    const header = rows[0].cells;
    const expected: readonly string[] = headers[name];
    if (header.length !== expected.length || expected.some((h) => header.filter((c) => c?.type === 'String' && c.value === h).length !== 1)) {
      return fail(`${name} row ${rows[0].number}: invalid headers`);
    }
    return rows.slice(1).map((r) => {
      const values: Record<string, Cell> = {};
      header.forEach((h, i) => { values[h.value] = r.cells[i]; });
      if (name === 'Drinks' && (!values.name || (!values.name.type && values.name.value === ''))) {
        values.name = { type: 'String', value: '' };
      }
      if (expected.some((h) => !values[h] || !values[h].type || (values[h].value === '' && !(name === 'Drinks' && h === 'name')))) {
        fail(`${name} row ${r.number}: missing value`);
      }
      return { number: r.number, values };
    });
  }
  const metadata = new Map<string, string>();
  for (const { number, values } of records('Metadata')) {
    if (values.key.type !== 'String' || values.value.type !== 'String' || metadata.has(values.key.value) ||
        !['format', 'version', 'exportedAt', 'nameEncoding'].includes(values.key.value)) fail(`Metadata row ${number}: invalid metadata`);
    metadata.set(values.key.value, values.value.value);
  }
  if (metadata.get('format') !== 'alcohol-consumption-tracker' || metadata.get('version') !== '1' ||
      (metadata.has('exportedAt') && !instant.safeParse(metadata.get('exportedAt')).success) ||
      (metadata.has('nameEncoding') && metadata.get('nameEncoding') !== 'escaped-utf16-v1')) fail('Metadata: unsupported format or version');

  const parseRows = <T>(name: 'Drinks' | 'Entries', schema: z.ZodType<T>, numeric: string[]): T[] => {
    const ids = new Set<string>();
    return records(name).map(({ number, values }) => {
      const obj: Record<string, string | number> = {};
      for (const [key, cell] of Object.entries(values)) {
        if (numeric.includes(key)) {
          const parsedNumber = Number(cell.value);
          const canonical = canonicalDecimal(cell.value);
          if (cell.type !== 'Number' || canonical === null || !Number.isFinite(parsedNumber) ||
              canonical !== canonicalDecimal(String(parsedNumber))) fail(`${name} row ${number}: invalid ${key}`);
          obj[key] = parsedNumber;
        } else {
          if (cell.type !== 'String') fail(`${name} row ${number}: invalid ${key}`);
          obj[key] = name === 'Drinks' && key === 'name' && metadata.has('nameEncoding')
            ? decodeName(cell.value, number) : cell.value;
        }
      }
      const result = schema.safeParse(obj);
      if (!result.success) return fail(`${name} row ${number}: invalid ${result.error.issues[0]?.path.join('.') || 'value'}`);
      const value = result.data;
      const id = (value as { exportId: string }).exportId;
      if (ids.has(id)) fail(`${name} row ${number}: duplicate exportId`);
      ids.add(id);
      return value;
    });
  };
  const drinks = parseRows('Drinks', drinkSchema, ['volumeMl', 'alcoholPct']);
  const entries = parseRows('Entries', entrySchema, ['quantity']);
  const drinkIds = new Set(drinks.map((drink) => drink.exportId));
  const entryRows = records('Entries');
  entries.forEach((entry, i) => {
    if (!drinkIds.has(entry.drinkExportId)) fail(`Entries row ${entryRows[i].number}: missing drink reference`);
  });
  return { drinks, entries };
}

function encodeName(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(new RegExp(invalidXmlCharacter.source, 'gu'),
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
function decodeName(value: string, row: number): string {
  let decoded = '';
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '\\') { decoded += value[i]; continue; }
    if (value[i + 1] === '\\') { decoded += '\\'; i++; continue; }
    const digits = value.slice(i + 2, i + 6);
    if (value[i + 1] !== 'u' || !/^[0-9a-f]{4}$/i.test(digits)) fail(`Drinks row ${row}: invalid name encoding`);
    decoded += String.fromCharCode(parseInt(digits, 16));
    i += 5;
  }
  return decoded;
}
function escapeXml(value: string): string {
  if (invalidXmlCharacter.test(value)) fail('Data contains characters unsupported by XML');
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
}
export function createSpreadsheet(data: TransferData): Buffer {
  if (data.drinks.length + data.entries.length > MAX_ROWS) fail('Export exceeds the 10000 row limit');
  const encodeNames = data.drinks.some((drink) => invalidXmlCharacter.test(drink.name));
  const cell = (value: string | number) => `<Cell><Data ss:Type="${typeof value === 'number' ? 'Number' : 'String'}">${escapeXml(String(value))}</Data></Cell>`;
  const row = (values: (string | number)[]) => `<Row>${values.map(cell).join('')}</Row>`;
  const worksheet = (name: SheetName, rows: (string | number)[][]) =>
    `<Worksheet ss:Name="${name}"><Table>${row([...headers[name]])}${rows.map(row).join('')}</Table></Worksheet>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>` +
    `<Workbook xmlns="${NS}" xmlns:ss="${NS}">` +
    worksheet('Metadata', [['format', 'alcohol-consumption-tracker'], ['version', '1'], ['exportedAt', new Date().toISOString()],
      ...(encodeNames ? [['nameEncoding', 'escaped-utf16-v1']] : [])]) +
    worksheet('Drinks', data.drinks.map((d) => [d.exportId, encodeNames ? encodeName(d.name) : d.name, d.volumeMl, d.alcoholPct, d.createdAt])) +
    worksheet('Entries', data.entries.map((e) => [e.exportId, e.drinkExportId, e.date, e.quantity, e.createdAt])) +
    '</Workbook>';
  const buffer = Buffer.from(xml, 'utf8');
  if (buffer.length > MAX_BYTES) fail('Export exceeds the 4 MB limit');
  return buffer;
}
