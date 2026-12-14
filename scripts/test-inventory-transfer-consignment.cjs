/** Run: node scripts/test-inventory-transfer-consignment.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const Database = require('better-sqlite3');
const { NextRequest, NextResponse } = require('next/server');
const { initDatabase } = require('./database.cjs');

const root = path.resolve(__dirname, '..');

function load(relative, deps = {}) {
  const filename = path.join(root, relative);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const ordinaryRequire = loaded.require.bind(loaded);
  loaded.require = name => Object.hasOwn(deps, name) ? deps[name] : ordinaryRequire(name);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText, filename);
  return loaded.exports;
}

async function main() {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    initDatabase(db);
    const helpers = load('src/lib/api-helpers.ts');
    const database = { __esModule: true, default: db };
    const inventoryStatus = load('src/lib/inventory-status.ts', { '@/lib/db': database, '@/lib/api-helpers': helpers });

    const columns = new Set(db.pragma('table_info(inventory_status_records)').map(column => column.name));
    for (const name of ['locationType', 'allowSales', 'allowRentals', 'allowTransfers', 'allowSupplierReturns']) {
      assert(columns.has(name), `migration 29 adds ${name}`);
    }
    assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=32').get()?.name, 'track per-machine business availability and physical location');
    assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version=33').get()?.name, 'snapshot default business permissions on inventory status records');

    db.prepare("INSERT INTO users(id,username,password,realName,role,status,isSystemAccount) VALUES ('qa-admin','qa-admin','test','QA 管理员','admin','active',1),('qa-manager','qa-manager','test','QA 仓管','warehouse_manager','active',0),('qa-viewer','qa-viewer','test','QA 查看者','viewer','active',0)").run();
    db.prepare("INSERT INTO warehouses(id,code,name,warehouseName,status,isDefault,createdBy) VALUES ('warehouse_east','EAST','东仓','东仓','active',0,'qa-admin'),('warehouse_west','WEST','西仓','西仓','active',0,'qa-admin'),('warehouse_south','SOUTH','南仓','南仓','active',0,'qa-admin')").run();
    const mainWarehouseId = db.prepare("SELECT id FROM warehouses WHERE id='warehouse_main'").get().id;
    db.prepare("INSERT INTO user_warehouses(userId,warehouseId,createdBy) VALUES ('qa-manager',?,'qa-admin'),('qa-manager','warehouse_east','qa-admin')").run(mainWarehouseId);
    db.prepare("INSERT INTO suppliers(id,supplierName,createdBy) VALUES ('qa-supplier','QA 供应商','qa-admin')").run();
    db.prepare(`INSERT INTO purchase_orders(id,purchaseNo,supplierOrderNo,supplierId,supplierName,purchaseDate,purchasedBy,createdBy,warehouseId)
      VALUES ('qa-po','QA-PO','QA-EXT','qa-supplier','QA 供应商','2026-11-12','qa-admin','qa-admin',?)`).run(mainWarehouseId);
    const insertPurchaseItem = db.prepare(`INSERT INTO purchase_items(id,purchaseOrderId,productType,brand,model,cpu,ram,storage,screen,sn,purchasePrice)
      VALUES (?, 'qa-po','笔记本电脑','ThinkPad','X13','i5','16GB','512GB','13.3',?,1000)`);
    const insertInventory = db.prepare(`INSERT INTO inventory(id,purchaseOrderId,purchaseItemId,warehouseId,sn,productType,brand,model,cpu,ram,storage,screen,purchasePrice,supplierId,supplierName,status,inboundDate,createdAt,updatedAt)
      VALUES (?,'qa-po',?,?,?,'笔记本电脑','ThinkPad','X13','i5','16GB','512GB','13.3',1000,'qa-supplier','QA 供应商','in_stock','2026-11-12','2026-11-12T00:00:00.000Z','2026-11-12T00:00:00.000Z')`);
    function addMachine(id, sn, warehouseId = mainWarehouseId) {
      const purchaseItemId = `item-${id}`;
      insertPurchaseItem.run(purchaseItemId, sn);
      insertInventory.run(id, purchaseItemId, warehouseId, sn);
      return db.prepare('SELECT * FROM inventory WHERE id=?').get(id);
    }
    const externalMachine = addMachine('external-sale-only', 'QA-EXT-SALE-ONLY');
    const mainMachine = addMachine('transfer-main', 'QA-TRANSFER-MAIN');
    const eastMachine = addMachine('transfer-east', 'QA-TRANSFER-EAST', 'warehouse_east');
    const blockedMachine = addMachine('transfer-blocked', 'QA-TRANSFER-BLOCKED', 'warehouse_east');
    const legacyMachine = addMachine('legacy-custom', 'QA-LEGACY-CUSTOM');
    const singleRegisteredMachine = addMachine('single-status-register', 'QA-SINGLE-STATUS');
    const batchRegisteredMachine = addMachine('batch-status-register', 'QA-BATCH-STATUS');
    const migratedExternalMachine = addMachine('migration-external-defaults', 'QA-MIGRATED-EXTERNAL');
    db.prepare(`INSERT INTO inventory_status_definitions(id,name,color,allowStockOperations,isActive,createdBy,updatedBy,createdAt,updatedAt)
      VALUES ('qa-consignment','QA 外部寄卖','#2563eb',1,1,'qa-admin','qa-admin','2026-11-12','2026-11-12'),
      ('qa-paused','QA 暂停状态','#64748b',0,1,'qa-admin','qa-admin','2026-11-12','2026-11-12')`).run();

    const currentUser = { id: 'qa-admin', role: 'admin', canViewInventory: true, canEditInventory: true, warehouses: [] };
    class AuthError extends Error {
      constructor(code, message) { super(message); this.code = code; this.status = code === 'UNAUTHORIZED' ? 401 : 403; }
    }
    const auth = {
      AuthError,
      requireUser: async () => currentUser,
      requireRole: async (...roles) => {
        if (!roles.includes(currentUser.role)) throw new AuthError(currentUser.role ? 'FORBIDDEN' : 'UNAUTHORIZED', '账号无权执行此操作');
        return currentUser;
      },
      assertInventoryView: user => { if (!user.canViewInventory) throw new AuthError('FORBIDDEN', '无权查看库存'); },
      assertWarehouseAccess: (user, warehouseId) => {
        if (user.role !== 'admin' && !db.prepare('SELECT 1 FROM user_warehouses WHERE userId=? AND warehouseId=?').get(user.id, warehouseId)) throw new AuthError('FORBIDDEN', '无权操作此仓库');
      },
      authErrorResponse: error => error instanceof AuthError
        ? NextResponse.json(helpers.errorResponse(error.code, error.message), { status: error.status })
        : null,
      warehouseScope: (user, warehouseId, alias = 'i') => {
        const conditions = [];
        const params = [];
        if (user.role !== 'admin') { conditions.push(`${alias}.warehouseId IN (SELECT warehouseId FROM user_warehouses WHERE userId=?)`); params.push(user.id); }
        if (warehouseId) { conditions.push(`${alias}.warehouseId=?`); params.push(warehouseId); }
        return { sql: conditions.length ? conditions.join(' AND ') : '1=1', params };
      },
    };
    const deps = { '@/lib/db': database, '@/lib/auth': auth, '@/lib/api-helpers': helpers, '@/lib/inventory-status': inventoryStatus };
    deps['@/lib/inventory-status-actions'] = load('src/lib/inventory-status-actions.ts', deps);
    const statusRoute = load('src/app/api/inventory/status-records/route.ts', deps);
    const batchStatusRoute = load('src/app/api/inventory/status-records/batch/route.ts', deps);
    const transferRoute = load('src/app/api/transfers/route.ts', deps);
    const lookupRoute = load('src/app/api/inventory/lookup/route.ts', deps);

    async function call(route, method, body, expectedStatus, url = 'http://localhost/api/test') {
      const request = new NextRequest(url, method === 'GET'
        ? { method }
        : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const response = await route[method](request);
      const payload = await response.json();
      assert.equal(response.status, expectedStatus, `${method} ${url}: ${JSON.stringify(payload)}`);
      return payload.success ? payload.data : payload.error;
    }

    function createCustomRecord(machine, definitionId, capabilities = null, locationType = 'warehouse') {
      const id = `status-${machine.id}`;
      db.prepare(`INSERT INTO inventory_status_records(id,inventoryId,definitionId,definitionSnapshot,reason,location,responsiblePerson,warehouseId,createdBy,createdAt,locationType,allowSales,allowRentals,allowTransfers,allowSupplierReturns)
        VALUES (?,? ,?, '{}','测试状态','QA 位置','QA 管理员',?,'qa-admin','2026-11-12',?,?,?,?,?)`)
        .run(id, machine.id, definitionId, machine.warehouseId, locationType,
          capabilities?.sales == null ? null : Number(capabilities.sales),
          capabilities?.rentals == null ? null : Number(capabilities.rentals),
          capabilities?.transfers == null ? null : Number(capabilities.transfers),
          capabilities?.supplierReturns == null ? null : Number(capabilities.supplierReturns));
      db.prepare("UPDATE inventory SET status='custom',currentStatusRecordId=? WHERE id=?").run(id, machine.id);
      return id;
    }

    const initialRecordId = createCustomRecord(externalMachine, 'qa-paused');

    await call(statusRoute, 'POST', {
      inventoryId: singleRegisteredMachine.id, definitionId: 'qa-paused', reason: '', location: '', responsiblePerson: 'QA 管理员',
    }, 201);
    const singleStatus = db.prepare('SELECT * FROM inventory_status_records WHERE inventoryId=? AND closedAt IS NULL').get(singleRegisteredMachine.id);
    assert.deepEqual([singleStatus.allowSales, singleStatus.allowRentals, singleStatus.allowTransfers, singleStatus.allowSupplierReturns], [0, 0, 0, 0]);
    db.prepare("UPDATE inventory_status_definitions SET allowStockOperations=1 WHERE id='qa-paused'").run();
    assert.equal(eligible(singleRegisteredMachine.id, 'sales'), false, 'changing a status default does not grant operations to an existing machine');
    db.prepare("UPDATE inventory_status_definitions SET allowStockOperations=0 WHERE id='qa-paused'").run();

    await call(batchStatusRoute, 'POST', {
      action: 'register', inventoryIds: [batchRegisteredMachine.id], definitionId: 'qa-paused',
      reason: '', location: '', responsiblePerson: 'QA 管理员', remark: '',
    }, 201);
    const batchStatus = db.prepare('SELECT * FROM inventory_status_records WHERE inventoryId=? AND closedAt IS NULL').get(batchRegisteredMachine.id);
    assert.deepEqual([batchStatus.allowSales, batchStatus.allowRentals, batchStatus.allowTransfers, batchStatus.allowSupplierReturns], [0, 0, 0, 0]);
    const transition = await call(statusRoute, 'PATCH', {
      inventoryId: externalMachine.id,
      id: initialRecordId,
      action: 'transition',
      targetType: 'custom',
      targetDefinitionId: 'qa-consignment',
      locationType: 'external',
      location: '外部寄卖平台 A',
      responsiblePerson: 'QA 管理员',
      businessCapabilities: { sales: true, rentals: false, transfers: false, supplierReturns: false },
      resultNote: '维修完成，寄售到平台 A',
      remark: '单机业务权限测试',
    }, 200);
    const currentExternal = db.prepare('SELECT * FROM inventory_status_records WHERE id=?').get(transition.statusRecord.id);
    assert.equal(currentExternal.locationType, 'external');
    assert.deepEqual([currentExternal.allowSales, currentExternal.allowRentals, currentExternal.allowTransfers, currentExternal.allowSupplierReturns], [1, 0, 0, 0]);
    assert.equal(db.prepare('SELECT closedAt FROM inventory_status_records WHERE id=?').get(initialRecordId).closedAt != null, true, 'transition closes the previous status');
    assert.equal(db.prepare('SELECT warehouseId FROM inventory WHERE id=?').get(externalMachine.id).warehouseId, mainWarehouseId, 'external placement does not change the management warehouse');
    assert.equal(db.prepare(`SELECT ${inventoryStatus.warehouseStockSql('i')} AS counted FROM inventory i WHERE i.id=?`).get(externalMachine.id).counted, 0, 'external consignment is excluded from in-stock count and cost');

    function eligible(id, operation) {
      try { inventoryStatus.assertInventoryOperationEligible(id, operation); return true; }
      catch { return false; }
    }
    assert.equal(eligible(externalMachine.id, 'sales'), true, 'consignment is available for sales');
    for (const operation of ['rentals', 'transfers', 'supplierReturns']) assert.equal(eligible(externalMachine.id, operation), false, `consignment is not available for ${operation}`);
    for (const [context, expected] of [['sale', true], ['rental', false], ['transfer', false], ['supplier-return', false]]) {
      const result = await call(lookupRoute, 'GET', undefined, 200, `http://localhost/api/inventory/lookup?context=${context}&sn=${encodeURIComponent(externalMachine.sn)}`);
      assert.equal(result.items.some(item => item.id === externalMachine.id), expected, `${context} machine lookup honors per-machine eligibility`);
    }

    createCustomRecord(legacyMachine, 'qa-consignment', null, 'warehouse');
    assert.equal(eligible(legacyMachine.id, 'sales'), false, 'a migration default alone cannot establish the physical location');
    const destination = id => db.prepare(`SELECT ${inventoryStatus.inventoryDestinationSql('i')} AS destination FROM inventory i WHERE i.id=?`).get(id).destination;
    assert.equal(destination(legacyMachine.id), 'unverified');
    assert.equal(destination(singleRegisteredMachine.id), 'unverified');
    createCustomRecord(blockedMachine, 'qa-consignment', { sales: true, rentals: false, transfers: false, supplierReturns: false }, 'external');
    createCustomRecord(migratedExternalMachine, 'qa-consignment', null, 'external');
    db.prepare('DELETE FROM schema_migrations WHERE version=33').run();
    initDatabase(db);
    const migratedExternal = db.prepare('SELECT allowSales,allowRentals,allowTransfers,allowSupplierReturns FROM inventory_status_records WHERE inventoryId=? AND closedAt IS NULL').get(migratedExternalMachine.id);
    assert.deepEqual([migratedExternal.allowSales, migratedExternal.allowRentals, migratedExternal.allowTransfers, migratedExternal.allowSupplierReturns], [1, 0, 0, 0], 'migration defaults existing external records to sale-only');

    const preview = await call(transferRoute, 'POST', {
      action: 'preview', batches: [{ sourceWarehouseId: 'warehouse_east', inventoryIds: [blockedMachine.id] }],
    }, 200);
    assert.equal(preview.items[0].eligible, false);
    assert.match(preview.items[0].reason, /未开放调拨/);
    const tooManyIds = Array.from({ length: 201 }, (_, index) => `QA-MISSING-${index}`);
    await call(transferRoute, 'POST', {
      action: 'preview', batches: [{ sourceWarehouseId: 'warehouse_east', inventoryIds: tooManyIds }],
    }, 400);

    currentUser.id = 'qa-manager'; currentUser.role = 'warehouse_manager'; currentUser.canViewInventory = true;
    const beforeSuccessfulTransferCount = Number(db.prepare('SELECT COUNT(*) count FROM transfers').get().count);
    const created = await call(transferRoute, 'POST', {
      targetWarehouseId: 'warehouse_west',
      batches: [
        { sourceWarehouseId: mainWarehouseId, inventoryIds: [mainMachine.id] },
        { sourceWarehouseId: 'warehouse_east', inventoryIds: [eastMachine.id] },
      ],
      remark: '多来源仓 QA 测试',
    }, 201);
    assert.equal(created.transfers.length, 2, 'one transfer order is created for each source warehouse');
    assert.equal(Number(db.prepare('SELECT COUNT(*) count FROM transfers').get().count), beforeSuccessfulTransferCount + 2);
    assert.equal(Number(db.prepare("SELECT COUNT(*) count FROM transfer_items WHERE status='pending'").get().count), 2);
    assert.equal(db.prepare('SELECT status FROM inventory WHERE id=?').get(mainMachine.id).status, 'in_stock', 'manager request reserves but does not move stock');

    const beforeFailedTransferCount = Number(db.prepare('SELECT COUNT(*) count FROM transfers').get().count);
    const beforeFailedItemCount = Number(db.prepare('SELECT COUNT(*) count FROM transfer_items').get().count);
    await call(transferRoute, 'POST', {
      targetWarehouseId: 'warehouse_west',
      batches: [
        { sourceWarehouseId: mainWarehouseId, inventoryIds: [mainMachine.id] },
        { sourceWarehouseId: 'warehouse_east', inventoryIds: [blockedMachine.id] },
      ],
    }, 400);
    assert.equal(Number(db.prepare('SELECT COUNT(*) count FROM transfers').get().count), beforeFailedTransferCount, 'a later invalid batch rolls back earlier batch inserts');
    assert.equal(Number(db.prepare('SELECT COUNT(*) count FROM transfer_items').get().count), beforeFailedItemCount, 'batch rollback leaves no orphan items');

    currentUser.id = 'qa-manager'; currentUser.role = 'warehouse_manager';
    await call(transferRoute, 'POST', {
      targetWarehouseId: 'warehouse_west',
      batches: [{ sourceWarehouseId: 'warehouse_south', inventoryIds: [eastMachine.id] }],
    }, 403);
    currentUser.id = 'qa-viewer'; currentUser.role = 'viewer'; currentUser.canViewInventory = true;
    await call(batchStatusRoute, 'POST', { action: 'preview', operation: 'apply', inventoryIds: [legacyMachine.id] }, 403);
    await call(transferRoute, 'POST', {
      targetWarehouseId: 'warehouse_west',
      batches: [{ sourceWarehouseId: mainWarehouseId, inventoryIds: [mainMachine.id] }],
    }, 403);

    currentUser.id = 'qa-admin'; currentUser.role = 'admin'; currentUser.canViewInventory = true;
    const pending = await call(statusRoute, 'PATCH', {
      inventoryId: externalMachine.id,
      id: currentExternal.id,
      action: 'restore',
      resultNote: '寄售结束，机器已收回总仓',
    }, 200);
    assert.equal(pending.status, 'in_stock', 'restore returns machine to warehouse stock');
    assert.equal(pending.currentStatusRecordId, null);
    assert.equal(eligible(externalMachine.id, 'sales'), true);
    assert.equal(eligible(externalMachine.id, 'rentals'), true);
    assert.equal(eligible(externalMachine.id, 'transfers'), true);
    assert.equal(eligible(externalMachine.id, 'supplierReturns'), true);

    const status = (body, expected = 200) => call(batchStatusRoute, 'POST', body, expected);
    const previewStatus = inventoryIds => status({ action: 'preview', operation: 'apply', inventoryIds });
    const batch = (...machines) => machines.map(machine => machine.id);
    const apply = ({ eligible }, changes, expected) => status({
      action: 'apply', inventoryIds: batch(...eligible), revisions: Object.fromEntries(eligible.map(item => [item.id, item.revision])), ...changes,
    }, expected);
    const undo = ({ inventoryIds, revisions, movementIds }, expected) => status({ action: 'undo', inventoryIds, revisions, movementIds }, expected);
    const paused = {
      definitionId: 'qa-consignment', targetType: 'custom', locationType: 'warehouse',
      expectedDefinition: db.prepare("SELECT * FROM inventory_status_definitions WHERE id='qa-consignment'").get(),
      businessCapabilities: { sales: false, rentals: false, transfers: false, supplierReturns: false },
    };
    const external = {
      ...paused, locationType: 'external', location: '平台', responsiblePerson: '保管方',
      businessCapabilities: { ...paused.businessCapabilities, sales: true },
    };
    const locked = await previewStatus(batch(mainMachine, legacyMachine));
    assert.equal(locked.blocked.length, 1);
    assert.match(locked.blocked[0].reason, /调拨/);
    await apply(locked, { ...external, resultNote: '确认实际保管方' });
    assert.equal(eligible(legacyMachine.id, 'sales'), true);
    assert.equal(destination(legacyMachine.id), 'external');

    const first = addMachine('qa-first', 'QA-FIRST');
    const second = addMachine('qa-second', 'QA-SECOND');
    const bothIds = batch(first, second);
    const before = await previewStatus(bothIds);
    assert.deepEqual(before.selected, { inStock: 2, saleable: 2, costCents: 200000, totalCents: 200000 });
    await apply(before, { ...external, responsiblePerson: '' }, 400);
    await apply(before, { ...external, location: '' }, 400);
    await apply(before, { ...paused, businessCapabilities: { sales: false } }, 400);
    await apply(before, { ...paused, locationType: '' }, 400);
    await apply(before, { ...paused, expectedDefinition: undefined }, 409);
    // Keep updatedAt fixed to reproduce two edits within the same second.
    const rename = db.prepare('UPDATE inventory_status_definitions SET name=? WHERE id=?');
    rename.run('QA 已更名', paused.definitionId);
    const changed = await apply(before, paused, 409);
    assert.equal(changed.details.definitionChanged, true);
    assert.match(changed.message, /重新选择/);
    assert.equal(inventoryStatus.statusDetails(first.id), null);
    assert.equal(inventoryStatus.statusDetails(second.id), null);
    rename.run(paused.expectedDefinition.name, paused.definitionId);
    const firstChange = await apply(before, paused);
    const inRepair = await previewStatus(bothIds);
    const expectedRecordIds = Object.fromEntries(inRepair.eligible.map(row => [row.id, row.currentStatusRecordId]));
    const singleRestore = { action: 'restore', inventoryId: first.id, resultNote: '已核对' };
    await call(statusRoute, 'PATCH', { ...singleRestore, expectedRecordIds: { [first.id]: 'stale' } }, 400);
    await call(statusRoute, 'PATCH', { ...singleRestore, id: expectedRecordIds[first.id], expectedRecordIds: {} }, 400);
    await call(statusRoute, 'PATCH', { ...singleRestore, id: 'stale', expectedRecordIds }, 400);
    await call(statusRoute, 'PATCH', { ...singleRestore, expectedRecordIds, revisions: null }, 400);
    await call(statusRoute, 'PATCH', { ...singleRestore, action: 'transition', ...external, expectedRecordIds: {} }, 400);
    const transitionBatch = { action: 'transition', inventoryIds: bothIds, targetType: 'warehouse', resultNote: '核对批量恢复' };
    await status(transitionBatch, 409);
    const partialRecords = { [first.id]: expectedRecordIds[first.id] };
    const incomplete = await status({ ...transitionBatch, expectedRecordIds: partialRecords, revisions: firstChange.revisions }, 409);
    assert.deepEqual(batch(...incomplete.details.blocked), [second.id]);
    await status({ ...transitionBatch, expectedRecordIds, revisions: { [first.id]: firstChange.revisions[first.id] } }, 409);
    assert.equal(inventoryStatus.statusDetails(first.id).id, expectedRecordIds[first.id]);
    assert.equal(inventoryStatus.statusDetails(second.id).id, expectedRecordIds[second.id]);
    const staleSelection = await status({
      action: 'preview', operation: 'apply', inventoryIds: bothIds,
      expectedRecordIds: { [first.id]: null, [second.id]: firstChange.items[1].currentStatusRecordId },
    });
    assert.deepEqual(batch(...staleSelection.blocked), [first.id]);
    assert.deepEqual(batch(...staleSelection.eligible), [second.id]);
    await status({ action: 'apply', inventoryIds: bothIds, ...paused, resultNote: '缺少预检版本' }, 409);
    assert.equal(inRepair.totals.inStock, before.totals.inStock);
    assert.equal(inRepair.totals.costCents, before.totals.costCents);
    assert.equal(inRepair.totals.saleable, before.totals.saleable - 2);
    assert.equal(destination(first.id), 'current_stock');
    for (const operation of Object.keys(paused.businessCapabilities)) assert.equal(eligible(first.id, operation), false);
    await apply(before, external, 409);
    await apply(inRepair, external, 400);
    const moved = await apply(inRepair, { ...external, resultNote: '已交接' });
    await call(statusRoute, 'PATCH', { ...singleRestore, expectedRecordIds }, 400);
    await status({ ...transitionBatch, expectedRecordIds }, 409);
    const consignment = await previewStatus(bothIds);
    assert.equal(consignment.totals.inStock, before.totals.inStock - 2);
    assert.equal(consignment.totals.costCents, before.totals.costCents - 200000);
    assert.equal(consignment.totals.saleable, before.totals.saleable);
    const recovered = await undo(moved);
    assert.equal(recovered.items[0].currentStatusRecordId, firstChange.items[0].currentStatusRecordId);
    assert.equal(recovered.items[0].statusRecord.createdAt, firstChange.items[0].statusRecord.createdAt);
    assert.equal(eligible(first.id, 'sales'), false);
    await undo(moved, 409);
    const restored = await apply(await previewStatus(bothIds), { targetType: 'warehouse', resultNote: '维修结束' });
    assert.equal(restored.items[0].status, 'in_stock');
    await undo(restored);
    assert.equal(eligible(first.id, 'sales'), false);
    const more = await apply(await previewStatus(bothIds), { ...paused, resultNote: '继续维修' });
    const later = await apply(await previewStatus(batch(second)), { ...external, resultNote: '单独移交' });
    await undo(more, 409);
    assert.equal(inventoryStatus.statusDetails(first.id).id, more.items[0].currentStatusRecordId, 'one conflict blocks the entire undo');
    assert.equal(inventoryStatus.statusDetails(second.id).id, later.items[0].currentStatusRecordId);
    const third = addMachine('qa-third', 'QA-THIRD');
    const started = await apply(await previewStatus(batch(third)), external);
    currentUser.id = 'qa-other-admin';
    await undo(started, 409);
    currentUser.id = 'qa-admin';
    await undo(started);
    assert.equal(inventoryStatus.statusDetails(third.id), null);
    assert.equal(destination(third.id), 'current_stock');

    const mixed = await apply(await previewStatus(batch(second, third)), { ...paused, resultNote: '统一转入仓内检修' });
    assert.equal(destination(second.id), 'current_stock');
    assert.equal(eligible(third.id, 'sales'), false);
    await undo(mixed);
    assert.equal(destination(second.id), 'external');
    assert.equal(inventoryStatus.statusDetails(second.id).id, later.items[0].currentStatusRecordId);
    assert.equal(inventoryStatus.statusDetails(third.id), null);
    assert.equal(eligible(third.id, 'sales'), true);

    const currentRecords = Object.fromEntries(bothIds.map(id => [id, inventoryStatus.statusDetails(id).id]));
    const confirmed = await status({ ...transitionBatch, expectedRecordIds: currentRecords });
    assert.equal(confirmed.count, 2);
    assert.equal(inventoryStatus.statusDetails(first.id), null);
    assert.equal(inventoryStatus.statusDetails(second.id), null);

    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(db.pragma('foreign_key_check').length, 0);
    console.log('PASS inventory transfer/consignment: legacy location confirmation, warehouse pause, external sale, preview, stale conflicts, atomic undo, transfer preflight, lookups, multi-source rollback, permissions, SQLite integrity');
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
