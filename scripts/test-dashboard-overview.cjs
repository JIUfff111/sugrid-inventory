const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const Database = require('better-sqlite3');
const { initDatabase } = require('./database.cjs');

const root = path.resolve(__dirname, '..');

function load(relativePath, overrides = {}) {
  const filename = path.join(root, relativePath);
  const target = new Module(filename, module);
  target.filename = filename;
  target.paths = Module._nodeModulePaths(path.dirname(filename));
  const native = target.require.bind(target);
  target.require = name => Object.hasOwn(overrides, name) ? overrides[name] : native(name);
  target._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText, filename);
  return target.exports;
}

function createFixture(db) {
  db.pragma('foreign_keys = ON');
  initDatabase(db);
  db.exec(`
    INSERT INTO users(id,username,password,realName,role,status,isSystemAccount) VALUES
      ('qa-admin','experience-qa','test','管理员','admin','active',1),
      ('qa-manager','qa-manager','test','仓库管理员','warehouse_manager','active',0);
    INSERT INTO warehouses(id,code,name,warehouseName,status,isDefault,createdBy)
      VALUES ('warehouse_east','EAST','东仓','东仓','active',0,'qa-admin');
    INSERT INTO suppliers(id,supplierName,createdBy) VALUES ('qa-supplier','体验供应商','qa-admin');
    INSERT INTO purchase_orders(id,purchaseNo,supplierOrderNo,supplierId,supplierName,purchaseDate,purchasedBy,createdBy,isInbounded)
      VALUES ('qa-po','CG-QA','EXT-QA','qa-supplier','体验供应商','2026-10-01','qa-admin','qa-admin',1);
    INSERT INTO return_orders(id,returnNo,items,purchaseOrderId,purchaseOrderNo,supplierId,supplierName,returnReason,refundAmount,createdBy)
      VALUES ('qa-return','RT-QA','[{"inventoryId":"qa-returning"}]','qa-po','CG-QA','qa-supplier','体验供应商','测试退供',100,'qa-admin');
    INSERT INTO inventory_status_definitions(id,name,color,allowStockOperations,isActive,createdBy,updatedBy,createdAt,updatedAt)
      VALUES ('qa-custom','外修','#64748b',0,1,'qa-admin','qa-admin','2026-10-01','2026-10-01');
  `);
  const addItem = db.prepare(`INSERT INTO purchase_items(id,purchaseOrderId,productType,brand,model,cpu,ram,storage,screen,sn,purchasePrice)
    VALUES (?, 'qa-po','笔记本电脑','ThinkPad','X390','i5','16GB','512GB','13.3',?,?)`);
  const addStock = db.prepare(`INSERT INTO inventory(id,purchaseOrderId,purchaseItemId,warehouseId,sn,productType,brand,model,cpu,ram,storage,screen,purchasePrice,supplierId,supplierName,status,inboundDate)
    SELECT ?,purchaseOrderId,id,?,sn,productType,brand,model,cpu,ram,storage,screen,purchasePrice,'qa-supplier','体验供应商',?,'2026-10-01' FROM purchase_items WHERE id=?`);
  function machine(id, price, state, warehouse = 'warehouse_main') {
    addItem.run(`item-${id}`, id, price);
    addStock.run(id, warehouse, state, `item-${id}`);
  }
  machine('qa-stock', 750.01, 'in_stock');
  machine('qa-east', 999.99, 'in_stock', 'warehouse_east');
  machine('qa-returning', 100, 'returning');
  for (const [id, place, snapshot] of [
    ['qa-paused', 'warehouse', '{"locationConfirmed":true}'],
    ['qa-unknown', 'warehouse', '{}'],
    ['qa-external', 'external', '{"locationConfirmed":true}'],
  ]) {
    machine(id, 349.49, 'custom');
    db.prepare(`INSERT INTO inventory_status_records(id,inventoryId,definitionId,definitionSnapshot,reason,location,responsiblePerson,warehouseId,createdBy,createdAt,locationType,allowSales,allowRentals,allowTransfers,allowSupplierReturns)
      VALUES (?,?,'qa-custom',?,'维修','测试点','经手人','warehouse_main','qa-admin','2026-10-01',?,?,0,0,0)`)
      .run(`status-${id}`, id, snapshot, place, Number(place === 'external'));
    db.prepare('UPDATE inventory SET currentStatusRecordId=? WHERE id=?').run(`status-${id}`, id);
  }
  for (const date of ['2026-10-25', '2026-11-01']) {
    const id = `sale-${date}`;
    machine(id, 100, 'sold');
    const lines = [{ inventoryId: id, sn: id, warehouseId: 'warehouse_main', sellingPrice: 200, purchasePrice: 100, profit: 100 }];
    db.prepare(`INSERT INTO sales_records(id,recordNo,saleChannel,saleOrderNo,saleDate,items,totalQuantity,totalCost,totalAmount,totalProfit,createdBy)
      VALUES (?,?,'测试渠道',?,?,?,1,100,200,100,'qa-admin')`).run(id, id, id, date, JSON.stringify(lines));
  }
  return { adminId: 'qa-admin' };
}

