/** Render the real navigation for each role and verify the viewer's visible choices. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relativePath, overrides = {}, extraExports = '') {
  const filename = path.join(root, relativePath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8') + extraExports, {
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
let analysisTab;
let navigation;
const link = ({ href, children, onNavigate, ...props }) => {
  if (href.startsWith('/inventory/analysis')) {
    if (props.role === 'tab') analysisTab = { href, onNavigate };
    else navigateToAnalysis = onNavigate;
  }
  return React.createElement('a', { href, ...props }, children);
};
const inventoryLinks = load('src/app/inventory/inventoryListQuery.ts');
let pathname = '/inventory';
const router = { replace() {}, refresh() {}, push(href, options) { navigation = { href, options }; } };
const TopNav = load('src/components/TopNav.tsx', {
  'next/link': { __esModule: true, default: link },
  'next/navigation': { usePathname: () => pathname, useRouter: () => router },
  '@/components/Brand': { BrandLogo: () => React.createElement('span', null, 'SUGRID') },
  '@/components/AlertCenter': { __esModule: true, default: () => null },
  '@/lib/access': access,
  '@/lib/workbook-access': workbookAccess,
  '@/app/inventory/inventoryListQuery': inventoryLinks,
}).default;
const user = role => ({ id: role, username: role, realName: null, role, canViewInventory: true, canEditInventory: false, warehouses: [] });
const renderNav = props => renderToStaticMarkup(React.createElement(TopNav, { analysisLink: { href: '/inventory/analysis' }, ...props }));
const viewer = renderNav({ user: user('viewer') });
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
const manager = renderNav({ user: user('warehouse_manager') });
assert.match(manager, /库存分析/, 'existing warehouse manager navigation must remain available');
assert.doesNotMatch(manager, /href="\/data"/);
const admin = renderNav({ user: user('admin') });
assert.match(admin, /采购订单/, 'existing administrator navigation must remain available');
assert.match(admin, /href="\/data"/);
// Exercise the real host and links both before the list mounts and with open tabs.
let openTabs = [];
let appliedList = null;
let hydrated = false;
let effects = [];
let hostRefs = [];
let refIndex = 0;
const { WorkspaceHost } = load('src/app/ClientLayout.tsx', {
  react: {
    ...React,
    useRef(initial) {
      const index = refIndex++;
      hostRefs[index] ??= { current: initial };
      return hostRefs[index];
    },
    useEffect(effect) { effects.push(effect); },
    useState(initial) {
      if (Array.isArray(initial)) return [openTabs, next => { openTabs = typeof next === 'function' ? next(openTabs) : next; }];
      if (initial === false) return [hydrated, next => { hydrated = next; }];
      if (initial === null && appliedList) {
        const query = appliedList;
        appliedList = null;
        return React.useState(query);
      }
      return React.useState(initial);
    },
  },
  'next/dynamic': { __esModule: true, default: () => () => null },
  'next/navigation': { useRouter: () => router },
  '@/components/TopNav': { __esModule: true, default: TopNav },
  '@/components/TabBar': load('src/components/TabBar.tsx', { 'next/link': { __esModule: true, default: link } }),
  '@/components/ConfirmDialog': { __esModule: true, default: () => null },
  '@/components/WorkspaceContext': load('src/components/WorkspaceContext.tsx'),
  '@/lib/access': access,
  '@/lib/workbook-access': workbookAccess,
  './inventory/inventoryListQuery': inventoryLinks,
  './data/workbook-view-position': {},
}, '\nexport { WorkspaceHost };');
const inventoryQuery = 'page=3&pageSize=50&sn=01&sn=02&status=renting&customStatusId=A&customStatusId=B&warehouseId=west';
function inventoryNav(role, href = `/inventory?${inventoryQuery}`, account = user(role)) {
  effects = [];
  refIndex = 0;
  pathname = new URL(href, 'http://workspace.local').pathname;
  return renderToStaticMarkup(React.createElement(WorkspaceHost, { user: account, pathname, href, testMode: true }));
}
function reloadWorkspace(account, href = '/inventory/analysis') {
  openTabs = [];
  appliedList = null;
  hydrated = false;
  hostRefs = [];
  inventoryNav(account.role, href, account);
  effects.forEach(effect => effect());
  return inventoryNav(account.role, href, account);
}
const encodedQuery = inventoryQuery.replaceAll('&', '&amp;');
assert.ok(inventoryNav('admin').includes(`href="/inventory/analysis?${encodedQuery}"`));
assert.ok(inventoryNav('warehouse_manager').includes(`href="/inventory/analysis?${encodedQuery}"`));
let backHref;
global.window = { location: { origin: 'http://workspace.local' }, history: { replaceState(_state, _title, href) { backHref = href; } } };
global.document = { querySelector: () => ({ scrollTop: 317 }) };
const storage = new Map();
global.sessionStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
try {
  let prevented = false;
  navigateToAnalysis({ preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.deepEqual(navigation, { href: `/inventory/analysis?${inventoryQuery}&scrollTop=317`, options: { scroll: false } });
  assert.equal(backHref, `/inventory?${inventoryQuery}&scrollTop=317`);
  const source = '/inventory?status=sold';
  openTabs = [
    { id: 'inventory', label: '库存清单', href: source },
    { id: 'inventory-analysis', label: '库存分析', href: '/inventory/analysis?status=sold' },
  ];
  appliedList = { source, query: inventoryQuery };
  const edited = inventoryNav('admin', source);
  assert.equal(edited.split(`href="/inventory/analysis?${encodedQuery}"`).length - 1, 2);
  assert.equal(analysisTab.onNavigate, navigateToAnalysis);
  assert.equal(analysisTab.href, `/inventory/analysis?${inventoryQuery}`);
  const scrolledHref = `${analysisTab.href}&scrollTop=464`;
  global.document.querySelector = () => ({ scrollTop: 464 });
  analysisTab.onNavigate({ preventDefault() {} });
  assert.equal(navigation.href, scrolledHref);
  assert.equal(backHref, `/inventory?${inventoryQuery}&scrollTop=464`);
  storage.set('app_tabs:test:admin', JSON.stringify(openTabs));
  hydrated = true;
  appliedList = { source, query: inventoryQuery };
  const report = inventoryNav('admin', scrolledHref);
  assert.ok(report.includes(`href="/inventory?${encodedQuery}&amp;scrollTop=464" role="tab"`));
  effects.forEach(effect => effect());
  // replaceState and push may commit together. The list URL never rendered in between.
  appliedList = { source, query: inventoryQuery };
  inventoryNav('admin', '/');
  effects.forEach(effect => effect());
  assert.equal(JSON.parse(storage.get('app_tabs:test:admin')).find(tab => tab.id === 'inventory').href, backHref);
  assert.ok(reloadWorkspace(user('admin')).includes(`href="/inventory?${encodedQuery}&amp;scrollTop=464" role="tab"`));

  // Returning to the list, then opening a separate report from Home, keeps the list snapshot.
  for (const href of [backHref, '/']) {
    appliedList = { source: backHref, query: inventoryQuery };
    inventoryNav('admin', href);
    effects.forEach(effect => effect());
  }
  appliedList = { source: backHref, query: inventoryQuery };
  const independent = inventoryNav('admin', '/inventory/analysis');
  assert.ok(independent.includes(`href="/inventory?${encodedQuery}&amp;scrollTop=464" role="tab"`));
  assert.ok(independent.includes('href="/inventory?status=current_stock" role="menuitem"'));
  effects.forEach(effect => effect());
  inventoryNav('admin', '/inventory/analysis');
  effects.forEach(effect => effect());
  const restored = reloadWorkspace(user('admin'));
  assert.ok(restored.includes(`href="/inventory?${encodedQuery}&amp;scrollTop=464" role="tab"`),
    'refreshing an independent report must preserve the saved list tab');
  assert.ok(restored.includes('href="/inventory?status=current_stock" role="menuitem"'));
  const restoredHome = inventoryNav('admin', '/');
  assert.ok(restoredHome.includes(`href="/inventory?${encodedQuery}&amp;scrollTop=464" role="menuitem"`));
  assert.ok(restoredHome.includes('href="/inventory/analysis" role="menuitem"'));

  // Changing a local filter or page and going straight to Home leaves the browser URL stale.
  const editedQuery = inventoryQuery.replace('renting', 'external').replace('page=3', 'page=2');
  appliedList = { source: backHref, query: editedQuery };
  inventoryNav('admin', '/');
  effects.forEach(effect => effect());
  const saved = JSON.parse(storage.get('app_tabs:test:admin'));
  assert.equal(saved.find(tab => tab.id === 'inventory').href, `/inventory?${editedQuery}`);
  assert.equal(saved.find(tab => tab.id === 'inventory-analysis').href, '/inventory/analysis');
  assert.ok(reloadWorkspace(user('admin')).includes(`href="/inventory?${editedQuery.replaceAll('&', '&amp;')}" role="tab"`));
  storage.set('app_tabs:other', JSON.stringify(saved));
  assert.doesNotMatch(reloadWorkspace({ ...user('admin'), id: 'other' }), /status=external/);
  storage.set('app_tabs:test:warehouse_manager', JSON.stringify(saved));
  const restricted = user('warehouse_manager');
  assert.doesNotMatch(reloadWorkspace(restricted), /warehouseId=west/);
  restricted.warehouses = [{ id: 'west', status: 'active' }];
  assert.match(reloadWorkspace(restricted), /warehouseId=west/);
  assert.doesNotMatch(reloadWorkspace({ ...restricted, canViewInventory: false }), /warehouseId=west/);

  const transferHref = '/inventory?view=transfers&status=sold';
  reloadWorkspace(user('admin'));
  appliedList = { source, query: inventoryQuery };
  inventoryNav('admin', transferHref);
  effects.forEach(effect => effect());
  appliedList = { source, query: inventoryQuery };
  const liveTransfer = inventoryNav('admin', transferHref);
  assert.ok(liveTransfer.includes(`href="/inventory?${encodedQuery}" role="menuitem"`));
  assert.ok(liveTransfer.includes('href="/inventory/analysis" role="menuitem"'));
  assert.ok(liveTransfer.includes('href="/inventory?view=transfers&amp;status=sold" role="tab"'));
  effects.forEach(effect => effect());
  const transferTabs = JSON.parse(storage.get('app_tabs:test:admin'));
  assert.equal(transferTabs.find(tab => tab.id === 'inventory').href, transferHref);
  const transfer = reloadWorkspace(user('admin'), transferHref);
  assert.ok(transfer.includes('href="/inventory?view=transfers&amp;status=sold" role="tab"'));
  assert.ok(transfer.includes('href="/inventory?status=current_stock" role="menuitem"'));
} finally {
  openTabs = [];
  hydrated = false;
  delete global.sessionStorage;
  delete global.document;
  delete global.window;
}
assert.ok(inventoryNav('viewer').includes(`href="/inventory?${encodedQuery}"`));
assert.doesNotMatch(inventoryNav('viewer'), /\/inventory\/analysis/);
for (const status of ['renting', 'external', 'sold', 'current_stock', 'all']) {
  const query = `page=1&pageSize=20&status=${status}`;
  const analysisHref = `/inventory/analysis?${query}`;
  assert.ok(inventoryNav('admin', `/inventory?status=${status}`).includes(`href="${analysisHref.replaceAll('&', '&amp;')}"`));
  const reopened = inventoryNav('admin', `${analysisHref}&scrollTop=290`);
  const expected = `${query}&scrollTop=290`.replaceAll('&', '&amp;');
  assert.ok(reopened.includes(`href="/inventory/analysis?${expected}"`));
  assert.ok(reopened.includes(`href="/inventory?${expected}"`));
  assert.equal(navigateToAnalysis, undefined);
}
assert.match(inventoryNav('admin', '/inventory'), /\/inventory\/analysis\?page=1&amp;pageSize=20&amp;status=current_stock/);
assert.match(inventoryNav('admin', '/inventory?view=transfers'), /href="\/inventory\/analysis"/);
assert.match(inventoryNav('admin', '/'), /href="\/inventory\/analysis"/);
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
const workbookNav = renderNav({ user: workbookUser, workbookHref });
assert.match(workbookNav, /<a href="\/data\?category=daily&amp;id=qa-workbook" aria-current="page"[^>]*>.*?<span>数据<\/span><\/a>/,
  'a granted user gets a direct link that retains the active workbook');
assert.equal(access.canVisit('viewer', '/data', true, workbookAccess.canAccessWorkbooks(workbookUser)), true,
  'a viewer with a grant can open the independent workbook workspace');
const workbookOnlyUser = { ...user('warehouse_manager'), canViewInventory: false, workbookPermissions: workbookUser.workbookPermissions };
const workbookOnlyNav = renderNav({ user: workbookOnlyUser });
assert.match(workbookOnlyNav, /href="\/data"/, 'workbook access does not require inventory access');
assert.doesNotMatch(workbookOnlyNav, /库存清单/);
assert.equal(access.canVisit('warehouse_manager', '/data', false, workbookAccess.canAccessWorkbooks(workbookOnlyUser)), true);
console.log('Viewer navigation, Data link grants and route visibility checks passed');
