/** Workbook grants must not remount unrelated unsaved workspaces. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relativePath, overrides = {}) {
  const filename = path.join(root, relativePath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  const target = new Module(filename, module);
  target.filename = filename;
  target.paths = Module._nodeModulePaths(path.dirname(filename));
  const native = target.require.bind(target);
  target.require = name => Object.hasOwn(overrides, name) ? overrides[name] : native(name);
  target._compile(compiled, filename);
  return target.exports;
}

const access = load('src/lib/access.ts');
const workbookAccess = load('src/lib/workbook-access.ts');
const { workspaceIdentityKey } = load('src/app/ClientLayout.tsx', {
  'next/dynamic': { __esModule: true, default: () => () => null },
  'next/navigation': {},
  '@/components/TopNav': {},
  '@/components/TabBar': {},
  '@/components/ConfirmDialog': {},
  '@/components/WorkspaceContext': {},
  '@/lib/access': access,
  '@/lib/workbook-access': workbookAccess,
  './inventory/inventoryListQuery': load('src/app/inventory/inventoryListQuery.ts'),
  './data/workbook-view-position': load('src/app/data/workbook-view-position.ts', {
    '../../lib/workbook-tool-coordinates': load('src/lib/workbook-tool-coordinates.ts'),
  }),
});
const user = {
  id: 'experience-qa', username: 'experience-qa', role: 'warehouse_manager',
  realName: 'QA', canViewInventory: true, canEditInventory: true,
  warehouses: [{ id: 'qa-a', status: 'active' }, { id: 'qa-b', status: 'active' }],
};

test('same-account workbook grant refresh retains mounted draft ownership', () => {
  const original = workspaceIdentityKey(user, true);
  const granted = { ...user, workbookPermissions: {
    'after-sales': { access: 'edit', canDownload: true },
    daily: { access: 'read', canDownload: false },
  } };
  const changed = { ...granted, workbookPermissions: {
    'after-sales': { access: 'read', canDownload: false },
    daily: { access: 'edit', canDownload: true },
  } };
  assert.equal(workspaceIdentityKey(granted, true), original);
  assert.equal(workspaceIdentityKey(changed, true), original);
  assert.equal(workspaceIdentityKey({ ...user, realName: '新姓名', warehouses: [...user.warehouses].reverse() }, true), original);
});

test('account, environment and inventory authorization boundaries remain isolated', () => {
  const original = workspaceIdentityKey(user, true);
  for (const changed of [
    { ...user, id: 'another-qa' },
    { ...user, role: 'viewer' },
    { ...user, canViewInventory: false },
    { ...user, canEditInventory: false },
    { ...user, warehouses: [user.warehouses[0]] },
    { ...user, warehouses: [{ ...user.warehouses[0], status: 'disabled' }, user.warehouses[1]] },
  ]) assert.notEqual(workspaceIdentityKey(changed, true), original);
  assert.notEqual(workspaceIdentityKey(user, false), original);
});

test('a stable draft identity never grants access to a revoked workbook category', () => {
  const revoked = { ...user, workbookPermissions: {
    'after-sales': { access: 'none', canDownload: false },
    daily: { access: 'none', canDownload: false },
  } };
  assert.equal(workbookAccess.canAccessWorkbooks(revoked), false);
  assert.equal(access.canVisit(revoked.role, '/data', true, workbookAccess.canAccessWorkbooks(revoked)), false);
});