async function main() {
  const periodModule = load('src/lib/dashboard-period.ts');
  const now = new Date('2026-12-01T16:30:00.000Z');
  assert.deepEqual(periodModule.resolveDashboardPeriod(new URLSearchParams(), now), {
    key: 'thisMonth', label: '本月', dateFrom: '2026-12-01', dateTo: '2026-12-02',
  });
  assert.deepEqual(periodModule.resolveDashboardPeriod(new URLSearchParams('period=last7Days'), now), {
    key: 'last7Days', label: '近 7 天', dateFrom: '2026-11-26', dateTo: '2026-12-02',
  });
  assert.deepEqual(periodModule.resolveDashboardPeriod(new URLSearchParams('period=lastMonth'), now), {
    key: 'lastMonth', label: '上月', dateFrom: '2026-11-01', dateTo: '2026-11-30',
  });
  assert.throws(() => periodModule.resolveDashboardPeriod(
    new URLSearchParams('period=custom&dateFrom=2026-02-30&dateTo=2026-03-01'), now,
  ), periodModule.DashboardPeriodError);
  assert.throws(() => periodModule.resolveDashboardPeriod(
    new URLSearchParams('period=custom&dateFrom=2026-10-02&dateTo=2026-10-01'), now,
  ), periodModule.DashboardPeriodError);

  const db = new Database(':memory:');
  try {
    const fixture = createFixture(db);
    assert.equal(db.prepare('SELECT username FROM users WHERE id = ?').get(fixture.adminId).username, 'experience-qa');
    db.prepare(`INSERT INTO purchase_orders
      (id,purchaseNo,supplierOrderNo,supplierId,supplierName,purchaseDate,purchasedBy,createdBy,isInbounded,totalQuantity,totalAmount)
      VALUES ('qa-pending-order','CG-QA-PENDING','EXT-QA-PENDING','qa-supplier','体验供应商','2026-10-30',?,?,0,2,200)`)
      .run(fixture.adminId, fixture.adminId);

    const database = { __esModule: true, default: db };
    const apiHelpers = load('src/lib/api-helpers.ts');
    const displayDateTime = load('src/lib/display-date-time.ts');
    const skuBrand = load('src/lib/sku-brand.ts');
    const skuDisplay = load('src/lib/sku-display.ts');
    const productName = load('src/lib/product-name.ts', { '@/lib/sku-brand': skuBrand });
    const salesRecords = load('src/lib/sales-records.ts', {
      '@/lib/display-date-time': displayDateTime,
      '@/lib/product-name': productName,
      '@/lib/sku-display': skuDisplay,
    });
    const inventoryStatus = load('src/lib/inventory-status.ts', {
      '@/lib/db': database,
      '@/lib/api-helpers': apiHelpers,
    });

    let token = '';
    const auth = load('src/lib/auth.ts', {
      '@/lib/db': database,
      '@/lib/api-helpers': apiHelpers,
      'next/headers': {
        cookies: async () => ({ get: name => name === 'inventory_session' && token ? { value: token } : undefined }),
      },
    });
    const route = load('src/app/api/dashboard/route.ts', {
      '@/lib/auth': auth,
      '@/lib/db': database,
      '@/lib/api-helpers': apiHelpers,
      '@/lib/sales-records': salesRecords,
      '@/lib/inventory-status': inventoryStatus,
      '@/lib/dashboard-period': periodModule,
    });

    token = auth.createSession(fixture.adminId);
    const response = await route.GET(new Request('http://localhost/api/dashboard?period=custom&dateFrom=2026-10-01&dateTo=2026-10-31'));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.success, true);
    assert.deepEqual(result.data.period, {
      key: 'custom', label: '自选日期', dateFrom: '2026-10-01', dateTo: '2026-10-31',
    });
    assert.equal(result.data.stats.pendingOrderCount, 1);
    assert.equal(result.data.stats.pendingReturnCount, 1);
    assert.equal(result.data.stats.inStock, 3);
    assert.equal(result.data.stats.inStockCost, 2099.49);
    for (const [warehouse, count, cost] of [['warehouse_main', 2, 1099.50], ['warehouse_east', 1, 999.99]]) {
      const scoped = await route.GET(new Request(`http://localhost/api/dashboard?warehouseId=${warehouse}`));
      assert.equal(scoped.status, 200);
      const { stats } = (await scoped.json()).data;
      const direct = db.prepare(`SELECT COUNT(*) AS inStock, SUM(ROUND(i.purchasePrice*100))/100.0 AS inStockCost
        FROM inventory i WHERE i.deleted=0 AND i.warehouseId=? AND ${inventoryStatus.warehouseStockSql('i')}`).get(warehouse);
      assert.deepEqual(direct, { inStock: count, inStockCost: cost });
      assert.equal(stats.inStock, direct.inStock);
      assert.equal(stats.inStockCost, direct.inStockCost);
    }
    const missingWarehouse = await route.GET(new Request('http://localhost/api/dashboard?warehouseId=unknown'));
    assert.equal(missingWarehouse.status, 403);
    assert.equal(result.data.pendingOrders.length, 1);
    assert.equal(result.data.pendingOrders[0].id, 'qa-pending-order');
    const emptySalesFilters = { search: '', channel: '', warehouseId: '', status: '' };
    const expectedSales = salesRecords.querySalesRecords(db, {
      ...emptySalesFilters, dateFrom: '2026-10-01', dateTo: '2026-10-31',
    }).summary;
    const allSales = salesRecords.querySalesRecords(db, {
      ...emptySalesFilters, dateFrom: '', dateTo: '',
    }).summary;
    assert.equal(result.data.stats.salesQuantity, expectedSales.quantity, 'custom date range should filter sales');
    assert.equal(result.data.stats.salesQuantity, 1);
    assert.ok(result.data.stats.salesQuantity < allSales.quantity, 'period summary should not return all-time sales');
    assert.ok(result.data.updatedAt);
    assert.equal(Object.hasOwn(result.data, 'messages'), false);
    assert.equal(Object.hasOwn(result.data.stats, 'skuCount'), false);
    assert.equal(Object.hasOwn(result.data.stats, 'supplierCount'), false);

    const invalidRange = await route.GET(new Request('http://localhost/api/dashboard?period=custom&dateFrom=2026-02-30&dateTo=2026-03-01'));
    assert.equal(invalidRange.status, 400, 'invalid custom date ranges must be rejected');

    token = auth.createSession('qa-manager');
    const managerResponse = await route.GET(new Request('http://localhost/api/dashboard'));
    assert.equal(managerResponse.status, 403, 'dashboard finance data remains admin-only');

    db.prepare('UPDATE users SET isSystemAccount = 0, canViewInventory = 0 WHERE id = ?').run(fixture.adminId);
    token = auth.createSession(fixture.adminId);
    const restrictedResponse = await route.GET(new Request('http://localhost/api/dashboard'));
    assert.equal(restrictedResponse.status, 200);
    const restricted = await restrictedResponse.json();
    assert.equal(restricted.data.canViewInventory, false);
    assert.equal(restricted.data.stats.inStock, 0);
    assert.equal(restricted.data.stats.inStockCost, 0);
    assert.equal(restricted.data.stats.pendingReturnCount, 0);

    assert.deepEqual(db.pragma('foreign_key_check'), []);
    console.log('PASS dashboard overview: warehouse scope, physical stock and cost, Beijing date ranges, pending records, period sales, validation and role visibility');
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
