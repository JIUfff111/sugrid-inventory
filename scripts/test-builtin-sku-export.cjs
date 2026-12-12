const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { initDatabase, seedDatabase } = require('./database.cjs');
const { seedBuiltinSkus } = require('./builtin-sku-seed.cjs');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sugrid-builtin-sku-export-'));
const databasePath = path.join(tempDir, 'inventory.db');
const outputPath = path.join(tempDir, 'builtin-sku-catalog.json');
const db = new Database(databasePath);

try {
  initDatabase(db);
  seedDatabase(db);
  seedBuiltinSkus(db);
  db.close();

  execFileSync(process.execPath, [
    path.join(__dirname, 'export-builtin-skus.cjs'),
    '--database', databasePath,
    '--write',
    '--output', outputPath,
  ], { encoding: 'utf8' });

  const catalog = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  const iphone = catalog.skus.find(sku => sku.model === 'iPhone 17');
  assert.deepEqual(iphone?.colorOptions, ['黑色', '白色', '青雾蓝色', '鼠尾草绿色', '薰衣草紫色']);
  console.log('Built-in SKU export preserves iPhone colors.');
} finally {
  if (db.open) db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
