/* Local editor state must never enter a durable workbook snapshot. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const { CellValueType, CustomCommandExecutionError, ICommandService, LocaleType, Univer, UniverInstanceType } = require('@univerjs/core');
const { FUniver } = require('@univerjs/core/facade');
const { SHEET_VIEWPORT_KEY } = require('@univerjs/engine-render');
const { SetRangeValuesCommand, SetRangeValuesMutation, SheetInterceptorService, UniverSheetsPlugin } = require('@univerjs/sheets');
const { SHEET_FILTER_SNAPSHOT_ID, UniverSheetsFilterPlugin } = require('@univerjs/sheets-filter');
require('@univerjs/sheets/facade');

const root = path.resolve(__dirname, '..');
function load(file, overrides = {}) {
  const filename = path.join(root, 'src/app/data', file);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  const target = new Module(filename, module);
  target.filename = filename;
  target.paths = Module._nodeModulePaths(path.dirname(filename));
  const native = target.require.bind(target);
  target.require = name => Object.hasOwn(overrides, name) ? overrides[name] : name.endsWith('.css') || name.includes('/locales/zh-CN') ? {} : native(name);
  target._compile(code, filename);
  return target.exports;
}
const { workbookEditorZhCN } = load('workbook-editor-locales.ts', {
  '@univerjs/presets': require('@univerjs/presets'),
  '@univerjs/preset-sheets-core/locales/zh-CN': require('@univerjs/preset-sheets-core/locales/zh-CN'),
  '@univerjs/preset-sheets-filter/locales/zh-CN': require('@univerjs/preset-sheets-filter/locales/zh-CN'),
  '@univerjs/preset-sheets-sort/locales/zh-CN': require('@univerjs/preset-sheets-sort/locales/zh-CN'),
  '@univerjs/preset-sheets-conditional-formatting/locales/zh-CN': require('@univerjs/preset-sheets-conditional-formatting/locales/zh-CN'),
});
const filterUiZh = workbookEditorZhCN['sheets-filter-ui'];
assert.equal(filterUiZh.panel['search-placeholder'], '使用空格分隔关键字');
assert.equal(filterUiZh.panel['select-all'], '全选');
assert.equal(filterUiZh.panel['clear-filter'], '清除筛选');
assert.equal(filterUiZh.panel.confirm, '确认');
assert.equal(filterUiZh.toolbar['smart-toggle-filter-tooltip'], '共享筛选 · 协作者可见');
assert.equal(workbookEditorZhCN['sheets-ui'].toolbar.font, '字体');
assert.equal(workbookEditorZhCN['sheets-sort-ui'].general['sort-asc'], '升序');
assert.equal(workbookEditorZhCN['sheets-conditional-formatting-ui'].title, '条件格式');
const personalFilter = load('workbook-personal-filter.ts');
const cellClient = load('workbook-cell-client.ts');
const { applyCommittedCells, committedCellOption } = load('workbook-editor-collaboration.ts');
const { createWorkbookStyleReplayer } = load('workbook-editor-style.ts', {
  '@univerjs/sheets-ui': { SheetSkeletonManagerService: Symbol('sheet-skeleton') },
});
const preset = () => ({});
const { CellPresenceLabel, durableWorkbookSnapshot, groupWorkbookPresence } = load('WorkbookEditor.tsx', {
  '@/components/BusinessDialog': { __esModule: true, default: () => null },
  '@/lib/workbook-tool-operations': {},
  '@univerjs/presets': { CommandType: { MUTATION: 2 }, LocaleType: { ZH_CN: 'zhCN' }, mergeLocales: () => ({}), defaultTheme: {} },
  './workbook-editor-locales': { workbookEditorZhCN },
  '@univerjs/sheets-ui': {},
  '@univerjs/preset-sheets-core': { UniverSheetsCorePreset: preset },
  '@univerjs/preset-sheets-filter': { UniverSheetsFilterPreset: preset },
  '@univerjs/preset-sheets-sort': { UniverSheetsSortPreset: preset },
  '@univerjs/preset-sheets-conditional-formatting': { UniverSheetsConditionalFormattingPreset: preset },
  './workbook-personal-filter': personalFilter,
  './workbook-cell-client': cellClient,
  './workbook-editor-collaboration': load('workbook-editor-collaboration.ts'),
  './workbook-editor-style': { createWorkbookStyleReplayer },
  './workbook-view-position': load('workbook-view-position.ts', {
    '../../lib/workbook-tool-coordinates': require('../src/lib/workbook-tool-coordinates.ts'),
  }),
});

const source = {
  id: 'workbook',
  resources: [
    { name: 'SHEET_AuthzIoMockService_PLUGIN', data: '{"localRole":"viewer"}' },
    { name: 'SHEET_FILTER_PLUGIN', data: '{"range":"A1:B4"}' },
  ],
};
const durable = durableWorkbookSnapshot(source);
assert.notEqual(durable, source);
assert.deepEqual(durable.resources, [source.resources[1]], 'filter state survives while session permission state is removed');
assert.equal(source.resources.length, 2, 'live Univer state is not mutated');
assert.equal(durableWorkbookSnapshot(durable), durable, 'clean snapshots do not receive unnecessary copies');

const selected = { key: 'page-a', editorName: '测试选中', color: '#924060', editing: false, sheetId: 'sheet', row: 1, col: 1, endRow: 3, endCol: 2 };
const editing = { ...selected, key: 'page-z', editorName: '测试编辑', color: '#285577', editing: true };
const overlaps = { ...selected, key: 'page-c', endRow: 2 };
const otherSheet = { ...editing, key: 'page-b', sheetId: 'sheet2' };
const offGrid = { ...selected, endCol: 4 };
const invalid = { ...selected, row: 1.5 };
const reverse = { ...selected, endRow: 0 };
const grouped = groupWorkbookPresence([selected, otherSheet, overlaps, editing, offGrid, invalid, reverse], 'sheet', 4, 4);
assert.deepEqual([...grouped.values()], [[editing, selected], [overlaps]], 'identical geometry shares a marker and partially overlapping regions keep their own');
const [sharedRangeKey] = grouped.keys();
assert.equal([...groupWorkbookPresence([editing, selected], 'sheet', 4, 4).keys()][0], sharedRangeKey, 'poll order does not move or recreate a shared marker');
assert.notEqual([...groupWorkbookPresence([{ ...editing, editing: false }, selected], 'sheet', 4, 4).keys()][0], sharedRangeKey, 'an editing state change updates the marker');
assert.deepEqual([...groupWorkbookPresence([selected, otherSheet], 'sheet2', 4, 4).values()], [[otherSheet]], 'only the current worksheet contributes visible markers');
const label = renderToStaticMarkup(createElement(CellPresenceLabel, { popup: { extraProps: { members: [editing, selected], address: 'B2:C4' } } }));
assert.match(label, /title="B2:C4 · 测试编辑 正在编辑、测试选中 已选中"/);
assert.match(label, /background-color:#285577/);
assert.match(label, /background-color:#924060/);
assert.match(label, /\+1/);
const selectionLabel = renderToStaticMarkup(createElement(CellPresenceLabel, { popup: { extraProps: { members: [selected], address: 'B2:C4' } } }));
assert.match(selectionLabel, />已选中<\/span>/);

function openFixture(initial) {
  const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } });
  univer.registerPlugin(UniverSheetsPlugin);
  univer.registerPlugin(UniverSheetsFilterPlugin);
  const workbook = univer.createUnit(UniverInstanceType.UNIVER_SHEET, structuredClone(initial));
  const facade = FUniver.newAPI(univer).getWorkbook(workbook.getUnitId());
  const injector = univer.__getInjector();
  const filters = personalFilter.attachPersonalWorkbookFilters(injector.get(SheetInterceptorService), workbook);
  return { workbook, facade, filters, injector, commands: injector.get(ICommandService), save: () => durableWorkbookSnapshot(facade.save()), dispose() { filters.dispose(); univer.dispose(); } };
}

const fixture = {
  id: 'local-view', name: 'Local view', sheetOrder: ['sheet', 'sheet2'],
  sheets: {
    sheet: { id: 'sheet', name: 'Shared sheet', rowCount: 10, columnCount: 4, cellData: {
      0: { 0: { v: 'Status' }, 1: { v: 'Name' } },
      1: { 0: { v: 'open' }, 1: { v: 'Apple' } },
      2: { 0: { v: 'open' }, 1: { v: 'Pear' } },
      3: { 0: { v: 'closed' }, 1: { v: 'Apple' } },
    } },
    sheet2: { id: 'sheet2', name: 'Second sheet', rowCount: 10, columnCount: 4, cellData: {
      0: { 1: { v: 'Name' } }, 1: { 1: { v: 'Pear' } },
    } },
  },
  resources: [{ name: SHEET_FILTER_SNAPSHOT_ID, data: JSON.stringify({ sheet: {
    ref: { startRow: 0, endRow: 3, startColumn: 0, endColumn: 1 },
    filterColumns: [{ colId: 0, filters: { filters: ['open'] } }], cachedFilteredOut: [3],
  } }) }],
};
const first = openFixture(fixture);
const second = openFixture(fixture);
try {
  const sheet = first.workbook.getSheetBySheetId('sheet');
  const other = second.workbook.getSheetBySheetId('sheet');
  const baseline = first.save();
  assert.equal(sheet.getRowVisible(3), false, 'the imported shared filter is active');
  assert.equal(first.filters.set('sheet', { sheetId: 'sheet', column: 1, query: ' ＡＰＰＬＥ ' }), true);
  assert.equal(sheet.getRowVisible(0), true, 'the heading stays visible');
  assert.equal(sheet.getRowVisible(1), true, 'matching text stays visible');
  assert.equal(sheet.getRowVisible(2), false, 'a non-matching row is hidden in the personal view');
  assert.equal(other.getRowVisible(2), true, 'a second editor session still sees the row');
  assert.equal(first.workbook.getSheetBySheetId('sheet2').getRowVisible(1), true, 'the filter does not spill into another sheet');
  assert.equal(sheet.getRowVisible(3), false, 'a local match does not reveal a shared-hidden row');
  assert.equal(sheet.getRowVisible(4), true, 'unused rows remain available');
  assert.deepEqual(first.save(), baseline, 'the filter alone leaves the durable snapshot identical');

  assert.equal(first.commands.syncExecuteCommand(SetRangeValuesMutation.id, {
    unitId: fixture.id, subUnitId: 'sheet', cellValue: { 2: { 1: { v: 'Apple pie' } } },
  }), true);
  assert.equal(first.filters.recalculate('sheet'), true);
  assert.equal(sheet.getRowVisible(2), true, 'saved edits can change the personal filter result');
  const saved = first.save();
  assert.equal(saved.sheets.sheet.cellData[2][1].v, 'Apple pie', 'a normal cell edit still saves');
  assert.deepEqual(saved.resources, baseline.resources, 'saving the edit cannot leak the personal filter conditions');
  assert.deepEqual(saved.sheets.sheet.rowData, baseline.sheets.sheet.rowData, 'no personal hidden rows enter the snapshot');

  first.filters.set('sheet', { sheetId: 'sheet', column: 1, query: 'pear' });
  assert.equal(sheet.getRowVisible(1), false);
  first.filters.set('sheet', null);
  assert.equal(sheet.getRowVisible(1), true, 'clearing a personal filter restores normal visibility');
  assert.equal(sheet.getRowVisible(3), false, 'clearing a personal filter keeps the shared filter');
  assert.deepEqual(first.save(), saved);

  second.facade.setEditable(false);
  assert.equal(second.commands.syncExecuteCommand(SetRangeValuesCommand.id, {
    unitId: fixture.id, subUnitId: 'sheet', range: { startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 }, value: { v: 'Blocked' },
  }), false, 'native input is blocked in the collaborative grid');
  const changes = [
    { sheetId: 'sheet', row: 1, col: 1, version: 10, cell: { v: 'Grape', t: CellValueType.FORCE_STRING } },
    { sheetId: 'sheet2', row: 1, col: 1, version: 11, cell: null },
  ];
  assert.equal(applyCommittedCells(second.commands, second.workbook, changes), true);
  assert.equal(second.save().sheets.sheet.cellData[1][1].v, 'Grape');
  assert.equal(second.save().sheets.sheet2.cellData[1]?.[1], undefined);
  assert.equal(first.save().sheets.sheet.cellData[1][1].v, 'Apple');
  assert.deepEqual(second.save().resources, baseline.resources);
  const laterChange = [{ ...changes[0], version: 12, cell: { v: 'response QA', t: CellValueType.FORCE_STRING } }];
  assert.equal(applyCommittedCells({ syncExecuteCommand() { return false; } }, second.workbook, laterChange), false,
    'a locally refused write needs a fresh server snapshot');
  assert.equal(applyCommittedCells({ syncExecuteCommand() { throw new Error('permission rejected locally'); } }, second.workbook, laterChange), false,
    'a local editor permission error requests a full refresh instead of failing a saved server commit');
  assert.equal(applyCommittedCells(second.commands, second.workbook, [
    { ...changes[0], cell: { v: 'you must not see me' } },
    { ...changes[1], row: 9999 },
  ]), false);
  assert.equal(second.save().sheets.sheet.cellData[1][1].v, 'Grape');
  let receivedOptions;
  const failingRender = second.commands.onCommandExecuted((command, options) => {
    if (command.id !== SetRangeValuesMutation.id) return;
    receivedOptions = options;
    throw new Error('render failed');
  });
  assert.equal(applyCommittedCells(second.commands, second.workbook, laterChange), true,
    'a text commit remains applied when a render listener throws after the write');
  assert.equal(receivedOptions[committedCellOption], true);
  assert.equal(receivedOptions.fromCollab, true);
  assert.equal(second.save().sheets.sheet.cellData[1][1].v, 'response QA');
  failingRender.dispose();

  const canceledRender = second.commands.onCommandExecuted(command => {
    if (command.id === SetRangeValuesMutation.id) throw new CustomCommandExecutionError('render canceled');
  });
  const booleanChange = { ...changes[0], version: 13, cell: { v: false, t: CellValueType.BOOLEAN } };
  assert.equal(applyCommittedCells(second.commands, second.workbook, [booleanChange]), true,
    'a false command result after writing a boolean still reflects the server value');
  assert.deepEqual(second.save().sheets.sheet.cellData[1][1], { v: 0, t: CellValueType.BOOLEAN });
  assert.equal(applyCommittedCells(second.commands, second.workbook, [{ ...booleanChange, version: 14, cell: null }]), true);
  assert.equal(second.save().sheets.sheet.cellData[1]?.[1], undefined);
  canceledRender.dispose();
  const fill = { bg: { rgb: '#ef4444' } };
  const painted = [];
  const invalidated = [];
  const target = { startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 };
  const skeleton = {
    rowHeightAccumulation: [20, 40, 60], columnWidthAccumulation: [40, 80, 120], rowHeaderWidth: 20, columnHeaderHeight: 20,
    expandRangeByMerge: range => range, resetRangeCache: ranges => invalidated.push(...ranges),
  };
  const makeViewport = (key, cacheBound) => ({ viewportKey: key, cacheBound, isActive: true, markDirty() { painted.push(key); } });
  const scene = {
    getViewports: () => [
      makeViewport(SHEET_VIEWPORT_KEY.VIEW_MAIN, { left: 60, top: 40, right: 140, bottom: 100 }),
      makeViewport(SHEET_VIEWPORT_KEY.VIEW_MAIN_TOP, { left: 20, top: 20, right: 140, bottom: 39 }),
      makeViewport(SHEET_VIEWPORT_KEY.VIEW_COLUMN_RIGHT, { left: 60, top: 20, right: 140, bottom: 100 }),
    ],
    makeDirty: () => painted.push('scene'),
  };
  const replayStyle = createWorkbookStyleReplayer(second.injector, { getRenderUnitById: () => ({ with: () => ({ getSkeleton: () => skeleton }), scene }) }, second.workbook);
  const drawingListener = second.commands.onCommandExecuted(command => {
    assert.notEqual(command.id, SetRangeValuesMutation.id, 'style replay does not notify content-specific command listeners');
  });
  assert.equal(replayStyle({ unitId: fixture.id, subUnitId: 'sheet', cellValue: { 1: { 1: { s: fill } } } }, target), true);
  drawingListener.dispose();
  assert.deepEqual(painted, [SHEET_VIEWPORT_KEY.VIEW_MAIN, 'scene']);
  assert.deepEqual(invalidated, [target]);
  skeleton.resetRangeCache = () => { throw new Error('cache unavailable'); };
  skeleton.resetCache = () => painted.push('reset');
  assert.equal(replayStyle({ unitId: fixture.id, subUnitId: 'sheet', cellValue: { 1: { 1: { s: fill } } } }, target), true,
    'a render failure cannot make callers replay a model operation that already applied');
  assert.deepEqual(painted.slice(-2), ['reset', 'scene']);
  assert.equal(applyCommittedCells(second.commands, second.workbook, [{ ...changes[0], version: 15, contentOnly: true }]), true);
  assert.equal(other.getCellRaw(1, 1).v, 'Grape');
  assert.deepEqual(second.workbook.getStyles().getStyleByCell(other.getCellRaw(1, 1)), fill);
  assert.equal(applyCommittedCells(second.commands, second.workbook, [{ ...changes[0], version: 16, cell: null, contentOnly: true }]), true);
  assert.equal(other.getCellRaw(1, 1).v, undefined);
  assert.deepEqual(second.workbook.getStyles().getStyleByCell(other.getCellRaw(1, 1)), fill,
    'clearing a value via the cell feed leaves the current format in place');
  assert.equal(cellClient.workbookCellAddress(10, 26), 'AA11');
  assert.equal(cellClient.inlineWorkbookCellValue('000123', false), '000123');
  assert.equal(cellClient.inlineWorkbookCellValue('1234567891234567', false), '1234567891234567');
  assert.equal(cellClient.inlineWorkbookCellValue('0', false), 0);
  assert.equal(cellClient.inlineWorkbookCellValue('-2.5', false), -2.5);
  assert.equal(cellClient.inlineWorkbookCellValue('FALSE', false), false);
  assert.equal(cellClient.inlineWorkbookCellValue('123', true), '123');
  assert.equal(cellClient.inlineWorkbookCellValue("'=A1", false), '=A1');
  assert.equal(cellClient.inlineWorkbookCellValue('', false), null);
  assert.throws(() => cellClient.inlineWorkbookCellValue('=A1+1', false), /整表操作/);
} finally {
  first.dispose();
  second.dispose();
}
console.log('Workbook editor durable snapshot and isolated personal filter checks passed');
