const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const { ICommandService, LocaleType, Univer, UniverInstanceType } = require('@univerjs/core');
const { UniverSheetsPlugin } = require('@univerjs/sheets');

function load(filename, dependencies = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  const compiled = { exports: {} };
  new Function('require', 'exports', outputText)(id => dependencies[id], compiled.exports);
  return compiled.exports;
}

const {
  applyWorkbookToolMutations, captureWorkbookToolMutation, parseWorkbookToolMutations,
  rebaseWorkbookToolMutations, workbookToolAxisChanges, workbookToolContentSheets, workbookToolStyleId,
} = load('src/lib/workbook-tool-operations.ts', {
  './workbook-tool-coordinates': load('src/lib/workbook-tool-coordinates.ts'),
});

function target(startRow, startColumn, endRow = startRow, endColumn = startColumn) {
  return { startRow, startColumn, endRow, endColumn };
}

const worksheetId = 'sheet';
const workbookId = 'book';

function native(id, params) {
  return captureWorkbookToolMutation('sheet.mutation.' + id, { unitId: workbookId, subUnitId: worksheetId, ...params });
}

test('style capture groups a filled rectangle and skips cached formula results', () => {
  const color = { bg: { rgb: '#fbe882' } };
  const cellValue = {};
  for (let row = 8; row < 24; row++) {
    cellValue[row] = {};
    for (let col = 2; col < 16; col++) cellValue[row][col] = { s: color };
  }
  const patch = native('set-range-values', { cellValue });
  assert.deepEqual(patch, [{ id: workbookToolStyleId, params: { subUnitId: worksheetId, rects: [
    { range: target(8, 2, 23, 15), style: color },
  ] } }]);
  assert.ok(JSON.stringify(patch).length < 200);
  assert.deepEqual(workbookToolContentSheets(patch), []);
  assert.deepEqual(native('set-range-values', { cellValue: { 1: { 1: { v: 4 } } }, sourceFormulaData: {} }), []);
  assert.deepEqual(workbookToolContentSheets(native('set-range-values', { cellValue: { 1: { 1: { v: 4 } } } })), [worksheetId]);
});

test('compact styles remain on their original cells when another editor inserts a row', () => {
  const patch = [{ id: workbookToolStyleId, params: { subUnitId: worksheetId, rects: [
    { range: target(1, 2, 3, 2), style: { bl: 1 } },
  ] } }];
  const insert = native('insert-row', { range: target(2, 0, 2, 25) });
  assert.deepEqual(workbookToolAxisChanges(insert), [{ sheetId: worksheetId, axis: 'row', start: 2, count: 1, insert: true }]);
  assert.deepEqual(rebaseWorkbookToolMutations(patch, insert)[0].params.rects.map(rect => rect.range),
    [target(1, 2), target(3, 2, 4, 2)]);
  const remove = native('remove-rows', { range: target(1, 0, 3, 25) });
  assert.deepEqual(rebaseWorkbookToolMutations(patch, remove), []);
});

test('native replay changes only the requested property, and applies row insertion in place', t => {
  const univer = new Univer({ locale: LocaleType.EN_US });
  t.after(() => univer.dispose());
  univer.registerPlugin(UniverSheetsPlugin);
  const workbook = univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
    id: workbookId, name: 'Test', appVersion: '1.6.2', locale: LocaleType.EN_US, styles: {},
    sheetOrder: [worksheetId], sheets: { [worksheetId]: {
      id: worksheetId, name: 'Sheet', rowCount: 30, columnCount: 26,
      cellData: { 4: { 2: { v: 'draft target' }, 3: { v: 12 } } },
    } },
  });
  const commands = univer.__getInjector().get(ICommandService);
  const sheet = workbook.getSheetBySheetId(worksheetId);
  const mutations = native('set-range-values', { cellValue: { 4: { 2: { s: { bl: 1 } } } } });
  assert.equal(applyWorkbookToolMutations(commands, workbook, mutations), true);
  assert.equal(sheet.getCellRaw(4, 2).v, 'draft target');
  assert.equal(workbook.getStyles().getStyleByCell(sheet.getCellRaw(4, 2)).bl, 1);
  assert.equal(sheet.getCellRaw(4, 3).s, undefined);
  assert.equal(applyWorkbookToolMutations(commands, workbook, native('insert-row', { range: target(2, 0, 2, 25) })), true);
  assert.equal(sheet.getMaxRows(), 31);
  assert.equal(sheet.getCellRaw(6, 2), undefined);
  assert.equal(sheet.getCellRaw(5, 2).v, 'draft target');
  assert.equal(workbook.getStyles().getStyleByCell(sheet.getCellRaw(5, 2)).bl, 1);
});

test('validates the complete wire batch before applying any mutations', t => {
  const univer = new Univer({ locale: LocaleType.EN_US });
  t.after(() => univer.dispose());
  univer.registerPlugin(UniverSheetsPlugin);
  const workbook = univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
    id: workbookId, name: 'Test', appVersion: '1.6.2', locale: LocaleType.EN_US, styles: {},
    sheetOrder: [worksheetId], sheets: { [worksheetId]: { id: worksheetId, rowCount: 30, columnCount: 26 } },
  });
  const commands = univer.__getInjector().get(ICommandService);
  const insert = native('insert-row', { range: target(2, 0, 2, 25) });
  const invalid = native('set-range-values', { cellValue: { 100: { 2: { s: { bl: 1 } } } } });
  assert.equal(applyWorkbookToolMutations(commands, workbook, [...insert, ...invalid]), false);
  assert.equal(workbook.getSheetBySheetId(worksheetId).getMaxRows(), 30);
  assert.equal(parseWorkbookToolMutations([{ id: 'sheet.mutation.set-worksheet-protection', params: { subUnitId: worksheetId } }]), null);
  const unsafe = JSON.parse('[{"id":"workbook.tool.style","params":{"subUnitId":"sheet","rects":[{"range":{"startRow":0,"endRow":0,"startColumn":0,"endColumn":0},"style":{"bg":{"__proto__":{}}}}]}}]');
  assert.equal(parseWorkbookToolMutations(unsafe), null);
});
