import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { exportXlsx, importXlsx, MAX_XLSX_BYTES, WorkbookXlsxError } from '../src/lib/workbook-xlsx.ts';

const FILTER = 'SHEET_FILTER_PLUGIN';
const CONDITIONAL_FORMATTING = 'SHEET_CONDITIONAL_FORMATTING_PLUGIN';
const sheetPath = 'xl/worksheets/sheet1.xml';

async function rewrite(bytes, entries) {
  const zip = await JSZip.loadAsync(bytes);
  for (const [path, edit] of Object.entries(entries)) {
    const content = await zip.file(path).async('string');
    const next = edit(content);
    assert.notEqual(next, content, `fixture XML edit at ${path}`);
    zip.file(path, next);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function fixture() {
  const book = new ExcelJS.Workbook();
  book.properties.date1904 = true;
  const sheet = book.addWorksheet('售后登记', { views: [{ state: 'frozen', xSplit: 1, ySplit: 1, showGridLines: false }] });
  const history = book.addWorksheet('历史记录');
  history.state = 'veryHidden';
  history.getCell('A1').value = true;
  sheet.columns = [{ width: 28 }, { width: 36 }, { width: 20 }, { width: 22 }];
  sheet.getColumn(4).hidden = true;
  sheet.getRow(2).height = 34;
  sheet.getRow(3).hidden = true;
  sheet.addRow(['运单号', '处理记录', '登记时间', '费用']);
  sheet.getCell('A2').value = '000091234567891234567890';
  sheet.getCell('B2').value = '机器检查完成\n已联系客户';
  sheet.getCell('B2').font = { name: '宋体', size: 14, color: { argb: 'FF254060' }, bold: true };
  sheet.getCell('B2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFD966' } };
  sheet.getCell('B2').alignment = { wrapText: true, vertical: 'middle' };
  sheet.getCell('B2').border = { bottom: { style: 'thin', color: { argb: 'FF123456' } } };
  sheet.getCell('C2').value = new Date('2026-12-04T09:31:24.000Z');
  sheet.getCell('C2').numFmt = 'yyyy-mm-dd hh:mm:ss';
  sheet.getCell('A3').value = '普通文本';
  sheet.getCell('B3').value = '=不是公式';
  sheet.getCell('C3').value = 0;
  sheet.getCell('C3').numFmt = 'yyyy-mm-dd';
  sheet.getCell('D2').value = { formula: 'SUM(12,18)', result: 30 };
  sheet.getCell('D3').value = { formula: 'D2+1' };
  sheet.getCell('D4').value = { error: '#N/A' };
  sheet.mergeCells('A5:B5');
  sheet.getCell('A5').value = '合并说明';
  sheet.autoFilter = 'A1:D3';
  sheet.addConditionalFormatting({ ref: 'A2:A3', rules: [{ type: 'expression', priority: 1, formulae: ['TRUE'], style: { font: { color: { argb: 'FF9C0006' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } } } }] });
  sheet.addConditionalFormatting({ ref: 'D2:D3', rules: [{ type: 'expression', priority: 2, formulae: ['D2>0'], style: { font: { bold: true } } }] });
  sheet.getCell('A8').dataValidation = { type: 'list', formulae: ['"维修,退货"'] };
  const bytes = await book.xlsx.writeBuffer();
  return rewrite(bytes, { [sheetPath]: (xml) => xml
    .replace(/<autoFilter ref="A1:D3"\s*\/>/u, '<autoFilter ref="A1:D3"><filterColumn colId="0"><filters><filter val="000091234567891234567890"/></filters></filterColumn></autoFilter>')
    .replace(/<cfRule\b[^>]*priority="1"[^>]*>[\s\S]*?<\/cfRule>/u, (match) => match.replace('type="expression"', 'type="duplicateValues"').replace(/><formula>[\s\S]*?<\/cfRule>/u, ' stopIfTrue="1"/>')) });
}

function resources(book, name) { return JSON.parse(book.resources.find((item) => item.name === name).data)[book.sheetOrder[0]]; }

test('XLSX round trip keeps common editing features and typed values', async () => {
  const imported = await importXlsx(await fixture(), '验收工单');
  const book = imported.workbook;
  assert.equal(book.name, '验收工单');
  assert.equal(book.dateSystem, 'date1904');
  assert.deepEqual(book.sheetOrder.map((id) => book.sheets[id].name), ['售后登记', '历史记录']);
  assert.equal(book.sheets[book.sheetOrder[1]].hidden, 2);
  assert.match(imported.warnings.join(' '), /数据验证/u);
  const sheet = book.sheets[book.sheetOrder[0]], cells = sheet.cellData;
  assert.deepEqual(cells[1][0], { v: '000091234567891234567890', t: 4 });
  assert.equal(cells[1][1].v, '机器检查完成\n已联系客户');
  assert.equal(cells[2][1].v, '=不是公式');
  assert.equal(cells[1][3].f, '=SUM(12,18)');
  assert.equal(cells[1][3].v, 30);
  assert.equal(cells[2][3].f, '=D2+1');
  assert.equal(cells[2][2].v, 0);
  assert.equal(book.styles[cells[1][2].s].n.pattern, 'yyyy-mm-dd hh:mm:ss');
  assert.equal(book.styles[cells[1][1].s].bg.rgb, '#FFD966');
  assert.deepEqual(sheet.freeze, { xSplit: 1, ySplit: 1, startColumn: 1, startRow: 1 });
  assert.deepEqual(sheet.mergeData, [{ startColumn: 0, endColumn: 1, startRow: 4, endRow: 4 }]);
  assert.deepEqual(resources(book, FILTER).cachedFilteredOut, [2]);
  const rules = resources(book, CONDITIONAL_FORMATTING);
  assert.equal(rules[0].rule.subType, 'duplicateValues');
  assert.equal(rules[0].stopIfTrue, true);
  assert.equal(rules[1].rule.value, '=D2>0');

  const exported = await exportXlsx(book);
  const actual = new ExcelJS.Workbook();
  await actual.xlsx.load(exported.bytes);
  const out = actual.getWorksheet('售后登记');
  assert.equal(actual.properties.date1904, true);
  assert.equal(out.getCell('A2').value, '000091234567891234567890');
  assert.equal(out.getCell('B2').value, '机器检查完成\n已联系客户');
  assert.equal(out.getCell('B3').value, '=不是公式');
  assert.equal(out.getCell('B2').font.name, '宋体');
  assert.equal(out.getCell('B2').font.bold, true);
  assert.equal(out.getCell('B2').alignment.wrapText, true);
  assert.equal(out.getCell('B2').fill.fgColor.argb, 'FFFFD966');
  assert.equal(out.getCell('B2').border.bottom.color.argb, 'FF123456');
  assert.equal(out.getCell('D3').formula, 'D2+1');
  assert.deepEqual(out.getCell('D4').value, { error: '#N/A' });
  assert.equal(out.getCell('C2').value.toISOString(), '2026-12-04T09:31:24.000Z');
  assert.equal(out.getCell('C3').value.toISOString(), '1904-01-01T00:00:00.000Z');
  assert.equal(out.getCell('B5').master.address, 'A5');
  assert.equal(out.getRow(2).height, 34);
  assert.equal(out.getRow(3).hidden, true);
  assert.equal(out.getColumn(4).hidden, true);
  assert.ok(Math.abs(out.getColumn(1).width - 28) < 0.2);
  assert.equal(out.views[0].showGridLines, false);
  assert.equal(actual.getWorksheet('历史记录').state, 'veryHidden');

  const zip = await JSZip.loadAsync(exported.bytes);
  const xml = await zip.file(sheetPath).async('string');
  assert.match(xml, /<autoFilter ref="A1:D3"><filterColumn colId="0"><filters><filter val="000091234567891234567890"\/>/u);
  assert.match(xml, /<cfRule type="duplicateValues"[^>]+stopIfTrue="1"\/>/u);
  assert.match(xml, /<formula>D2&gt;0<\/formula>/u);
  const reimported = (await importXlsx(exported.bytes, '验收工单副本')).workbook;
  assert.deepEqual(resources(reimported, FILTER), resources(book, FILTER));
  assert.equal(resources(reimported, CONDITIONAL_FORMATTING)[0].rule.subType, 'duplicateValues');
});

test('Excel date serial 60 survives even though JavaScript has no such leap day', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Excel 兼容日期');
  sheet.getCell('A1').value = 60;
  sheet.getCell('A1').numFmt = 'yyyy-mm-dd';
  const { workbook } = await importXlsx(await book.xlsx.writeBuffer());
  assert.equal(workbook.sheets[workbook.sheetOrder[0]].cellData[0][0].v, 60);
  const { bytes } = await exportXlsx(workbook);
  assert.match(await (await JSZip.loadAsync(bytes)).file(sheetPath).async('string'), /<v>60<\/v>/u);
});

