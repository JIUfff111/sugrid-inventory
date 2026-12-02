const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const Database = require('better-sqlite3');
const { createFixture } = require('./create-experience-qa.cjs');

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

    console.log('PASS dashboard overview: Beijing date ranges, actionable pending records, period sales, input validation and role visibility');
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
