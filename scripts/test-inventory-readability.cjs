const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relativePath, overrides = {}) {
  const filename = path.join(root, relativePath);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const nativeRequire = loaded.require.bind(loaded);
  loaded.require = (name) => Object.hasOwn(overrides, name) ? overrides[name] : nativeRequire(name);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText, filename);
  return loaded.exports;
}

const CopyButton = ({ value, label }) => React.createElement('button', { 'data-copy': value, 'aria-label': label });
const fields = load('src/app/inventory/InventoryFields.tsx', {
  '@/lib/inventory-destinations': load('src/lib/inventory-destinations.ts'),
  '@/components/CopyTextButton': { __esModule: true, default: CopyButton },
  '@/lib/sku-display': {
    formatCPUDisplay: value => value || '', formatGPUDisplay: value => value || '', formatScreenDisplay: value => value || '',
  },
});

test('similar SNs, leading-zero IMEI and long asset numbers keep a visible suffix and the full accessible copy value', () => {
  for (const [value, label] of [
    ['PC1KFWAN', 'SN'], ['PC1KFWAP', 'SN'], ['001234567890123', 'SN'],
    ['LONG-SERIAL-ABCDEF123456', '编号'], ['A2', '编号'],
  ]) {
    const html = renderToStaticMarkup(React.createElement(fields.InventoryIdentifier, { value, label }));
    assert.ok(html.includes(`<span class="sr-only">${value}</span>`));
    assert.ok(html.includes(`text-ellipsis">${value.slice(0, -4)}</span>`));
    assert.ok(html.includes(`shrink-0 font-semibold">${value.slice(-4)}</span>`));
    assert.ok(html.includes(`data-copy="${value}"`));
  }
});

test('the searchable menu preserves personal pin order, stocked inactive statuses and selections across warehouses', () => {
  const definitions = ['寄卖', '返修', '样机', '借用', '待检', '保留', '已停用', '已清空'].map((name, i) => ({
    id: String(i), name, isActive: i < 6, machineCount: i === 6 ? 2 : 0,
  }));
  const pins = Object.freeze(['3', '2', '1', '0']);
  const menu = selected => fields.groupInventoryStatuses(definitions, pins, selected).map(item => item.id);
  assert.deepEqual(menu([]), ['3', '2', '1', '0', '4', '5', '6']);
  assert.deepEqual(menu(['7', '3']), ['3', '2', '1', '0', '4', '5', '6', '7']);
});

const query = load('src/app/inventory/inventoryListQuery.ts');
test('inventory keeps four fixed destinations and offers external storage only under other destinations', () => {
  assert.deepEqual(query.PRIMARY_DESTINATIONS, ['all', 'current_stock', 'renting', 'sold']);
  assert.deepEqual(query.OTHER_DESTINATIONS, ['external', 'in_transit', 'after_sale', 'returning', 'returned', 'unverified']);
  const places = { current_stock: 51, renting: 2, external: 1, sold: 1, after_sale: 0 };
  assert.deepEqual(query.visibleOtherDestinations(places, 'current_stock'), ['external']);
  assert.deepEqual(query.visibleOtherDestinations({ ...places, in_transit: 2, unverified: 1 }, 'external'),
    ['external', 'in_transit', 'unverified']);
});

test('a zero-count destination stays visible for an old link until the user switches away', () => {
  const { status } = query.readInventoryListQuery(new URLSearchParams('status=external'));
  assert.equal(status, 'external');
  assert.deepEqual(query.visibleOtherDestinations({}, status), ['external']);
  assert.deepEqual(query.visibleOtherDestinations({ external: 0, returned: 2 }, status), ['external', 'returned']);
  assert.deepEqual(query.visibleOtherDestinations({ external: 0 }, 'sold'), []);
  assert.deepEqual(query.visibleOtherDestinations({ external: 1 }, 'after_sale'), ['external', 'after_sale']);
});

