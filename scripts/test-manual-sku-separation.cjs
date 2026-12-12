/** Run: node scripts/test-manual-sku-separation.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');
const ts = require('typescript');
const Database = require('better-sqlite3');
const schema = require('./database.cjs');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sugrid-manual-sku-'));
const db = new Database(path.join(tempDir, 'inventory.db'));
db.pragma('foreign_keys = ON');
schema.initDatabase(db);
schema.seedDatabase(db);
const manualSkuColumns = new Set(db.pragma('table_info(manual_skus)').map(column => column.name));
for (const field of ['cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions']) {
  assert.equal(manualSkuColumns.has(field), true, `manual SKU migration must add ${field}`);
}

const legacyDb = new Database(path.join(tempDir, 'legacy-v19.db'));
legacyDb.pragma('foreign_keys = ON');
schema.initDatabase(legacyDb);
schema.seedDatabase(legacyDb);
const legacyActor = legacyDb.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
legacyDb.prepare(`INSERT INTO manual_skus
  (id, productType, brand, model, year, isActive, deleted, createdBy, updatedBy, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?)`)
  .run('manual-sku-v19', '笔记本电脑', 'ThinkPad', 'X13', 2020, legacyActor, legacyActor, '2026-10-01', '2026-10-01');
legacyDb.prepare('DELETE FROM schema_migrations WHERE version = 20').run();
legacyDb.prepare('DELETE FROM schema_migrations WHERE version = 42').run();
for (const field of ['cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions']) {
  legacyDb.exec(`ALTER TABLE manual_skus DROP COLUMN ${field}`);
}
schema.initDatabase(legacyDb);
const migratedManualSku = legacyDb.prepare('SELECT * FROM manual_skus WHERE id = ?').get('manual-sku-v19');
assert.equal(migratedManualSku.model, 'X13', 'v19 manual SKU identity must survive migration');
assert.equal(migratedManualSku.year, 2020, 'v19 manual SKU year must survive migration');
for (const field of ['cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions']) {
  assert.equal(migratedManualSku[field], '[]', `v19 manual SKU must receive an empty ${field} list`);
}
legacyDb.close();

const actor = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
const systemActor = { ...actor, role: 'admin', isSystemAccount: true, canViewInventory: true, canEditInventory: true, warehouses: [{ id: 'warehouse_main', status: 'active' }] };
let sessionUser = systemActor;
db.prepare('INSERT INTO suppliers (id, supplierName) VALUES (?, ?)').run('supplier_manual_sku_test', 'Manual SKU Test Supplier');

const responseHelpers = {
  ErrorCode: {
    VALIDATION_ERROR: 'VALIDATION_ERROR', DUPLICATE_ENTRY: 'DUPLICATE_ENTRY',
    SUPPLIER_NOT_FOUND: 'SUPPLIER_NOT_FOUND', PURCHASE_ORDER_NOT_FOUND: 'PURCHASE_ORDER_NOT_FOUND',
    DATABASE_ERROR: 'DATABASE_ERROR', NOT_FOUND: 'NOT_FOUND',
  },
  successResponse: data => ({ success: true, data }),
  errorResponse: (code, message, details) => ({ success: false, error: { code, message, details } }),
  generateId: prefix => `${prefix}_${crypto.randomUUID()}`,
  parsePaginationParams: params => ({ page: Math.max(1, Number(params.get('page') || 1)), pageSize: Math.max(1, Number(params.get('pageSize') || 20)) }),
  createPaginatedResponse: (items, total, page, pageSize) => ({ items, total, page, pageSize, totalPages: Math.ceil(total / pageSize) }),
  notDeletedCondition: 'deleted = 0',
  formatDateTime: () => '2026-10-27 00:00:00',
};
const authHelpers = {
  requireRole: async () => sessionUser,
  requireUser: async () => sessionUser,
  assertInventoryView: user => { if (!user.isSystemAccount && !user.canViewInventory) throw new authHelpers.AuthError('FORBIDDEN', '没有库存查看权限'); },
  assertInventoryEdit: user => { if (!user.isSystemAccount && (!user.canViewInventory || !user.canEditInventory)) throw new authHelpers.AuthError('FORBIDDEN', '没有库存编辑权限'); },
  assertWarehouseAccess: () => {},
  warehouseScope: () => ({ sql: '1 = 1', params: [] }),
  authErrorResponse: error => error instanceof authHelpers.AuthError ? responseMock.json({ success: false, error: { message: error.message } }, { status: 403 }) : null,
  AuthError: class AuthError extends Error { constructor(code, message) { super(message); this.code = code; this.status = code === 'FORBIDDEN' ? 403 : 401; } },
};
const responseMock = { json: (body, init = {}) => ({ body, status: init.status || 200, json: async () => body }) };
const canonicalSKUBrand = value => /^(?:redmi|红米)$/i.test(String(value || '').trim()) ? '小米' : String(value || '').trim();
const getSKUProductType = value => value === '游戏本' ? '笔记本电脑' : value;
let skuDisplay;
let manualSKUOptions;

const oldLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === '@/lib/db') return { __esModule: true, default: db };
  if (request === '@/lib/auth') return authHelpers;
  if (request === '@/lib/api-helpers') return responseHelpers;
  if (request === '@/lib/sku-brand') return { canonicalSKUBrand };
  if (request === '@/lib/sales-records') return {
    querySalesRecords: () => ({ summary: { orders: 0, quantity: 0, amount: 0, cost: 0, profit: 0 } }),
  };
  if (request === '@/lib/dashboard-period') return loadRoute('../src/lib/dashboard-period.ts');
  if (request === '@/lib/sku-display') return {
    getSKUProductType,
    SKU_PRODUCT_TYPES: ['笔记本电脑', '平板电脑', '手机', '显卡'],
    isPhoneProductType: productType => getSKUProductType(productType) === '手机',
    requiresComputerSpecs: productType => !['显卡', '手机'].includes(getSKUProductType(productType)),
    formatCPUDisplay: value => skuDisplay.formatCPUDisplay(value),
    formatGPUDisplay: value => skuDisplay.formatGPUDisplay(value),
    formatScreenDisplay: value => skuDisplay.formatScreenDisplay(value),
  };
  if (request === '@/lib/manual-sku-options') return manualSKUOptions;
  if (request === '@/lib/inventory-status') return {
    listInventoryStatusDefinitions: () => [],
    serializeInventoryStatus: row => row,
    stockEligibleSql: () => '1 = 1',
    assertStockEligible: () => ({}),
    endCustomStatus: () => {},
  };
  if (request === '@/lib/inventory-purge') return { createPurgeBackup: () => '', getPurgeCandidate: () => null };
  if (request === '@/lib/machine-scan') return loadRoute('../src/lib/machine-scan.ts');
  if (request === '@/lib/inventory-query') return loadRoute('../src/lib/inventory-query.ts');
  if (request === 'next/server') return { NextResponse: responseMock };
  return oldLoad.call(this, request, parent, isMain);
};

function loadRoute(relativePath) {
  const filename = path.resolve(__dirname, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded._compile(compiled, filename);
  return loaded.exports;
}

skuDisplay = loadRoute('../src/lib/sku-display.ts');
manualSKUOptions = loadRoute('../src/lib/manual-sku-options.ts');
const manualSkus = loadRoute('../src/app/api/manual-skus/route.ts');
const builtInSkus = loadRoute('../src/app/api/skus/route.ts');
const frequentSkus = loadRoute('../src/app/api/skus/frequent/route.ts');
const purchaseOrders = loadRoute('../src/app/api/purchase-orders/route.ts');
const inventoryEdit = loadRoute('../src/app/api/inventory/edit/route.ts');
const inventoryRoute = loadRoute('../src/app/api/inventory/route.ts');
const inventoryStatusRecords = loadRoute('../src/app/api/inventory/status-records/route.ts');
const inventoryLookup = loadRoute('../src/app/api/inventory/lookup/route.ts');
const inventoryAssetChange = loadRoute('../src/app/api/inventory/asset-change/route.ts');
const dashboard = loadRoute('../src/app/api/dashboard/route.ts');
const transfers = loadRoute('../src/app/api/transfers/route.ts');
const access = loadRoute('../src/lib/access.ts');
Module._load = oldLoad;

const request = (url, body) => ({ url: `http://localhost${url}`, json: async () => body });

(async () => {
  try {
    const manualResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13 2020',
      cpuOptions: ['Intel Core i5-10210U', 'i5-10210u'], ramOptions: ['8 GB', '16GB'],
      gpuOptions: ['NVIDIA GeForce RTX 4060 8GB'], storageOptions: ['512 GB NVMe SSD'], screenOptions: ['2560x1600'],
    }));
    assert.equal(manualResponse.status, 201);
    const manualSkuId = manualResponse.body.data.item.id;
    assert.equal(manualResponse.body.data.item.model, 'X13');
    assert.equal(manualResponse.body.data.item.year, 2020);
    assert.deepEqual(manualResponse.body.data.item.cpuOptions, ['I5-10210U'], 'manual SKU CPU options use the shared short display format and deduplicate');
    assert.deepEqual(manualResponse.body.data.item.ramOptions, ['8GB', '16GB']);
    assert.deepEqual(manualResponse.body.data.item.gpuOptions, ['RTX 4060']);
    assert.deepEqual(manualResponse.body.data.item.storageOptions, ['512GB NVMe SSD']);
    assert.deepEqual(manualResponse.body.data.item.screenOptions, ['2.5K']);
    assert.deepEqual(manualResponse.body.data.item.colorOptions, []);

    const invalidOptionsResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '笔记本电脑', brand: 'ThinkPad', model: 'Invalid Options', ramOptions: '16GB',
    }));
    assert.equal(invalidOptionsResponse.status, 400, 'manual SKU options must be submitted as arrays');

    const builtInResponse = await builtInSkus.POST(request('/api/skus', {
      productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020,
      cpuOptions: [], ramOptions: [], gpuOptions: [], storageOptions: [], screenOptions: [],
    }));
    assert.equal(builtInResponse.status, 201);

    const builtInPhoneResponse = await builtInSkus.POST(request('/api/skus', {
      productType: '手机', brand: '苹果', model: 'iPhone API Fixture', year: 2026,
      cpuOptions: [], ramOptions: [], gpuOptions: [], storageOptions: ['256GB'], screenOptions: [], colorOptions: ['黑色', '银色'],
    }));
    assert.equal(builtInPhoneResponse.status, 201);
    assert.deepEqual(builtInPhoneResponse.body.data.colorOptions, ['黑色', '银色']);

    const manualPhoneResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '手机', brand: '苹果', model: 'iPhone Manual Fixture', year: 2025,
      storageOptions: ['256GB', '512GB'], colorOptions: ['黑色', '银色', '银色'],
    }));
    assert.equal(manualPhoneResponse.status, 201, JSON.stringify(manualPhoneResponse.body));
    const manualPhoneId = manualPhoneResponse.body.data.item.id;
    assert.deepEqual(manualPhoneResponse.body.data.item.colorOptions, ['黑色', '银色']);
    const missingPhoneColor = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'draft',
      items: [{ manualSkuId: manualPhoneId, productType: '手机', brand: '苹果', model: 'iPhone Manual Fixture', year: 2025,
        storage: '256GB', sn: 'PHONE-SKU-MISSING-COLOR', purchasePrice: 3000 }],
    }));
    assert.equal(missingPhoneColor.status, 400, 'phone drafts require a recorded capacity and color');
    const phoneInbound = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId: manualPhoneId, productType: '手机', brand: '苹果', model: 'iPhone Manual Fixture', year: 2025,
        storage: '1TB', color: '星光色', sn: 'PHONE-SKU-IMEI-0001', purchasePrice: 5000 }],
    }));
    assert.equal(phoneInbound.status, 201, JSON.stringify(phoneInbound.body));
    const phoneColorSearch = await purchaseOrders.GET({ url: 'http://localhost/api/purchase-orders?search=%E6%98%9F%E5%85%89%E8%89%B2' });
    assert.equal(phoneColorSearch.status, 200);
    assert.equal(phoneColorSearch.body.data.total, 1, 'purchase-order search should find phone color');
    assert.equal(phoneColorSearch.body.data.items[0].id, phoneInbound.body.data.id);
    const phoneSnapshots = db.prepare(`SELECT pi.color AS purchaseColor, pi.storage AS purchaseStorage,
      i.color AS inventoryColor, i.storage AS inventoryStorage, i.cpu AS inventoryCpu, i.gpu AS inventoryGpu, i.screen AS inventoryScreen
      FROM purchase_items pi JOIN inventory i ON i.purchaseItemId = pi.id WHERE pi.sn = ?`).get('PHONE-SKU-IMEI-0001');
    assert.deepEqual(phoneSnapshots, {
      purchaseColor: '星光色', purchaseStorage: '1TB', inventoryColor: '星光色', inventoryStorage: '1TB',
      inventoryCpu: '', inventoryGpu: null, inventoryScreen: '',
    }, 'phone capacity and color must persist as independent purchase and inventory fields without computer specs');
    const phoneOptions = db.prepare('SELECT colorOptions, storageOptions FROM manual_skus WHERE id = ?').get(manualPhoneId);
    assert.deepEqual(JSON.parse(phoneOptions.colorOptions), ['黑色', '银色', '星光色'], 'confirmed purchase adds new phone colors to the manual catalog');
    assert.deepEqual(JSON.parse(phoneOptions.storageOptions), ['256GB', '512GB', '1TB']);

    const phoneDraft = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'draft',
      items: [{ skuId: builtInPhoneResponse.body.data.id, productType: '手机', brand: '苹果', model: 'iPhone API Fixture', year: 2026,
        storage: '512GB', color: '银色', sn: 'PHONE-SKU-DRAFT-0001', purchasePrice: 4000 }],
    }));
    assert.equal(phoneDraft.status, 201, JSON.stringify(phoneDraft.body));
    const phoneDraftDetail = await purchaseOrders.GET({ url: `http://localhost/api/purchase-orders?id=${phoneDraft.body.data.id}` });
    assert.equal(phoneDraftDetail.status, 200);
    assert.deepEqual({ storage: phoneDraftDetail.body.data.items[0].storage, color: phoneDraftDetail.body.data.items[0].color },
      { storage: '512GB', color: '银色' }, 'phone capacity and color must survive draft reload');
    const phoneDraftInbound = await purchaseOrders.PATCH(request('/api/purchase-orders', {
      id: phoneDraft.body.data.id, supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', action: 'inbound',
      items: phoneDraftDetail.body.data.items,
    }));
    assert.equal(phoneDraftInbound.status, 200, JSON.stringify(phoneDraftInbound.body));
    const builtInPhoneColor = db.prepare('SELECT pi.skuId, pi.color AS purchaseColor, i.color AS inventoryColor FROM purchase_items pi JOIN inventory i ON i.purchaseItemId = pi.id WHERE pi.sn = ?').get('PHONE-SKU-DRAFT-0001');
    assert.deepEqual(builtInPhoneColor, {
      skuId: builtInPhoneResponse.body.data.id, purchaseColor: '银色', inventoryColor: '银色',
    }, 'built-in iPhone color must persist through draft reload and inbound');
    const selectorSource = fs.readFileSync(path.join(__dirname, '../src/components/SKUSelector.tsx'), 'utf8');
    assert.match(selectorSource, /isPhone \? selectedSKU\.storageOptions/,
      'phone capacity presets must not inherit unrelated common hard-drive sizes');

    const builtInCountBeforeManualCreate = db.prepare('SELECT COUNT(*) AS count FROM skus WHERE deleted = 0').get().count;
    const customIdentitySource = await builtInSkus.POST(request('/api/skus', {
      productType: '平板电脑', brand: 'Manual Flow Test', model: 'Tablet Config Fixture', year: 2025,
      cpuOptions: ['Snapdragon 8 Gen 3'], ramOptions: ['8GB', '12GB'], gpuOptions: ['Adreno'], storageOptions: ['256GB', '512GB'], screenOptions: ['3.2K'],
    }));
    assert.equal(customIdentitySource.status, 201);
    const fromScratchManualResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '平板电脑', brand: 'Manual Flow Test', model: 'Tablet Config Fixture', year: 2025,
      cpuOptions: customIdentitySource.body.data.cpuOptions,
      ramOptions: customIdentitySource.body.data.ramOptions,
      gpuOptions: customIdentitySource.body.data.gpuOptions,
      storageOptions: customIdentitySource.body.data.storageOptions,
      screenOptions: customIdentitySource.body.data.screenOptions,
    }));
    assert.equal(fromScratchManualResponse.status, 201, 'a catalog identity must be creatable as a new independent manual SKU');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM skus WHERE deleted = 0').get().count, builtInCountBeforeManualCreate + 1,
      'creating a manual SKU must not write the manual record into the built-in catalog');
    const fromScratchManualId = fromScratchManualResponse.body.data.item.id;
    const customConfigPurchaseResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId: fromScratchManualId, productType: '平板电脑', brand: 'Manual Flow Test', model: 'Tablet Config Fixture', year: 2025,
        cpu: 'R7-8845HS', ram: '48GB', gpu: 'RTX 5070 Ti', storage: '2TB SSD', screen: '1k custom',
        sn: 'MANUAL-SKU-CUSTOM-CONFIG-0001', purchasePrice: 4200 }],
    }));
    assert.equal(customConfigPurchaseResponse.status, 201, JSON.stringify(customConfigPurchaseResponse.body));
    const customConfig = db.prepare(`SELECT pi.manualSkuId, pi.skuId, pi.cpu, pi.ram, pi.gpu, pi.storage, pi.screen,
      inv.manualSkuId AS inventoryManualSkuId, inv.cpu AS inventoryCpu, inv.ram AS inventoryRam,
      inv.gpu AS inventoryGpu, inv.storage AS inventoryStorage, inv.screen AS inventoryScreen
      FROM purchase_items pi JOIN inventory inv ON inv.purchaseItemId = pi.id
      WHERE pi.sn = ?`).get('MANUAL-SKU-CUSTOM-CONFIG-0001');
    assert.deepEqual(customConfig, {
      manualSkuId: fromScratchManualId, skuId: null, cpu: 'R7-8845HS', ram: '48GB', gpu: 'RTX 5070 Ti', storage: '2TB SSD', screen: '1k custom',
      inventoryManualSkuId: fromScratchManualId, inventoryCpu: 'R7-8845HS', inventoryRam: '48GB', inventoryGpu: 'RTX 5070 Ti', inventoryStorage: '2TB SSD', inventoryScreen: '1k custom',
    }, 'custom config values must persist as normal purchase and inventory fields and remain linked to the manual catalog');
    const manualOptionsAfterInbound = db.prepare(`SELECT cpuOptions, ramOptions, gpuOptions, storageOptions, screenOptions
      FROM manual_skus WHERE id = ?`).get(fromScratchManualId);
    assert.equal(JSON.parse(manualOptionsAfterInbound.cpuOptions).includes('R7-8845HS'), true, 'confirmed purchase adds a custom CPU to the manual catalog');
    assert.equal(JSON.parse(manualOptionsAfterInbound.ramOptions).includes('48GB'), true);
    assert.equal(JSON.parse(manualOptionsAfterInbound.gpuOptions).includes('RTX 5070 Ti'), true);
    assert.equal(JSON.parse(manualOptionsAfterInbound.storageOptions).includes('2TB SSD'), true);
    assert.equal(JSON.parse(manualOptionsAfterInbound.screenOptions).includes('1k custom'), true);

    const newBrandResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '平板电脑', brand: 'New Brand Fixture', model: 'Prototype One', year: 2026,
    }));
    assert.equal(newBrandResponse.status, 201, 'a brand absent from the built-in catalog can have its own manual SKU');
    const newBrandId = newBrandResponse.body.data.item.id;
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM skus WHERE brand = ?').get('New Brand Fixture').count, 0);
    const newBrandInboundResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId: newBrandId, productType: '平板电脑', brand: 'New Brand Fixture', model: 'Prototype One', year: 2026,
        cpu: 'Custom CPU 1', ram: '24GB', gpu: '集显', storage: '512GB SSD', screen: '2.5K',
        sn: 'MANUAL-SKU-NEW-BRAND-0001', purchasePrice: 2400 }],
    }));
    assert.equal(newBrandInboundResponse.status, 201, JSON.stringify(newBrandInboundResponse.body));
    assert.equal(db.prepare('SELECT manualSkuId FROM inventory WHERE sn = ?').get('MANUAL-SKU-NEW-BRAND-0001').manualSkuId, newBrandId);
    assert.deepEqual(JSON.parse(db.prepare('SELECT cpuOptions FROM manual_skus WHERE id = ?').get(newBrandId).cpuOptions), ['Custom CPU 1']);

    const draftConfigResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'draft',
      items: [{ manualSkuId: fromScratchManualId, productType: '平板电脑', brand: 'Manual Flow Test', model: 'Tablet Config Fixture', year: 2025,
        cpu: 'r7-8845hs', ram: '64 gb', gpu: 'NVIDIA GeForce RTX 5080 16GB', storage: '4 tb ssd', screen: '2k custom',
        sn: 'MANUAL-SKU-DRAFT-CONFIG-0001', purchasePrice: 5200 }],
    }));
    assert.equal(draftConfigResponse.status, 201, JSON.stringify(draftConfigResponse.body));
    assert.deepEqual(db.prepare('SELECT cpuOptions, ramOptions, gpuOptions, storageOptions, screenOptions FROM manual_skus WHERE id = ?').get(fromScratchManualId), manualOptionsAfterInbound,
      'saving a draft must not change the manual catalog');
    const draftDetail = await purchaseOrders.GET({ url: `http://localhost/api/purchase-orders?id=${draftConfigResponse.body.data.id}` });
    assert.equal(draftDetail.status, 200);
    const inboundDraftResponse = await purchaseOrders.PATCH(request('/api/purchase-orders', {
      id: draftConfigResponse.body.data.id, supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', action: 'inbound',
      items: draftDetail.body.data.items,
    }));
    assert.equal(inboundDraftResponse.status, 200, JSON.stringify(inboundDraftResponse.body));
    const manualOptionsAfterDraftInbound = db.prepare(`SELECT cpuOptions, ramOptions, gpuOptions, storageOptions, screenOptions
      FROM manual_skus WHERE id = ?`).get(fromScratchManualId);
    assert.equal(JSON.parse(manualOptionsAfterDraftInbound.cpuOptions).filter(value => value.toLowerCase() === 'r7-8845hs').length, 1,
      'equivalent CPU spellings must not duplicate catalog options');
    assert.equal(JSON.parse(manualOptionsAfterDraftInbound.ramOptions).includes('64GB'), true);
    assert.equal(JSON.parse(manualOptionsAfterDraftInbound.gpuOptions).includes('RTX 5080'), true);
    assert.equal(JSON.parse(manualOptionsAfterDraftInbound.storageOptions).includes('4TB SSD'), true);
    assert.equal(JSON.parse(manualOptionsAfterDraftInbound.screenOptions).includes('2K'), true);

    db.prepare(`UPDATE manual_skus SET cpuOptions = '[]', ramOptions = '[]', gpuOptions = '[]', storageOptions = '[]', screenOptions = '[]'
      WHERE id = ?`).run(fromScratchManualId);
    db.prepare('DELETE FROM schema_migrations WHERE version = 22').run();
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM purchase_items pi JOIN purchase_orders po ON po.id = pi.purchaseOrderId
      WHERE po.isInbounded = 1 AND po.deleted = 0 AND pi.deleted = 0 AND pi.manualSkuId = ?`).get(fromScratchManualId).count, 2);
    schema.initDatabase(db);
    const restoredOptions = db.prepare(`SELECT cpuOptions, ramOptions, gpuOptions, storageOptions, screenOptions
      FROM manual_skus WHERE id = ?`).get(fromScratchManualId);
    assert.equal(JSON.parse(restoredOptions.cpuOptions).includes('R7-8845HS'), true, `migration backfills confirmed purchase history: ${JSON.stringify(restoredOptions)}`);
    assert.equal(JSON.parse(restoredOptions.ramOptions).includes('64GB'), true);
    assert.equal(JSON.parse(restoredOptions.gpuOptions).includes('RTX 5080'), true);
    assert.equal(JSON.parse(restoredOptions.screenOptions).includes('2K'), true);
    schema.initDatabase(db);
    assert.deepEqual(db.prepare(`SELECT cpuOptions, ramOptions, gpuOptions, storageOptions, screenOptions
      FROM manual_skus WHERE id = ?`).get(fromScratchManualId), restoredOptions, 'historical backfill is idempotent');
    db.prepare('UPDATE manual_skus SET storageOptions = ? WHERE id = ?').run('legacy-invalid-json', fromScratchManualId);
    manualSKUOptions.mergeManualSKUOptions(db, {
      manualSkuId: fromScratchManualId, cpu: 'R9-9999HX', ram: '', gpu: null, storage: '', screen: '',
    }, actor.id, '2026-10-27 00:00:00');
    assert.equal(db.prepare('SELECT storageOptions FROM manual_skus WHERE id = ?').get(fromScratchManualId).storageOptions,
      'legacy-invalid-json', 'unrelated legacy option data must not be overwritten by a new CPU');
    db.prepare('UPDATE manual_skus SET storageOptions = ? WHERE id = ?').run(restoredOptions.storageOptions, fromScratchManualId);

    const duplicateResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '笔记本电脑', brand: 'thinkpad', model: 'x13', year: 2020,
    }));
    assert.equal(duplicateResponse.status, 409, 'duplicate manual identity should be rejected');

    const mismatchResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId, productType: '笔记本电脑', brand: 'OtherBrand', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', storage: '512GB SSD', sn: 'MANUAL-SKU-MISMATCH', purchasePrice: 3000 }],
    }));
    assert.equal(mismatchResponse.status, 400, 'mismatched manual identity should be rejected');

    const missingManualRamResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId, productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '', storage: '512GB', sn: 'MANUAL-SKU-NO-RAM', purchasePrice: 3000 }],
    }));
    assert.equal(missingManualRamResponse.status, 400, 'manual SKU entry should continue to require RAM');

    const missingManualStorageResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId, productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', sn: 'MANUAL-SKU-NO-STORAGE', purchasePrice: 3000 }],
    }));
    assert.equal(missingManualStorageResponse.status, 201, JSON.stringify(missingManualStorageResponse.body));
    const manualStorage = db.prepare(`SELECT pi.storage AS purchaseStorage, inv.storage AS inventoryStorage
      FROM purchase_items pi JOIN inventory inv ON inv.purchaseItemId = pi.id WHERE pi.sn = ?`).get('MANUAL-SKU-NO-STORAGE');
    assert.deepEqual(manualStorage, { purchaseStorage: '', inventoryStorage: '' }, 'manual SKU storage should be optional and persist as empty');

    const builtInPurchaseResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ skuId: builtInResponse.body.data.id, productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', sn: 'BUILTIN-SKU-NO-STORAGE', purchasePrice: 3000 }],
    }));
    assert.equal(builtInPurchaseResponse.status, 201, JSON.stringify(builtInPurchaseResponse.body));
    const builtInStorage = db.prepare(`SELECT pi.storage AS purchaseStorage, inv.storage AS inventoryStorage
      FROM purchase_items pi JOIN inventory inv ON inv.purchaseItemId = pi.id WHERE pi.sn = ?`).get('BUILTIN-SKU-NO-STORAGE');
    assert.deepEqual(builtInStorage, { purchaseStorage: '', inventoryStorage: '' }, 'empty built-in SKU storage should persist through purchase and inventory');

    const builtinMachine = db.prepare('SELECT id FROM inventory WHERE sn=?').get('BUILTIN-SKU-NO-STORAGE');
    const editResponse = await inventoryEdit.POST(request('/api/inventory/edit', {
      inventoryId: builtinMachine.id, expectedSn: 'BUILTIN-SKU-NO-STORAGE',
      fields: { sn: 'BUILTIN-SKU-EDITED', productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', storage: '', screen: '1k', touchScreen: null, purchasePrice: 3000 },
    }));
    assert.equal(editResponse.status, 200, JSON.stringify(editResponse.body));
    assert.equal(editResponse.body.data.item.sn, 'BUILTIN-SKU-EDITED');
    assert.equal(editResponse.body.data.item.screen, '1k', 'custom screen text remains unchanged');
    assert.equal(editResponse.body.data.history.length, 1);
    assert.equal(skuDisplay.formatScreenDisplay('1k'), '1k', 'custom screen text should remain unchanged');
    assert.equal(db.prepare('SELECT sn FROM purchase_items WHERE sn=?').get('BUILTIN-SKU-NO-STORAGE').sn, 'BUILTIN-SKU-NO-STORAGE', 'machine edits must not rewrite purchase snapshots');

    db.prepare('UPDATE skus SET brand=? WHERE id=?').run('红米', builtInResponse.body.data.id);
    const canonicalBrandResponse = await inventoryEdit.POST(request('/api/inventory/edit', {
      inventoryId: builtinMachine.id, expectedSn: 'BUILTIN-SKU-EDITED',
      fields: { sn: 'BUILTIN-SKU-EDITED', productType: '笔记本电脑', brand: '小米', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', storage: '', screen: '1k', touchScreen: null, purchasePrice: 3000 },
    }));
    assert.equal(canonicalBrandResponse.status, 200, 'canonical Xiaomi brand should match a legacy Redmi SKU option');
    assert.equal(canonicalBrandResponse.body.data.item.brand, '小米');

    db.prepare('UPDATE inventory SET brand=? WHERE id=?').run('红米', builtinMachine.id);
    const legacyBrandResponse = await inventoryEdit.POST(request('/api/inventory/edit', {
      inventoryId: builtinMachine.id, expectedSn: 'BUILTIN-SKU-EDITED',
      fields: { sn: 'BUILTIN-SKU-EDITED', productType: '笔记本电脑', brand: '红米', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', storage: '', screen: '1k custom', touchScreen: null, purchasePrice: 3000 },
    }));
    assert.equal(legacyBrandResponse.status, 200, 'editing other fields should keep a legacy machine brand');
    assert.equal(legacyBrandResponse.body.data.item.brand, '红米', 'legacy brand should not be silently canonicalized');

    const filterOptionsResponse = await inventoryRoute.GET({ url: 'http://localhost/api/inventory?meta=filters' });
    assert.equal(filterOptionsResponse.status, 200);
    assert.equal(filterOptionsResponse.body.data.editBrands.includes('小米'), true, 'brand options should merge legacy Redmi catalog entries into Xiaomi');
    assert.equal(filterOptionsResponse.body.data.editBrands.includes('红米'), false, 'brand options should not expose a separate Redmi choice');

    const customProductTypeResponse = await inventoryEdit.POST(request('/api/inventory/edit', {
      inventoryId: builtinMachine.id, expectedSn: 'BUILTIN-SKU-EDITED',
      fields: { sn: 'BUILTIN-SKU-EDITED', productType: '自定义分类', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', storage: '', screen: '1k', touchScreen: null, purchasePrice: 3000 },
    }));
    assert.equal(customProductTypeResponse.status, 400, 'inventory product type must use a system option');

    const customBrandResponse = await inventoryEdit.POST(request('/api/inventory/edit', {
      inventoryId: builtinMachine.id, expectedSn: 'BUILTIN-SKU-EDITED',
      fields: { sn: 'BUILTIN-SKU-EDITED', productType: '笔记本电脑', brand: '自定义品牌', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', storage: '', screen: '1k', touchScreen: null, purchasePrice: 3000 },
    }));
    assert.equal(customBrandResponse.status, 400, 'inventory brand must use an SKU brand option');

    sessionUser = { ...systemActor, isSystemAccount: false, canViewInventory: true, canEditInventory: false };
    const readOnlyResponse = await inventoryEdit.POST(request('/api/inventory/edit', {
      inventoryId: builtinMachine.id, expectedSn: 'BUILTIN-SKU-EDITED',
      fields: { sn: 'READONLY-EDIT', productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', storage: '', screen: '1k', touchScreen: null },
    }));
    assert.equal(readOnlyResponse.status, 403, 'inventory view-only accounts cannot edit machine data');
    sessionUser = { ...systemActor, isSystemAccount: false, canViewInventory: false, canEditInventory: false };
    const hiddenStatusHistory = await inventoryStatusRecords.GET({ nextUrl: new URL('http://localhost/api/inventory/status-records') });
    assert.equal(hiddenStatusHistory.status, 403, 'accounts without inventory view access cannot read status history');
    const hiddenTransferLookup = await inventoryLookup.GET({ url: 'http://localhost/api/inventory/lookup?context=transfer', nextUrl: new URL('http://localhost/api/inventory/lookup?context=transfer') });
    assert.equal(hiddenTransferLookup.status, 403, 'accounts without inventory view access cannot search transfer machines');
    const hiddenTransfers = await transfers.GET({ url: 'http://localhost/api/transfers' });
    assert.equal(hiddenTransfers.status, 403, 'accounts without inventory view access cannot read transfer details');
    sessionUser = { ...systemActor, isSystemAccount: false, role: 'admin', canViewInventory: true, canEditInventory: false };
    const deniedAssetChange = await inventoryAssetChange.POST(request('/api/inventory/asset-change', { inventoryId: builtinMachine.id, expectedRam: '16GB', expectedStorage: '', ram: '32GB' }));
    assert.equal(deniedAssetChange.status, 403, 'accounts without inventory edit access cannot change machine assets');
    sessionUser = { ...systemActor, isSystemAccount: false, role: 'admin', canViewInventory: false, canEditInventory: false };
    const hiddenInventoryDashboard = await dashboard.GET({ url: 'http://localhost/api/dashboard' });
    assert.equal(hiddenInventoryDashboard.status, 200);
    assert.equal(hiddenInventoryDashboard.body.data.canViewInventory, false);
    assert.equal(hiddenInventoryDashboard.body.data.stats.inStock, 0, 'dashboard should not expose inventory totals without view access');
    assert.equal(hiddenInventoryDashboard.body.data.stats.inStockCost, 0, 'dashboard should not expose inventory cost without view access');
    assert.equal(hiddenInventoryDashboard.body.data.stats.pendingReturnCount, 0, 'dashboard should not expose return tasks without inventory view access');
    sessionUser = systemActor;
    assert.equal(access.canVisit('admin', '/inventory', false), false, 'inventory routes should be hidden without view access');
    assert.equal(access.canVisit('admin', '/', false), true, 'non-inventory routes should remain available without inventory view access');

    const purchaseResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId, productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: 'RTX 4060', storage: '512GB SSD', screen: '2.5K', sn: 'MANUAL-SKU-TEST-0001', purchasePrice: 3000 }],
    }));
    assert.equal(purchaseResponse.status, 201, JSON.stringify(purchaseResponse.body));

    const duplicateSnResponse = await inventoryEdit.POST(request('/api/inventory/edit', {
      inventoryId: builtinMachine.id, expectedSn: 'BUILTIN-SKU-EDITED',
      fields: { sn: 'MANUAL-SKU-TEST-0001', productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020, cpu: 'I5-10210U', ram: '16GB', gpu: '集显', storage: '', screen: '1k', touchScreen: null, purchasePrice: 3000 },
    }));
    assert.equal(duplicateSnResponse.status, 409, 'duplicate machine SN changes should be rejected');

    const stored = db.prepare(`SELECT pi.manualSkuId, pi.skuId, inv.manualSkuId AS inventoryManualSkuId
      FROM purchase_items pi JOIN inventory inv ON inv.purchaseItemId = pi.id WHERE pi.sn = ?`).get('MANUAL-SKU-TEST-0001');
    assert.equal(stored.manualSkuId, manualSkuId);
    assert.equal(stored.inventoryManualSkuId, manualSkuId);
    assert.equal(stored.skuId, null, 'manual entry must not link to a same-name built-in SKU');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory WHERE sn = ?').get('MANUAL-SKU-MISMATCH').count, 0);

    const batchPurchaseResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed', action: 'inbound',
      items: ['MANUAL-SKU-BATCH-0001', 'MANUAL-SKU-BATCH-0002'].map(sn => ({
        manualSkuId, productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020,
        cpu: 'I5-10210U', ram: '16GB', gpu: 'RTX 4060', storage: '512GB SSD', screen: '2.5K', sn, purchasePrice: 3000,
      })),
    }));
    assert.equal(batchPurchaseResponse.status, 201, JSON.stringify(batchPurchaseResponse.body));
    const batchRows = db.prepare(`SELECT pi.manualSkuId, pi.skuId, inventory.manualSkuId AS inventoryManualSkuId
      FROM purchase_items pi JOIN inventory ON inventory.purchaseItemId = pi.id
      WHERE pi.sn IN (?, ?) ORDER BY pi.sn`).all('MANUAL-SKU-BATCH-0001', 'MANUAL-SKU-BATCH-0002');
    assert.equal(batchRows.length, 2, 'batch inbound must create one linked inventory row for each machine');
    assert.equal(batchRows.every(row => row.manualSkuId === manualSkuId && row.inventoryManualSkuId === manualSkuId && row.skuId === null), true,
      'every machine in a batch must keep its separate manual SKU reference');

    db.prepare("UPDATE purchase_items SET createdAt = datetime('now') WHERE sn = ?").run('MANUAL-SKU-TEST-0001');

    const frequentManualResponse = await frequentSkus.GET({ nextUrl: new URL('http://localhost/api/skus/frequent?catalog=manual') });
    assert.equal(frequentManualResponse.status, 200);
    assert.equal(frequentManualResponse.body.data.items.some(item => item.skuId === manualSkuId), true, 'manual SKU usage should appear in the same recent-frequency feature');

    const listResponse = await manualSkus.GET(request('/api/manual-skus?productType=%E7%AC%94%E8%AE%B0%E6%9C%AC%E7%94%B5%E8%84%91'));
    assert.equal(listResponse.body.data.items.length, 1);

    const newModelForKnownBrand = await manualSkus.POST(request('/api/manual-skus', {
      productType: '笔记本电脑', brand: 'ThinkPad', model: 'Manual Only Model', year: 2026,
    }));
    assert.equal(newModelForKnownBrand.status, 201, 'a known brand can receive a new manual-only model');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM skus WHERE brand = ? AND model = ?').get('ThinkPad', 'Manual Only Model').count, 0);

    const gpuSkuResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '显卡', brand: '华硕', model: 'GeForce Test GPU',
    }));
    assert.equal(gpuSkuResponse.status, 201, JSON.stringify(gpuSkuResponse.body));
    const gpuSkuId = gpuSkuResponse.body.data.item.id;
    assert.equal(gpuSkuResponse.body.data.item.productType, '显卡');

    const missingGpuResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId: gpuSkuId, productType: '显卡', brand: '华硕', model: 'GeForce Test GPU',
        sn: 'GPU-SKU-NO-GPU', purchasePrice: 2400 }],
    }));
    assert.equal(missingGpuResponse.status, 400, 'a graphics card cannot be inbounded without its GPU specification');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory WHERE sn = ?').get('GPU-SKU-NO-GPU').count, 0);

    const gpuPurchaseResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId: gpuSkuId, productType: '显卡', brand: '华硕', model: 'GeForce Test GPU',
        cpu: '', ram: '', gpu: 'RTX 4060', storage: '', screen: '', sn: 'GPU-SKU-TEST-0001', purchasePrice: 2400 }],
    }));
    assert.equal(gpuPurchaseResponse.status, 201, JSON.stringify(gpuPurchaseResponse.body));
    const gpuSingleRows = db.prepare(`SELECT pi.manualSkuId, pi.productType AS purchaseType, pi.cpu AS purchaseCpu,
      pi.ram AS purchaseRam, pi.gpu AS purchaseGpu, pi.storage AS purchaseStorage, pi.screen AS purchaseScreen,
      i.productType AS inventoryType, i.cpu AS inventoryCpu, i.ram AS inventoryRam, i.gpu AS inventoryGpu,
      i.storage AS inventoryStorage, i.screen AS inventoryScreen
      FROM purchase_items pi JOIN inventory i ON i.purchaseItemId = pi.id WHERE pi.sn = ?`).get('GPU-SKU-TEST-0001');
    assert.deepEqual(gpuSingleRows, {
      manualSkuId: gpuSkuId, purchaseType: '显卡', purchaseCpu: '', purchaseRam: '', purchaseGpu: 'RTX 4060',
      purchaseStorage: '', purchaseScreen: '', inventoryType: '显卡', inventoryCpu: '', inventoryRam: '',
      inventoryGpu: 'RTX 4060', inventoryStorage: '', inventoryScreen: '',
    }, 'single graphics card inbound must retain type and GPU while leaving computer fields empty');
    assert.deepEqual(JSON.parse(db.prepare('SELECT gpuOptions FROM manual_skus WHERE id = ?').get(gpuSkuId).gpuOptions), ['RTX 4060'],
      'single inbound must add a custom GPU specification to the manual SKU');

    for (const [sn, price] of [
      ['GPU-SKU-NO-PRICE', undefined],
      ['GPU-SKU-ZERO-PRICE', 0],
    ]) {
      const gpuWithoutPaidPrice = await purchaseOrders.POST(request('/api/purchase-orders', {
        supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
        items: [{ manualSkuId: gpuSkuId, productType: '显卡', brand: '华硕', model: 'GeForce Test GPU',
          gpu: 'RTX 4060', sn, ...(price === undefined ? {} : { purchasePrice: price }) }],
      }));
      assert.equal(gpuWithoutPaidPrice.status, 201, JSON.stringify(gpuWithoutPaidPrice.body));
      const storedPrice = db.prepare(`SELECT pi.purchasePrice AS purchasePrice, i.purchasePrice AS inventoryPrice,
        po.totalAmount AS orderTotal FROM purchase_items pi
        JOIN inventory i ON i.purchaseItemId = pi.id
        JOIN purchase_orders po ON po.id = pi.purchaseOrderId
        WHERE pi.sn = ?`).get(sn);
      assert.deepEqual(storedPrice, { purchasePrice: 0, inventoryPrice: 0, orderTotal: 0 },
        'a graphics card with omitted or explicit zero price must be stored as a zero-cost item');
    }

    const invalidGpuPrice = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId: gpuSkuId, productType: '显卡', brand: '华硕', model: 'GeForce Test GPU',
        gpu: 'RTX 4060', sn: 'GPU-SKU-NEGATIVE-PRICE', purchasePrice: -1 }],
    }));
    assert.equal(invalidGpuPrice.status, 400, 'negative graphics card prices remain invalid');

    const missingComputerPrice = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed',
      items: [{ manualSkuId, productType: '笔记本电脑', brand: 'ThinkPad', model: 'X13', year: 2020,
        cpu: 'I5-10210U', ram: '16GB', gpu: '集显', sn: 'LAPTOP-SKU-NO-PRICE' }],
    }));
    assert.equal(missingComputerPrice.status, 400, 'computer prices remain required at inbound');

    const gpuBatchResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed', action: 'inbound',
      items: ['GPU-SKU-BATCH-0001', 'GPU-SKU-BATCH-0002'].map((sn, index) => ({
        manualSkuId: gpuSkuId, productType: '显卡', brand: '华硕', model: 'GeForce Test GPU',
        gpu: index === 0 ? 'RTX 4060' : 'RTX 4070', sn, purchasePrice: 2600,
      })),
    }));
    assert.equal(gpuBatchResponse.status, 201, JSON.stringify(gpuBatchResponse.body));
    const gpuBatchRows = db.prepare(`SELECT pi.manualSkuId, pi.productType AS purchaseType, pi.cpu AS purchaseCpu,
      pi.ram AS purchaseRam, pi.gpu AS purchaseGpu, pi.storage AS purchaseStorage, pi.screen AS purchaseScreen,
      i.productType AS inventoryType, i.cpu AS inventoryCpu, i.ram AS inventoryRam, i.gpu AS inventoryGpu,
      i.storage AS inventoryStorage, i.screen AS inventoryScreen
      FROM purchase_items pi JOIN inventory i ON i.purchaseItemId = pi.id
      WHERE pi.sn IN (?, ?) ORDER BY pi.sn`).all('GPU-SKU-BATCH-0001', 'GPU-SKU-BATCH-0002');
    assert.equal(gpuBatchRows.length, 2, 'batch graphics card inbound must create two machines');
    for (const [index, row] of gpuBatchRows.entries()) {
      const expectedGpu = index === 0 ? 'RTX 4060' : 'RTX 4070';
      assert.deepEqual(row, {
        manualSkuId: gpuSkuId, purchaseType: '显卡', purchaseCpu: '', purchaseRam: '', purchaseGpu: expectedGpu,
        purchaseStorage: '', purchaseScreen: '', inventoryType: '显卡', inventoryCpu: '', inventoryRam: '',
        inventoryGpu: expectedGpu, inventoryStorage: '', inventoryScreen: '',
      }, `batch graphics card ${index + 1} must retain type and GPU without computer fields`);
    }
    const storedGpuOptions = db.prepare('SELECT cpuOptions, ramOptions, gpuOptions, storageOptions, screenOptions FROM manual_skus WHERE id = ?').get(gpuSkuId);
    assert.deepEqual(JSON.parse(storedGpuOptions.gpuOptions), ['RTX 4060', 'RTX 4070'],
      'confirmed batch inbound must retain all distinct graphics card options in the manual SKU');
    for (const field of ['cpuOptions', 'ramOptions', 'storageOptions', 'screenOptions']) {
      assert.deepEqual(JSON.parse(storedGpuOptions[field]), [], `${field} must stay empty for graphics cards`);
    }

    const duplicateGeneratedSnResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'completed', action: 'inbound',
      items: ['SG-20261107-ABC123', 'sg-20261107-abc123'].map(sn => ({
        manualSkuId: gpuSkuId, productType: '显卡', brand: '华硕', model: 'GeForce Test GPU',
        gpu: 'RTX 4060', sn, purchasePrice: 2600,
      })),
    }));
    assert.equal(duplicateGeneratedSnResponse.status, 409, 'SNs edited to differ only by case must be rejected in one order');
    assert.match(duplicateGeneratedSnResponse.body.error.message, /SN 冲突/);
    assert.equal(duplicateGeneratedSnResponse.body.error.details.kind, 'sn_conflicts');
    assert.deepEqual(duplicateGeneratedSnResponse.body.error.details.conflicts.map(conflict => conflict.itemIndex), [0, 1]);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory WHERE lower(sn) = lower(?)").get('SG-20261107-ABC123').count, 0);

    const unsupportedTypeResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '台式机', brand: 'Test', model: 'Unsupported',
    }));
    assert.equal(unsupportedTypeResponse.status, 400, 'only explicitly supported product types should be accepted');

    const pausedSkuResponse = await manualSkus.POST(request('/api/manual-skus', {
      productType: '笔记本电脑', brand: 'ThinkPad', model: 'Paused Manual Model', year: 2024,
    }));
    assert.equal(pausedSkuResponse.status, 201);
    const pausedSkuId = pausedSkuResponse.body.data.item.id;
    const pausedDraftResponse = await purchaseOrders.POST(request('/api/purchase-orders', {
      supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', status: 'draft',
      items: [{ manualSkuId: pausedSkuId, productType: '笔记本电脑', brand: 'ThinkPad', model: 'Paused Manual Model', year: 2024,
        cpu: 'I5-1235U', ram: '16GB', sn: 'MANUAL-SKU-PAUSED-DRAFT', purchasePrice: 3000 }],
    }));
    assert.equal(pausedDraftResponse.status, 201);
    const pausedDetail = await purchaseOrders.GET({ url: `http://localhost/api/purchase-orders?id=${pausedDraftResponse.body.data.id}` });
    const pausedDeleteResponse = await manualSkus.DELETE({ url: `http://localhost/api/manual-skus?id=${pausedSkuId}` });
    assert.equal(pausedDeleteResponse.status, 200);
    const pausedInboundResponse = await purchaseOrders.PATCH(request('/api/purchase-orders', {
      id: pausedDraftResponse.body.data.id, supplierId: 'supplier_manual_sku_test', purchaseDate: '2026-10-27', purchasedBy: '当前用户', action: 'inbound',
      items: pausedDetail.body.data.items,
    }));
    assert.equal(pausedInboundResponse.status, 400, 'a draft cannot be confirmed against a now-hidden manual SKU');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory WHERE sn = ?').get('MANUAL-SKU-PAUSED-DRAFT').count, 0);
    console.log('Manual SKU isolation and optional built-in SKU storage checks passed');
  } finally {
    db.close();
    Module._load = oldLoad;
    const resolvedTemp = path.resolve(tempDir);
    const resolvedRoot = path.resolve(os.tmpdir());
    if (resolvedTemp.startsWith(resolvedRoot + path.sep) && path.basename(resolvedTemp).startsWith('sugrid-manual-sku-')) {
      fs.rmSync(resolvedTemp, { recursive: true, force: true });
    }
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
