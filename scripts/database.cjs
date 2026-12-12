const { randomBytes, scryptSync } = require('node:crypto');
const { normalizeList, formatCPUDisplay, formatGPUDisplay, formatScreenDisplay } = require('./sku-catalog/normalize-options.cjs');
const { mergeManualSKUOptions } = require('./sku-catalog/manual-options.cjs');
const { syncBuiltinSkuCatalog } = require('./builtin-sku-seed.cjs');
function hashPassword(password) { const salt = randomBytes(16); return 'scrypt$16384$8$1$' + salt.toString('base64url') + '$' + scryptSync(password, salt, 64, {N:16384,r:8,p:1}).toString('base64url'); }
function initDatabase(db) {
  // 创建用户表
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      realName TEXT,
      role TEXT NOT NULL DEFAULT 'warehouse_manager',
      status TEXT NOT NULL DEFAULT 'active',
      isSystemAccount INTEGER NOT NULL DEFAULT 0,
      deletedAt TEXT,
      deletedBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    )
  `);

  // 创建供应商表
  db.exec(`
    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      supplierName TEXT UNIQUE NOT NULL,
      contactPerson TEXT,
      contactPhone TEXT,
      address TEXT,
      remark TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  // 创建销售渠道表
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_channels (
      id TEXT PRIMARY KEY,
      channelName TEXT UNIQUE NOT NULL,
      channelType TEXT,
      contactInfo TEXT,
      remark TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      usageCount INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  // 创建 SKU 表
  db.exec(`
    CREATE TABLE IF NOT EXISTS skus (
      id TEXT PRIMARY KEY,
      productType TEXT NOT NULL,
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      year INTEGER,
      cpuOptions TEXT,
      ramOptions TEXT,
      gpuOptions TEXT,
      storageOptions TEXT,
      screenOptions TEXT,
      priceMin REAL,
      priceMax REAL,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  // 创建采购单表
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT PRIMARY KEY,
      purchaseNo TEXT UNIQUE NOT NULL,
      supplierOrderNo TEXT NOT NULL,
      supplierId TEXT NOT NULL,
      supplierName TEXT NOT NULL,
      purchaseDate TEXT NOT NULL,
      warehouseId TEXT NOT NULL DEFAULT 'warehouse_main',
      purchasedBy TEXT NOT NULL,
      totalAmount REAL NOT NULL DEFAULT 0,
      totalQuantity INTEGER NOT NULL DEFAULT 0,
      isInbounded INTEGER NOT NULL DEFAULT 0,
      remark TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (supplierId) REFERENCES suppliers(id),
      FOREIGN KEY (purchasedBy) REFERENCES users(id),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  // 创建采购明细表
  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_items (
      id TEXT PRIMARY KEY,
      purchaseOrderId TEXT NOT NULL,
      productType TEXT NOT NULL,
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      year INTEGER,
      cpu TEXT NOT NULL,
      ram TEXT NOT NULL,
      gpu TEXT,
      storage TEXT NOT NULL,
      screen TEXT NOT NULL,
      sn TEXT NOT NULL,
      purchasePrice REAL NOT NULL,
      remark TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (purchaseOrderId) REFERENCES purchase_orders(id) ON DELETE CASCADE
    )
  `);

  // 创建索引：采购明细的 SN
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_purchase_items_sn ON purchase_items(sn)
  `);

  // 创建库存表
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventory (
      id TEXT PRIMARY KEY,
      purchaseOrderId TEXT NOT NULL,
      purchaseItemId TEXT NOT NULL,
      warehouseId TEXT NOT NULL DEFAULT 'warehouse_main',
      sn TEXT UNIQUE NOT NULL,
      productType TEXT NOT NULL,
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      year INTEGER,
      cpu TEXT NOT NULL,
      ram TEXT NOT NULL,
      gpu TEXT,
      storage TEXT NOT NULL,
      screen TEXT NOT NULL,
      purchasePrice REAL NOT NULL,
      supplierId TEXT NOT NULL,
      supplierName TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_stock',
      inboundDate TEXT NOT NULL,
      soldDate TEXT,
      sellingPrice REAL,
      saleChannel TEXT,
      saleOrderNo TEXT,
      profit REAL,
      rentalRecordId TEXT,
      remark TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (purchaseOrderId) REFERENCES purchase_orders(id),
      FOREIGN KEY (purchaseItemId) REFERENCES purchase_items(id),
      FOREIGN KEY (supplierId) REFERENCES suppliers(id)
    )
  `);

  // 创建索引：库存的 SN
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_sn ON inventory(sn)
  `);

  // 创建索引：库存状态和删除标记（用于快速筛选）
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_inventory_status ON inventory(status, deleted)
  `);

  // 创建销售记录表
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_records (
      id TEXT PRIMARY KEY,
      recordNo TEXT UNIQUE NOT NULL,
      saleChannel TEXT NOT NULL,
      saleOrderNo TEXT NOT NULL,
      saleDate TEXT NOT NULL,
      items TEXT NOT NULL,
      totalQuantity INTEGER NOT NULL,
      totalCost REAL NOT NULL,
      totalAmount REAL NOT NULL,
      totalProfit REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      cancelledAt TEXT,
      cancelledBy TEXT,
      cancelReason TEXT,
      remark TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  // 创建租赁记录表
  db.exec(`
    CREATE TABLE IF NOT EXISTS rental_records (
      id TEXT PRIMARY KEY,
      rentalNo TEXT UNIQUE NOT NULL,
      inventoryId TEXT NOT NULL,
      sn TEXT NOT NULL,
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      config TEXT NOT NULL,
      purchasePrice REAL NOT NULL,
      customerName TEXT NOT NULL,
      customerPhone TEXT NOT NULL,
      customerAddress TEXT NOT NULL,
      rentalStartDate TEXT NOT NULL,
      rentalEndDate TEXT NOT NULL,
      rentalType TEXT NOT NULL,
      rentalUnitPrice REAL NOT NULL,
      rentalDuration INTEGER NOT NULL,
      rentalTotalPrice REAL NOT NULL,
      deposit REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'renting',
      returnDate TEXT,
      returnType TEXT,
      sellingPrice REAL,
      priceDifference REAL,
      saleChannel TEXT,
      saleOrderNo TEXT,
      salesRecordId TEXT,
      remark TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (inventoryId) REFERENCES inventory(id),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  // 创建客户售后记录表
  db.exec(`
    CREATE TABLE IF NOT EXISTS after_sale_records (
      id TEXT PRIMARY KEY,
      afterSaleNo TEXT UNIQUE NOT NULL,
      inventoryId TEXT NOT NULL,
      sn TEXT NOT NULL,
      salesRecordId TEXT,
      saleOrderNo TEXT,
      customerName TEXT NOT NULL,
      customerPhone TEXT NOT NULL,
      issueType TEXT NOT NULL,
      issueDescription TEXT,
      resolutionType TEXT NOT NULL,
      replacementInventoryId TEXT,
      status TEXT NOT NULL DEFAULT 'processing',
      refundAmount REAL NOT NULL DEFAULT 0,
      resolutionNote TEXT,
      resolvedAt TEXT,
      receivedAt TEXT,
      receivedBy TEXT,
      receivedCondition TEXT,
      receivedNote TEXT,
      returnTrackingNo TEXT,
      processingAt TEXT,
      processingBy TEXT,
      processingNote TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (inventoryId) REFERENCES inventory(id),
      FOREIGN KEY (salesRecordId) REFERENCES sales_records(id),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_rental_records_inventory ON rental_records(inventoryId, status, deleted);
    CREATE INDEX IF NOT EXISTS idx_rental_records_status ON rental_records(status, deleted, createdAt);
    CREATE INDEX IF NOT EXISTS idx_after_sale_inventory ON after_sale_records(inventoryId, status, deleted);
    CREATE INDEX IF NOT EXISTS idx_after_sale_status ON after_sale_records(status, deleted, createdAt);
    CREATE INDEX IF NOT EXISTS idx_after_sale_sn ON after_sale_records(sn);
  `);

  // 创建退货单表
  db.exec(`
    CREATE TABLE IF NOT EXISTS return_orders (
      id TEXT PRIMARY KEY,
      returnNo TEXT UNIQUE NOT NULL,
      items TEXT NOT NULL,
      purchaseOrderId TEXT NOT NULL,
      purchaseOrderNo TEXT NOT NULL,
      supplierId TEXT NOT NULL,
      supplierName TEXT NOT NULL,
      returnReason TEXT NOT NULL,
      returnDescription TEXT,
      refundAmount REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'returning',
      completedAt TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (purchaseOrderId) REFERENCES purchase_orders(id),
      FOREIGN KEY (supplierId) REFERENCES suppliers(id),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  // 创建标签模板表
  db.exec(`
    CREATE TABLE IF NOT EXISTS label_templates (
      id TEXT PRIMARY KEY,
      templateName TEXT UNIQUE NOT NULL,
      templateType TEXT NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      orientation TEXT NOT NULL DEFAULT 'portrait',
      fields TEXT NOT NULL,
      isDefault INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    )
  `);

  console.log('✅ 数据库表结构初始化完成');

  // 表结构迁移：补充后加的列（已存在则忽略）
  const migrations = [
    ['skus', 'ALTER TABLE skus ADD COLUMN year INTEGER'],
    ['purchase_items', 'ALTER TABLE purchase_items ADD COLUMN year INTEGER'],
    ['inventory', 'ALTER TABLE inventory ADD COLUMN year INTEGER'],
    ['purchase_items', 'ALTER TABLE purchase_items ADD COLUMN touchScreen INTEGER'],
    ['purchase_items', 'ALTER TABLE purchase_items ADD COLUMN skuRemark TEXT'],
    ['after_sale_records', 'ALTER TABLE after_sale_records ADD COLUMN replacementInventoryId TEXT'],
    ['purchase_items', 'ALTER TABLE purchase_items ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0'],
    ['inventory', 'ALTER TABLE inventory ADD COLUMN touchScreen INTEGER'],
    ['inventory', 'ALTER TABLE inventory ADD COLUMN skuRemark TEXT'],
    ['sales_records', 'ALTER TABLE sales_records ADD COLUMN trackingNo TEXT'],
    // Multi-warehouse and authentication fields.  The default keeps old and
    // new inventory writes assigned to the bootstrap warehouse.
    ['inventory', "ALTER TABLE inventory ADD COLUMN warehouseId TEXT DEFAULT 'warehouse_main'"],
    ['sales_records', "ALTER TABLE sales_records ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'"],
    ['sales_records', 'ALTER TABLE sales_records ADD COLUMN cancelledAt TEXT'],
    ['sales_records', 'ALTER TABLE sales_records ADD COLUMN cancelledBy TEXT'],
    ['sales_records', 'ALTER TABLE sales_records ADD COLUMN cancelReason TEXT'],
    ['after_sale_records', 'ALTER TABLE after_sale_records ADD COLUMN receivedAt TEXT'],
    ['after_sale_records', 'ALTER TABLE after_sale_records ADD COLUMN receivedBy TEXT'],
    ['after_sale_records', 'ALTER TABLE after_sale_records ADD COLUMN receivedCondition TEXT'],
    ['after_sale_records', 'ALTER TABLE after_sale_records ADD COLUMN receivedNote TEXT'],
  ];
  for (const [table, sql] of migrations) {
    const column = sql.match(/ADD COLUMN (\w+)/i)[1];
    if (!db.pragma('table_info(' + table + ')').some(row => row.name === column)) db.exec(sql);
  }

  // The remainder of the schema is intentionally expressed as CREATE IF NOT
  // EXISTS plus small, explicit updates.  This makes importing an existing
  // database safe: no table is dropped and every migration can be run again.
  db.exec(`
    CREATE TABLE IF NOT EXISTS warehouses (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      warehouseCode TEXT,
      warehouseName TEXT,
      address TEXT,
      remark TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      isDefault INTEGER NOT NULL DEFAULT 0,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_warehouses_code ON warehouses(code);
    CREATE INDEX IF NOT EXISTS idx_warehouses_status ON warehouses(status, isDefault);

    CREATE TABLE IF NOT EXISTS user_warehouses (
      userId TEXT NOT NULL,
      warehouseId TEXT NOT NULL,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      PRIMARY KEY (userId, warehouseId),
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (warehouseId) REFERENCES warehouses(id) ON DELETE CASCADE,
      FOREIGN KEY (createdBy) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_warehouses_warehouse ON user_warehouses(warehouseId, userId);

    CREATE TABLE IF NOT EXISTS transfers (
      id TEXT PRIMARY KEY,
      transferNo TEXT UNIQUE NOT NULL,
      sourceWarehouseId TEXT NOT NULL,
      targetWarehouseId TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      remark TEXT,
      createdBy TEXT NOT NULL,
      approvedBy TEXT,
      approvedAt TEXT,
      completedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (sourceWarehouseId) REFERENCES warehouses(id),
      FOREIGN KEY (targetWarehouseId) REFERENCES warehouses(id),
      FOREIGN KEY (createdBy) REFERENCES users(id),
      FOREIGN KEY (approvedBy) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_transfers_status ON transfers(status, createdAt);
    CREATE INDEX IF NOT EXISTS idx_transfers_warehouses ON transfers(sourceWarehouseId, targetWarehouseId);

    CREATE TABLE IF NOT EXISTS transfer_items (
      id TEXT PRIMARY KEY,
      transferId TEXT NOT NULL,
      inventoryId TEXT NOT NULL,
      sn TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      remark TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (transferId) REFERENCES transfers(id) ON DELETE CASCADE,
      FOREIGN KEY (inventoryId) REFERENCES inventory(id)
    );
    CREATE INDEX IF NOT EXISTS idx_transfer_items_transfer ON transfer_items(transferId, status);
    CREATE INDEX IF NOT EXISTS idx_transfer_items_inventory ON transfer_items(inventoryId);

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id TEXT PRIMARY KEY,
      inventoryId TEXT NOT NULL,
      warehouseId TEXT,
      fromWarehouseId TEXT,
      toWarehouseId TEXT,
      movementType TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      referenceType TEXT,
      referenceId TEXT,
      actorId TEXT,
      note TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (inventoryId) REFERENCES inventory(id),
      FOREIGN KEY (warehouseId) REFERENCES warehouses(id),
      FOREIGN KEY (fromWarehouseId) REFERENCES warehouses(id),
      FOREIGN KEY (toWarehouseId) REFERENCES warehouses(id),
      FOREIGN KEY (actorId) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_inventory_movements_inventory ON inventory_movements(inventoryId, createdAt);
    CREATE INDEX IF NOT EXISTS idx_inventory_movements_reference ON inventory_movements(referenceType, referenceId);

    CREATE TABLE IF NOT EXISTS after_sale_stock (
      id TEXT PRIMARY KEY,
      afterSaleId TEXT NOT NULL,
      afterSaleRecordId TEXT,
      inventoryId TEXT NOT NULL,
      stockStatus TEXT NOT NULL DEFAULT 'awaiting_receipt',
      receivedAt TEXT,
      receivedBy TEXT,
      condition TEXT,
      note TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (afterSaleId) REFERENCES after_sale_records(id) ON DELETE CASCADE,
      FOREIGN KEY (afterSaleRecordId) REFERENCES after_sale_records(id) ON DELETE CASCADE,
      FOREIGN KEY (inventoryId) REFERENCES inventory(id),
      FOREIGN KEY (receivedBy) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_after_sale_stock_record ON after_sale_stock(afterSaleId);
    CREATE INDEX IF NOT EXISTS idx_after_sale_stock_inventory ON after_sale_stock(inventoryId, stockStatus);

    CREATE TABLE IF NOT EXISTS sales_record_items (
      id TEXT PRIMARY KEY,
      salesRecordId TEXT NOT NULL,
      saleRecordId TEXT,
      inventoryId TEXT NOT NULL,
      sn TEXT NOT NULL,
      purchasePrice REAL NOT NULL DEFAULT 0,
      sellingPrice REAL NOT NULL DEFAULT 0,
      profit REAL NOT NULL DEFAULT 0,
      remark TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (salesRecordId) REFERENCES sales_records(id) ON DELETE CASCADE,
      FOREIGN KEY (saleRecordId) REFERENCES sales_records(id) ON DELETE CASCADE,
      FOREIGN KEY (inventoryId) REFERENCES inventory(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sales_record_items_record ON sales_record_items(salesRecordId);
    CREATE INDEX IF NOT EXISTS idx_sales_record_items_inventory ON sales_record_items(inventoryId);

    CREATE TABLE IF NOT EXISTS return_receipts (
      id TEXT PRIMARY KEY,
      receiptNo TEXT UNIQUE NOT NULL,
      returnOrderId TEXT,
      returnId TEXT,
      inventoryId TEXT,
      sn TEXT,
      status TEXT NOT NULL DEFAULT 'received',
      receivedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      receivedBy TEXT,
      condition TEXT,
      note TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (returnOrderId) REFERENCES return_orders(id),
      FOREIGN KEY (returnId) REFERENCES return_orders(id),
      FOREIGN KEY (inventoryId) REFERENCES inventory(id),
      FOREIGN KEY (receivedBy) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_return_receipts_order ON return_receipts(returnOrderId, status);
    CREATE INDEX IF NOT EXISTS idx_return_receipts_inventory ON return_receipts(inventoryId);

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      tokenHash TEXT UNIQUE NOT NULL,
      expiresAt TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      lastSeenAt TEXT,
      revokedAt TEXT,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(userId, expiresAt);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expiresAt, revokedAt);
  `);

  // Ensure a deterministic default warehouse exists and all historical stock
  // points to it.  INSERT OR IGNORE keeps an administrator's custom name.
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  db.prepare(`
    INSERT OR IGNORE INTO warehouses
      (id, code, name, warehouseCode, warehouseName, status, isDefault, createdAt, updatedAt)
    VALUES ('warehouse_main', 'MAIN', '总仓', 'MAIN', '总仓', 'active', 1, ?, ?)
  `).run(now, now);
  db.prepare(`
    UPDATE warehouses SET isDefault = CASE WHEN id = 'warehouse_main' THEN 1 ELSE isDefault END
    WHERE id = 'warehouse_main'
  `).run();
  db.prepare("UPDATE inventory SET warehouseId = 'warehouse_main' WHERE warehouseId IS NULL OR TRIM(warehouseId) = ''").run();
  applyVersionedMigrations(db);

}

/**
 * 插入初始数据
 */
function seedDatabase(db) {
  db.transaction(() => {
    const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get();
    if (userCount.count > 0) {
      console.log('⚠️  数据库已有数据，跳过初始化数据插入');
      return;
    }

    const userId = 'user_' + Date.now();
    db.prepare(`
      INSERT INTO users (id, username, password, realName, role, status, isSystemAccount)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(userId, 'admin', hashPassword('admin123'), '系统管理员', 'admin', 'active');
    db.prepare(`
      INSERT OR IGNORE INTO user_warehouses (userId, warehouseId)
      VALUES (?, 'warehouse_main')
    `).run(userId);

    console.log('✅ 初始数据插入完成');
  }).immediate();
}

function applyVersionedMigrations(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, appliedAt TEXT NOT NULL DEFAULT (datetime('now')))`);
  const migrate = (version, name, run) => {
    db.transaction(() => {
      if (db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(version)) return;
      run();
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(version, name);
    }).immediate();
  };
  const migrateWithoutForeignKeys = (version, name, run) => {
    if (db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(version)) return;
    const foreignKeys = db.pragma('foreign_keys', { simple: true });
    const legacyAlterTable = db.pragma('legacy_alter_table', { simple: true });
    db.pragma('foreign_keys = OFF');
    db.pragma('legacy_alter_table = ON');
    try {
      db.transaction(() => {
        run();
        db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(version, name);
      })();
    } finally {
      db.pragma(`legacy_alter_table = ${legacyAlterTable ? 'ON' : 'OFF'}`);
      db.pragma(`foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
    }
  };
  const add = (table, name, definition) => {
    if (!db.pragma('table_info(' + table + ')').some(row => row.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  };
  migrate(1, 'multiwarehouse lifecycle and immutable business snapshots', () => {
    for (const [table, column, definition] of [
      ['inventory_movements', 'sn', 'TEXT'], ['inventory_movements', 'snapshot', 'TEXT'],
      ['inventory_movements', 'statusFrom', 'TEXT'], ['inventory_movements', 'statusTo', 'TEXT'],
      ['sales_record_items', 'warehouseId', 'TEXT'], ['sales_record_items', 'snapshot', 'TEXT'],
      ['sales_record_items', 'afterSaleId', 'TEXT'], ['sales_record_items', 'itemType', "TEXT NOT NULL DEFAULT 'sale'"],
      ['sales_record_items', 'originalInventoryId', 'TEXT'], ['return_receipts', 'salesRecordId', 'TEXT'],
      ['return_receipts', 'warehouseId', 'TEXT'], ['return_receipts', 'purchasePrice', 'REAL'],
      ['return_receipts', 'reason', 'TEXT'], ['return_receipts', 'snapshot', 'TEXT']
    ]) add(table, column, definition);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_movements_type_time ON inventory_movements(movementType, createdAt);
      CREATE INDEX IF NOT EXISTS idx_movements_actor_time ON inventory_movements(actorId, createdAt);
      CREATE INDEX IF NOT EXISTS idx_inventory_warehouse_status ON inventory(warehouseId,status,deleted);
      CREATE INDEX IF NOT EXISTS idx_after_sale_stock_received ON after_sale_stock(stockStatus,receivedAt);
      CREATE INDEX IF NOT EXISTS idx_receipts_sales ON return_receipts(salesRecordId);
      CREATE TRIGGER IF NOT EXISTS movement_snapshot AFTER INSERT ON inventory_movements BEGIN
        UPDATE inventory_movements SET sn = COALESCE(NEW.sn,(SELECT sn FROM inventory WHERE id = NEW.inventoryId)),
          statusTo = COALESCE(NEW.statusTo,(SELECT status FROM inventory WHERE id = NEW.inventoryId)),
          snapshot = COALESCE(NEW.snapshot,(SELECT json_object('sn',sn,'brand',brand,'model',model,'year',year,'cpu',cpu,'ram',ram,'storage',storage,'gpu',gpu,'purchasePrice',purchasePrice,'sellingPrice',sellingPrice,'status',status,'warehouseId',warehouseId) FROM inventory WHERE id = NEW.inventoryId))
        WHERE id = NEW.id;
      END;`);
    const machines = db.prepare('SELECT * FROM inventory WHERE deleted = 0').all();
    const opening = db.prepare(`INSERT OR IGNORE INTO inventory_movements (id, inventoryId, warehouseId, toWarehouseId, movementType, referenceType, referenceId, actorId, note, createdAt) VALUES (?, ?, ?, ?, 'opening_balance', 'migration', ?, ?, '历史库存初始化；当前快照', ?)`);
    const historical = db.prepare(`INSERT OR IGNORE INTO inventory_movements (id, inventoryId, warehouseId, movementType, referenceType, referenceId, actorId, note, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const item of machines) {
      const purchase = db.prepare('SELECT createdBy FROM purchase_orders WHERE id = ?').get(item.purchaseOrderId);
      const actor = purchase?.createdBy || null;
      opening.run('opening_' + item.id, item.id, item.warehouseId, item.warehouseId, item.purchaseOrderId, actor, item.createdAt);
      historical.run('historical_purchase_' + item.id, item.id, item.warehouseId, 'purchase_in', 'purchase_order', item.purchaseOrderId, actor, '由原采购单补写的历史事件', item.inboundDate || item.createdAt);
    }
    for (const sale of db.prepare('SELECT * FROM sales_records').all()) {
      let items = []; try { items = JSON.parse(sale.items); } catch { continue; }
      for (const line of items) {
        const item = db.prepare('SELECT * FROM inventory WHERE id = ? OR sn = ? LIMIT 1').get(line.inventoryId || line.id || '', line.sn || '');
        if (!item) continue;
        if (!db.prepare('SELECT id FROM sales_record_items WHERE salesRecordId = ? AND inventoryId = ?').get(sale.id,item.id)) {
          db.prepare('INSERT INTO sales_record_items (id,salesRecordId,saleRecordId,inventoryId,sn,purchasePrice,sellingPrice,profit,warehouseId,snapshot,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('historical_sale_item_' + sale.id + '_' + item.id, sale.id, sale.id, item.id, item.sn, line.purchasePrice ?? item.purchasePrice, line.sellingPrice ?? item.sellingPrice ?? 0, line.profit ?? 0, item.warehouseId, JSON.stringify(line), sale.createdAt);
        }
        historical.run('historical_sale_' + sale.id + '_' + item.id,item.id,item.warehouseId,'sale','sales_record',sale.id,sale.createdBy,'由原销售单补写的历史事件',sale.createdAt);
      }
    }
    db.exec(`UPDATE inventory_movements SET sn = (SELECT sn FROM inventory WHERE id = inventoryId), snapshot = (SELECT json_object('sn',sn,'brand',brand,'model',model,'year',year,'status',status,'warehouseId',warehouseId,'purchasePrice',purchasePrice) FROM inventory WHERE id = inventoryId) WHERE snapshot IS NULL;
      UPDATE sales_record_items SET warehouseId = (SELECT warehouseId FROM inventory WHERE id = inventoryId), snapshot = (SELECT json_object('sn',sn,'brand',brand,'model',model,'year',year,'cpu',cpu,'ram',ram,'storage',storage) FROM inventory WHERE id = inventoryId) WHERE snapshot IS NULL;
      INSERT OR IGNORE INTO user_warehouses(userId,warehouseId) SELECT id,'warehouse_main' FROM users WHERE role = 'admin';`);
    for (const user of db.prepare("SELECT id,password FROM users WHERE password NOT LIKE 'scrypt$%'").all()) {
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashPassword(user.password),user.id);
    }
  });
  migrate(2, 'canonical password encoding and transfer reservations', () => {
    for (const user of db.prepare('SELECT id,password FROM users').all()) {
      const parts = user.password.split('$');
      if (parts.length === 6 && /^[a-f0-9]{32}$/.test(parts[4]) && /^[a-f0-9]{128}$/.test(parts[5])) {
        parts[4] = Buffer.from(parts[4],'utf8').toString('base64url');
        parts[5] = Buffer.from(parts[5],'hex').toString('base64url');
        db.prepare('UPDATE users SET password = ? WHERE id = ?').run(parts.join('$'),user.id);
      }
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS prevent_stock_use_during_transfer BEFORE UPDATE OF status ON inventory
      WHEN OLD.status = 'in_stock' AND NEW.status != 'in_stock' AND EXISTS (
        SELECT 1 FROM transfer_items ti JOIN transfers t ON t.id = ti.transferId
        WHERE ti.inventoryId = OLD.id AND t.status IN ('pending','approved','in_transit'))
      BEGIN SELECT RAISE(ABORT, '该机器有进行中的调拨申请，请先处理或取消调拨'); END;`);
  });
  migrate(3, 'restrict legacy roles to supported permissions', () => {
    db.prepare("UPDATE users SET role = 'warehouse_manager' WHERE role NOT IN ('admin','warehouse_manager','viewer')").run();
    db.prepare("INSERT OR IGNORE INTO user_warehouses(userId,warehouseId) SELECT id,'warehouse_main' FROM users WHERE role = 'admin'").run();
  });
  migrate(4, 'custom inventory status and operational eligibility', () => {
    add('inventory', 'currentStatusRecordId', 'TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS inventory_status_definitions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        color TEXT NOT NULL DEFAULT '#2563eb', allowStockOperations INTEGER NOT NULL DEFAULT 0,
        isActive INTEGER NOT NULL DEFAULT 1, createdBy TEXT, updatedBy TEXT,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inventory_status_records (
        id TEXT PRIMARY KEY, inventoryId TEXT NOT NULL REFERENCES inventory(id),
        definitionId TEXT NOT NULL REFERENCES inventory_status_definitions(id),
        definitionSnapshot TEXT NOT NULL, reason TEXT NOT NULL, location TEXT NOT NULL,
        responsiblePerson TEXT NOT NULL, expectedReturnDate TEXT, remark TEXT,
        warehouseId TEXT NOT NULL, createdBy TEXT NOT NULL, createdAt TEXT NOT NULL,
        closedAt TEXT, closedBy TEXT, resultNote TEXT, closingReferenceType TEXT, closingReferenceId TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_status_record_active ON inventory_status_records(inventoryId) WHERE closedAt IS NULL;
      CREATE INDEX IF NOT EXISTS idx_status_record_definition ON inventory_status_records(definitionId, closedAt);
      CREATE INDEX IF NOT EXISTS idx_inventory_current_status ON inventory(currentStatusRecordId);
      DROP TRIGGER IF EXISTS prevent_stock_use_during_transfer;
      CREATE TRIGGER prevent_stock_use_during_transfer BEFORE UPDATE OF status ON inventory
      WHEN OLD.status IN ('in_stock','custom') AND NEW.status != OLD.status AND EXISTS (
        SELECT 1 FROM transfer_items ti JOIN transfers t ON t.id = ti.transferId
        WHERE ti.inventoryId = OLD.id AND t.status IN ('pending','approved','in_transit'))
      BEGIN SELECT RAISE(ABORT, '该机器有进行中的调拨申请，请先处理或取消调拨'); END;
    `);
  });
  migrate(5, 'account login events and session device metadata', () => {
    add('sessions', 'browser', 'TEXT');
    add('sessions', 'os', 'TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS login_events (
        id TEXT PRIMARY KEY,
        userId TEXT REFERENCES users(id) ON DELETE SET NULL,
        username TEXT NOT NULL,
        result TEXT NOT NULL,
        browser TEXT,
        os TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_login_events_user_time ON login_events(userId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_login_events_result_time ON login_events(result, createdAt DESC);
    `);
  });
  migrate(6, 'protected system account and retained account deletion', () => {
    add('users', 'isSystemAccount', 'INTEGER NOT NULL DEFAULT 0');
    add('users', 'deletedAt', 'TEXT');
    add('users', 'deletedBy', 'TEXT');
    db.prepare("UPDATE users SET isSystemAccount = 1 WHERE username = 'admin' COLLATE NOCASE AND role = 'admin' AND status <> 'deleted'").run();
    db.exec('CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, createdAt DESC)');
  });
  migrate(7, 'group Redmi SKUs under Xiaomi brand', () => {
    db.prepare("UPDATE skus SET brand = '小米' WHERE lower(trim(brand)) = 'redmi' OR trim(brand) = '红米'").run();
  });
  migrate(8, 'track purchase SKU selections by entering user', () => {
    add('purchase_items', 'skuId', 'TEXT');
    add('purchase_items', 'recordedBy', 'TEXT');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_purchase_items_recorded_sku
      ON purchase_items(recordedBy, skuId, deleted);
    `);
  });
  migrate(9, 'separate manually maintained SKU catalog', () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS manual_skus (
        id TEXT PRIMARY KEY,
        productType TEXT NOT NULL,
        brand TEXT NOT NULL,
        model TEXT NOT NULL,
        year INTEGER,
        isActive INTEGER NOT NULL DEFAULT 1,
        deleted INTEGER NOT NULL DEFAULT 0,
        createdBy TEXT,
        updatedBy TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (createdBy) REFERENCES users(id),
        FOREIGN KEY (updatedBy) REFERENCES users(id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_manual_skus_identity
        ON manual_skus(productType, lower(trim(brand)), lower(trim(model)), COALESCE(year, 0))
        WHERE deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_manual_skus_active
        ON manual_skus(isActive, productType, brand, model)
        WHERE deleted = 0;
    `);
    add('purchase_items', 'manualSkuId', 'TEXT REFERENCES manual_skus(id)');
    add('inventory', 'manualSkuId', 'TEXT REFERENCES manual_skus(id)');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_purchase_items_manual_sku
        ON purchase_items(manualSkuId, deleted);
      CREATE INDEX IF NOT EXISTS idx_inventory_manual_sku
        ON inventory(manualSkuId, deleted);
    `);
  });
  migrate(10, 'normalize built-in SKU option labels', () => {
    const rows = db.prepare('SELECT id, cpuOptions, gpuOptions, screenOptions FROM skus').all();
    const update = db.prepare(`
      UPDATE skus
      SET cpuOptions = ?, gpuOptions = ?, screenOptions = ?, updatedAt = ?
      WHERE id = ?
    `);
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    let changed = 0;
    let skippedFields = 0;
    const normalizeOptions = (value, formatter) => {
      if (value === null || value === '') return value;
      try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
          skippedFields++;
          return value;
        }
        return JSON.stringify(normalizeList(parsed, (option) => {
          const normalized = formatter(option);
          return normalized === '规格待核实' && option.trim() !== '规格待核实'
            ? option
            : normalized;
        }));
      } catch {
        skippedFields++;
        return value;
      }
    };
    for (const row of rows) {
      // Leave an unreadable field intact while still upgrading valid fields.
      const normalizedCPU = normalizeOptions(row.cpuOptions, formatCPUDisplay);
      const normalizedGPU = normalizeOptions(row.gpuOptions, formatGPUDisplay);
      const normalizedScreen = normalizeOptions(row.screenOptions, formatScreenDisplay);
      if (normalizedCPU !== row.cpuOptions || normalizedGPU !== row.gpuOptions ||
          normalizedScreen !== row.screenOptions) {
        update.run(normalizedCPU, normalizedGPU, normalizedScreen, now, row.id);
        changed++;
      }
    }
    console.log(`SKU 配置格式升级：已清洗 ${changed} 条型号记录；保留 ${skippedFields} 个异常字段供核查`);
  });
  migrate(11, 'system data management audit and inventory deletion metadata', () => {
    add('inventory', 'deletedAt', 'TEXT');
    add('inventory', 'deletedBy', 'TEXT');
    add('inventory', 'deletionReason', 'TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS data_management_audit (
        id TEXT PRIMARY KEY,
        actorId TEXT NOT NULL,
        action TEXT NOT NULL,
        resource TEXT NOT NULL,
        recordId TEXT,
        recordCount INTEGER NOT NULL DEFAULT 0,
        fileName TEXT,
        fileSha256 TEXT,
        summary TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (actorId) REFERENCES users(id)
      );
      CREATE INDEX IF NOT EXISTS idx_data_management_audit_time
        ON data_management_audit(createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_data_management_audit_resource
        ON data_management_audit(resource, action, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_inventory_deleted_time
        ON inventory(deleted, deletedAt);
    `);
  });
  migrate(12, 'stable ids for user warehouse permissions', () => {
    if (!db.pragma('table_info(user_warehouses)').some(row => row.name === 'id')) {
      db.exec('ALTER TABLE user_warehouses ADD COLUMN id TEXT');
      const rows = db.prepare('SELECT userId, warehouseId FROM user_warehouses WHERE id IS NULL').all();
      const update = db.prepare('UPDATE user_warehouses SET id = ? WHERE userId = ? AND warehouseId = ?');
      for (const row of rows) update.run('uw_' + Buffer.from(row.userId + '|' + row.warehouseId).toString('base64url'), row.userId, row.warehouseId);
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_user_warehouses_id ON user_warehouses(id);
      CREATE TRIGGER IF NOT EXISTS user_warehouses_assign_id AFTER INSERT ON user_warehouses
      WHEN NEW.id IS NULL
      BEGIN
        UPDATE user_warehouses SET id = 'uw_' || hex(NEW.userId || '|' || NEW.warehouseId)
        WHERE userId = NEW.userId AND warehouseId = NEW.warehouseId AND id IS NULL;
      END;
    `);
  });
  migrate(13, 'group multiple rental machines under one rental order', () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS rental_orders (
        id TEXT PRIMARY KEY,
        rentalNo TEXT NOT NULL UNIQUE,
        customerName TEXT NOT NULL,
        customerPhone TEXT NOT NULL,
        customerAddress TEXT NOT NULL,
        rentalStartDate TEXT NOT NULL,
        rentalEndDate TEXT NOT NULL,
        rentalType TEXT NOT NULL,
        remark TEXT,
        createdBy TEXT NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (createdBy) REFERENCES users(id)
      );
    `);
    add('rental_records', 'rentalOrderId', 'TEXT REFERENCES rental_orders(id)');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_rental_orders_created ON rental_orders(createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_rental_records_order ON rental_records(rentalOrderId, createdAt);
    `);
    const legacy = db.prepare('SELECT * FROM rental_records WHERE rentalOrderId IS NULL').all();
    const insertOrder = db.prepare(`INSERT OR IGNORE INTO rental_orders
      (id,rentalNo,customerName,customerPhone,customerAddress,rentalStartDate,rentalEndDate,rentalType,remark,createdBy,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    const linkRental = db.prepare('UPDATE rental_records SET rentalOrderId = ? WHERE id = ? AND rentalOrderId IS NULL');
    for (const row of legacy) {
      const orderId = 'rental_order_' + row.id;
      insertOrder.run(orderId,row.rentalNo,row.customerName,row.customerPhone,row.customerAddress,row.rentalStartDate,row.rentalEndDate,row.rentalType,row.remark,row.createdBy,row.createdAt,row.updatedAt);
      linkRental.run(orderId,row.id);
    }
  });
  migrate(14, 'per-account inventory access and machine profile audit', () => {
    add('users', 'canViewInventory', 'INTEGER NOT NULL DEFAULT 1');
    add('users', 'canEditInventory', 'INTEGER NOT NULL DEFAULT 0');
    db.prepare("UPDATE users SET canEditInventory = 1 WHERE role = 'admin' AND isSystemAccount = 0").run();
    db.exec(`
      CREATE TABLE IF NOT EXISTS inventory_edit_logs (
        id TEXT PRIMARY KEY,
        inventoryId TEXT NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
        actorId TEXT NOT NULL REFERENCES users(id),
        beforeData TEXT NOT NULL,
        afterData TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_inventory_edit_logs_machine_time
        ON inventory_edit_logs(inventoryId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_inventory_edit_logs_actor_time
        ON inventory_edit_logs(actorId, createdAt DESC);
    `);
  });
  migrate(15, 'standardize built-in SKU RAM options', () => {
    const options = JSON.stringify(['8GB', '16GB', '24GB', '32GB']);
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    db.prepare(`
      UPDATE skus
      SET ramOptions = ?, updatedAt = ?
      WHERE id GLOB 'builtin_sku_*'
        AND COALESCE(ramOptions, '') <> ?
    `).run(options, now, options);
  });
  migrateWithoutForeignKeys(16, 'release inventory-purged purchase SNs while preserving purchase history', () => {
    const purchaseItemColumns = db.pragma('table_info(purchase_items)').map(column => column.name);
    const hasItemNumber = purchaseItemColumns.includes('itemNumber');
    const uniqueSnIndex = db.pragma('index_list(purchase_items)').some(index => {
      if (!index.unique || index.origin === 'pk') return false;
      const safeName = String(index.name).replaceAll('"', '""');
      const columns = db.pragma(`index_info("${safeName}")`);
      return columns.length === 1 && columns[0].name === 'sn';
    });

    if (uniqueSnIndex) {
      const columns = [
        'id', 'purchaseOrderId', 'productType', 'brand', 'model', 'year', 'cpu', 'ram', 'gpu',
        'storage', 'screen', ...(purchaseItemColumns.includes('color') ? ['color'] : []), 'sn', ...(hasItemNumber ? ['itemNumber'] : []), 'purchasePrice', 'remark', 'deleted', 'createdAt', 'touchScreen',
        'skuRemark', 'skuId', 'recordedBy', 'manualSkuId',
      ];
      db.exec(`
        ALTER TABLE purchase_items RENAME TO purchase_items_before_sn_release;
        CREATE TABLE purchase_items (
          id TEXT PRIMARY KEY,
          purchaseOrderId TEXT NOT NULL,
          productType TEXT NOT NULL,
          brand TEXT NOT NULL,
          model TEXT NOT NULL,
          year INTEGER,
          cpu TEXT NOT NULL,
          ram TEXT NOT NULL,
          gpu TEXT,
          storage TEXT NOT NULL,
          screen TEXT NOT NULL,
          color TEXT,
          sn TEXT NOT NULL,
          ${hasItemNumber ? 'itemNumber TEXT,' : ''}
          purchasePrice REAL NOT NULL,
          remark TEXT,
          deleted INTEGER NOT NULL DEFAULT 0,
          createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          touchScreen INTEGER,
          skuRemark TEXT,
          skuId TEXT,
          recordedBy TEXT,
          manualSkuId TEXT REFERENCES manual_skus(id),
          FOREIGN KEY (purchaseOrderId) REFERENCES purchase_orders(id) ON DELETE CASCADE
        );
      `);
      db.exec(`INSERT INTO purchase_items (${columns.join(',')})
        SELECT ${columns.join(',')} FROM purchase_items_before_sn_release;`);
      db.exec('DROP TABLE purchase_items_before_sn_release');
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_purchase_items_sn ON purchase_items(sn);
      CREATE INDEX IF NOT EXISTS idx_purchase_items_recorded_sku ON purchase_items(recordedBy, skuId, deleted);
      CREATE INDEX IF NOT EXISTS idx_purchase_items_manual_sku ON purchase_items(manualSkuId, deleted);
    `);
    if (hasItemNumber) {
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_items_item_number
        ON purchase_items(lower(trim(itemNumber)))
        WHERE itemNumber IS NOT NULL AND trim(itemNumber) <> ''`);
    }
  });
  migrateWithoutForeignKeys(17, 'allow inventory SN reuse after soft deletion', () => {
    const columns = db.pragma('table_info(inventory)').map(column => column.name);
    const hasItemNumber = columns.includes('itemNumber');
    const quotedColumns = columns.map(column => `"${String(column).replaceAll('"', '""')}"`).join(',');
    db.exec(`
      ALTER TABLE inventory RENAME TO inventory_before_active_sn;
      CREATE TABLE inventory (
        id TEXT PRIMARY KEY,
        purchaseOrderId TEXT NOT NULL,
        purchaseItemId TEXT NOT NULL,
        warehouseId TEXT NOT NULL DEFAULT 'warehouse_main',
        sn TEXT NOT NULL,
        productType TEXT NOT NULL,
        brand TEXT NOT NULL,
        model TEXT NOT NULL,
        year INTEGER,
        cpu TEXT NOT NULL,
        ram TEXT NOT NULL,
        gpu TEXT,
        storage TEXT NOT NULL,
        screen TEXT NOT NULL,
        color TEXT,
        ${hasItemNumber ? 'itemNumber TEXT,' : ''}
        purchasePrice REAL NOT NULL,
        supplierId TEXT NOT NULL,
        supplierName TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'in_stock',
        inboundDate TEXT NOT NULL,
        soldDate TEXT,
        sellingPrice REAL,
        saleChannel TEXT,
        saleOrderNo TEXT,
        profit REAL,
        rentalRecordId TEXT,
        remark TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        touchScreen INTEGER,
        skuRemark TEXT,
        currentStatusRecordId TEXT,
        manualSkuId TEXT REFERENCES manual_skus(id),
        deletedAt TEXT,
        deletedBy TEXT,
        deletionReason TEXT,
        FOREIGN KEY (purchaseOrderId) REFERENCES purchase_orders(id),
        FOREIGN KEY (purchaseItemId) REFERENCES purchase_items(id),
        FOREIGN KEY (supplierId) REFERENCES suppliers(id)
      );
      INSERT INTO inventory (${quotedColumns}) SELECT ${quotedColumns} FROM inventory_before_active_sn;
      DROP TABLE inventory_before_active_sn;
      CREATE UNIQUE INDEX idx_inventory_sn ON inventory(sn) WHERE deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_inventory_status ON inventory(status, deleted);
      CREATE INDEX IF NOT EXISTS idx_inventory_warehouse_status ON inventory(warehouseId, status, deleted);
      CREATE INDEX IF NOT EXISTS idx_inventory_current_status ON inventory(currentStatusRecordId);
      CREATE INDEX IF NOT EXISTS idx_inventory_manual_sku ON inventory(manualSkuId, deleted);
      CREATE INDEX IF NOT EXISTS idx_inventory_deleted_time ON inventory(deleted, deletedAt);
      ${hasItemNumber ? `CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_item_number_active
        ON inventory(lower(trim(itemNumber)))
        WHERE deleted = 0 AND itemNumber IS NOT NULL AND trim(itemNumber) <> '';` : ''}
      CREATE TRIGGER IF NOT EXISTS prevent_stock_use_during_transfer BEFORE UPDATE OF status ON inventory
      WHEN OLD.status IN ('in_stock','custom') AND NEW.status != OLD.status AND EXISTS (
        SELECT 1 FROM transfer_items ti JOIN transfers t ON t.id = ti.transferId
        WHERE ti.inventoryId = OLD.id AND t.status IN ('pending','approved','in_transit'))
      BEGIN SELECT RAISE(ABORT, '该机器有进行中的调拨申请，请先处理或取消调拨'); END;
    `);
  });
  migrate(18, 'merge additive built-in SKU catalog updates', () => {
    if (db.prepare('SELECT COUNT(*) AS count FROM skus').get().count === 0) return;
    const result = syncBuiltinSkuCatalog(db);
    console.log(`内置 SKU 目录升级：新增 ${result.inserted} 条、补充或规范 ${result.updated} 条、保留 ${result.skipped} 条本地记录`);
  });
  migrate(19, 'add 2026-11-03 built-in SKU catalog updates', () => {
    if (db.prepare('SELECT COUNT(*) AS count FROM skus').get().count === 0) return;
    const result = syncBuiltinSkuCatalog(db);
    console.log(`内置 SKU 目录升级：新增 ${result.inserted} 条、补充或规范 ${result.updated} 条、保留 ${result.skipped} 条本地记录`);
  });
  migrate(20, 'add configuration options to the manual SKU catalog', () => {
    for (const field of ['cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions']) {
      add('manual_skus', field, "TEXT NOT NULL DEFAULT '[]'");
    }
  });
  migrate(21, 'add verified ThinkPad R14 Gen 2 Intel built-in SKU', () => {
    if (db.prepare('SELECT COUNT(*) AS count FROM skus').get().count === 0) return;
    const result = syncBuiltinSkuCatalog(db);
    console.log(`内置 SKU 目录升级：新增 ${result.inserted} 条、补充或规范 ${result.updated} 条、保留 ${result.skipped} 条本地记录`);
  });
  migrate(22, 'merge confirmed purchase configurations into manual SKU options', () => {
    const items = db.prepare(`
      SELECT pi.manualSkuId, pi.cpu, pi.ram, pi.gpu, pi.storage, pi.screen
      FROM purchase_items pi
      JOIN purchase_orders po ON po.id = pi.purchaseOrderId
      JOIN manual_skus ms ON ms.id = pi.manualSkuId
      WHERE po.isInbounded = 1 AND po.deleted = 0 AND pi.deleted = 0
        AND pi.manualSkuId IS NOT NULL AND TRIM(pi.manualSkuId) <> ''
      ORDER BY pi.createdAt, pi.id
    `).all();
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    for (const item of items) mergeManualSKUOptions(db, item, null, now);
  });
  migrate(23, 'add unique optional item numbers for inventoried assets', () => {
    add('purchase_items', 'itemNumber', 'TEXT');
    add('inventory', 'itemNumber', 'TEXT');
    db.exec(`UPDATE purchase_items SET itemNumber = (
      SELECT i.itemNumber FROM inventory i WHERE i.purchaseItemId = purchase_items.id
        AND i.itemNumber IS NOT NULL AND trim(i.itemNumber) <> '' LIMIT 1
    ) WHERE itemNumber IS NULL OR trim(itemNumber) = ''`);
    db.exec(`UPDATE inventory SET itemNumber = (
      SELECT pi.itemNumber FROM purchase_items pi WHERE pi.id = inventory.purchaseItemId
        AND pi.itemNumber IS NOT NULL AND trim(pi.itemNumber) <> '' LIMIT 1
    ) WHERE itemNumber IS NULL OR trim(itemNumber) = ''`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_items_item_number
      ON purchase_items(lower(trim(itemNumber)))
      WHERE itemNumber IS NOT NULL AND trim(itemNumber) <> '';
      CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_item_number_active
      ON inventory(lower(trim(itemNumber)))
      WHERE deleted = 0 AND itemNumber IS NOT NULL AND trim(itemNumber) <> ''`);
  });
  migrate(24, 'ensure item number uniqueness indexes for purchase history and inventory', () => {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_items_item_number
      ON purchase_items(lower(trim(itemNumber)))
      WHERE itemNumber IS NOT NULL AND trim(itemNumber) <> '';
      CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_item_number_active
      ON inventory(lower(trim(itemNumber)))
      WHERE deleted = 0 AND itemNumber IS NOT NULL AND trim(itemNumber) <> ''`);
  });
  migrate(25, 'record rental renewals, buyouts, and exception follow-ups', () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS rental_events (
        id TEXT PRIMARY KEY,
        rentalRecordId TEXT NOT NULL REFERENCES rental_records(id),
        rentalOrderId TEXT REFERENCES rental_orders(id),
        eventType TEXT NOT NULL,
        note TEXT,
        beforeData TEXT,
        afterData TEXT,
        actorId TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_rental_events_record_time
        ON rental_events(rentalRecordId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_rental_events_order_time
        ON rental_events(rentalOrderId, createdAt DESC);
    `);
  });
  migrate(26, 'preserve rental renewal terms and separate rental buyouts from sales channels', () => {
    add('sales_records', 'transactionType', "TEXT NOT NULL DEFAULT 'regular'");
    add('sales_records', 'buyoutBuyerName', 'TEXT');
    add('sales_records', 'buyoutSource', 'TEXT');
    add('sales_records', 'depositRefundAmount', 'REAL NOT NULL DEFAULT 0');
    add('sales_records', 'depositAppliedAmount', 'REAL NOT NULL DEFAULT 0');
    add('sales_records', 'depositRetainedAmount', 'REAL NOT NULL DEFAULT 0');
    add('sales_records', 'settlementAdjustment', 'REAL NOT NULL DEFAULT 0');
    add('sales_records', 'settlementNote', 'TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS rental_renewals (
        id TEXT PRIMARY KEY,
        batchId TEXT NOT NULL,
        rentalRecordId TEXT NOT NULL REFERENCES rental_records(id),
        rentalOrderId TEXT REFERENCES rental_orders(id),
        periodStartDate TEXT NOT NULL,
        previousEndDate TEXT NOT NULL,
        newEndDate TEXT NOT NULL,
        billingUnit TEXT NOT NULL CHECK (billingUnit IN ('day', 'month')),
        duration REAL NOT NULL CHECK (duration > 0),
        priceMode TEXT NOT NULL CHECK (priceMode IN ('original_unit', 'custom_unit', 'custom_total')),
        unitPrice REAL NOT NULL CHECK (unitPrice >= 0),
        totalAmount REAL NOT NULL CHECK (totalAmount >= 0),
        depositBefore REAL NOT NULL CHECK (depositBefore >= 0),
        depositDelta REAL NOT NULL DEFAULT 0,
        depositAfter REAL NOT NULL CHECK (depositAfter >= 0),
        depositChangeReason TEXT,
        note TEXT,
        actorId TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_rental_renewals_record_time
        ON rental_renewals(rentalRecordId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_rental_renewals_order_time
        ON rental_renewals(rentalOrderId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_rental_renewals_batch
        ON rental_renewals(batchId, createdAt);
    `);
  });
  migrate(27, 'persist receiving warehouse on purchase orders', () => {
    add('purchase_orders', 'warehouseId', "TEXT NOT NULL DEFAULT 'warehouse_main'");
    db.prepare("UPDATE purchase_orders SET warehouseId = 'warehouse_main' WHERE warehouseId IS NULL OR TRIM(warehouseId) = ''").run();
  });

  migrate(28, 'record after-sales return shipping and handoff ownership', () => {
    add('after_sale_records', 'returnTrackingNo', 'TEXT');
    add('after_sale_records', 'processingAt', 'TEXT');
    add('after_sale_records', 'processingBy', 'TEXT');
    add('after_sale_records', 'processingNote', 'TEXT');
  });
  migrate(32, 'track per-machine business availability and physical location', () => {
    add('inventory_status_records', 'locationType', "TEXT NOT NULL DEFAULT 'warehouse'");
    add('inventory_status_records', 'allowSales', 'INTEGER');
    add('inventory_status_records', 'allowRentals', 'INTEGER');
    add('inventory_status_records', 'allowTransfers', 'INTEGER');
    add('inventory_status_records', 'allowSupplierReturns', 'INTEGER');
    db.exec(`CREATE INDEX IF NOT EXISTS idx_status_record_location ON inventory_status_records(locationType, closedAt)`);
  });

  migrate(33, 'snapshot default business permissions on inventory status records', () => {
    db.exec(`UPDATE inventory_status_records
      SET allowSales = COALESCE(allowSales, CASE WHEN locationType = 'external' THEN 1 ELSE (SELECT allowStockOperations FROM inventory_status_definitions WHERE id = inventory_status_records.definitionId) END, 0),
          allowRentals = COALESCE(allowRentals, CASE WHEN locationType = 'external' THEN 0 ELSE (SELECT allowStockOperations FROM inventory_status_definitions WHERE id = inventory_status_records.definitionId) END, 0),
          allowTransfers = COALESCE(allowTransfers, CASE WHEN locationType = 'external' THEN 0 ELSE (SELECT allowStockOperations FROM inventory_status_definitions WHERE id = inventory_status_records.definitionId) END, 0),
          allowSupplierReturns = COALESCE(allowSupplierReturns, CASE WHEN locationType = 'external' THEN 0 ELSE (SELECT allowStockOperations FROM inventory_status_definitions WHERE id = inventory_status_records.definitionId) END, 0)
      WHERE closedAt IS NULL AND (allowSales IS NULL OR allowRentals IS NULL OR allowTransfers IS NULL OR allowSupplierReturns IS NULL)`);
  });
  migrate(34, 'record rental handler salesperson and order source', () => {
    add('rental_orders', 'handlerUserId', 'TEXT REFERENCES users(id)');
    add('rental_orders', 'handlerName', 'TEXT');
    add('rental_orders', 'salespersonName', 'TEXT');
    add('rental_orders', 'sourceType', 'TEXT');
    add('rental_orders', 'platformName', 'TEXT');
    add('rental_orders', 'platformOrderNo', 'TEXT');
  });
  migrate(35, 'support fixed total rental renewals', () => {
    db.exec(`
      CREATE TABLE rental_renewals_v35 (
        id TEXT PRIMARY KEY,
        batchId TEXT NOT NULL,
        rentalRecordId TEXT NOT NULL REFERENCES rental_records(id),
        rentalOrderId TEXT REFERENCES rental_orders(id),
        periodStartDate TEXT NOT NULL,
        previousEndDate TEXT NOT NULL,
        newEndDate TEXT NOT NULL,
        billingUnit TEXT NOT NULL CHECK (billingUnit IN ('day', 'month', 'fixed')),
        duration REAL NOT NULL CHECK ((billingUnit = 'fixed' AND duration = 0) OR (billingUnit <> 'fixed' AND duration > 0)),
        priceMode TEXT NOT NULL CHECK (priceMode IN ('original_unit', 'custom_unit', 'custom_total')),
        unitPrice REAL NOT NULL CHECK (unitPrice >= 0),
        totalAmount REAL NOT NULL CHECK (totalAmount >= 0),
        depositBefore REAL NOT NULL CHECK (depositBefore >= 0),
        depositDelta REAL NOT NULL DEFAULT 0,
        depositAfter REAL NOT NULL CHECK (depositAfter >= 0),
        depositChangeReason TEXT,
        note TEXT,
        actorId TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        CHECK (billingUnit <> 'fixed' OR (priceMode = 'custom_total' AND unitPrice = 0))
      );
      INSERT INTO rental_renewals_v35 (
        rowid, id, batchId, rentalRecordId, rentalOrderId, periodStartDate, previousEndDate, newEndDate,
        billingUnit, duration, priceMode, unitPrice, totalAmount, depositBefore, depositDelta, depositAfter,
        depositChangeReason, note, actorId, createdAt
      )
      SELECT rowid, id, batchId, rentalRecordId, rentalOrderId, periodStartDate, previousEndDate, newEndDate,
        billingUnit, duration, priceMode, unitPrice, totalAmount, depositBefore, depositDelta, depositAfter,
        depositChangeReason, note, actorId, createdAt
      FROM rental_renewals;
      DROP TABLE rental_renewals;
      ALTER TABLE rental_renewals_v35 RENAME TO rental_renewals;
      CREATE INDEX idx_rental_renewals_record_time ON rental_renewals(rentalRecordId, createdAt DESC);
      CREATE INDEX idx_rental_renewals_order_time ON rental_renewals(rentalOrderId, createdAt DESC);
      CREATE INDEX idx_rental_renewals_batch ON rental_renewals(batchId, createdAt);
    `);
  });
  migrate(36, 'reserve exchange replacements until shipment', () => {
    add('after_sale_records', 'reservedReplacementId', 'TEXT REFERENCES inventory(id)');
    add('after_sale_records', 'reservedReplacementSn', 'TEXT');
    add('after_sale_records', 'shippedReplacementTrackingNo', 'TEXT');
    db.exec(`
      CREATE UNIQUE INDEX idx_after_sale_exchange_reservation ON after_sale_records(reservedReplacementId)
        WHERE reservedReplacementId IS NOT NULL AND deleted = 0;
      CREATE TRIGGER guard_exchange_reserved_inventory_update
      BEFORE UPDATE OF status, deleted, warehouseId, currentStatusRecordId, sn, ram, storage, gpu, cpu, screen, touchScreen, productType, brand, model, year ON inventory
      WHEN (NEW.status IS NOT OLD.status OR NEW.deleted IS NOT OLD.deleted OR NEW.warehouseId IS NOT OLD.warehouseId
        OR NEW.currentStatusRecordId IS NOT OLD.currentStatusRecordId OR NEW.sn IS NOT OLD.sn
        OR NEW.ram IS NOT OLD.ram OR NEW.storage IS NOT OLD.storage OR NEW.gpu IS NOT OLD.gpu
        OR NEW.cpu IS NOT OLD.cpu OR NEW.screen IS NOT OLD.screen OR NEW.touchScreen IS NOT OLD.touchScreen
        OR NEW.productType IS NOT OLD.productType OR NEW.brand IS NOT OLD.brand OR NEW.model IS NOT OLD.model OR NEW.year IS NOT OLD.year)
        AND EXISTS (SELECT 1 FROM after_sale_records WHERE reservedReplacementId = OLD.id AND deleted = 0)
      BEGIN
        SELECT RAISE(ABORT, '机器已被售后换货预留，请先解除预留');
      END;
      CREATE TRIGGER guard_exchange_reserved_inventory_delete
      BEFORE DELETE ON inventory
      WHEN EXISTS (SELECT 1 FROM after_sale_records WHERE reservedReplacementId = OLD.id AND deleted = 0)
      BEGIN
        SELECT RAISE(ABORT, '机器已被售后换货预留，请先解除预留');
      END;
    `);
  });
  migrate(37, 'create workbook workspace', () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS user_workbook_permissions (
        userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK(category IN ('after-sales','daily')),
        access TEXT NOT NULL CHECK(access IN ('read','edit')),
        canDownload INTEGER NOT NULL DEFAULT 0 CHECK(canDownload IN (0,1)),
        PRIMARY KEY (userId, category)
      );
      CREATE TABLE IF NOT EXISTS workbooks (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL CHECK(category IN ('after-sales','daily')),
        name TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
        createdBy TEXT NOT NULL REFERENCES users(id),
        updatedBy TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        deletedAt TEXT,
        originalFileName TEXT,
        originalFile BLOB,
        CHECK ((originalFileName IS NULL) = (originalFile IS NULL))
      );
      CREATE INDEX IF NOT EXISTS idx_workbooks_category
        ON workbooks(category, deletedAt, updatedAt DESC, id);
      CREATE TABLE IF NOT EXISTS workbook_versions (
        workbookId TEXT NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version > 0),
        snapshot TEXT NOT NULL,
        reason TEXT NOT NULL CHECK(reason IN ('create','import','save','restore')),
        restoredFromVersion INTEGER,
        createdBy TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL,
        PRIMARY KEY (workbookId, version),
        FOREIGN KEY (workbookId, restoredFromVersion) REFERENCES workbook_versions(workbookId, version)
      );
      CREATE TABLE IF NOT EXISTS workbook_edit_leases (
        workbookId TEXT PRIMARY KEY REFERENCES workbooks(id) ON DELETE CASCADE,
        userId TEXT NOT NULL REFERENCES users(id),
        sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        tokenHash TEXT NOT NULL,
        expiresAt TEXT NOT NULL
      );
    `);
  });
  migrate(38, 'add workbook cell collaboration', () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workbook_cell_leases (
        workbookId TEXT NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
        sheetId TEXT NOT NULL,
        rowIndex INTEGER NOT NULL CHECK(rowIndex >= 0),
        columnIndex INTEGER NOT NULL CHECK(columnIndex >= 0),
        userId TEXT NOT NULL REFERENCES users(id),
        sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        pageId TEXT NOT NULL,
        tokenHash TEXT NOT NULL,
        baseVersion INTEGER NOT NULL CHECK(baseVersion > 0),
        expiresAt TEXT NOT NULL,
        PRIMARY KEY (workbookId, sheetId, rowIndex, columnIndex)
      );
      CREATE TABLE IF NOT EXISTS workbook_cell_changes (
        workbookId TEXT NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version > 1),
        sheetId TEXT NOT NULL,
        rowIndex INTEGER NOT NULL CHECK(rowIndex >= 0),
        columnIndex INTEGER NOT NULL CHECK(columnIndex >= 0),
        cell TEXT NOT NULL,
        value TEXT NOT NULL,
        baseVersion INTEGER NOT NULL CHECK(baseVersion > 0),
        operationId TEXT NOT NULL,
        pageId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        createdBy TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL,
        PRIMARY KEY(workbookId, version),
        UNIQUE(workbookId, operationId)
      );
      CREATE INDEX IF NOT EXISTS idx_workbook_latest_cell_change
        ON workbook_cell_changes(workbookId, sheetId, rowIndex, columnIndex, version DESC);
    `);
  });
  migrate(39, 'add workbook collaboration sync state', () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workbook_collaboration_state (
        workbookId TEXT PRIMARY KEY REFERENCES workbooks(id) ON DELETE CASCADE,
        structuralVersion INTEGER NOT NULL DEFAULT 1 CHECK(structuralVersion > 0),
        historyFloor INTEGER NOT NULL DEFAULT 1 CHECK(historyFloor > 0)
      );
      INSERT OR IGNORE INTO workbook_collaboration_state (workbookId,structuralVersion,historyFloor)
        SELECT id,version,version FROM workbooks;
      ALTER TABLE workbook_cell_changes ADD COLUMN operationHash TEXT NOT NULL DEFAULT '';
    `);
  });
  migrate(40, 'log workbook toolbar operations', () => {
    db.exec(`
      ALTER TABLE workbook_collaboration_state ADD COLUMN snapshotVersion INTEGER NOT NULL DEFAULT 1 CHECK(snapshotVersion > 0);
      UPDATE workbook_collaboration_state SET snapshotVersion = structuralVersion;
      CREATE TABLE workbook_tool_operations (
        workbookId TEXT NOT NULL REFERENCES workbooks(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version > 1),
        mutations TEXT NOT NULL,
        operationId TEXT NOT NULL,
        operationHash TEXT NOT NULL,
        pageId TEXT NOT NULL,
        sessionId TEXT NOT NULL,
        createdBy TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL,
        PRIMARY KEY (workbookId, version),
        UNIQUE (workbookId, operationId)
      );
    `);
  });
  migrate(41, 'record rental settlement terms and ledger', () => {
    db.exec(`
      CREATE TABLE rental_order_settlements (
        id TEXT PRIMARY KEY REFERENCES rental_orders(id),
        paymentPlan TEXT NOT NULL CHECK(paymentPlan IN ('prepaid', 'postpaid')),
        collectionDate TEXT,
        createdAt TEXT NOT NULL,
        updatedBy TEXT NOT NULL REFERENCES users(id),
        updatedAt TEXT NOT NULL,
        CHECK(paymentPlan <> 'postpaid' OR collectionDate IS NOT NULL)
      );
      CREATE TABLE rental_settlement_entries (
        id TEXT PRIMARY KEY,
        rentalOrderId TEXT NOT NULL REFERENCES rental_orders(id),
        kind TEXT NOT NULL CHECK(kind IN ('payment', 'refund', 'adjustment', 'deposit', 'reversal', 'terms')),
        amountCents INTEGER NOT NULL DEFAULT 0,
        occurredOn TEXT NOT NULL,
        note TEXT,
        depositRefundedCents INTEGER NOT NULL DEFAULT 0 CHECK(depositRefundedCents >= 0),
        depositRetainedCents INTEGER NOT NULL DEFAULT 0 CHECK(depositRetainedCents >= 0),
        depositAppliedCents INTEGER NOT NULL DEFAULT 0 CHECK(depositAppliedCents >= 0),
        reversesEntryId TEXT UNIQUE,
        operationId TEXT NOT NULL,
        requestData TEXT NOT NULL,
        details TEXT,
        actorId TEXT NOT NULL REFERENCES users(id),
        createdAt TEXT NOT NULL,
        CHECK((kind = 'reversal') = (reversesEntryId IS NOT NULL)),
        CHECK(CASE WHEN kind IN ('payment', 'refund', 'deposit') THEN amountCents > 0
          WHEN kind = 'adjustment' THEN amountCents <> 0 ELSE amountCents = 0 END),
        CHECK(depositRefundedCents + depositRetainedCents + depositAppliedCents = CASE WHEN kind = 'deposit' THEN amountCents ELSE 0 END),
        UNIQUE(rentalOrderId, operationId),
        UNIQUE(rentalOrderId, id),
        FOREIGN KEY (rentalOrderId, reversesEntryId) REFERENCES rental_settlement_entries(rentalOrderId, id)
      );
      CREATE INDEX idx_rental_settlement_entries_order_time
        ON rental_settlement_entries(rentalOrderId, createdAt);
    `);
  });
  migrate(42, 'support phone color SKU options and purchase snapshots', () => {
    add('skus', 'colorOptions', "TEXT NOT NULL DEFAULT '[]'");
    add('manual_skus', 'colorOptions', "TEXT NOT NULL DEFAULT '[]'");
    add('purchase_items', 'color', 'TEXT');
    add('inventory', 'color', 'TEXT');
    const items = db.prepare(`
      SELECT pi.manualSkuId, pi.cpu, pi.ram, pi.gpu, pi.storage, pi.screen, pi.color
      FROM purchase_items pi
      JOIN purchase_orders po ON po.id = pi.purchaseOrderId
      JOIN manual_skus ms ON ms.id = pi.manualSkuId
      WHERE po.isInbounded = 1 AND po.deleted = 0 AND pi.deleted = 0
        AND pi.manualSkuId IS NOT NULL AND TRIM(pi.manualSkuId) <> ''
      ORDER BY pi.createdAt, pi.id
    `).all();
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    for (const item of items) mergeManualSKUOptions(db, item, null, now);
  });
  migrate(43, 'add verified iPhone built-in SKU catalog', () => {
    if (db.prepare('SELECT COUNT(*) AS count FROM skus').get().count === 0) return;
    const result = syncBuiltinSkuCatalog(db);
    console.log(`内置 SKU 目录升级：新增 ${result.inserted} 条、补充或规范 ${result.updated} 条、保留 ${result.skipped} 条本地记录`);
  });
  migrate(44, 'add iPhone 7 to 15 built-in SKU models', () => {
    if (!db.prepare('SELECT 1 FROM skus LIMIT 1').get()) return;
    const result = syncBuiltinSkuCatalog(db, { productType: '手机' });
    console.log(`内置手机 SKU 目录升级：新增 ${result.inserted} 条、补充 ${result.updated} 条、保留 ${result.skipped} 条本地记录`);
  });
}

module.exports = { initDatabase, seedDatabase };