test('navigation uses the latest applied list, but an explicit new URL supersedes a different entry', () => {
  const source = '/inventory?status=renting&scrollTop=11';
  const applied = new URLSearchParams('status=external&business=sales&page=2&pageSize=50&customStatusId=A&customStatusId=B');
  applied.set('search', '01+A&B');
  applied.set('configSearch', '16GB 银色');
  for (const key of Object.keys(query.EMPTY_FILTERS)) applied.set(key, `组合 ${key}`);
  const state = query.readInventoryListQuery(applied);
  const latest = { source, query: query.buildInventoryQueryParams(state).toString() };
  const target = query.inventoryNavigationScope(source, latest);
  assert.equal(target.analysisQuery, latest.query);
  const analysis = new URL(query.inventoryAnalysisHref(target.analysisQuery, 417), 'http://workspace.local');
  const scope = query.inventoryAnalysisScope(analysis.searchParams);
  assert.equal(scope.query, query.buildInventoryQueryParams(state, false).toString());
  const moved = new URLSearchParams(scope.listQuery);
  moved.set('page', '3');
  moved.set('pageSize', '100');
  moved.set('scrollTop', '205');
  assert.equal(query.inventoryAnalysisScope(moved).query, scope.query, 'moving in the list keeps the same report');
  assert.equal(query.inventoryAnalysisScope(moved).listQuery, moved.toString());
  assert.deepEqual(query.readInventoryListQuery(new URLSearchParams(scope.listQuery)), state);
  assert.equal(query.inventoryNavigationScope(analysis.href, latest).tabQuery, scope.listQuery);
  const fromAnalysis = query.inventoryNavigationScope(analysis.href, { source, query: 'status=sold' });
  assert.equal(fromAnalysis.analysisQuery, scope.listQuery);
  assert.equal(fromAnalysis.listQuery, `${latest.query}&scrollTop=417`);
  assert.equal(fromAnalysis.tabQuery, 'status=sold');
  assert.equal(query.inventoryNavigationScope(source, null).analysisQuery, 'page=1&pageSize=20&status=renting&scrollTop=11');
  assert.equal(query.inventoryNavigationScope('/inventory?status=sold', latest).analysisQuery, 'page=1&pageSize=20&status=sold');
  assert.equal(query.inventoryNavigationScope('/inventory?inventoryId=M1', latest).analysisQuery, 'page=1&pageSize=20&inventoryId=M1&status=all');
  assert.equal(query.inventoryNavigationScope('/sales/records?search=unrelated', latest).analysisQuery, '');
  assert.equal(query.inventoryNavigationScope('/inventory/analysis', latest).listQuery, 'status=current_stock');
  assert.equal(query.inventoryNavigationScope('/inventory/analysis', latest).tabQuery, latest.query);
});

test('restored inventory tab owns its page and position independently of the report or an explicit return', () => {
  const saved = 'page=2&pageSize=50&search=E490&searchMode=machine&status=renting&business=rentals&scrollTop=412';
  const href = `/inventory?${saved}`;
  const applied = { source: href, query: saved.split('&scrollTop=')[0] };
  const report = '/inventory/analysis?status=current_stock';
  const scope = query.inventoryNavigationScope(report, null, href);
  assert.equal(scope.tabQuery, saved);
  assert.equal(scope.listQuery, 'status=current_stock');
  assert.equal(scope.analysisQuery, 'status=current_stock');
  const explicitReturn = query.inventoryListHref(scope.listQuery);
  assert.equal(query.inventoryNavigationScope(explicitReturn, applied, href).tabQuery, 'page=1&pageSize=20&status=current_stock');
  const sameReport = `/inventory/analysis?${applied.query}`;
  assert.equal(query.inventoryNavigationScope(sameReport, applied, href).tabQuery, saved);
  assert.equal(query.inventoryNavigationScope(`${sameReport}&scrollTop=0`, null, href).tabQuery, saved);
  assert.equal(query.inventoryNavigationScope(`${sameReport}&scrollTop=0`, applied, href).tabQuery, `${applied.query}&scrollTop=0`);
  const nextPage = { source: href, query: applied.query.replace('page=2', 'page=3') };
  assert.equal(query.inventoryNavigationScope(`${sameReport}&scrollTop=0`, nextPage, href).tabQuery, nextPage.query);
  assert.equal(query.inventoryNavigationScope('/', nextPage, href).listQuery, nextPage.query);
  for (const other of ['/inventory?view=transfers&status=sold', '/inventory?view=movements', '/rental?status=sold']) {
    assert.equal(query.inventoryNavigationScope(report, null, other).tabQuery, '');
    assert.equal(query.inventoryNavigationScope('/', null, other).listQuery, '');
  }
});

