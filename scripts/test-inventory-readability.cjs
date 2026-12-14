const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(relativePath, overrides = {}) {
  const filename = path.join(root, relativePath);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const nativeRequire = loaded.require.bind(loaded);
  loaded.require = (name) => Object.hasOwn(overrides, name) ? overrides[name] : nativeRequire(name);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText, filename);
  return loaded.exports;
}

const CopyButton = ({ value, label }) => React.createElement('button', { 'data-copy': value, 'aria-label': label });
const fields = load('src/app/inventory/InventoryFields.tsx', {
  '@/components/CopyTextButton': { __esModule: true, default: CopyButton },
  '@/lib/sku-display': {
    formatCPUDisplay: value => value || '', formatGPUDisplay: value => value || '', formatScreenDisplay: value => value || '',
  },
});

test('similar SNs, leading-zero IMEI and long asset numbers keep a visible suffix and the full accessible copy value', () => {
  for (const [value, label] of [
    ['PC1KFWAN', 'SN'], ['PC1KFWAP', 'SN'], ['001234567890123', 'SN'],
    ['LONG-SERIAL-ABCDEF123456', '编号'], ['A2', '编号'],
  ]) {
    const html = renderToStaticMarkup(React.createElement(fields.InventoryIdentifier, { value, label }));
    assert.ok(html.includes(`<span class="sr-only">${value}</span>`));
    assert.ok(html.includes(`text-ellipsis">${value.slice(0, -4)}</span>`));
    assert.ok(html.includes(`shrink-0 font-semibold">${value.slice(-4)}</span>`));
    assert.ok(html.includes(`data-copy="${value}"`));
  }
});

test('fitting pins keeps personal order, preserves disabled statuses with stock and restores pins when resized', () => {
  const definitions = ['寄卖', '返修', '样机', '借用', '待检', '保留', '已停用', '已清空'].map((name, i) => ({
    id: String(i), name, isActive: i < 6, machineCount: i === 6 ? 2 : 0,
  }));
  const pins = Object.freeze(['3', '2', '1', '0']);
  const ids = statuses => statuses.map(item => item.id);
  const narrow = fields.groupInventoryStatuses(definitions, pins, 100);
  assert.deepEqual(ids(narrow.visible), []);
  assert.deepEqual(ids(narrow.other), ['3', '2', '1', '0', '4', '5', '6']);
  const middle = fields.groupInventoryStatuses(definitions, pins, 245);
  assert.deepEqual(ids(middle.visible), ['3', '2']);
  assert.deepEqual(ids(middle.other), ['1', '0', '4', '5', '6']);
  const wide = fields.groupInventoryStatuses(definitions, pins, 600);
  assert.deepEqual(ids(wide.visible), pins);
  assert.deepEqual(ids(wide.other), ['4', '5', '6']);
  const noOverflow = fields.groupInventoryStatuses(definitions.slice(0, 4), pins, 220);
  assert.deepEqual(ids(noOverflow.visible), pins);
  assert.deepEqual(noOverflow.other, []);
});

test('the inventory status menu fits within the viewport and opens toward available space', () => {
  assert.deepEqual(fields.inventoryStatusMenuPosition({ right: 380, top: 600, bottom: 635 }, 390, 685), {
    width: '300px', left: '80px', top: 'auto', bottom: '91px', maxHeight: '352px',
  });
  assert.deepEqual(fields.inventoryStatusMenuPosition({ right: 98, top: 110, bottom: 145 }, 804, 685), {
    width: '300px', left: '8px', top: '151px', bottom: 'auto', maxHeight: '352px',
  });
  assert.deepEqual(fields.inventoryStatusMenuPosition({ right: 298, top: 100, bottom: 135 }, 300, 280), {
    width: '284px', left: '8px', top: '141px', bottom: 'auto', maxHeight: '131px',
  });
});

test('computer configurations omit empty separators and phone configurations show capacity and color', () => {
  const laptop = renderToStaticMarkup(React.createElement(fields.InventoryConfiguration, {
    item: { productType: '笔记本电脑', cpu: 'i7', ram: '16GB', storage: '512GB', gpu: null, screen: '', touchScreen: 0, color: null },
  }));
  assert.match(laptop, /i7 · 16GB · 512GB/);
  assert.doesNotMatch(laptop, /· ·/);

  const phone = renderToStaticMarkup(React.createElement(fields.InventoryConfiguration, {
    item: { productType: '手机', cpu: '', ram: '', storage: '256GB', gpu: null, screen: '', touchScreen: null, color: '午夜色' },
  }));
  assert.match(phone, /256GB/);
  assert.match(phone, /午夜色/);
});

