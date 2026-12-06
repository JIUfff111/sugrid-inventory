const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const file = path.resolve(__dirname, '../src/components/InventoryListActions.tsx');
const loaded = new Module(file, module);
loaded.filename = file;
loaded.paths = Module._nodeModulePaths(path.dirname(file));
loaded._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
  fileName: file,
}).outputText, file);

const { default: InventoryListActions, inventoryMoreActions } = loaded.exports;

test('more actions preserve inventory role boundaries', () => {
  assert.deepEqual(inventoryMoreActions(true, false), ['manage-status', 'columns', 'export']);
  assert.deepEqual(inventoryMoreActions(false, false), ['columns', 'export']);
  assert.deepEqual(inventoryMoreActions(false, true), ['columns']);
});

test('primary controls stay visible while secondary actions start collapsed', () => {
  const base = {
    viewMode: 'table', onViewModeChange() {}, tablePreferencesHydrated: true,
    onRegisterStatus() {}, onManageStatus() {}, onColumnSettings() {}, onExport() {}, onRefresh() {}, loading: false,
  };
  const admin = renderToStaticMarkup(React.createElement(InventoryListActions, { ...base, isAdmin: true, isViewer: false }));
  assert.match(admin, /aria-label="库存视图"/);
  assert.match(admin, /aria-label="表格视图" aria-pressed="true"/);
  assert.match(admin, /状态登记/);
  assert.match(admin, /更多操作/);
  assert.match(admin, /aria-expanded="false"/);
  assert.doesNotMatch(admin, /更多库存操作/);

  const viewer = renderToStaticMarkup(React.createElement(InventoryListActions, { ...base, isAdmin: false, isViewer: true }));
  assert.match(viewer, /aria-label="库存视图"/);
  assert.match(viewer, /更多操作/);
  assert.doesNotMatch(viewer, /状态登记/);
});