test('WPS whole-column defaults and conditional formatting import into the available grid', async () => {
  const wide = await rewrite(await fixture(), {
    [sheetPath]: (xml) => xml.replace(/(<col min="4" max=")4(")/u, '$116384$2').replace('sqref="A2:A3"', 'sqref="A$2:A$1048576"'),
  });
  const { workbook, warnings } = await importXlsx(wide);
  const sheet = workbook.sheets[workbook.sheetOrder[0]];
  assert.equal(sheet.columnCount, 26);
  assert.match(warnings.join(' '), /整列样式/u);
  assert.deepEqual(resources(workbook, CONDITIONAL_FORMATTING)[0].ranges, [{ startRow: 1, endRow: 999, startColumn: 0, endColumn: 0 }]);
  const { bytes } = await exportXlsx(workbook);
  assert.match(await (await JSZip.loadAsync(bytes)).file(sheetPath).async('string'), /sqref="A2:A1000"><cfRule type="duplicateValues"/u);
});

test('invalid workbooks and amplification are handled without loading the worksheet into ExcelJS', async () => {
  const rejectsCode = (code) => (error) => error instanceof WorkbookXlsxError && error.code === code;
  await assert.rejects(importXlsx(Buffer.from('not a workbook')), rejectsCode('invalid_xlsx'));
  await assert.rejects(importXlsx(Buffer.alloc(MAX_XLSX_BYTES + 1)), rejectsCode('xlsx_too_large'));
  const ref = await fixture();
  const hugeMerge = await rewrite(ref, { [sheetPath]: (xml) => xml.replace('mergeCell ref="A5:B5"', 'mergeCell ref="A5:SR50000"') });
  await assert.rejects(importXlsx(hugeMerge), rejectsCode('xlsx_too_large'));
  const named = await rewrite(ref, { 'xl/workbook.xml': (xml) => xml.replace('</workbook>', '<definedNames><definedName name="All">售后登记!$A$1:$XFD$1048576</definedName></definedNames></workbook>') });
  assert.match((await importXlsx(named)).warnings.join(' '), /命名区域/u);
});
