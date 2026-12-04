/* Session permission resources must never enter a durable workbook snapshot. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const filename = path.join(root, 'src/app/data/WorkbookEditor.tsx');
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  fileName: filename,
}).outputText;
const preset = () => ({});
const overrides = {
  '@univerjs/presets': { CommandType: { MUTATION: 2 }, LocaleType: { ZH_CN: 'zhCN' }, mergeLocales: () => ({}), defaultTheme: {} },
  '@univerjs/preset-sheets-core': { UniverSheetsCorePreset: preset },
  '@univerjs/preset-sheets-filter': { UniverSheetsFilterPreset: preset },
  '@univerjs/preset-sheets-sort': { UniverSheetsSortPreset: preset },
  '@univerjs/preset-sheets-conditional-formatting': { UniverSheetsConditionalFormattingPreset: preset },
};
const target = new Module(filename, module);
target.filename = filename;
target.paths = Module._nodeModulePaths(path.dirname(filename));
const native = target.require.bind(target);
target.require = name => name.endsWith('.css') ? {} : name.includes('/locales/zh-CN') ? { default: {} }
  : Object.hasOwn(overrides, name) ? overrides[name] : native(name);
target._compile(code, filename);
const { durableWorkbookSnapshot } = target.exports;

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
console.log('Workbook editor durable snapshot checks passed');
