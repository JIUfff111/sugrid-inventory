/** Inventory history, eligibility and analysis via real routes and isolated in-memory SQLite. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const Database = require('better-sqlite3');
const { NextRequest } = require('next/server');
const { initDatabase } = require('./database.cjs');
const root = path.resolve(__dirname, '..');

function load(relative, deps = {}) {
  const filename = path.join(root, relative);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const standard = loaded.require.bind(loaded);
  loaded.require = name => Object.hasOwn(deps, name) ? deps[name] : standard(name);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText, filename);
  return loaded.exports;
}

const beijingToday = Math.floor((Date.now() + 8 * 3600000) / 86400000);
const navigation = load('src/app/inventory/inventoryListQuery.ts');
const date = offset => new Date((beijingToday + offset) * 86400000).toISOString().slice(0, 10);
const paused = { sales: false, rentals: false, transfers: false, supplierReturns: false };
const repair = {
  definitionId: 'repair', locationType: 'warehouse', location: '维修台', businessCapabilities: paused,
};
const external = {
  definitionId: 'consignment', locationType: 'external', location: '合作门店', responsiblePerson: '寄卖方',
  businessCapabilities: paused, resultNote: '移交寄卖方',
};

function setup(db) {
  db.pragma('foreign_keys = ON');
  initDatabase(db);
  db.exec(`
    INSERT INTO users(id,username,password,role,status,canViewInventory) VALUES
      ('admin','admin','test','admin','active',1), ('manager','manager','test','warehouse_manager','active',1),
      ('viewer','viewer','test','viewer','active',1);
    INSERT INTO warehouses(id,code,name,warehouseName,status) VALUES ('warehouse_east','EAST','东仓','东仓','active');
    INSERT INTO user_warehouses(userId,warehouseId) VALUES ('manager','warehouse_east');
    INSERT INTO inventory_status_definitions(id,name,createdAt,updatedAt) VALUES
      ('repair','内部维修',datetime('now'),datetime('now')), ('consignment','外部寄卖',datetime('now'),datetime('now'));
  `);
  const supplier = db.prepare('INSERT OR IGNORE INTO suppliers(id,supplierName) VALUES (?,?)');
  const order = db.prepare(`INSERT OR IGNORE INTO purchase_orders
    (id,purchaseNo,supplierOrderNo,supplierId,supplierName,purchaseDate,purchasedBy,createdBy,warehouseId)
    VALUES (@orderId,@orderId,'',@supplier,@supplier,@inboundDate,'admin','admin',@warehouse)`);
  const item = db.prepare(`INSERT INTO purchase_items(id,purchaseOrderId,sn,productType,brand,model,cpu,ram,storage,screen,purchasePrice)
    VALUES (@id,@orderId,@sn,'笔记本电脑',@brand,@model,'i5','16GB','512GB','13.3',@price)`);
  const inventory = db.prepare(`INSERT INTO inventory(id,purchaseOrderId,purchaseItemId,warehouseId,sn,productType,brand,model,
      cpu,ram,storage,screen,purchasePrice,supplierId,supplierName,status,inboundDate)
    VALUES (@id,@orderId,@id,@warehouse,@sn,'笔记本电脑',@brand,@model,'i5','16GB','512GB','13.3',@price,@supplier,@supplier,@status,@inboundDate)`);
  function add(id, fields = {}) {
    const row = {
      id, sn: `QA-SN-${id}`, brand: 'ThinkPad', model: 'X13', warehouse: 'warehouse_main', status: 'in_stock',
      price: 100, supplier: '测试供应商', inboundDate: date(-120), ...fields,
    };
    row.orderId = `PO-${row.supplier}-${row.warehouse}`;
    supplier.run(row.supplier, row.supplier);
    order.run(row);
    item.run(row);
    inventory.run(row);
  }
  function rent(id, dueOffset, returnedOn = null) {
    const rentalId = `rental-${id}`;
    db.prepare(`INSERT INTO rental_records(id,rentalNo,inventoryId,sn,brand,model,config,purchasePrice,customerName,customerPhone,
        customerAddress,rentalStartDate,rentalEndDate,rentalType,rentalUnitPrice,rentalDuration,rentalTotalPrice,deposit,createdBy,status,returnDate)
      SELECT ?,?,id,sn,brand,model,'',purchasePrice,'客户','10000','地址',?,?,'day',1,30,30,0,'admin',?,? FROM inventory WHERE id=?`)
      .run(rentalId, rentalId, date(dueOffset - 30), date(dueOffset), returnedOn ? 'returned' : 'renting', returnedOn, id);
    if (!returnedOn) db.prepare("UPDATE inventory SET status='renting',rentalRecordId=? WHERE id=?").run(rentalId, id);
    return rentalId;
  }

  let token;
  const deps = {
    '@/lib/db': { __esModule: true, default: db },
    '@/lib/api-helpers': load('src/lib/api-helpers.ts'),
    'next/headers': { cookies: async () => ({ get: () => ({ value: token }) }) },
  };
  for (const name of ['auth', 'sku-brand', 'machine-scan', 'inventory-purge', 'inventory-status', 'inventory-status-actions',
    'inventory-destinations', 'inventory-analysis', 'inventory-query']) {
    deps[`@/lib/${name}`] = load(`src/lib/${name}.ts`, deps);
  }
  const login = id => { token = deps['@/lib/auth'].createSession(id); };
  login('admin');
  const listRoute = load('src/app/api/inventory/route.ts', deps);
  const analysisRoute = load('src/app/api/inventory/analysis/route.ts', deps);
  const statusRoute = load('src/app/api/inventory/status-records/batch/route.ts', deps);
  async function request(handler, suffix, expected, body) {
    const options = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {};
    const response = await handler(new NextRequest(`http://localhost/api/inventory${suffix}`, options));
    const payload = await response.json();
    assert.equal(response.status, expected, `${suffix} ${payload.message || payload.error?.message || response.status}`);
    return payload.data;
  }
  function list(params = '', expected = 200) {
    const query = new URLSearchParams(params);
    if (!query.has('pageSize')) query.set('pageSize', '100');
    return request(listRoute.GET, '?' + query, expected);
  }
  const analysis = (params = '', expected = 200) => request(analysisRoute.GET, `/analysis?${params}`, expected);
  const status = (body, expected = 200) => request(statusRoute.POST, '/status-records/batch', expected, body);
  async function apply(inventoryIds, fields) {
    const preview = await status({ action: 'preview', operation: 'apply', inventoryIds });
    assert.deepEqual(preview.blocked, []);
    const revisions = Object.fromEntries(preview.eligible.map(row => [row.id, row.revision]));
    const expectedDefinition = fields.definitionId && db.prepare('SELECT * FROM inventory_status_definitions WHERE id=?').get(fields.definitionId);
    return status({ action: 'apply', inventoryIds, revisions, expectedDefinition, ...fields });
  }
  const undo = ({ inventoryIds, movementIds, revisions }) => status({ action: 'undo', inventoryIds, movementIds, revisions });
  return { db, add, rent, list, analysis, login, apply, undo, status, grouping: deps['@/lib/inventory-analysis'] };
}

async function history({ db, add, rent, apply, login, list, analysis }) {
  const special = { 8: 'after_sale', 10: 'sold', 11: 'returning', 12: 'returned' };
  for (let index = 0; index < 56; index++) {
    const suffix = [21, 22].includes(index) ? `${index}-0002` : String(index).padStart(4, '0');
    // Four ordinary machines in each warehouse. The ninth is under repair in the main warehouse.
    const east = index === 8 || (index !== 9 && index % 2 === 1);
    add(`machine-${index}`, {
      sn: `QA-SN-${suffix}`, warehouse: east ? 'warehouse_east' : 'warehouse_main',
      status: special[index] || (index > 13 ? 'sold' : 'in_stock'),
    });
  }
  await apply(['machine-9'], repair);
  rent('machine-13', 2);
  db.exec(`
    INSERT INTO after_sale_records(id,afterSaleNo,inventoryId,sn,customerName,customerPhone,issueType,resolutionType,createdBy,status)
      VALUES ('after-stored','AF-8','machine-8','QA-SN-0008','客户','10000','维修','repair','admin','received');
    INSERT INTO after_sale_stock(id,afterSaleId,inventoryId,stockStatus) VALUES ('stored','after-stored','machine-8','stored');
    UPDATE inventory SET brand='Dell',model='Latitude 5440' WHERE id='machine-10';
    UPDATE inventory SET cpu='i7-1360P',ram='32GB',storage='1TB',gpu='RTX 4060',screen='2.5K' WHERE id='machine-0';
  `);
  const all = await list('status=all');
  assert.deepEqual([all.items.length, all.total, new Set(all.items.map(row => row.id)).size], [56, 56, 56]);
  assert.equal(new Set(all.items.map(row => row.warehouseId)).size, 2);
  assert.deepEqual([all.stats.total, all.stats.inStock, all.stats.inStockCost, all.stats.available], [56, 9, 900, 8]);
  for (const state of ['in_stock', 'sold', 'after_sale', 'returning', 'returned', 'renting', 'custom']) {
    assert(all.items.some(row => row.status === state), `${state} missing from history`);
  }
  const stock = await list('status=current_stock');
  assert.equal(stock.total, 9);
  assert(stock.items.every(row => ['in_stock', 'custom'].includes(row.status)));
  assert(stock.items.some(row => row.id === 'machine-9' && row.status === 'custom'));
  const after = await list('status=after_sale');
  assert.deepEqual(after.items.map(row => [row.id, row.afterSaleId, row.afterSaleStockStatus]), [['machine-8', 'after-stored', 'stored']]);
  assert.equal((await list('status=returned&availableFor=sale')).total, 0);
  assert.equal((await list('status=custom&availableFor=sale')).total, 0);
  const custom = (await list('status=custom')).items[0];
  assert.deepEqual([custom.customStatusName, custom.statusRecord.location], ['内部维修', '维修台']);
  assert.deepEqual((await list('meta=filters&brand=ThinkPad')).models, ['X13']);
  assert.deepEqual((await list('meta=filters&brand=Dell')).models, ['Latitude 5440']);
  for (const term of ['i7', '32GB', '1TB', 'RTX%204060', '2.5K']) {
    assert.equal((await list(`configSearch=${term}`)).total, 1, `configuration search matches ${term}`);
  }
  assert.equal((await list('search=0002')).total, 3);
  assert.equal((await list('configSearch=i7%201TB&status=current_stock&warehouseId=warehouse_main')).total, 1);
  assert.equal((await list('searchMode=machine&search=RTX%204060')).total, 0);
  assert.equal((await list('searchMode=machine&search=QA-SN-0000&configSearch=i7%201TB')).total, 1);
  assert.equal((await list('searchMode=machine&search=QA-SN-0001&configSearch=i7%201TB')).total, 0);
  assert.equal((await list('configSearch=RTX%204060&warehouseId=warehouse_east')).total, 0);
  const pages = await Promise.all([1, 2, 3].map(page => list(`page=${page}&pageSize=20&status=all`)));
  assert.deepEqual(pages.map(p => [p.page, p.pageSize, p.items.length, p.totalPages]), [[1, 20, 20, 3], [2, 20, 20, 3], [3, 20, 16, 3]]);
  assert.equal(new Set(pages.flatMap(page => page.items.map(row => row.id))).size, 56);
  login('manager');
  const scoped = await list('status=all');
  assert(scoped.items.every(row => row.warehouseId === 'warehouse_east'));
  assert.deepEqual([scoped.items.length, scoped.stats.total, scoped.stats.inStock, scoped.stats.inStockCost], [28, 28, 4, 400]);
  const scopedAnalysis = await analysis('status=all');
  assert.deepEqual([scopedAnalysis.summary.total, scopedAnalysis.summary.inStock, scopedAnalysis.summary.inStockCost], [28, 4, 400]);
  assert.deepEqual(new Set(scopedAnalysis.details.map(row => row.id)), new Set(scoped.items.map(row => row.id)));
  await list('warehouseId=warehouse_main', 403);
  await analysis('warehouseId=warehouse_main', 403);
  login('viewer');
  const viewer = await list('status=all');
  assert.equal(viewer.canViewAmount, false);
  assert(!('matchedCost' in viewer) && !('inStockCost' in viewer.stats) && !('customCost' in viewer.stats));
  assert(viewer.items.every(row => !('purchasePrice' in row) && !('sellingPrice' in row) && !('profit' in row)));
  await analysis('status=all', 403);
}

async function approvedSample({ db, add, rent, list, analysis, apply, undo, status, grouping }) {
  const { attentionFilters, groupId } = grouping;
  add('x390', { model: 'X390', price: 750 });
  add('phone', { brand: 'Apple', model: 'iPhone 15 Pro', price: 3398.50 });
  for (let i = 0; i < 13; i++) add(`e-${i}`, { model: 'E490', price: i === 0 ? 650 : 800 });
  for (let i = 0; i < 36; i++) {
    add(`stock-${i}`, { brand: `品牌${i}`, model: `型号${i}`, supplier: `供应商${i}`, price: i === 0 ? 949 : 900 });
  }
  add('outside', { price: 1550 });
  await apply(['outside'], external);
  add('rented-a', { price: 6650 });
  add('rented-b', { price: 6673 });
  rent('rented-a', -1);
  rent('rented-b', -3);
  add('sold', { status: 'sold', price: 1000 });

  async function compare(params, total, cost) {
    const result = await list(params);
    const report = await analysis(params);
    const { summary, details } = report;
    assert.deepEqual([result.total, result.matchedCost], [total, cost], `list ${params}`);
    assert.deepEqual([summary.total, summary.totalCost, details.length], [total, cost, total], `analysis ${params}`);
    assert.deepEqual(new Set(details.map(item => item.id)), new Set(result.items.map(item => item.id)), params);
    for (const dimension of ['byBrand', 'byModel', 'bySupplier', 'byDestination', 'byCustomStatus', 'byAge']) {
      const source = dimension === 'byAge' ? details.filter(row => row.destination === 'current_stock') : details;
      const groups = report[dimension];
      assert.equal(groups.reduce((sum, group) => sum + group.count, 0), source.length, `${dimension} count`);
      assert.equal(groups.reduce((sum, group) => sum + Math.round(group.cost * 100), 0),
        source.reduce((sum, row) => sum + Math.round(row.purchasePrice * 100), 0), `${dimension} cost`);
      for (const group of groups) {
        const members = source.filter(row => groupId(row, dimension) === group.id);
        assert.equal(members.length, group.count, `${dimension} drill-down ${group.name}`);
      }
    }
    return report;
  }

  const all = await compare('status=all', 55, 62720.50);
  assert.deepEqual([all.summary.inStock, all.summary.inStockCost, all.summary.available], [51, 46847.50, 51]);
  const byDestination = Object.fromEntries(all.byDestination.map(group => [group.id, [group.count, group.cost]]));
  assert.deepEqual(byDestination, { current_stock: [51, 46847.50], renting: [2, 13323], external: [1, 1550], sold: [1, 1000] });
  for (const field of ['byBrand', 'byModel', 'bySupplier']) assert(all[field].length > 30, `${field} must include all groups`);
  const stock = await compare('status=current_stock', 51, 46847.50);
  assert.equal(stock.details.filter(attentionFilters.stale.matches).length, 51);
  for (const [input, count, cost] of [
    ['page=2&pageSize=20', 51, 46847.50],
    ['status=renting', 2, 13323],
    ['status=external&customStatusId=consignment&customStatusId=repair&business=paused', 1, 1550],
    ['status=sold', 1, 1000],
    ['status=all&warehouseId=warehouse_main&brand=ThinkPad&model=E490&configSearch=E490&search=QA-SN-e-', 13, 10250],
  ]) {
    const { analysisQuery } = navigation.inventoryNavigationScope(`/inventory?${input}`, null);
    const link = new URL(navigation.inventoryAnalysisHref(analysisQuery, 271), 'http://workspace.local');
    const scope = navigation.inventoryAnalysisScope(link.searchParams);
    const report = await analysis(scope.query);
    const page = await list(scope.listQuery);
    assert.deepEqual([report.details.length, report.summary.totalCost, page.total, page.matchedCost], [count, cost, count, cost], input);
    assert.equal(page.items.length, Math.min(count, 20));
    assert(page.items.every(item => report.details.some(detail => detail.id === item.id)));
    if (count === 51) assert.deepEqual(page.items, (await list(input + '&status=current_stock')).items);
  }
  const rentals = await compare('status=renting', 2, 13323);
  assert.equal(rentals.summary.averageCost, 6661.50);
  assert.deepEqual(rentals.details.map(row => row.dueDate).sort(), [date(-3), date(-1)]);
  assert(rentals.details.every(row => row.overdue && row.daysInWarehouse === null));
  assert.equal(all.details.filter(attentionFilters.overdue.matches).length, 2);
  await compare('status=external', 1, 1550);
  await compare('status=sold', 1, 1000);
  const e490 = await compare('status=current_stock&configSearch=E490', 13, 10250);
  assert.equal(e490.summary.averageCost, 788.46);
  await compare('status=current_stock&search=E490&brand=ThinkPad&warehouseId=warehouse_main&business=sales', 13, 10250);
  await compare('sn=QA-SN-e-0&sn=QA-SN-e-1&model=E490&inboundFrom=' + date(-120), 2, 1450);
  await compare('searchMode=machine&search=QA-SN-phone&configSearch=iPhone%2015', 1, 3398.50);
  await compare('status=sold&business=sales', 0, 0);
  for (const bad of ['business=bad', 'inboundFrom=2026-02-31', 'touchScreen=9']) {
    await list(bad, 400);
    await analysis(bad, 400);
  }

  const batch = await apply(['x390', 'phone'], external);
  await compare('status=current_stock', 49, 42699);
  await undo(batch);
  await compare('status=current_stock', 51, 46847.50);
  const repaired = await apply(['x390'], repair);
  const held = await compare('status=current_stock&business=paused', 1, 750);
  assert.equal(held.details[0].daysInWarehouse, 120, 'undo and warehouse repair preserve continuous stay');
  assert.deepEqual([held.summary.inStock, held.summary.available], [1, 0]);
  await compare('status=current_stock', 51, 46847.50);
  await compare('status=all&business=sales', 50, 46097.50);
  const moved = await apply(['x390'], external);
  await compare('status=current_stock', 50, 46097.50);
  await compare('status=external', 2, 2300);
  await undo(moved);
  const restored = await compare('inventoryId=x390', 1, 750);
  assert.deepEqual([restored.details[0].customStatusId, restored.details[0].daysInWarehouse], ['repair', 120]);
  await status({ action: 'undo', inventoryIds: ['x390'], movementIds: repaired.movementIds, revisions: repaired.revisions }, 409);
  await apply(['outside'], { ...external, businessCapabilities: { ...paused, sales: true } });
  const custom = await compare('status=all&customStatusId=repair&customStatusId=consignment', 2, 2300);
  assert.deepEqual(new Set(custom.statusNames), new Set(['内部维修', '外部寄卖']));
  await compare('customStatusId=repair&customStatusId=consignment&business=sales', 1, 1550);
  await compare('status=external&business=rentals', 0, 0);
  const outside = (await list('status=external&availableFor=sale')).items[0];
  assert.deepEqual([outside.allowSales, outside.allowRentals, outside.allowTransfers, outside.allowSupplierReturns], [true, false, false, false]);
  const scoped = await list('business=sales&status=current_stock');
  assert.deepEqual([scoped.stats.total, scoped.stats.inStock, scoped.stats.inStockCost, scoped.total], [55, 51, 46847.50, 50]);

  // Legacy migration supplied 'warehouse' as a default without confirmation of the actual location.
  await status({ action: 'register', inventoryIds: ['stock-0'], definitionId: 'repair', location: '仓内' }, 201);
  db.prepare("UPDATE inventory_status_records SET allowSales=1 WHERE inventoryId='stock-0'").run();
  const unknown = await compare('status=unverified', 1, 949);
  assert.equal(unknown.details[0].daysInWarehouse, null);
  assert(attentionFilters.verify.matches(unknown.details[0]));
  await compare('status=unverified&business=sales', 0, 0);

  // Backdated physical returns use the actual return day. Dispatch and receipt use UTC event timestamps.
  const movement = db.prepare(`INSERT INTO inventory_movements(id,inventoryId,movementType,referenceType,referenceId,createdAt)
    VALUES (?,?,?,?,?,?)`);
  const rentalId = rent('stock-1', -6, date(-5));
  movement.run('rental-in', 'stock-1', 'rental_return', 'rental', rentalId, date(-1) + ' 00:00:00');
  movement.run('dispatch', 'stock-2', 'transfer_out', 'transfer', 'order-2', date(-7) + 'T11:00:00.000Z');
  movement.run('receipt', 'stock-2', 'transfer_in', 'transfer', 'order-2', date(-4) + 'T17:00:00.000Z');
  movement.run('restock', 'stock-3', 'after_sale_restock', 'after_sale', 'service-3', date(-12) + ' 09:00:00');
  movement.run('missing', 'stock-4', 'rental_return', 'rental', 'unknown-rental', date(-11) + ' 10:00:00');
  movement.run('real-sale', 'stock-10', 'sale', 'sales_record', 'original', date(-31) + ' 10:00:00');
  movement.run('real-return', 'stock-10', 'sales_return', 'after_sale', 'return', date(-9) + ' 10:00:00');
  for (const id of ['stock-3', 'stock-9', 'stock-10']) {
    movement.run(`sale-${id}`, id, 'sale', 'sales_record', 'mistake', date(-1) + ' 09:00:00');
    movement.run(`cancel-${id}`, id, 'sale_cancel', 'sales_record', 'mistake', date(-1) + ' 09:00:00');
  }
  db.prepare("UPDATE inventory SET inboundDate='2025-02-30' WHERE id='stock-5'").run();
  db.prepare("UPDATE inventory SET inboundDate=? WHERE id='stock-6'").run(date(1));
  db.prepare("UPDATE inventory SET inboundDate=? WHERE id='stock-7'").run(date(-90));
  db.prepare("UPDATE inventory SET inboundDate=? WHERE id='stock-8'").run(date(-89));
  db.prepare("UPDATE rental_records SET rentalEndDate=? WHERE inventoryId='rented-b'").run(date(0));
  await apply(['x390'], external);
  await apply(['x390'], { ...repair, resultNote: '已实物归仓' });
  const timed = await compare('status=all', 55, 62720.50);
  const details = new Map(timed.details.map(row => [row.id, row]));
  const expectedDays = { x390: 0, 'stock-1': 5, 'stock-2': 3, 'stock-3': 12, 'stock-4': null, 'stock-9': 120, 'stock-10': 9 };
  for (const [id, expected] of Object.entries(expectedDays)) {
    const row = details.get(id);
    assert.deepEqual([row.inboundDays, row.daysInWarehouse], [120, expected], id);
    assert.equal((await list(`inventoryId=${id}`)).items[0].daysInWarehouse, expected, `${id} list`);
  }
  for (const id of ['stock-5', 'stock-6']) {
    assert.deepEqual([details.get(id).inboundDays, details.get(id).daysInWarehouse], [null, null]);
  }
  assert.equal(timed.byAge.find(group => group.name === '日期待核实').count, 3);
  assert.deepEqual(timed.details.filter(attentionFilters.verify.matches).map(row => row.id).sort(), ['stock-0', 'stock-4', 'stock-5', 'stock-6']);
  assert(attentionFilters.stale.matches(details.get('stock-7')));
  assert(!attentionFilters.stale.matches(details.get('stock-8')));
  assert.deepEqual(timed.details.filter(attentionFilters.overdue.matches).map(row => row.id), ['rented-a']);

  // A different machine or sale cannot provide missing cancellation evidence.
  movement.run('other-sale', 'stock-11', 'sale', 'sales_record', 'other-order', date(-2) + ' 09:00:00');
  movement.run('orphan-cancel', 'stock-11', 'sale_cancel', 'sales_record', 'mistake', date(-1) + ' 09:00:00');
  assert.equal((await list('inventoryId=stock-11')).items[0].daysInWarehouse, null);

  const confirmed = await apply(['stock-0'], { ...repair, resultNote: '核实当前在仓，入仓日不详' });
  const current = await compare('inventoryId=stock-0&status=current_stock', 1, 949);
  assert.equal(current.details[0].daysInWarehouse, null, 'a legacy warehouse default cannot prove continuous presence');
  await undo(confirmed);
  await apply(['stock-0'], { targetType: 'warehouse', resultNote: '恢复普通在库' });
  assert.equal((await list('inventoryId=stock-0')).items[0].daysInWarehouse, null);
  await apply(['stock-0'], external);
  await apply(['stock-0'], { targetType: 'warehouse', resultNote: '今天实物回库' });
  assert.equal((await list('inventoryId=stock-0')).items[0].daysInWarehouse, 0);
}

async function run() {
  for (const scenario of [history, approvedSample]) {
    const db = new Database(':memory:');
    try {
      await scenario(setup(db));
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(db.pragma('foreign_key_check'), []);
    } finally {
      db.close();
    }
  }
  console.log('PASS inventory history, pagination, permissions, 55-machine costs, filtered groups, eligibility, undo, warehouse stays and overdue rentals');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