test('transfer navigation resumes only a live list and keeps its own workspace URL separate', () => {
  const applied = { source: '/inventory?status=current_stock', query: 'page=1&pageSize=20&status=renting' };
  for (const transfer of ['/inventory?view=transfers', '/inventory?view=transfers&status=sold&scrollTop=437&page=3&sn=X']) {
    const params = new URL(transfer, 'http://workspace.local').searchParams;
    assert.deepEqual(query.readInventoryListQuery(params), query.readInventoryListQuery(new URLSearchParams()));
    assert.equal(query.inventoryNavigationTarget(params, applied.query), null);
    const live = query.inventoryNavigationScope(transfer, applied, transfer);
    assert.equal(live.listQuery, applied.query);
    assert.equal(live.fromList, false);
    assert.equal(live.analysisQuery, '');
    assert.equal(query.inventoryNavigationScope('/', applied, transfer).listQuery, applied.query);
    const refreshed = query.inventoryNavigationScope(transfer, null, transfer);
    assert.equal(query.inventoryListHref(refreshed.listQuery), '/inventory?status=current_stock');
    assert.equal(refreshed.tabQuery, '');
    assert.deepEqual(query.inventoryNavigationScope(transfer, null, '/inventory?status=sold'), refreshed);
  }
});

test('the dashboard resumes an open rental list, and analysis returns all applied filters and position', () => {
  assert.equal(query.inventoryListHref(''), '/inventory?status=current_stock');
  const input = new URLSearchParams('status=renting&page=2&pageSize=50&warehouseId=W&sn=01&sn=02&customStatusId=A&customStatusId=B&business=paused&brand=甲&configSearch=E490');
  const state = query.readInventoryListQuery(input);
  const applied = query.buildInventoryQueryParams(state).toString();
  const homeTarget = new URL(query.inventoryListHref(applied), 'http://workspace.local');
  assert.equal(homeTarget.pathname, '/inventory');
  assert.deepEqual(query.readInventoryListQuery(homeTarget.searchParams), state);
  assert.equal(query.inventoryNavigationTarget(homeTarget.searchParams, applied), null);
  assert.equal(query.inventoryNavigationTarget(new URLSearchParams('view=transfers'), applied), null);
  const analysisTarget = new URL(query.inventoryAnalysisHref(applied, 384.7), homeTarget);
  assert.equal(analysisTarget.pathname, '/inventory/analysis');
  assert.equal(analysisTarget.searchParams.get('scrollTop'), '385');
  assert.deepEqual(query.readInventoryListQuery(analysisTarget.searchParams), state);
  assert.equal(query.inventoryNavigationTarget(analysisTarget.searchParams, applied), null);
  assert.deepEqual(query.inventoryNavigationTarget(analysisTarget.searchParams, 'status=sold'), state);
});

test('reopening the same order or rental machine restores all destinations after a local stock filter', () => {
  const inventoryId = '旧机+01/A & B';
  const link = new URL(query.inventoryMachineHref(inventoryId), 'http://workspace.local');
  const target = query.readInventoryListQuery(link.searchParams);
  assert.equal(link.searchParams.get('status'), 'all');
  assert.equal(target.inventoryId, inventoryId);
  const first = query.buildInventoryQueryParams(target).toString();
  assert.equal(query.inventoryNavigationTarget(link.searchParams, first), null);
  const changed = query.buildInventoryQueryParams({ ...target, status: 'current_stock', page: 2 }).toString();
  assert.deepEqual(query.inventoryNavigationTarget(link.searchParams, changed), target);
  assert.deepEqual(query.inventoryNavigationTarget(new URLSearchParams({ inventoryId }), changed), target);
  for (const page of ['orders', 'rental']) {
    const source = fs.readFileSync(path.join(root, `src/app/${page}/page.tsx`), 'utf8');
    assert.match(source, /href=\{inventoryMachineHref\(\w+\.inventoryId\)\}/);
  }
});

