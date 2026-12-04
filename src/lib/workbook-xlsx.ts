import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { SaxesParser } from 'saxes';
import type { ICellData, IRange, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/core';

export const MAX_XLSX_BYTES = 15 * 1024 * 1024;
export const XLSX_LIMITS = { sheets: 50, rows: 50_000, columns: 512, cells: 150_000 } as const;
const MAX_SNAPSHOT_BYTES = 12 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_PART_BYTES = 24 * 1024 * 1024;
const MAX_MERGES = 1_000;
const MAX_RULES = 200;
const MAX_RULE_AREA = 300_000;
const FILTER_PLUGIN = 'SHEET_FILTER_PLUGIN';
const CF_PLUGIN = 'SHEET_CONDITIONAL_FORMATTING_PLUGIN';
const LARGE_MESSAGE = '表格超出处理上限（最多 50 张表、每张 5 万行和 512 列、共 15 万个单元格），请拆分后重试。';

export class WorkbookXlsxError extends Error {
  readonly code: 'invalid_xlsx' | 'xlsx_too_large' | 'unsupported_xlsx' | 'invalid_snapshot';
  readonly status: number;
  constructor(code: WorkbookXlsxError['code'], message: string) {
    super(message);
    this.name = 'WorkbookXlsxError';
    this.code = code;
    this.status = code === 'xlsx_too_large' ? 413 : 400;
  }
}
function invalid(): never { throw new WorkbookXlsxError('invalid_xlsx', '无法打开此 XLSX 文件，请用 Excel 或 WPS 重新另存为 .xlsx 后重试。'); }
function tooLarge(message = LARGE_MESSAGE): never { throw new WorkbookXlsxError('xlsx_too_large', message); }
function badSnapshot(): never { throw new WorkbookXlsxError('invalid_snapshot', '工作簿内容无效，无法导出。'); }
function plain(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}
function recordValue(value: unknown, key: string) { return plain(value) && Object.hasOwn(value, key) ? value[key] : undefined; }

function parseCell(address = '') {
  const match = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/iu.exec(address);
  if (!match) return;
  let column = 0;
  for (const c of match[1].toUpperCase()) column = column * 26 + c.charCodeAt(0) - 64;
  return { row: Number(match[2]) - 1, column: column - 1 };
}
function parseRange(text = ''): IRange | undefined {
  const ends = text.split(':');
  if (ends.length > 2) return;
  const a = parseCell(ends[0]), b = parseCell(ends[1] ?? ends[0]);
  if (a && b && a.row <= b.row && a.column <= b.column) return { startRow: a.row, endRow: b.row, startColumn: a.column, endColumn: b.column };
}
function checkedRange(ref: string | undefined) {
  const box = parseRange(ref);
  if (!box) return invalid();
  if (box.endRow >= XLSX_LIMITS.rows || box.endColumn >= XLSX_LIMITS.columns) tooLarge();
  return box;
}
function validRange(box: unknown, rows: number, columns: number): box is IRange {
  return plain(box) && integer(box.startRow, 0, rows - 1) && integer(box.endRow, box.startRow, rows - 1) &&
    integer(box.startColumn, 0, columns - 1) && integer(box.endColumn, box.startColumn, columns - 1);
}
function gridRange(ref: string, rows: number, columns: number) {
  const box = parseRange(ref);
  if (!box || box.endRow >= 1_048_576 || box.endColumn >= 16_384) return invalid();
  if (box.startRow >= rows || box.startColumn >= columns) return;
  return { ...box, endRow: Math.min(box.endRow, rows - 1), endColumn: Math.min(box.endColumn, columns - 1) };
}
function area(box: IRange) { return (box.endRow - box.startRow + 1) * (box.endColumn - box.startColumn + 1); }
function a1(row: number, column: number) {
  let result = '';
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result;
  return `${result}${row + 1}`;
}
function a1Range(box: IRange) { return `${a1(box.startRow, box.startColumn)}:${a1(box.endRow, box.endColumn)}`; }
function bool(s?: string) { return s === '1' || s === 'true'; }

// ExcelJS expands the archive and creates cell objects for whole merged ranges.
// Bound the actual inflation and worksheet coordinates before handing bytes to it.
function readPackage(bytes: Buffer) {
  if (bytes.length > MAX_XLSX_BYTES) tooLarge('XLSX 文件超过 15 MB，请拆分后重试。');
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65_557); --end) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break;
  }
  if (end < 0 || end < bytes.length - 65_557) return invalid();
  const count = bytes.readUInt16LE(end + 10), central = bytes.readUInt32LE(end + 16);
  if (count > 512) tooLarge('XLSX 文件包含过多内部文件。');
  if (!count || bytes.readUInt32LE(end + 4) || bytes.readUInt16LE(end + 8) !== count ||
      central + bytes.readUInt32LE(end + 12) !== end) return invalid();
  const seen = new Set<string>();
  const parts = new Map<string, Buffer>();
  const spans: [number, number][] = [];
  let cursor = central, total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) return invalid();
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10);
    const compressed = bytes.readUInt32LE(cursor + 20), expanded = bytes.readUInt32LE(cursor + 24);
    const length = bytes.readUInt16LE(cursor + 28);
    const entryEnd = cursor + 46 + length + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
    const offset = bytes.readUInt32LE(cursor + 42);
    if (entryEnd > end || flags & 0x2041 || ![0, 8].includes(method) || bytes.readUInt16LE(cursor + 34) || offset + 30 > central ||
        bytes.readUInt32LE(offset) !== 0x04034b50 || bytes.readUInt16LE(offset + 6) !== flags || bytes.readUInt16LE(offset + 8) !== method) return invalid();
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + length);
    const localLen = bytes.readUInt16LE(offset + 26), start = offset + 30 + localLen + bytes.readUInt16LE(offset + 28);
    if (start + compressed > central || !rawName.equals(bytes.subarray(offset + 30, offset + 30 + localLen)) ||
        (!(flags & 8) && (bytes.readUInt32LE(offset + 18) !== compressed || bytes.readUInt32LE(offset + 22) !== expanded))) return invalid();
    const name = rawName.toString('utf8'), key = name.toLowerCase();
    if (!name || /[\u0000-\u001f\\]/u.test(name) || name.startsWith('/') || name.split('/').some((piece) => piece === '.' || piece === '..') || seen.has(key)) return invalid();
    seen.add(key);
    spans.push([offset, start + compressed]);
    total += expanded;
    if (expanded > MAX_PART_BYTES || total > MAX_ARCHIVE_BYTES) tooLarge('XLSX 解压后的内容过大，请拆分后重试。');
    const data = bytes.subarray(start, start + compressed);
    const content = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, expanded) });
    if (content.length !== expanded) return invalid();
    if (/\.(?:xml|rels)$/i.test(name)) parts.set(name, content);
    cursor = entryEnd;
  }
  spans.sort((a, b) => a[0] - b[0]);
  if (cursor !== end || spans.some(([start], i) => i !== 0 && start < spans[i - 1][1]) ||
      !parts.has('[Content_Types].xml') || !parts.has('xl/workbook.xml')) return invalid();
  // Active content is not part of the editor model. Refuse an archive containing macros even if renamed .xlsx.
  if ([...seen].some((name) => /(?:vbaproject\.bin|macrosheets\/|activex\/|embeddings\/)/i.test(name))) {
    throw new WorkbookXlsxError('unsupported_xlsx', '此文件包含宏、控件或嵌入对象，请另存为普通 XLSX 后再导入。');
  }
  return parts;
}