test('warehouse and special destinations are shown without duplicating an ordinary in-stock warehouse', () => {
  assert.equal(fields.showInventoryDestination({ status: 'in_stock' }, true), false);
  assert.equal(fields.showInventoryDestination({ status: 'in_stock' }, false), true);
  assert.equal(fields.showInventoryDestination({ status: 'in_stock', exchangeReservationId: 'exchange-1' }, true), true);
  assert.equal(fields.showInventoryDestination({ status: 'sold' }, true), true);
});

test('age labels distinguish warehouse stock from sold, rental and external consignment', () => {
  assert.deepEqual(fields.inventoryAge({ status: 'in_stock', inboundDays: 45 }), {
    label: '在库天数', value: '45 天', text: '在库 45 天', color: 'text-danger',
  });
  assert.equal(fields.inventoryAge({ status: 'renting', inboundDays: 45 }).label, '入库距今');
  assert.equal(fields.inventoryAge({ status: 'custom', locationType: 'external', inboundDays: 45 }).label, '入库距今');
  assert.equal(fields.inventoryAge({ status: 'custom', statusRecord: { locationType: 'external' }, inboundDays: 45 }).color, 'text-ink');
});

test('empty remarks do not create placeholder copy and full remarks remain readable', () => {
  assert.equal(renderToStaticMarkup(React.createElement(fields.InventoryRemarks, { remark: '  ', skuRemark: null })), '');
  const html = renderToStaticMarkup(React.createElement(fields.InventoryRemarks, { remark: '外壳轻微划痕', skuRemark: '保修配件齐全' }));
  assert.match(html, /title="机器备注：外壳轻微划痕/);
  assert.match(html, /SKU 保修配件齐全/);
});

test('inventory result presentation keeps selection controls in a fixed-height toolbar', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  assert.match(page, /当前匹配 <b className="tabular-nums text-ink-deep">\{total\}<\/b> 台/);
  assert.match(page, /<div className="flex h-12 min-w-0 items-center gap-3/);
  assert.match(page, /role="group" aria-label="所选机器操作"/);
  assert.match(page, /aria-selected=\{!isViewer && checkedIds\.has\(item\.id\)\}/);
  assert.match(page, /data-density=\{displayedTablePreferences\.density\}/);
});

test('inventory table uses displayed widths for layout and base widths for manual resizing', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  assert.match(page, /getInventoryTableDisplayColumns\(displayedTablePreferences\.columns, availableColumnWidth\)/);
  assert.match(page, /getInventoryTableFrozenOffsets\(visibleTableColumns,/);
  assert.match(page, /tableMinWidth = visibleTableColumns\.reduce/);
  assert.match(page, /<div className="overflow-x-auto" role="region" aria-label="库存表格，可左右滚动"/);
  assert.match(page, /beginColumnResize\(event, column\.key, column\.baseWidth\)/);
  assert.match(page, /adjustColumnWidthWithKeyboard\(event, column\.key, column\.baseWidth\)/);
  assert.match(page, /const price = formatMoney\(item\.purchasePrice\);\s*return <span className="block truncate text-right [^"]+" title=\{price\}>\{price\}<\/span>/);
});

test('inventory status overflow menu is viewport-anchored and does not resize its page container', () => {
  const page = fs.readFileSync(path.join(root, 'src/app/inventory/page.tsx'), 'utf8');
  assert.match(page, /createPortal\(<div ref=\{statusMenuRef\}[^>]+className="fixed z-\[12000\]/);
  assert.match(page, /Object\.assign\(menu\.style, inventoryStatusMenuPosition/);
  assert.match(page, /window\.addEventListener\('scroll', positionMenu, true\)/);
  assert.match(page, /focusin', closeOutside/);
  assert.match(page, /menu\.focus\(\{ preventScroll: true \}\)/);
  assert.match(page, /const selectedOtherStatus = otherStatusDefinitions\.find/);
  assert.doesNotMatch(page, /statusMenuOpenUp/);

  const styles = fs.readFileSync(path.join(root, 'src/app/globals.css'), 'utf8');
  assert.match(styles, /\.inventory-cards\s*\{\s*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(min\(100%,\s*320px\),\s*1fr\)\)/);
  assert.match(styles, /\.inventory-status-bar/);
});