test('list, analysis and export share all conditions including repeated status and SN fields', () => {
  const raw = new URLSearchParams('status=external&business=sales&customStatusId=1&customStatusId=2&sn=012&sn=ABC&configSearch=E490&page=3&pageSize=50&scrollTop=245');
  for (const key of Object.keys(query.EMPTY_FILTERS)) raw.set(key, `筛选 ${key}`);
  const state = query.readInventoryListQuery(raw);
  assert.equal(state.status, 'external');
  assert.equal(state.business, 'sales');
  assert.equal(state.filters.color, '筛选 color');
  assert.deepEqual(state.customStatusIds, ['1', '2']);
  assert.deepEqual(state.serials, ['012', 'ABC']);
  assert.equal(state.page, 3);
  assert.equal(state.pageSize, 50);
  const listParams = query.buildInventoryQueryParams(state);
  assert.deepEqual(query.readInventoryListQuery(listParams), state);
  const exportParams = query.buildInventoryQueryParams(state, false);
  raw.delete('scrollTop');
  raw.delete('page');
  raw.delete('pageSize');
  exportParams.sort();
  raw.sort();
  assert.equal(exportParams.toString(), raw.toString());
});

test('the list defaults to current stock while legacy links can still open sold or rented machines', () => {
  const read = search => query.readInventoryListQuery(new URLSearchParams(search));
  assert.equal(read('').status, 'current_stock');
  assert.equal(read('sn=ABC').status, 'all');
  assert.equal(read('inventoryId=legacy').status, 'all');
  assert.equal(read('status=custom&customStatusId=1').status, 'all');
  assert.equal(read('status=renting&sn=A').status, 'renting');
  assert.equal(read('business=paused').business, 'paused');
  assert.equal(read('page=0&pageSize=-1').pageSize, 20);
  const search = query.buildInventoryQueryParams(read('search=ABC&configSearch=E490&status=all'));
  assert.equal(search.get('status'), 'all');
  assert.equal(search.get('searchMode'), 'machine');
  assert.equal(search.get('configSearch'), 'E490');
});

test('amount restrictions preserve saved column preferences even when only purchase price was visible', () => {
  const prefs = { columns: ['purchasePrice', 'machine', 'serial'].map(key => ({ key, visible: key === 'purchasePrice' })) };
  assert.deepEqual(fields.inventoryVisiblePreferences(prefs, false).columns, [
    { key: 'purchasePrice', visible: false }, { key: 'machine', visible: true }, { key: 'serial', visible: true },
  ]);
  assert.equal(fields.inventoryVisiblePreferences(prefs, true), prefs);
  assert.deepEqual(prefs.columns.map(column => column.visible), [true, false, false]);
});

test('business capability labels stay independent of stock location', () => {
  assert.equal(fields.inventoryBusinessCapabilityText({ destination: 'external', allowSales: true }), '可销售');
  assert.equal(fields.inventoryBusinessCapabilityText({ allowRentals: true, allowTransfers: true }), '可出租、调拨');
  const repair = { destination: 'current_stock', status: 'custom', statusRecord: {
    allowSales: false, allowRentals: 0, allowTransfers: false, allowSupplierReturns: 0, allowStockOperations: 1,
  } };
  assert.equal(fields.inventoryBusinessCapabilityText(repair), '全部暂停');
  assert.equal(fields.inventoryBusinessCapabilityText({ ...repair, statusRecord: { allowStockOperations: 0 } }), '全部暂停');
  assert.equal(fields.inventoryBusinessCapabilityText({ ...repair, statusRecord: { ...repair.statusRecord, allowTransfers: 1 } }), '暂不可办');
  for (const status of ['in_stock', 'renting', 'sold']) {
    assert.equal(fields.inventoryBusinessCapabilityText({ status, allowSales: false }), '暂不可办');
  }
});

