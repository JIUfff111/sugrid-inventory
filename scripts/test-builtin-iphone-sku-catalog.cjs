const assert = require('node:assert/strict');
const catalog = require('./sku-catalog/builtin-sku-catalog.json');

const expectedModels = new Map([
  ['iPhone 18 Pro', { year: 2026, storage: ['256GB', '512GB', '1TB', '2TB'], colors: ['黑色', '银色', '冰川蓝色', '勃艮第酒红色'] }],
  ['iPhone 18 Pro Max', { year: 2026, storage: ['256GB', '512GB', '1TB', '2TB'], colors: ['黑色', '银色', '冰川蓝色', '勃艮第酒红色'] }],
  ['iPhone Air', { year: 2025, storage: ['256GB', '512GB', '1TB'], colors: ['深空黑色', '云白色', '浅金色', '天蓝色'] }],
  ['iPhone 17', { year: 2025, storage: ['256GB', '512GB'], colors: ['黑色', '白色', '青雾蓝色', '鼠尾草绿色', '薰衣草紫色'] }],
  ['iPhone 17e', { year: 2026, storage: ['256GB', '512GB'], colors: ['黑色', '白色', '浅粉色'] }],
  ['iPhone 16', { year: 2024, storage: ['128GB'], colors: ['黑色', '白色', '粉色', '深青色', '群青色'] }],
]);

const identities = catalog.skus.map((sku) => JSON.stringify([
  sku.productType,
  sku.brand,
  sku.model,
  sku.year ?? null,
]));
assert.equal(new Set(identities).size, identities.length, 'catalog model identities must be unique');

const phones = catalog.skus.filter((sku) => sku.productType === '手机');
assert.equal(phones.length, expectedModels.size, 'phone catalog should include only the verified Apple China lineup');
assert.deepEqual(new Set(phones.map((sku) => sku.model)), new Set(expectedModels.keys()));
assert.equal(phones.some((sku) => /Duo/i.test(sku.model)), false, 'unverified iPhone Duo must be excluded');

for (const phone of phones) {
  const expected = expectedModels.get(phone.model);
  assert.ok(expected, `unexpected phone model: ${phone.model}`);
  assert.equal(phone.brand, '苹果');
  assert.equal(Number.isInteger(phone.year), true, `${phone.model} must have a release year`);
  assert.equal(phone.year, expected.year);

  assert.deepEqual(phone.storageOptions, expected.storage, `${phone.model} storage options must match the verified source`);
  assert.equal(phone.storageOptions.length > 0, true, `${phone.model} must have storage options`);
  assert.equal(new Set(phone.storageOptions).size, phone.storageOptions.length, `${phone.model} storage options must be unique`);
  assert.equal(phone.storageOptions.every((value) => value === value.trim() && /^\d+(?:GB|TB)$/.test(value)), true,
    `${phone.model} storage options must use the shared capacity format`);

  assert.deepEqual(phone.colorOptions, expected.colors, `${phone.model} colors must match the official Chinese specs`);
  assert.equal(phone.colorOptions.length > 0, true, `${phone.model} must have color options`);
  assert.equal(new Set(phone.colorOptions).size, phone.colorOptions.length, `${phone.model} colors must be unique`);
  assert.equal(phone.colorOptions.every((value) => value && value === value.trim()), true,
    `${phone.model} colors must be non-empty and trimmed`);

  assert.deepEqual(phone.cpuOptions, [], `${phone.model} should not expose a desktop CPU selector`);
  assert.deepEqual(phone.ramOptions, [], `${phone.model} should not expose a computer RAM selector`);
  assert.deepEqual(phone.gpuOptions, [], `${phone.model} should not expose a computer GPU selector`);
  assert.deepEqual(phone.screenOptions, [], `${phone.model} should not expose a computer screen selector`);

  for (const field of ['sourceUrl', 'specSourceUrl', 'releaseSourceUrl']) {
    assert.match(phone[field], /^https:\/\/www\.apple\.com(?:\.cn)?\//, `${phone.model} must include an Apple ${field}`);
  }
  assert.match(phone.checkedAt, /^2026-12-11$/, `${phone.model} must record the source check date`);
}

console.log(`Built-in iPhone SKU catalog test passed (${phones.length} models; unique identities; official years, capacities, colors, and sources).`);
