/** Render the real navigation for each role and verify the viewer's visible choices. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relativePath, overrides = {}) {
  const filename = path.join(root, relativePath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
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
assert.deepEqual(workbookAccess.getWorkbookPermission({ role: 'viewer' }, 'daily'), { access: 'none', canDownload: false });
assert.deepEqual(workbookAccess.getWorkbookPermission({ role: 'admin' }, 'after-sales'), { access: 'edit', canDownload: true });
assert.deepEqual(workbookAccess.getWorkbookPermission({
  role: 'viewer', workbookPermissions: { daily: { access: 'none', canDownload: true } },
}, 'daily'), { access: 'none', canDownload: false }, 'download never grants category access by itself');
let navigateToAnalysis;
let navigation;
const link = ({ href, children, onNavigate, ...props }) => {
  if (href.startsWith('/inventory/analysis')) navigateToAnalysis = onNavigate;
  return React.createElement('a', { href, ...props }, children);
};
const inventoryLinks = load('src/app/inventory/inventoryListQuery.ts');
let pathname = '/inventory';
const TopNav = load('src/components/TopNav.tsx', {
  'next/link': { __esModule: true, default: link },
  'next/navigation': { usePathname: () => pathname, useRouter: () => ({ replace() {}, refresh() {}, push(href, options) { navigation = { href, options }; } }) },
  '@/components/Brand': { BrandLogo: () => React.createElement('span', null, 'SUGRID') },
  '@/components/AlertCenter': { __esModule: true, default: () => null },
  '@/lib/access': access,
  '@/lib/workbook-access': workbookAccess,
  '@/app/inventory/inventoryListQuery': inventoryLinks,
}).default;
const user = role => ({ id: role, username: role, realName: null, role, canViewInventory: true, canEditInventory: false, warehouses: [] });
const viewer = renderToStaticMarkup(React.createElement(TopNav, { user: user('viewer') }));
assert.match(viewer, /库存清单/);
assert.match(viewer, /普通用户/);
assert.match(viewer, /个人账号/);
for (const unavailable of ['采购订单', '库存分析', '租赁管理', '销售出库', '账号与权限', '仓库管理', '库存调拨']) {
  assert.equal(viewer.includes(unavailable), false, `viewer navigation exposed ${unavailable}`);
}
assert.equal(access.canVisit('viewer', '/inventory'), true);
assert.equal(access.canVisit('viewer', '/settings/account'), true);
for (const path of ['/', '/orders', '/inventory/analysis', '/transfers', '/settings/users', '/settings/data', '/data']) {
  assert.equal(access.canVisit('viewer', path), false, `viewer may visit ${path}`);
}
assert.doesNotMatch(viewer, /href="\/data"/, 'viewers without grants do not see the Data link');
const manager = renderToStaticMarkup(React.createElement(TopNav, { user: user('warehouse_manager') }));
assert.match(manager, /库存分析/, 'existing warehouse manager navigation must remain available');
assert.doesNotMatch(manager, /href="\/data"/);
const admin = renderToStaticMarkup(React.createElement(TopNav, { user: user('admin') }));
assert.match(admin, /采购订单/, 'existing administrator navigation must remain available');
assert.match(admin, /href="\/data"/);
const inventoryQuery = 'page=3&pageSize=50&status=renting&warehouseId=west&customStatusId=A&customStatusId=B&sn=01&sn=02';
const inventoryNav = role => renderToStaticMarkup(React.createElement(TopNav, { user: user(role), inventoryQuery }));
const encodedQuery = inventoryQuery.replaceAll('&', '&amp;');
assert.ok(inventoryNav('admin').includes(`href="/inventory/analysis?${encodedQuery}"`));
assert.ok(inventoryNav('warehouse_manager').includes(`href="/inventory/analysis?${encodedQuery}"`));
global.document = { querySelector: () => ({ scrollTop: 317 }) };
try {
  let prevented = false;
  navigateToAnalysis({ preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.deepEqual(navigation, { href: `/inventory/analysis?${inventoryQuery}&scrollTop=317`, options: { scroll: false } });
} finally {
  delete global.document;
}
assert.ok(inventoryNav('viewer').includes(`href="/inventory?${encodedQuery}"`));
assert.doesNotMatch(inventoryNav('viewer'), /\/inventory\/analysis/);
pathname = '/';
assert.match(inventoryNav('admin'), /href="\/inventory\/analysis"/);
assert.equal(navigateToAnalysis, undefined);
const navigationContext = React.createContext({ query: inventoryQuery });
const HomePage = load('src/app/page.tsx', {
  react: { ...React, useState: initial => React.useState(initial?.stats ? { ...initial, canViewInventory: true } : initial) },
  'next/link': { __esModule: true, default: link },
  '@/components/WorkspaceContext': { InventoryNavigationContext: navigationContext },
  './inventory/inventoryListQuery': inventoryLinks,
  '@/lib/inventory-destinations': load('src/lib/inventory-destinations.ts'),
  '@/lib/display-date-time': {},
}).default;
const dashboard = renderToStaticMarkup(React.createElement(HomePage));
assert.ok(dashboard.includes(`href="/inventory?${encodedQuery}"`));
assert.match(dashboard, /查看库存清单 · 出租在外/);
pathname = '/data';
const workbookUser = { ...user('viewer'), workbookPermissions: { 'after-sales': { access: 'none', canDownload: false }, daily: { access: 'read', canDownload: false } } };
const workbookHref = '/data?category=daily&id=qa-workbook';
const workbookNav = renderToStaticMarkup(React.createElement(TopNav, { user: workbookUser, workbookHref }));
assert.match(workbookNav, /<a href="\/data\?category=daily&amp;id=qa-workbook" aria-current="page"[^>]*>.*?<span>数据<\/span><\/a>/,
  'a granted user gets a direct link that retains the active workbook');
assert.equal(access.canVisit('viewer', '/data', true, workbookAccess.canAccessWorkbooks(workbookUser)), true,
  'a viewer with a grant can open the independent workbook workspace');
const workbookOnlyUser = { ...user('warehouse_manager'), canViewInventory: false, workbookPermissions: workbookUser.workbookPermissions };
const workbookOnlyNav = renderToStaticMarkup(React.createElement(TopNav, { user: workbookOnlyUser }));
assert.match(workbookOnlyNav, /href="\/data"/, 'workbook access does not require inventory access');
assert.doesNotMatch(workbookOnlyNav, /库存清单/);
assert.equal(access.canVisit('warehouse_manager', '/data', false, workbookAccess.canAccessWorkbooks(workbookOnlyUser)), true);
console.log('Viewer navigation, Data link grants and route visibility checks passed');