test('the inventory status menu fits within the viewport and opens toward available space', () => {
  assert.deepEqual(fields.inventoryStatusMenuPosition({ right: 380, top: 600, bottom: 635 }, 390, 685), {
    width: '300px', left: '80px', top: 'auto', bottom: '91px', maxHeight: '352px',
  });
  assert.deepEqual(fields.inventoryStatusMenuPosition({ right: 98, top: 110, bottom: 145 }, 804, 685), {
    width: '300px', left: '8px', top: '151px', bottom: 'auto', maxHeight: '352px',
  });
  assert.deepEqual(fields.inventoryStatusMenuPosition({ right: 298, top: 100, bottom: 135 }, 300, 280), {
    width: '284px', left: '8px', top: '141px', bottom: 'auto', maxHeight: '131px',
  });
});

test('computer configurations omit empty separators and phone configurations show capacity and color', () => {
  const laptop = renderToStaticMarkup(React.createElement(fields.InventoryConfiguration, {
    item: { productType: '笔记本电脑', cpu: 'i7', ram: '16GB', storage: '512GB', gpu: null, screen: '', touchScreen: 0, color: null },
  }));
  assert.match(laptop, /i7 · 16GB · 512GB/);
  assert.doesNotMatch(laptop, /· ·/);

  const phone = renderToStaticMarkup(React.createElement(fields.InventoryConfiguration, {
    item: { productType: '手机', cpu: '', ram: '', storage: '256GB', gpu: null, screen: '', touchScreen: null, color: '午夜色' },
  }));
  assert.match(phone, /256GB/);
  assert.match(phone, /午夜色/);
});

test('warehouse and special destinations are shown without duplicating an ordinary in-stock warehouse', () => {
  assert.equal(fields.showInventoryDestination({ status: 'in_stock', destination: 'current_stock' }, true), false);
  assert.equal(fields.showInventoryDestination({ status: 'in_stock', destination: 'current_stock' }, false), true);
  assert.equal(fields.showInventoryDestination({ status: 'in_stock', destination: 'current_stock', exchangeReservationId: 'exchange-1' }, true), true);
  assert.equal(fields.showInventoryDestination({ status: 'sold', destination: 'sold' }, true), true);
});

test('first inbound date and continuous warehouse age remain distinct after a return or an unknown date', () => {
  assert.deepEqual(fields.inventoryAge({ destination: 'current_stock', inboundDays: 45, daysInWarehouse: 2 }), {
    label: '连续在仓天数', value: '2 天', text: '在仓 2 天', color: 'text-ink',
  });
  assert.equal(fields.inventoryAge({ destination: 'current_stock', daysInWarehouse: 0 }).value, '0 天');
  assert.equal(fields.inventoryAge({ destination: 'current_stock', daysInWarehouse: 45 }).color, 'text-danger');
  assert.equal(fields.inventoryAge({ destination: 'current_stock', inboundDays: 45, daysInWarehouse: null }).value, '待核实');
  assert.equal(fields.inventoryAge({ destination: 'renting', inboundDays: 45 }).label, '首次入库距今');
  assert.equal(fields.inventoryAge({ destination: 'external', inboundDays: 45 }).color, 'text-ink');
  assert.equal(fields.inventoryAge({ destination: 'unverified', inboundDays: null }).value, '待核实');
});