type Attrs = Record<string, string | undefined>;
function readXml(content: Buffer | undefined, open: (name: string, attrs: Attrs, parent: string | undefined) => void,
  close?: (name: string) => void, text?: (value: string, tag: string | undefined) => void) {
  if (!content) return invalid();
  const parser = new SaxesParser({ xmlns: false });
  const path: string[] = [];
  parser.on('error', invalid);
  parser.on('doctype', invalid);
  parser.on('opentag', ({ name, attributes }) => {
    const local = name.split(':').at(-1)!;
    if (path.length > 128) invalid();
    open(local, attributes, path.at(-1));
    path.push(local);
  });
  parser.on('closetag', () => { close?.(path.at(-1)!); path.pop(); });
  parser.on('text', (value) => { text?.(value, path.at(-1)); });
  parser.write(content.toString('utf8')).close();
}

type ValueFilter = { colId: number; filters: { blank?: true; filters?: string[] } };
type Filter = { ref: IRange; filterColumns?: ValueFilter[]; cachedFilteredOut?: number[] };
type CfRule = { ranges: IRange[]; cfId: string; stopIfTrue: boolean; rule: { type: 'highlightCell'; subType: 'formula' | 'duplicateValues' | 'uniqueValues'; style: IStyleData; value?: string } };
type SheetScan = { id: number; rows: Set<number>; cells: string[]; numeric: Map<string, number>; merges: IRange[]; endRow: number; endColumn: number; filter?: Filter; cfStop: Map<number, boolean> };

