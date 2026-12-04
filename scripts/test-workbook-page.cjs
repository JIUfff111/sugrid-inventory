/* Render the real Data page for each permission level, including independent categories. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relative, overrides) {
  const filename = path.join(root, relative);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  const target = new Module(filename, module);
  target.filename = filename;
  target.paths = Module._nodeModulePaths(path.dirname(filename));
  const native = target.require.bind(target);
  target.require = name => Object.hasOwn(overrides, name) ? overrides[name] : native(name);
  target._compile(code, filename);
  return target.exports;
}
const access = load('src/lib/workbook-access.ts', {});
let user;
const noop = () => null;
const DataPage = load('src/app/data/page.tsx', {
  'next/dynamic': { __esModule: true, default: () => noop },
  '@/components/BusinessDialog': { __esModule: true, default: noop },
  '@/components/ConfirmDialog': { __esModule: true, default: noop },
  '@/components/WorkspaceContext': {
    useWorkspace: () => ({ user, searchParams: new URLSearchParams() }),
    useWorkspaceDirty: () => {},
  },
  '@/lib/display-date-time': { formatDisplayDateTime: value => value },
  '@/lib/workbook-access': access,
}).default;

function render(account) {
  user = { id: account.role, username: account.role, realName: null, ...account };
  return renderToStaticMarkup(React.createElement(DataPage));
}
const admin = render({ role: 'admin' });
assert.match(admin, /售后工单/);
assert.match(admin, /每日工单/);
assert.match(admin, /新建文档/);
assert.match(admin, /导入 Excel/);
assert.match(admin, /回收站/);
const reader = render({ role: 'viewer', workbookPermissions: {
  'after-sales': { access: 'read', canDownload: false },
  daily: { access: 'none', canDownload: false },
} });
assert.match(reader, /售后工单/);
assert.doesNotMatch(reader, /每日工单|新建文档|导入 Excel|回收站/);
const editor = render({ role: 'viewer', workbookPermissions: {
  'after-sales': { access: 'none', canDownload: false },
  daily: { access: 'edit', canDownload: false },
} });
assert.match(editor, /每日工单|新建文档|导入 Excel/);
assert.doesNotMatch(editor, /售后工单|回收站/);
assert.match(render({ role: 'viewer' }), /没有数据工作簿权限/);

const afterSalesPage = fs.readFileSync(path.join(root, 'src/app/after-sales/page.tsx'), 'utf8');
assert.doesNotMatch(afterSalesPage, /流程教程|AfterSalesTutorial|after-sales-tutorial-preference/,
  'after-sales page must not show the retired tutorial entry points');
console.log('Data page grants, category tabs and retired tutorial checks passed');