test('empty remarks do not create placeholder copy and full remarks remain readable', () => {
  assert.equal(renderToStaticMarkup(React.createElement(fields.InventoryRemarks, { remark: '  ', skuRemark: null })), '');
  const html = renderToStaticMarkup(React.createElement(fields.InventoryRemarks, { remark: '外壳轻微划痕', skuRemark: '保修配件齐全' }));
  assert.match(html, /title="机器备注：外壳轻微划痕/);
  assert.match(html, /SKU 保修配件齐全/);
});

test('inventory result presentation keeps selection controls in a fixed-height toolbar', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  assert.match(page, /当前匹配 <b className="tabular-nums text-ink-deep">\{total\}<\/b> 台/);
  assert.match(page, /<div className="flex h-12 min-w-0 items-center gap-3/);
  assert.match(page, /role="group" aria-label="所选机器操作"/);
  assert.match(page, /aria-selected=\{!isViewer && checkedIds\.has\(item\.id\)\}/);
  assert.match(page, /data-density=\{displayedTablePreferences\.density\}/);
});

test('inventory toolbar does not expose the business qualification menu', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  assert.doesNotMatch(page, /aria-label="业务资格"/);
  assert.doesNotMatch(page, /BUSINESS_OPTIONS/);
  assert.match(page, /清除其他筛选条件/);
});

test('clearing list filters retains the destination while clearing status, business and both searches', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  const handler = page.match(/const clearListFilters = \(\) => \{([\s\S]*?)\n  \};/)[1];
  for (const action of ["searchMachines('')", 'clearConfigSearch()', "setBusiness('')", 'setCustomStatusIds([])', 'resetFilters()']) {
    assert.ok(handler.includes(action), `missing ${action}`);
  }
  assert.doesNotMatch(handler, /setStatus\(|selectStatus\(/);
  assert.match(page, /onClick=\{clearListFilters\}/);
});

test('inventory table uses displayed widths for layout and base widths for manual resizing', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  assert.match(page, /getInventoryTableDisplayColumns\(displayedTablePreferences\.columns, availableColumnWidth\)/);
  assert.match(page, /getInventoryTableFrozenOffsets\(visibleTableColumns,/);
  assert.match(page, /tableMinWidth = visibleTableColumns\.reduce/);
  assert.match(page, /<div className="overflow-x-auto" role="region" aria-label="库存表格，可左右滚动"/);
  assert.match(page, /beginColumnResize\(event, column\.key, column\.baseWidth\)/);
  assert.match(page, /adjustColumnWidthWithKeyboard\(event, column\.key, column\.baseWidth\)/);
  assert.match(page, /const price = formatMoney\(item\.purchasePrice\);\s*return <span className="block truncate text-right [^"]+" title=\{price\}>\{price\}<\/span>/);
});

test('inventory list reserves its workspace scrollbar when filtering down to a short result', () => {
  const layout = fs.readFileSync(path.join(root, 'src/app/ClientLayout.tsx'), 'utf8');
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'src/app/globals.css'), 'utf8');
  assert.match(layout, /<section data-workspace-id=\{tab\.id\}[^>]*overflow-y-auto/);
  assert.match(page, /<div className="[^"]*inventory-page-shell"\s+data-inventory-view=\{activeWorkspace\}/);
  assert.match(styles, /\[data-workspace-id="inventory"\]:has\(> \.inventory-page-shell\[data-inventory-view="list"\]\)\s*\{\s*scrollbar-gutter:\s*stable;/);
});

test('inventory status overflow menu is viewport-anchored and does not resize its page container', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  assert.match(page, /createPortal\(<div ref=\{statusMenuRef\}[^>]+className="fixed z-\[12000\]/);
  assert.match(page, /Object\.assign\(menu\.style, inventoryStatusMenuPosition/);
  assert.match(page, /window\.addEventListener\('scroll', positionMenu, true\)/);
  assert.match(page, /focusin', closeOutside/);
  assert.match(page, /menu\.focus\(\{ preventScroll: true \}\)/);
  assert.match(page, /checked=\{customStatusIds\.includes\(item.id\)\}/);
  assert.match(page, /aria-label="搜索自定义状态"/);
  assert.doesNotMatch(page, /statusMenuOpenUp/);

  const styles = fs.readFileSync(path.join(root, 'src/app/globals.css'), 'utf8');
  assert.match(styles, /\.inventory-cards\s*\{\s*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(min\(100%,\s*320px\),\s*1fr\)\)/);
  assert.match(styles, /\.inventory-status-bar/);
});
