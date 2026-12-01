/* Purchase discovery against the isolated experience-qa fixture. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const Database = require('better-sqlite3');
const { NextRequest } = require('next/server');
const { createFixture } = require('./create-experience-qa.cjs');

const root = path.resolve(__dirname, '..');

function load(relativePath, overrides = {}) {
  const filename = path.join(root, relativePath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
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

async function main() {
  const db = new Database(':memory:');
  try {
    const fixture = createFixture(db);
    assert.equal(db.prepare('SELECT username FROM users WHERE id = ?').get(fixture.adminId).username, 'experience-qa');
    const database = { __esModule: true, default: db };
    const helpers = load('src/lib/api-helpers.ts');
    let token;
    const auth = load('src/lib/auth.ts', {
      '@/lib/db': database,
      '@/lib/api-helpers': helpers,
      'next/headers': { cookies: async () => ({ get: () => token ? { value: token } : undefined }) },
    });
    token = auth.createSession(fixture.adminId);
    const route = load('src/app/api/purchase-orders/route.ts', {
      '@/lib/db': database,
      '@/lib/api-helpers': helpers,
      '@/lib/auth': auth,
      '@/lib/sku-brand': load('src/lib/sku-brand.ts'),
      '@/lib/sku-display': load('src/lib/sku-display.ts'),
      '@/lib/manual-sku-options': load('src/lib/manual-sku-options.ts'),
    });

    const insertOrder = db.prepare(`
      INSERT INTO purchase_orders (
        id, purchaseNo, supplierOrderNo, supplierId, supplierName, purchaseDate,
        warehouseId, purchasedBy, totalAmount, totalQuantity, isInbounded, createdBy, createdAt
      ) VALUES (?, ?, ?, 'qa-supplier', '体验供应商', ?, 'warehouse_east', ?, ?, ?, ?, ?, ?)
    `);
    const insertItem = db.prepare(`
      INSERT INTO purchase_items (
        id, purchaseOrderId, productType, brand, model, cpu, ram, storage, screen,
        sn, itemNumber, purchasePrice, deleted
      ) VALUES (?, ?, '笔记本电脑', ?, ?, 'i5', '16GB', '512GB', '13英寸', ?, ?, ?, ?)
    `);
    const insertInventory = db.prepare(`
      INSERT INTO inventory (
        id, purchaseOrderId, purchaseItemId, warehouseId, sn, itemNumber,
        productType, brand, model, cpu, ram, storage, screen, purchasePrice,
        supplierId, supplierName, status, inboundDate, deleted
      ) VALUES (?, ?, ?, 'warehouse_main', ?, ?, '笔记本电脑', ?, ?, 'i5', '16GB',
        '512GB', '13英寸', ?, 'qa-supplier', '体验供应商', ?, '2026-11-01', ?)
    `);
    const addOrder = (id, date, amount, quantity, inbound, createdAt) =>
      insertOrder.run(id, `CG-DISCOVERY-${id}`, `SUP-${id}`, date, fixture.adminId,
        amount, quantity, inbound, fixture.adminId, createdAt);

    addOrder('alpha', '2026-11-01', 600, 4, 1, '2026-11-01 09:00:00');
    [
      ['a1', 'Lenovo', 'ThinkPad X13', 'LOOKUP-SN-0001', 'ASSET-0001', 100, 0],
      ['a2', 'Lenovo', 'ThinkPad X13', 'LOOKUP-SN-0002', 'ASSET-0002', 100, 0],
      ['a3', 'Lenovo', 'ThinkPad X13', 'LOOKUP-SN-0003', 'ASSET-0003', 100, 0],
      ['a4', 'Dell', 'XPS 13', 'LOOKUP-SN-0004', 'ASSET-0004', 300, 0],
    ].forEach(row => insertItem.run(row[0], 'alpha', row[1], row[2], row[3], row[4], row[5], row[6]));
    insertInventory.run('inventory-a1', 'alpha', 'a1', 'LOOKUP-SN-0001', 'ASSET-0001',
      'Lenovo', 'ThinkPad X13', 100, 'in_stock', 0);
    insertInventory.run('inventory-a2', 'alpha', 'a2', 'LOOKUP-SN-0002', 'ASSET-0002',
      'Lenovo', 'ThinkPad X13', 100, 'sold', 1);

    addOrder('beta', '2026-11-02', 500, 2, 0, '2026-11-02 09:00:00');
    insertItem.run('b1', 'beta', 'Lenovo', 'ThinkPad R14', '__draft_beta_b1', 'BETA-0001', 200, 0);
    insertItem.run('b2', 'beta', 'HP', 'EliteBook 840', 'BETA-SN-0002', 'BETA-0002', 300, 0);

    addOrder('gamma', '2026-11-03', 900, 1, 1, '2026-11-03 09:00:00');
    insertItem.run('g1', 'gamma', 'Acer', 'Swift 3', 'DELETED-ONLY-SN', 'DELETED-ONLY-NUMBER', 900, 1);

    async function query(parameters = '', expectedStatus = 200) {
      const response = await route.GET(new NextRequest(`http://localhost/api/purchase-orders${parameters}`));
      const payload = await response.json();
      assert.equal(response.status, expectedStatus, JSON.stringify(payload));
      return payload;
    }

    const sn = (await query('?search=lookup-sn')).data;
    assert.deepEqual(sn.items.map(row => row.id), ['alpha'], 'SN search locates its purchase order');
    assert.equal(sn.items[0].matchedItemCount, 4);
    assert.equal(sn.items[0].matchedItems.length, 3, 'match previews are capped at three machines');
    assert.deepEqual(sn.items[0].matchedItems.map(item => item.matchKind), ['sn', 'sn', 'sn']);
    assert.deepEqual(sn.summary, { orderCount: 1, machineCount: 4, totalAmount: 600, draftCount: 0 });
    assert.equal(sn.items[0].warehouseName, '测试东仓');
    assert.equal(sn.items[0].purchasedByName, '体验验证管理员');
    assert.equal(sn.items[0].machineGroupCount, 2);
    assert.deepEqual(sn.items[0].machineSummary.map(group => [group.brand, group.model, group.count]), [
      ['Lenovo', 'ThinkPad X13', 3], ['Dell', 'XPS 13', 1],
    ]);

    const number = (await query('?search=asset-0001')).data;
    assert.equal(number.total, 1, 'machine number searches are case insensitive');
    assert.deepEqual(number.items[0].matchedItems.map(item => item.itemNumber), ['ASSET-0001']);
    assert.equal(number.items[0].matchedItems[0].matchKind, 'itemNumber');
    const model = (await query('?search=lenovo%20thinkpad%20x13')).data;
    assert.equal(model.total, 1, 'brand and model combination locates the order');
    assert.equal(model.items[0].matchedItemCount, 3);
    assert(model.items[0].matchedItems.every(item => item.matchKind === 'model'));
    assert.equal((await query('?search=__draft_beta')).data.total, 0, 'draft placeholder SN cannot be searched');
    assert.equal((await query('?search=DELETED-ONLY-SN')).data.total, 0, 'deleted purchase machine cannot be searched');
    assert.equal((await query('?search=BETA-0001')).data.items[0].id, 'beta', 'draft real machine number is searchable');
    assert.equal((await query('?search=SUP-alpha')).data.items[0].matchedItemCount, 0,
      'order-field matches do not imply machine matches');
    assert.equal((await query('?search=LOOKUP-SN&isInbounded=0')).data.total, 0,
      'machine search composes with status filters');
    assert.equal((await query('?search=LOOKUP-SN&purchaseDateFrom=2026-11-02')).data.total, 0,
      'machine search composes with date filters');

    const detail = (await query('?id=alpha')).data;
    assert.equal(detail.items.length, 4);
    assert.deepEqual(detail.items[0].inventoryId, 'inventory-a1');
    assert.equal(detail.items[0].inventoryStatus, 'in_stock');
    assert.equal(detail.items[0].inventoryWarehouseName, '总仓');
    assert.equal(detail.items[1].inventoryId, null, 'deleted inventory has no active detail link');
    assert.equal((await query('?id=beta')).data.items[0].sn, '', 'draft placeholder is hidden in detail');
    insertInventory.run('inventory-a1-new', 'alpha', 'a1', 'LOOKUP-SN-REPLACEMENT', 'ASSET-REPLACEMENT',
      'Lenovo', 'ThinkPad X13', 100, 'sold', 0);
    db.prepare("UPDATE inventory SET createdAt = '2026-11-01 09:00:00' WHERE id = 'inventory-a1'").run();
    db.prepare("UPDATE inventory SET createdAt = '2026-11-02 09:00:00' WHERE id = 'inventory-a1-new'").run();
    const repeatedLinkDetail = (await query('?id=alpha')).data;
    assert.equal(repeatedLinkDetail.items.length, 4, 'multiple active inventory links do not duplicate a purchase machine');
    assert.equal(repeatedLinkDetail.items[0].inventoryId, 'inventory-a1-new',
      'the most recent active inventory link is selected deterministically');

    db.transaction(() => {
      for (let i = 0; i < 105; i += 1) {
        addOrder(`bulk-${String(i).padStart(3, '0')}`, '2026-09-01', i + 1, 0, i % 2,
          `2026-09-01 10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`);
      }
    })();
    const firstPage = (await query('?page=1&pageSize=100&sortBy=totalAmount&sortDir=asc')).data;
    const secondPage = (await query('?page=2&pageSize=100&sortBy=totalAmount&sortDir=asc')).data;
    assert.equal(firstPage.total, 109);
    assert.equal(firstPage.summary.orderCount, 109, 'summary covers all filtered orders, not just the page');
    assert.equal(firstPage.summary.machineCount, 63);
    assert.equal(firstPage.items.length, 100);
    assert.equal(secondPage.items.length, 9);
    assert.equal(secondPage.totalPages, 2);
    assert.equal(new Set([...firstPage.items, ...secondPage.items].map(row => row.id)).size, 109,
      'pagination must not skip or repeat purchase orders');
    assert.deepEqual(firstPage.items.slice(0, 3).map(row => row.totalAmount), [1, 2, 3]);
    assert.equal((await query('?sortBy=totalAmount&sortDir=desc')).data.items[0].id, 'qa-purchase');
    assert.equal((await query('?sortBy=bogus', 400)).success, false);
    assert.equal((await query('?sortDir=sideways', 400)).success, false);

    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    console.log('PASS isolated experience-qa purchase discovery: machine lookup, previews, summary, detail, filters, sort and pagination');
  } finally {
    db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