function inspect(bytes: Buffer, warnings: Set<string>) {
  const parts = readPackage(bytes);
  const relationships = new Map<string, string>();
  readXml(parts.get('xl/_rels/workbook.xml.rels'), (name, attrs) => {
    if (name === 'Relationship' && attrs.Id && /^[\w.-]{1,100}$/u.test(attrs.Id) &&
        !Object.hasOwn(Object.prototype, attrs.Id) && attrs.Target && attrs.Type?.endsWith('/worksheet') && attrs.TargetMode !== 'External') {
      const target = attrs.Target.startsWith('/') ? attrs.Target.slice(1) : `xl/${attrs.Target}`;
      relationships.set(attrs.Id, target);
    }
  });
  const sheets = new Map<string, SheetScan>();
  let sheetCount = 0;
  readXml(parts.get('xl/workbook.xml'), (tag, attrs, parent) => {
    if (tag === 'sheet' && parent === 'sheets') {
      if (++sheetCount > XLSX_LIMITS.sheets) tooLarge();
      const path = relationships.get(attrs['r:id'] ?? ''), id = Number(attrs.sheetId);
      if (!path) warnings.add('图表工作表或其他非网格工作表未导入。');
      else if (/^xl\/worksheets\/sheet\d+\.xml$/u.test(path) && integer(id, 1, 100_000) && !sheets.has(path) && ![...sheets.values()].some((entry) => entry.id === id)) {
        sheets.set(path, { id, rows: new Set(), cells: [], numeric: new Map(), merges: [], endRow: 0, endColumn: 0, cfStop: new Map() });
      } else invalid();
    } else if (tag === 'definedName') warnings.add('命名区域与打印设置未导入，使用命名区域的公式可能需要调整。');
    else if (tag === 'externalReference') warnings.add('外部工作簿链接未导入。');
  });
  if (!sheets.size) return invalid();
  const optionalFeatures: Record<string, string> = {
    drawing: '图表、图片、形状未导入。', legacyDrawing: '批注、图片或表单对象未导入。',
    dataValidations: '数据验证或单元格下拉列表未导入。', sheetProtection: '工作表保护设置未导入。',
    tablePart: 'Excel 表格对象未导入为结构化表格，其单元格数据仍可编辑。', pivotTablePart: '数据透视表未导入为可刷新对象。',
    pageSetup: '打印设置未导入。', sortState: '高级筛选和排序规则未导入。',
    hyperlinks: '超链接已转换成普通文字。', picture: '图表、图片、形状未导入。',
  };
  let cells = 0, mergeCount = 0, mergedArea = 0, ruleCount = 0;
  for (const [path, scan] of sheets) {
    let address: string | undefined, numeric = false, value = '', activeFilter: ValueFilter | undefined, possibleFilter = false;
    readXml(parts.get(path), (tag, a, parent) => {
      if (Object.hasOwn(optionalFeatures, tag)) warnings.add(optionalFeatures[tag]);
      if (tag === 'row' && parent === 'sheetData') {
        const row = Number(a.r);
        if (!integer(row, 1, XLSX_LIMITS.rows)) tooLarge();
        scan.rows.add(row);
        scan.endRow = Math.max(scan.endRow, row - 1);
        if (Number(a.outlineLevel)) warnings.add('行列的分组与折叠设置未导入。');
      } else if (tag === 'c' && parent === 'row') {
        const pos = parseCell(a.r);
        if (!pos || !a.r) invalid();
        if (pos.row >= XLSX_LIMITS.rows || pos.column >= XLSX_LIMITS.columns || ++cells > XLSX_LIMITS.cells) tooLarge();
        scan.endRow = Math.max(scan.endRow, pos.row);
        scan.endColumn = Math.max(scan.endColumn, pos.column);
        address = a.r;
        numeric = !a.t || a.t === 'n';
        value = '';
      } else if (tag === 'f' && parent === 'c' && ['array', 'dataTable'].includes(a.t ?? '')) {
        if (a.ref) checkedRange(a.ref);
        warnings.add('数组公式和模拟运算表可能无法完整往返。');
      } else if (tag === 'col' && parent === 'cols') {
        const min = Number(a.min), max = Number(a.max);
        if (!integer(min, 1, 16_384) || !integer(max, min, 16_384)) invalid();
        if (max <= XLSX_LIMITS.columns) scan.endColumn = Math.max(scan.endColumn, max - 1);
        else warnings.add('超出当前表格范围的整列样式仅保留在已有区域。');
        if (Number(a.outlineLevel)) warnings.add('行列的分组与折叠设置未导入。');
      } else if (tag === 'mergeCell' && parent === 'mergeCells') {
        const box = checkedRange(a.ref);
        if (++mergeCount > MAX_MERGES || (mergedArea += area(box)) > XLSX_LIMITS.cells) tooLarge('合并区域过大或过多，请拆分后重试。');
        scan.merges.push(box);
        scan.endRow = Math.max(scan.endRow, box.endRow);
        scan.endColumn = Math.max(scan.endColumn, box.endColumn);
      } else if (tag === 'autoFilter' && parent === 'worksheet') {
        const ref = checkedRange(a.ref);
        scan.filter = { ref };
        scan.endRow = Math.max(scan.endRow, ref.endRow);
        scan.endColumn = Math.max(scan.endColumn, ref.endColumn);
      } else if (scan.filter && tag === 'filterColumn' && parent === 'autoFilter') {
        const relative = Number(a.colId);
        activeFilter = integer(relative, 0, scan.filter.ref.endColumn - scan.filter.ref.startColumn)
          ? { colId: relative + scan.filter.ref.startColumn, filters: {} } : undefined;
        possibleFilter = false;
      } else if (activeFilter && tag === 'filters' && parent === 'filterColumn') {
        possibleFilter = true;
        if (bool(a.blank)) activeFilter.filters.blank = true;
      } else if (activeFilter && tag === 'filter' && parent === 'filters' && a.val !== undefined) {
        const values = (activeFilter.filters.filters ??= []);
        if (values.length >= 10_000) tooLarge('单个筛选选项过多，请简化筛选后重试。');
        values.push(a.val);
      } else if (activeFilter && (parent === 'filterColumn' || tag === 'dateGroupItem')) {
        possibleFilter = false;
        warnings.add('部分高级筛选条件未导入，已保留筛选区域。');
      } else if (tag === 'conditionalFormatting' && parent === 'worksheet') {
        for (const ref of (a.sqref ?? '').trim().split(/\s+/u)) {
          const box = parseRange(ref);
          if (!box || box.endRow >= 1_048_576 || box.endColumn >= 16_384) invalid();
          if (box.endRow < XLSX_LIMITS.rows) scan.endRow = Math.max(scan.endRow, box.endRow);
          if (box.endColumn < XLSX_LIMITS.columns) scan.endColumn = Math.max(scan.endColumn, box.endColumn);
        }
      } else if (tag === 'cfRule') {
        if (++ruleCount > MAX_RULES) tooLarge('条件格式规则过多，请减少规则后重试。');
        if (parent === 'conditionalFormatting') {
          scan.cfStop.set(Number(a.priority), bool(a.stopIfTrue));
          if (!['duplicateValues', 'uniqueValues', 'expression'].includes(a.type ?? '')) warnings.add('部分高级条件格式未导入。');
        }
      }
    }, (tag) => {
      if (tag === 'filterColumn') {
        if (scan.filter && activeFilter && possibleFilter) (scan.filter.filterColumns ??= []).push(activeFilter);
        activeFilter = undefined;
      } else if (tag === 'c' && address) {
        scan.cells.push(address);
        if (numeric && value.trim() && Number.isFinite(Number(value))) scan.numeric.set(address, Number(value));
        address = undefined;
      }
    }, (chunk, tag) => { if (address && numeric && tag === 'v' && value.length <= 100) value += chunk; });
  }
  if ([...parts.keys()].some((name) => /^xl\/(pivot|charts\/|externalLinks\/)/u.test(name))) warnings.add('透视表、图表等对象或外部链接未导入。');
  // Parse styles and shared strings fully here so no unsupported XML construct is passed to ExcelJS.
  for (const file of ['xl/styles.xml', 'xl/sharedStrings.xml']) {
    if (parts.has(file)) readXml(parts.get(file), () => {});
  }
  const theme: Record<string, string> = {};
  const themePart = parts.get('xl/theme/theme1.xml');
  if (themePart) readXml(themePart, (tag, a, parent) => {
    const hex = tag === 'srgbClr' ? a.val : tag === 'sysClr' ? a.lastClr : undefined;
    if (parent && hex && /^[\da-f]{6}$/iu.test(hex)) theme[parent] = hex;
  });
  // Pass just the parts this adapter uses to ExcelJS. In particular, named ranges can
  // allocate a cell matrix as large as the full Excel grid, even in a tiny file.
  const safeArchive = new JSZip();
  const safeWorkbook = parts.get('xl/workbook.xml')!.toString('utf8')
    .replace(/<definedNames(?:\s[^>]*)?\s*\/>|<definedNames(?:\s[^>]*)?>[\s\S]*?<\/definedNames\s*>/gu, '');
  const checkedWorkbook = Buffer.from(safeWorkbook);
  readXml(checkedWorkbook, (tag) => { if (tag === 'definedName') invalid(); });
  safeArchive.file('xl/workbook.xml', checkedWorkbook);
  const rels = [...relationships.entries()].filter(([, path]) => sheets.has(path)).map(([id, path]) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/${path}"/>`);
  safeArchive.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  for (const [file, scan] of sheets) {
    const content = parts.get(file);
    if (!content) return invalid();
    const columns = Math.max(26, scan.endColumn + 1);
    // Excel and WPS sometimes record defaults as a column span ending at XFD.
    // Keep the portion that applies to the current editor grid.
    const clipped = content.toString('utf8').replace(/<col\s+[^>]*\/>/gu, (entry) => {
      const min = Number(/\bmin=(["'])(\d+)\1/u.exec(entry)?.[2]);
      const max = Number(/\bmax=(["'])(\d+)\1/u.exec(entry)?.[2]);
      if (min > columns) return '';
      return max > columns ? entry.replace(/\bmax=(["'])\d+\1/u, `max="${columns}"`) : entry;
    });
    // Verify the modified copy, including any unusual formatting of column tags.
    readXml(Buffer.from(clipped), (tag, a, parent) => {
      if (tag === 'col' && parent === 'cols' && !integer(Number(a.max), Number(a.min), columns)) invalid();
    });
    safeArchive.file(file, clipped);
  }
  for (const file of ['xl/styles.xml', 'xl/sharedStrings.xml']) {
    const content = parts.get(file);
    if (content) safeArchive.file(file, content);
  }
  return { scans: new Map([...sheets.values()].map((sheet) => [sheet.id, sheet])), theme, safeArchive };
}

const themeOrder = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const themeDefaults = ['FFFFFF', '000000', 'EEECE1', '1F497D', '4F81BD', 'C0504D', '9BBB59', '8064A2', '4BACC6', 'F79646', '0000FF', '800080'];
const indexedColors = ('000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF ' +
  '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 ' +
  '9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF ' +
  '00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 ' +
  '003366 339966 003300 333300 993300 993366 333399 333333 000000 FFFFFF').split(' ');
const borderStyles = ['', 'thin', 'hair', 'dotted', 'dashed', 'dashDot', 'dashDotDot', 'double', 'medium', 'mediumDashed', 'mediumDashDot', 'mediumDashDotDot', 'slantDashDot', 'thick'] as const;
const sides = [['top', 't'], ['right', 'r'], ['bottom', 'b'], ['left', 'l']] as const;
const hAlign = ['', 'left', 'center', 'right', 'justify', 'justify', 'distributed'] as const;
const vAlign = ['', 'top', 'middle', 'bottom'] as const;
const underlineTypes = { single: 12, double: 10, singleAccounting: 18, doubleAccounting: 19 } as const;
function colorToCss(color: (Partial<ExcelJS.Color> & { tint?: number; indexed?: number }) | undefined, theme: Record<string, string>) {
  if (!color) return;
  let hex = color.argb?.slice(-6) ?? (color.theme !== undefined ? theme[themeOrder[color.theme]] ?? themeDefaults[color.theme] : indexedColors[color.indexed ?? -1]);
  if (!hex || !/^[0-9a-f]{6}$/iu.test(hex)) return;
  if (color.tint && Math.abs(color.tint) <= 1) {
    // Excel tints vary lightness in HSL, preserving the base hue and saturation.
    const rgb = hex.match(/../gu)!.map((s) => parseInt(s, 16) / 255);
    const min = Math.min(...rgb), max = Math.max(...rgb), luminance = (max + min) / 2;
    const target = color.tint < 0 ? luminance * (1 + color.tint) : luminance * (1 - color.tint) + color.tint;
    const baseChroma = 1 - Math.abs(2 * luminance - 1), targetChroma = 1 - Math.abs(2 * target - 1);
    hex = rgb.map((channel) => Math.round(255 * Math.max(0, Math.min(1, target + (baseChroma ? (channel - luminance) * targetChroma / baseChroma : 0)))).toString(16).padStart(2, '0')).join('');
  }
  return `#${hex.toUpperCase()}`;
}
function cssToColor(color: unknown, warnings: Set<string>): Partial<ExcelJS.Color> | undefined {
  const input = recordValue(color, 'rgb');
  if (typeof input === 'string') {
    if (/^#[a-f0-9]{6}$/iu.test(input)) return { argb: `FF${input.slice(1).toUpperCase()}` };
    if (/^#[a-f0-9]{3}$/iu.test(input)) return { argb: `FF${input.slice(1).split('').map((s) => s + s).join('').toUpperCase()}` };
    const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[\d.]+)?\s*\)$/iu.exec(input);
    if (rgb && rgb.slice(1).every((s) => Number(s) <= 255)) return { argb: `FF${rgb.slice(1).map((s) => Number(s).toString(16).padStart(2, '0')).join('').toUpperCase()}` };
  }
  if (color != null) warnings.add('部分主题颜色或透明颜色未能完整导出。');
}
function toUniverStyle(s: Partial<ExcelJS.Style> | undefined, theme: Record<string, string>, warnings: Set<string>): IStyleData {
  const out: IStyleData = {};
  if (!s) return out;
  if (s.font) {
    const f = s.font;
    if (f.name) out.ff = f.name;
    if (f.size) out.fs = f.size;
    if (f.bold !== undefined) out.bl = f.bold ? 1 : 0;
    if (f.italic !== undefined) out.it = f.italic ? 1 : 0;
    if (f.strike !== undefined) out.st = { s: f.strike ? 1 : 0 };
    if (f.underline !== undefined && f.underline !== false && f.underline !== 'none') out.ul = { s: 1, t: f.underline === true ? 12 : underlineTypes[f.underline] };
    if (f.vertAlign) out.va = f.vertAlign === 'subscript' ? 2 : 3;
    const color = colorToCss(f.color, theme);
    if (color) out.cl = { rgb: color };
  }
  if (s.fill?.type === 'pattern' && s.fill.pattern === 'solid') {
    const color = colorToCss(s.fill.fgColor ?? s.fill.bgColor, theme);
    if (color) out.bg = { rgb: color };
  } else if (s.fill && (s.fill.type === 'gradient' || s.fill.pattern !== 'none')) warnings.add('渐变、图案填充未导入，纯色填充会保留。');
  if (s.numFmt && s.numFmt.toLowerCase() !== 'general') out.n = { pattern: s.numFmt };
  if (s.alignment) {
    const a = s.alignment;
    const ht = hAlign.indexOf(a.horizontal === 'centerContinuous' ? 'center' : a.horizontal as typeof hAlign[number]);
    const vt = vAlign.indexOf(a.vertical as typeof vAlign[number]);
    if (ht > 0) out.ht = ht;
    if (vt > 0) out.vt = vt;
    if (a.wrapText !== undefined) out.tb = a.wrapText ? 3 : 1;
    if (a.shrinkToFit !== undefined) out.stf = a.shrinkToFit ? 1 : 0;
    if (a.textRotation === 'vertical') out.tr = { a: 0, v: 1 };
    else if (typeof a.textRotation === 'number' && a.textRotation !== 0) out.tr = { a: a.textRotation };
    if (a.readingOrder) out.td = a.readingOrder === 'rtl' ? 2 : 1;
    if (a.indent || ['fill', 'centerContinuous'].includes(a.horizontal ?? '') || ['distributed', 'justify'].includes(a.vertical ?? '')) warnings.add('部分高级对齐或缩进样式已简化。');
  }
  for (const [from, to] of sides) {
    const side = s.border?.[from];
    const kind = borderStyles.indexOf(side?.style ?? '');
    if (kind > 0) (out.bd ??= {})[to] = { s: kind, cl: { rgb: colorToCss(side?.color, theme) ?? '#000000' } };
  }
  const diagonal = s.border?.diagonal;
  const kind = borderStyles.indexOf(diagonal?.style ?? '');
  if (diagonal && kind > 0) {
    const line = { s: kind, cl: { rgb: colorToCss(diagonal.color, theme) ?? '#000000' } };
    if (diagonal.down) (out.bd ??= {}).tl_br = line;
    if (diagonal.up) (out.bd ??= {}).bl_tr = line;
  }
  return out;
}
function toExcelStyle(input: unknown, warnings: Set<string>): Partial<ExcelJS.Style> {
  if (!plain(input)) return {};
  const s = input as IStyleData;
  const out: Partial<ExcelJS.Style> = {}, font: Partial<ExcelJS.Font> = {}, alignment: Partial<ExcelJS.Alignment> = {};
  if (typeof s.ff === 'string') font.name = s.ff;
  if (typeof s.fs === 'number' && s.fs > 0) font.size = s.fs;
  if (s.bl !== undefined) font.bold = s.bl === 1;
  if (s.it !== undefined) font.italic = s.it === 1;
  if (s.st?.s !== undefined) font.strike = s.st.s === 1;
  if (s.ul?.s) font.underline = Object.entries(underlineTypes).find(([, value]) => value === s.ul?.t)?.[0] as ExcelJS.Font['underline'] ?? 'single';
  if (s.va === 2 || s.va === 3) font.vertAlign = s.va === 2 ? 'subscript' : 'superscript';
  const fontColor = cssToColor(s.cl, warnings);
  if (fontColor) font.color = fontColor;
  if (Object.keys(font).length) out.font = font;
  if (typeof s.n?.pattern === 'string') out.numFmt = s.n.pattern;
  const bg = cssToColor(s.bg, warnings);
  if (bg) out.fill = { type: 'pattern', pattern: 'solid', fgColor: bg };
  const horizontal = hAlign[s.ht ?? 0], vertical = vAlign[s.vt ?? 0];
  if (horizontal) alignment.horizontal = horizontal;
  if (vertical) alignment.vertical = vertical;
  if (s.tb !== undefined) alignment.wrapText = s.tb === 3;
  if (s.stf !== undefined) alignment.shrinkToFit = s.stf === 1;
  if (s.tr?.v === 1) alignment.textRotation = 'vertical';
  else if (integer(s.tr?.a, -90, 90)) alignment.textRotation = s.tr!.a;
  if (s.td === 1 || s.td === 2) alignment.readingOrder = s.td === 1 ? 'ltr' : 'rtl';
  if (Object.keys(alignment).length) out.alignment = alignment;
  for (const [to, from] of sides) {
    const border = s.bd?.[from];
    const style = borderStyles[border?.s ?? 0];
    if (style) (out.border ??= {})[to] = { style, color: cssToColor(border?.cl, warnings) };
  }
  const diagonal = s.bd?.tl_br ?? s.bd?.bl_tr;
  const diagonalStyle = borderStyles[diagonal?.s ?? 0];
  if (diagonalStyle) (out.border ??= {}).diagonal = { style: diagonalStyle, color: cssToColor(diagonal?.cl, warnings), down: !!s.bd?.tl_br, up: !!s.bd?.bl_tr };
  if (s.pd || s.ol || s.bbl || s.eastAsiaFontFamily) warnings.add('部分高级文字格式未能完整导出。');
  return out;
}
function formulaCanRun(formula: string) {
  return !/\[[^\]]+\][^!\s]*!|\[[^\]]+\][^']*'!|(?:^|[^\w.])(?:_xlfn\.)?(?:WEBSERVICE|IMPORTDATA|IMPORTHTML|IMPORTXML|IMPORTRANGE|HYPERLINK|RTD|CALL|REGISTER\.ID)\s*\(|\|[^!]{1,200}!/iu.test(formula);
}
function normalizeFormula(formula: string) { return formula.startsWith('=') ? formula : `=${formula}`; }
function fromCell(value: ExcelJS.CellValue, numeric: number | undefined, date1904: boolean, warnings: Set<string>): ICellData {
  if (value == null) return {};
  if (typeof value === 'string') return { v: value, t: 4 };
  if (typeof value === 'boolean') return { v: value, t: 3 };
  if (typeof value === 'number') return { v: value, t: 2 };
  if (value instanceof Date) return { v: numeric ?? 25569 + value.getTime() / 86400000 - (date1904 ? 1462 : 0), t: 2 };
  if ('error' in value) return { v: value.error, t: 4, custom: { xlsxError: value.error } };
  if ('richText' in value) {
    warnings.add('单元格内分段字体已转换成普通文字，整格样式仍会保留。');
    return { v: value.richText.map(({ text }) => text).join(''), t: 4 };
  }
  if ('hyperlink' in value) {
    warnings.add('超链接已转换成普通文字。');
    return { v: value.text, t: 4 };
  }
  if ('result' in value) return fromCell(value.result, numeric, date1904, warnings);
  return {};
}

export async function importXlsx(input: Uint8Array, name = '导入工作簿'): Promise<{ workbook: IWorkbookData; warnings: string[] }> {
  const warnings = new Set<string>();
  const source = new ExcelJS.Workbook();
  let preflight: ReturnType<typeof inspect>;
  try {
    const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    preflight = inspect(bytes, warnings);
    await source.xlsx.load(await preflight.safeArchive.generateAsync({ type: 'nodebuffer' }) as unknown as ArrayBuffer, {
      ignoreNodes: ['dataValidations', 'drawing', 'picture', 'legacyDrawing', 'hyperlinks', 'tableParts'],
    });
  } catch (cause) {
    if (cause instanceof WorkbookXlsxError) throw cause;
    return invalid();
  }
  if (source.worksheets.length !== preflight.scans.size) return invalid();
  const date1904 = !!source.properties.date1904;
  const workbook = {
    id: randomUUID(), name, appVersion: '1.6.2', locale: 'zhCN', dateSystem: date1904 ? 'date1904' : 'date1900',
    styles: {}, sheetOrder: [], sheets: {}, resources: [],
  } as unknown as IWorkbookData;
  const filterData: Record<string, Filter> = {}, cfData: Record<string, CfRule[]> = {};
  const styleIds = new Map<string, string>();
  const styleCache = new WeakMap<object, string | undefined>();
  const intern = (style: Partial<ExcelJS.Style> | undefined) => {
    if (!style) return;
    if (styleCache.has(style)) return styleCache.get(style);
    const data = toUniverStyle(style, preflight.theme, warnings);
    if (!Object.keys(data).length) { styleCache.set(style, undefined); return; }
    const key = JSON.stringify(data);
    let id = styleIds.get(key);
    if (!id) {
      id = `xlsx-${styleIds.size + 1}`;
      styleIds.set(key, id);
      workbook.styles[id] = data;
    }
    styleCache.set(style, id);
    return id;
  };
  let cfArea = 0;
  for (const sheet of source.worksheets) {
    const id = randomUUID(), scan = preflight.scans.get(sheet.id);
    if (!scan) return invalid();
    const view = sheet.views?.[0];
    const freezeX = view?.state === 'frozen' && integer(view.xSplit, 0, XLSX_LIMITS.columns - 1) ? view.xSplit : 0;
    const freezeY = view?.state === 'frozen' && integer(view.ySplit, 0, XLSX_LIMITS.rows - 1) ? view.ySplit : 0;
    const freezeAt = view?.state === 'frozen' ? parseCell(view.topLeftCell) : undefined;
    const startRow = freezeY ? Math.max(freezeY, Math.min(XLSX_LIMITS.rows - 1, freezeAt?.row ?? freezeY)) : -1;
    const startColumn = freezeX ? Math.max(freezeX, Math.min(XLSX_LIMITS.columns - 1, freezeAt?.column ?? freezeX)) : -1;
    if (view?.state === 'split') warnings.add('普通拆分视图未导入，冻结窗格会保留。');
    const target: Partial<IWorksheetData> = {
      id, name: sheet.name, rowCount: Math.max(1000, scan.endRow + 1, startRow + 1), columnCount: Math.max(26, scan.endColumn + 1, startColumn + 1),
      hidden: sheet.state === 'veryHidden' ? 2 : sheet.state === 'hidden' ? 1 : 0,
      tabColor: colorToCss(sheet.properties.tabColor, preflight.theme) ?? '',
      defaultRowHeight: (sheet.properties.defaultRowHeight || 15) * 4 / 3,
      defaultColumnWidth: sheet.properties.defaultColWidth ? widthToPixels(sheet.properties.defaultColWidth) : 72,
      zoomRatio: (view?.zoomScale || 100) / 100,
      freeze: { xSplit: freezeX, ySplit: freezeY, startRow, startColumn },
      showGridlines: view?.showGridLines === false ? 0 : 1, rightToLeft: view?.rightToLeft ? 1 : 0,
      rowHeader: { width: 46, hidden: view?.showRowColHeaders === false ? 1 : 0 },
      columnHeader: { height: 20, hidden: view?.showRowColHeaders === false ? 1 : 0 },
      mergeData: scan.merges, cellData: {}, rowData: {}, columnData: {},
    };
    const hiddenByFilter: number[] = [];
    for (const rowNum of scan.rows) {
      const row = sheet.getRow(rowNum);
      const r = rowNum - 1, s = intern((row as ExcelJS.Row & { style?: Partial<ExcelJS.Style> }).style);
      const filtered = row.hidden && scan.filter?.filterColumns?.length && r > scan.filter.ref.startRow && r <= scan.filter.ref.endRow;
      if (filtered) hiddenByFilter.push(r);
      if (s || row.height || (row.hidden && !filtered)) target.rowData![r] = { s, h: row.height ? row.height * 4 / 3 : undefined, hd: row.hidden && !filtered ? 1 : undefined };
    }
    if (scan.filter) {
      if (scan.filter.filterColumns?.length) scan.filter.cachedFilteredOut = hiddenByFilter;
      filterData[id] = scan.filter;
    }
    sheet.columns?.forEach((column, index) => {
      const s = intern(column.style);
      const width = column.isCustomWidth && typeof column.width === 'number' ? widthToPixels(column.width) : undefined;
      if (s || column.hidden || width) target.columnData![index] = { s, w: width, hd: column.hidden ? 1 : undefined };
    });
    for (const addr of scan.cells) {
      const { row, column } = parseCell(addr)!;
      const cell = sheet.getRow(row + 1).getCell(column + 1);
      const result = cell.type === ExcelJS.ValueType.Merge ? {} : fromCell(cell.value, scan.numeric.get(addr), date1904, warnings);
      if (cell.type === ExcelJS.ValueType.Formula) {
        const formula = cell.formula;
        if (formula && formulaCanRun(formula)) result.f = normalizeFormula(formula);
        else warnings.add('外部链接与外部数据公式未导入，只保留文件中已有的结果。');
      }
      const s = intern(cell.style);
      if (s) result.s = s;
      if (Object.keys(result).length) (target.cellData![row] ??= {})[column] = result;
    }
    type ExcelRule = { type: string; operator?: string; style?: Partial<ExcelJS.Style>; priority: number; formulae?: unknown[] };
    const importedRules: { priority: number; value: CfRule }[] = [];
    const { conditionalFormattings: formatting } = sheet as ExcelJS.Worksheet & { conditionalFormattings?: { ref: string; rules: ExcelRule[] }[] };
    for (const collection of formatting ?? []) {
      const rawRanges = collection.ref.trim().split(/\s+/u);
      const ranges = rawRanges.flatMap((ref) => {
        const raw = parseRange(ref);
        const clipped = gridRange(ref, target.rowCount!, target.columnCount!);
        if (!clipped || (raw && area(raw) !== area(clipped))) warnings.add('整行或整列条件格式已保留在当前工作表范围内。');
        return clipped ? [clipped] : [];
      });
      if (!ranges.length) continue;
      for (const rule of collection.rules) {
        cfArea += ranges.reduce((sum, box) => sum + area(box), 0);
        if (cfArea > MAX_RULE_AREA) {
          warnings.add('部分条件格式覆盖范围过大，未导入。');
          continue;
        }
        const common = { ranges, cfId: randomUUID(), stopIfTrue: scan.cfStop.get(rule.priority) ?? false };
        const base = { type: 'highlightCell' as const, style: toUniverStyle(rule.style, preflight.theme, warnings) };
        if (rule.type === 'duplicateValues' || rule.type === 'uniqueValues') {
          importedRules.push({ priority: rule.priority, value: { ...common, rule: { ...base, subType: rule.type } } });
        } else {
          const formula = rule.type === 'expression' && typeof rule.formulae?.[0] === 'string' ? normalizeFormula(rule.formulae[0]) : undefined;
          if (formula && formulaCanRun(formula)) importedRules.push({ priority: rule.priority, value: { ...common, rule: { ...base, subType: 'formula', value: formula } } });
          else warnings.add('部分高级条件格式未导入。');
        }
      }
    }
    if (importedRules.length) cfData[id] = importedRules.sort((a, b) => a.priority - b.priority).map(({ value }) => value);
    workbook.sheetOrder.push(id);
    workbook.sheets[id] = target;
  }
  if (Object.keys(filterData).length) workbook.resources!.push({ name: FILTER_PLUGIN, data: JSON.stringify(filterData) });
  if (Object.keys(cfData).length) workbook.resources!.push({ name: CF_PLUGIN, data: JSON.stringify(cfData) });
  if (Buffer.byteLength(JSON.stringify(workbook)) > MAX_SNAPSHOT_BYTES) tooLarge('导入后的工作簿超过 12 MB，请拆分后重试。');
  return { workbook, warnings: [...warnings] };
}
function widthToPixels(width: number) { return Math.max(1, Math.round(width * 7 + 5)); }
function pixelsToWidth(pixels: number) { return Math.max(0.1, (pixels - 5) / 7); }

function readResource(snapshot: IWorkbookData, name: string, warnings: Set<string>): Record<string, unknown> {
  if (!Array.isArray(snapshot.resources)) return {};
  const resource = snapshot.resources.find((entry) => entry?.name === name && typeof entry.data === 'string');
  if (!resource) return {};
  try {
    const data: unknown = JSON.parse(resource.data);
    if (plain(data)) return data;
  } catch { /* The workbook grid can still be exported. */ }
  warnings.add(name === FILTER_PLUGIN ? '筛选设置无法读取，未导出。' : '条件格式设置无法读取，未导出。');
  return {};
}
function xmlAttribute(str: string) {
  return str.replace(/[&<>"'\r\n\t]/gu, (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\r': '&#13;', '\n': '&#10;', '\t': '&#9;' })[s]!);
}
function filterPatch(data: Record<string, unknown>, ref: IRange, warnings: Set<string>) {
  const result: string[] = [];
  for (const entry of Array.isArray(data.filterColumns) ? data.filterColumns.slice(0, XLSX_LIMITS.columns) : []) {
    if (!plain(entry) || !integer(entry.colId, ref.startColumn, ref.endColumn) || !plain(entry.filters) || entry.colorFilters || entry.customFilters) {
      warnings.add('部分高级筛选条件未导出，已保留筛选区域。');
      continue;
    }
    const values = Array.isArray(entry.filters.filters) ? entry.filters.filters : [];
    if (values.length > 10_000) return tooLarge('单个筛选选项过多，请简化筛选后重试。');
    const attributes = entry.filters.blank === true ? ' blank="1"' : '';
    const children = values.filter((value): value is string => typeof value === 'string').map((value) => `<filter val="${xmlAttribute(value)}"/>`).join('');
    result.push(`<filterColumn colId="${entry.colId - ref.startColumn}"><filters${attributes}>${children}</filters></filterColumn>`);
  }
  return result.join('');
}
function workbookResources(snapshot: IWorkbookData, warnings: Set<string>) {
  const filters = readResource(snapshot, FILTER_PLUGIN, warnings), cf = readResource(snapshot, CF_PLUGIN, warnings);
  return { filters, cf };
}
function safeNumber(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
}
const errorValues = new Set(['#N/A', '#REF!', '#NAME?', '#DIV/0!', '#NULL!', '#VALUE!', '#NUM!']);
function excelCellValue(raw: ICellData, warnings: Set<string>): ExcelJS.CellValue {
  let value: ExcelJS.CellValue = raw.v == null ? null : raw.v;
  if (raw.p) {
    const text = raw.p.body?.dataStream;
    if (typeof text === 'string' && typeof value !== 'string') value = text.replace(/\r\n$/u, '').replace(/\r/gu, '\n');
    if (raw.p.body?.textRuns?.length) warnings.add('单元格内分段文字格式已简化，文字仍会导出。');
  }
  if (value != null && !['string', 'number', 'boolean'].includes(typeof value)) badSnapshot();
  if (typeof value === 'string' && value.length > 32_767) throw new WorkbookXlsxError('unsupported_xlsx', '单元格文字超过 Excel 的 32767 字符上限，请拆分单元格后再导出。');
  if (typeof value === 'number' && !Number.isFinite(value)) badSnapshot();
  if ((raw.t === 1 || raw.t === 4) && value != null) value = String(value);
  if (raw.t === 3 && (value === 0 || value === 1)) value = value === 1;
  if (typeof value === 'string' && value === raw.custom?.xlsxError && errorValues.has(value)) value = { error: value as ExcelJS.CellErrorValue['error'] };
  if (raw.f != null && typeof raw.f !== 'string') badSnapshot();
  if (typeof raw.f === 'string' && raw.f.length > 1) {
    if (raw.f.length > 8193) throw new WorkbookXlsxError('unsupported_xlsx', '有公式超过 Excel 的 8192 字符上限，请缩短后再导出。');
    if (!formulaCanRun(raw.f)) warnings.add('外部链接与外部数据公式未导出，只保留已有结果。');
    else return { formula: raw.f.replace(/^=/u, ''), result: value ?? undefined };
  }
  return value;
}

type SheetPatch = { id: number; filter: string; rules: Map<number, { type: string; stop: boolean }> };
async function patchNativeRules(bytes: Buffer, patches: SheetPatch[]) {
  if (!patches.length) return bytes;
  // ExcelJS writes range-only filters and does not serialize native duplicate rules
  // or stopIfTrue. Add the missing fields to the XML it just generated.
  const zip = await JSZip.loadAsync(bytes);
  for (const { id, filter, rules } of patches) {
    const path = `xl/worksheets/sheet${id}.xml`, file = zip.file(path);
    if (!file) return badSnapshot();
    let xml = await file.async('string');
    if (filter) xml = xml.replace(/<autoFilter\s+ref="([^"]+)"\s*\/>/u, (_, ref: string) => `<autoFilter ref="${ref}">${filter}</autoFilter>`);
    if (rules.size) xml = xml.replace(/<cfRule\b([^>]+)>([\s\S]*?)<\/cfRule>/gu, (original, attrs: string, contents: string) => {
      const rule = rules.get(Number(/\bpriority="(\d+)"/u.exec(attrs)?.[1]));
      if (!rule) return original;
      if (rule.stop) attrs += ' stopIfTrue="1"';
      if (rule.type === 'formula') return `<cfRule${attrs}>${contents}</cfRule>`;
      return `<cfRule${attrs.replace(/\btype="expression"/u, `type="${rule.type}"`)}/>`;
    });
    zip.file(path, xml);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function exportXlsx(input: unknown): Promise<{ bytes: Buffer; warnings: string[] }> {
  if (!plain(input) || !Array.isArray(input.sheetOrder) || !input.sheetOrder.length || !plain(input.sheets)) return badSnapshot();
  if (input.sheetOrder.length > XLSX_LIMITS.sheets) tooLarge();
  const snapshot = input as unknown as IWorkbookData;
  const warnings = new Set<string>();
  const { filters, cf } = workbookResources(snapshot, warnings);
  const book = new ExcelJS.Workbook();
  book.properties.date1904 = snapshot.dateSystem === 'date1904';
  book.calcProperties.fullCalcOnLoad = true;
  const seen = new Set<string>(), patches: SheetPatch[] = [];
  let usedCells = 0, mergedCells = 0, mergeCount = 0, ruleCount = 0, ruleArea = 0;
  const getStyle = (value: unknown) => {
    const style = typeof value === 'string' ? recordValue(snapshot.styles, value) : value;
    return toExcelStyle(style, warnings);
  };
  const workbookStyle = getStyle(snapshot.defaultStyle);
  for (const key of snapshot.sheetOrder) {
    if (typeof key !== 'string' || !Object.hasOwn(snapshot.sheets, key)) return badSnapshot();
    const source = snapshot.sheets[key];
    const name = source?.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 31 || /[\\/*?:\[\]\u0000-\u001f]/u.test(name) || name.startsWith("'") || name.endsWith("'") || seen.has(name.toLowerCase())) {
      throw new WorkbookXlsxError('unsupported_xlsx', '工作表名称不符合 Excel 规则：名称应唯一、最多 31 个字符，不能含特殊符号。');
    }
    seen.add(name.toLowerCase());
    if (!integer(source.rowCount, 1, XLSX_LIMITS.rows) || !integer(source.columnCount, 1, XLSX_LIMITS.columns)) tooLarge();
    const rows = source.rowCount!, columns = source.columnCount!;
    const sheet = book.addWorksheet(name);
    sheet.state = source.hidden === 2 ? 'veryHidden' : source.hidden === 1 ? 'hidden' : 'visible';
    const baseStyle = { ...workbookStyle, ...getStyle(source.defaultStyle) };
    const xSplit = integer(source.freeze?.xSplit, 1, columns - 1) ? source.freeze!.xSplit : 0;
    const ySplit = integer(source.freeze?.ySplit, 1, rows - 1) ? source.freeze!.ySplit : 0;
    const startRow = integer(source.freeze?.startRow, ySplit, rows - 1) ? source.freeze!.startRow : ySplit;
    const startColumn = integer(source.freeze?.startColumn, xSplit, columns - 1) ? source.freeze!.startColumn : xSplit;
    const view = { showGridLines: source.showGridlines !== 0, rightToLeft: source.rightToLeft === 1,
      showRowColHeaders: source.rowHeader?.hidden !== 1 && source.columnHeader?.hidden !== 1,
      zoomScale: Math.round((safeNumber(source.zoomRatio, 0.1, 4) ?? 1) * 100) };
    sheet.views = [xSplit || ySplit ? { ...view, state: 'frozen', xSplit, ySplit, topLeftCell: a1(startRow, startColumn) } : { ...view, state: 'normal' }];
    const tabColor = source.tabColor ? cssToColor({ rgb: source.tabColor }, warnings) : undefined;
    if (tabColor) sheet.properties.tabColor = tabColor;
    const rowHeight = safeNumber(source.defaultRowHeight, 1, 546);
    const columnWidth = safeNumber(source.defaultColumnWidth, 1, 1790);
    if (rowHeight !== undefined) sheet.properties.defaultRowHeight = rowHeight * 0.75;
    if (columnWidth !== undefined) sheet.properties.defaultColWidth = pixelsToWidth(columnWidth);
    if (Object.keys(baseStyle).length) {
      // ExcelJS has no workbook or worksheet default style setter. A column span
      // preserves the default within the editor's current sheet size.
      for (let ci = 0; ci < columns; ci++) sheet.getColumn(ci + 1).style = baseStyle as ExcelJS.Style;
    }
    for (const [index, settings] of Object.entries(source.columnData ?? {})) {
      if (!/^\d+$/u.test(index) || !integer(Number(index), 0, columns - 1) || !plain(settings)) return badSnapshot();
      const width = safeNumber(settings.w, 1, 1790), column = sheet.getColumn(Number(index) + 1);
      if (width !== undefined) column.width = pixelsToWidth(width);
      column.hidden = settings.hd === 1;
      column.style = { ...baseStyle, ...getStyle(settings.s) } as ExcelJS.Style;
    }
    for (const [index, settings] of Object.entries(source.rowData ?? {})) {
      if (!/^\d+$/u.test(index) || !integer(Number(index), 0, rows - 1) || !plain(settings)) return badSnapshot();
      const height = safeNumber(settings.ia === 1 ? settings.ah ?? settings.h : settings.h, 1, 546), row = sheet.getRow(Number(index) + 1);
      if (height !== undefined) row.height = height * 0.75;
      row.hidden = settings.hd === 1;
      Object.assign(row, { style: getStyle(settings.s) });
    }
    const merges = Array.isArray(source.mergeData) ? source.mergeData : [];
    for (const box of merges) {
      if (!validRange(box, rows, columns)) return badSnapshot();
      if (++mergeCount > MAX_MERGES || (mergedCells += area(box)) > XLSX_LIMITS.cells) tooLarge('合并区域过大或过多，请拆分后重试。');
      try { sheet.mergeCellsWithoutStyle(a1Range(box)); } catch { return badSnapshot(); }
    }
    for (const [r, row] of Object.entries(source.cellData ?? {})) {
      if (!/^\d+$/u.test(r) || !integer(Number(r), 0, rows - 1) || !plain(row)) return badSnapshot();
      for (const [c, raw] of Object.entries(row)) {
        if (!/^\d+$/u.test(c) || !integer(Number(c), 0, columns - 1) || !plain(raw)) return badSnapshot();
        if (++usedCells > XLSX_LIMITS.cells) tooLarge();
        const cell = sheet.getCell(Number(r) + 1, Number(c) + 1);
        const value = excelCellValue(raw as ICellData, warnings);
        if (cell.type !== ExcelJS.ValueType.Merge && value != null) cell.value = value;
        const style = getStyle(raw.s);
        if (Object.keys(style).length) cell.style = { ...cell.style, ...style } as ExcelJS.Style;
      }
    }
    let filter = '';
    const filterData = recordValue(filters, key);
    if (plain(filterData)) {
      if (validRange(filterData.ref, rows, columns)) {
        sheet.autoFilter = a1Range(filterData.ref);
        filter = filterPatch(filterData, filterData.ref, warnings);
        if (filter && Array.isArray(filterData.cachedFilteredOut)) for (const row of filterData.cachedFilteredOut) {
          if (integer(row, filterData.ref.startRow + 1, filterData.ref.endRow)) sheet.getRow(row + 1).hidden = true;
        }
      } else warnings.add('筛选区域无效，未导出。');
    }
    const cfData = recordValue(cf, key), rules: SheetPatch['rules'] = new Map();
    let priority = 0;
    if (Array.isArray(cfData)) for (const item of cfData) {
      if (++ruleCount > MAX_RULES) tooLarge('条件格式规则过多，请减少规则后重试。');
      if (!plain(item) || !plain(item.rule) || !Array.isArray(item.ranges) || !item.ranges.length || item.rule.type !== 'highlightCell' || !item.ranges.every((box) => validRange(box, rows, columns))) {
        warnings.add('部分高级条件格式未导出。');
        continue;
      }
      const type = item.rule.subType;
      const formula = type === 'formula' && typeof item.rule.value === 'string' ? item.rule.value.replace(/^=/u, '') : '';
      if (type !== 'duplicateValues' && type !== 'uniqueValues' && !(type === 'formula' && formula && formulaCanRun(formula))) {
        warnings.add('部分高级条件格式未导出。');
        continue;
      }
      ruleArea += (item.ranges as IRange[]).reduce((sum, box) => sum + area(box), 0);
      if (ruleArea > MAX_RULE_AREA) tooLarge('条件格式覆盖范围过大，请缩小范围后重试。');
      priority++;
      sheet.addConditionalFormatting({ ref: (item.ranges as IRange[]).map(a1Range).join(' '), rules: [{ type: 'expression', priority, formulae: [formula || 'TRUE'], style: toExcelStyle(item.rule.style, warnings) }] });
      rules.set(priority, { type, stop: item.stopIfTrue === true });
    }
    if (filter || rules.size) patches.push({ id: sheet.id, filter, rules });
  }
  if (book.worksheets.every((sheet) => sheet.state !== 'visible')) book.worksheets[0].state = 'visible';
  try {
    const bytes = await patchNativeRules(Buffer.from(await book.xlsx.writeBuffer()), patches);
    if (bytes.byteLength > MAX_XLSX_BYTES) tooLarge('导出的 XLSX 超过 15 MB，请拆分后重试。');
    return { bytes, warnings: [...warnings] };
  } catch (cause) {
    if (cause instanceof WorkbookXlsxError) throw cause;
    return badSnapshot();
  }
}
