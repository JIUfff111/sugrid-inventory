/** Run: node scripts/test-phone-sku-options.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const manualOptions = require('./sku-catalog/manual-options.cjs');

function loadTypeScript(relativePath) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded._compile(compiled, filename);
  return loaded.exports;
}

const skuDisplay = loadTypeScript('src/lib/sku-display.ts');
assert.equal(skuDisplay.SKU_PRODUCT_TYPES.includes('手机'), true);
assert.equal(skuDisplay.isPhoneProductType('手机'), true);
assert.equal(skuDisplay.isPhoneProductType('笔记本电脑'), false);
assert.equal(skuDisplay.requiresComputerSpecs('手机'), false);
assert.equal(skuDisplay.requiresComputerSpecs('笔记本电脑'), true);
assert.equal(skuDisplay.requiresComputerSpecs('显卡'), false);

assert.equal(manualOptions.fields.includes('colorOptions'), true);
const normalized = manualOptions.normalizeManualSKUOptions({
  storageOptions: ['256 GB', '256GB', '1tb ssd'],
  colorOptions: [' 深空  黑 ', '深空 黑', 'SILVER', ' silver '],
});
assert.deepEqual(normalized.value.storageOptions, ['256GB', '1TB SSD']);
assert.deepEqual(normalized.value.colorOptions, ['深空 黑', 'SILVER']);
assert.deepEqual(manualOptions.normalizeManualSKUOptions({ colorOptions: '蓝色' }).error,
  'colorOptions 必须是最多 1000 项的文本列表');
assert.match(manualOptions.normalizeManualSKUOptions({ colorOptions: ['x'.repeat(161)] }).error, /colorOptions 单项不能超过 160 个字符/);

let stored = {
  cpuOptions: '[]',
  ramOptions: '[]',
  gpuOptions: '[]',
  storageOptions: '["256GB"]',
  screenOptions: '[]',
  colorOptions: '["黑色"]',
  updatedBy: 'previous-admin',
};
const db = {
  prepare(sql) {
    if (sql.includes('SELECT cpuOptions')) {
      assert.match(sql, /colorOptions/);
      return { get: () => ({ ...stored }) };
    }
    if (sql.startsWith('UPDATE manual_skus SET ')) {
      return {
        run(...params) {
          const assignment = sql.match(/SET (.+), updatedBy = \?, updatedAt = \? WHERE id = \?/)[1];
          const fields = assignment.split(', ').map(part => part.split(' = ')[0]);
          fields.forEach((field, index) => { stored[field] = params[index]; });
          stored.updatedBy = params[fields.length];
        },
      };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  },
};

const changed = manualOptions.mergeManualSKUOptions(db, {
  manualSkuId: 'phone-sku',
  cpu: '',
  ram: '',
  gpu: '',
  storage: '512 GB',
  screen: '',
  color: '深空黑',
}, 'admin', '2026-12-11 12:00:00');
assert.equal(changed, true);
assert.deepEqual(manualOptions.parseManualSKUOptions(stored.storageOptions), ['256GB', '512GB']);
assert.deepEqual(manualOptions.parseManualSKUOptions(stored.colorOptions), ['黑色', '深空黑']);
assert.equal(stored.updatedBy, 'admin');

console.log('Phone SKU type rules and manual color option normalization passed');
