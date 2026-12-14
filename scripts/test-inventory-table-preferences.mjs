import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDefaultInventoryTablePreferences,
  canFreezeInventoryTableColumns,
  getInventoryTableDisplayColumns,
  getInventoryTableFrozenOffsets,
  legacyInventoryTablePreferenceStorageKey,
  olderLegacyInventoryTablePreferenceStorageKey,
  INVENTORY_TABLE_COLUMN_DEFINITIONS,
  inventoryTablePreferenceStorageKey,
  migrateLegacyInventoryTablePreferences,
  migrateCurrentInventoryTablePreferences,
  migrateStoredInventoryTablePreferences,
  normalizeInventoryTablePreferences,
  setInventoryTableColumnWidth,
  setInventoryTableColumnVisibility,
} from '../src/lib/inventory-table-preferences.ts';

const previousWidths = { machine: 180, configuration: 210, remarks: 130, serial: 170, warehouse: 140, status: 160, inbound: 160 };
function previousPreferences(version) {
  return {
    density: 'normal',
    columns: INVENTORY_TABLE_COLUMN_DEFINITIONS.map((definition) => ({
      key: definition.key,
      visible: version === 1 && ['source', 'warehouse'].includes(definition.key)
        ? definition.key === 'source'
        : definition.defaultVisible !== false,
      width: definition.key === 'remarks' && version < 3 ? 190 : previousWidths[definition.key] ?? definition.defaultWidth,
      freeze: version === 3 && definition.key === 'machine' ? 'left' : 'none',
    })),
  };
}

test('defaults show the main inventory columns with neutral density and independent settings', () => {
  const defaults = createDefaultInventoryTablePreferences();
  assert.equal(defaults.density, 'normal');
  assert.equal(defaults.columns.length, INVENTORY_TABLE_COLUMN_DEFINITIONS.length);
  assert.equal(defaults.columns.filter((column) => column.visible).length, 8);
  assert.equal(defaults.columns.find((column) => column.key === 'source').visible, false);
  assert.equal(defaults.columns.find((column) => column.key === 'supplier').visible, false);
  assert.equal(defaults.columns.find((column) => column.key === 'purchaseNo').visible, false);
  assert.equal(defaults.columns.find((column) => column.key === 'warehouse').visible, true);
  assert.equal(defaults.columns.find((column) => column.key === 'remarks').width, 80);
  assert.equal(defaults.columns.find((column) => column.key === 'machine').freeze, 'left');
  assert.ok(defaults.columns.filter((column) => column.key !== 'machine').every((column) => column.freeze === 'none'));
  assert.deepEqual(defaults.columns.filter((column) => column.visible).map((column) => column.key),
    ['machine', 'serial', 'configuration', 'warehouse', 'status', 'purchasePrice', 'inbound', 'remarks']);
  assert.equal(defaults.columns.filter((column) => column.visible).reduce((width, column) => width + column.width, 44 + 44), 1188);
  assert.equal(getInventoryTableFrozenOffsets(defaults.columns, { selectionWidth: 44 }).machine.left, 44);
  defaults.columns[0].width = 400;
  assert.notEqual(createDefaultInventoryTablePreferences().columns[0].width, 400);
});

test('normalization drops unknown and repeated keys, clamps widths, and caps frozen columns', () => {
  const defaults = createDefaultInventoryTablePreferences();
  const value = normalizeInventoryTablePreferences({
    density: 'compact',
    columns: [
      { key: 'serial', visible: false, width: 9999, freeze: 'left' },
      { key: 'machine', visible: true, width: 12, freeze: 'left' },
      { key: 'configuration', visible: true, width: 120, freeze: 'right' },
      { key: 'remarks', visible: true, width: 150, freeze: 'left' },
      { key: 'source', visible: true, width: 200, freeze: 'right' },
      { key: 'purchasePrice', visible: true, width: 120, freeze: 'left' },
      { key: 'status', visible: true, width: 160, freeze: 'right' },
      { key: 'machine', visible: false, width: 300, freeze: 'right' },
      { key: 'unknown', visible: true, width: 50, freeze: 'left' },
    ],
  });

  assert.equal(value.density, 'compact');
  assert.deepEqual(value.columns.slice(0, 2).map((column) => column.key), ['serial', 'machine']);
  assert.equal(value.columns[0].width, 600);
  assert.equal(value.columns[1].width, 75);
  assert.equal(value.columns.filter((column) => column.visible && column.freeze !== 'none').length, 4);
  assert.deepEqual(value.columns.slice(0, 6).map((column) => column.freeze), ['left', 'left', 'right', 'left', 'right', 'none']);
  assert.equal(value.columns.length, defaults.columns.length);
});

test('malformed or all-hidden settings recover to a valid visible default', () => {
  assert.equal(normalizeInventoryTablePreferences(null).columns[0].visible, true);
  const hidden = normalizeInventoryTablePreferences({
    columns: createDefaultInventoryTablePreferences().columns.map((column) => ({ ...column, visible: false })),
  });
  assert.equal(hidden.columns.filter((column) => column.visible).length, 1);
});

test('switching to detailed fields hides that group summary and vice versa', () => {
  const defaults = createDefaultInventoryTablePreferences();
  const detailView = setInventoryTableColumnVisibility(defaults, 'brand', true);
  assert.equal(detailView.columns.find((column) => column.key === 'brand').visible, true);
  assert.equal(detailView.columns.find((column) => column.key === 'machine').visible, false);
  const multiDetailView = setInventoryTableColumnVisibility(detailView, 'model', true);
  assert.equal(multiDetailView.columns.find((column) => column.key === 'brand').visible, true);
  assert.equal(multiDetailView.columns.find((column) => column.key === 'model').visible, true);
  const summaryView = setInventoryTableColumnVisibility(multiDetailView, 'machine', true);
  assert.equal(summaryView.columns.find((column) => column.key === 'machine').visible, true);
  assert.equal(summaryView.columns.find((column) => column.key === 'brand').visible, false);
  assert.equal(summaryView.columns.find((column) => column.key === 'model').visible, false);
});

test('frozen offsets include selection and action columns and adapt for viewers', () => {
  const preferences = createDefaultInventoryTablePreferences();
  preferences.columns.find((column) => column.key === 'machine').freeze = 'left';
  preferences.columns.find((column) => column.key === 'configuration').freeze = 'left';
  preferences.columns.find((column) => column.key === 'inbound').freeze = 'right';
  const withSelection = getInventoryTableFrozenOffsets(preferences.columns, { selectionWidth: 44, actionsWidth: 96 });
  const forViewer = getInventoryTableFrozenOffsets(preferences.columns, { selectionWidth: 0, actionsWidth: 96 });
  assert.equal(withSelection.machine.left, 44);
  assert.equal(withSelection.configuration.left, 230);
  assert.equal(withSelection.inbound.right, 96);
  assert.equal(forViewer.machine.left, 0);
  assert.equal(forViewer.configuration.left, 186);
});

test('resizing one column clamps its width and moves following frozen columns', () => {
  const defaults = createDefaultInventoryTablePreferences();
  const withSecondFrozen = normalizeInventoryTablePreferences({
    ...defaults,
    columns: defaults.columns.map((column) => column.key === 'configuration' ? { ...column, freeze: 'left' } : column),
  });
  const resized = setInventoryTableColumnWidth(withSecondFrozen, 'machine', 235);
  assert.equal(resized.columns.find((column) => column.key === 'machine').width, 235);
  assert.equal(withSecondFrozen.columns.find((column) => column.key === 'machine').width, 186);
  assert.equal(resized.columns.find((column) => column.key === 'configuration').width, 188);
  assert.equal(getInventoryTableFrozenOffsets(resized.columns, { selectionWidth: 44 }).configuration.left, 279);
  assert.equal(setInventoryTableColumnWidth(resized, 'machine', 20).columns.find((column) => column.key === 'machine').width, 75);
  assert.equal(setInventoryTableColumnWidth(resized, 'machine', 999).columns.find((column) => column.key === 'machine').width, 600);
  assert.equal(setInventoryTableColumnWidth(resized, 'missing', 300), resized);
  assert.equal(normalizeInventoryTablePreferences(JSON.parse(JSON.stringify(resized))).columns.find((column) => column.key === 'machine').width, 235);
});

test('settings are isolated by account in local storage', () => {
  assert.notEqual(inventoryTablePreferenceStorageKey('admin-1'), inventoryTablePreferenceStorageKey('manager-1'));
  assert.match(inventoryTablePreferenceStorageKey('admin-1'), /^inventory-table-preferences:v3:/);
  assert.match(legacyInventoryTablePreferenceStorageKey('admin-1'), /^inventory-table-preferences:v2:/);
  assert.match(olderLegacyInventoryTablePreferenceStorageKey('admin-1'), /^inventory-table-preferences:v1:/);
});

test('customized historical widths, visibility, order and density are preserved', () => {
  const oldPreferences = previousPreferences(2);
  oldPreferences.columns.find((column) => column.key === 'brand').visible = true;
  oldPreferences.columns.find((column) => column.key === 'machine').visible = false;
  oldPreferences.columns.find((column) => column.key === 'model').width = 230;

  const migrated = migrateStoredInventoryTablePreferences(oldPreferences);
  assert.equal(migrated.columns.find((column) => column.key === 'remarks').width, 190);
  assert.equal(migrated.columns.find((column) => column.key === 'brand').visible, true);
  assert.equal(migrated.columns.find((column) => column.key === 'machine').visible, false);
  assert.equal(migrated.columns.find((column) => column.key === 'model').width, 230);
  assert.equal(migrated.columns[0].key, oldPreferences.columns[0].key);
  assert.equal(migrated.columns.some((column) => column.freeze === 'left'), false);

  const customRemarks = structuredClone(oldPreferences);
  customRemarks.columns.find((column) => column.key === 'remarks').width = 245;
  assert.equal(migrateStoredInventoryTablePreferences(customRemarks).columns.find((column) => column.key === 'remarks').width, 245);
});

test('complete untouched v1 and v2 defaults upgrade while customized versions remain intact', () => {
  const legacyDefault = previousPreferences(1);
  const migratedV1 = migrateLegacyInventoryTablePreferences(legacyDefault);
  assert.equal(migratedV1.columns.find((column) => column.key === 'source').visible, false);
  assert.equal(migratedV1.columns.find((column) => column.key === 'warehouse').visible, true);
  assert.equal(migratedV1.columns.find((column) => column.key === 'remarks').width, 80);

  const migratedV2 = migrateStoredInventoryTablePreferences(previousPreferences(2));
  assert.deepEqual(migratedV2, migratedV1);

  const customized = structuredClone(legacyDefault);
  customized.density = 'compact';
  customized.columns.find((column) => column.key === 'brand').visible = true;
  customized.columns.find((column) => column.key === 'remarks').width = 145;
  const migratedCustom = migrateLegacyInventoryTablePreferences(customized);
  assert.equal(migratedCustom.density, 'compact');
  assert.equal(migratedCustom.columns.find((column) => column.key === 'brand').visible, true);
  assert.equal(migratedCustom.columns.find((column) => column.key === 'remarks').width, 145);
  assert.equal(migratedCustom.columns[0].key, 'machine');
});

test('complete untouched v3 defaults upgrade while customized layouts retain their preferences', () => {
  const previousDefault = previousPreferences(3);
  const migratedDefault = migrateCurrentInventoryTablePreferences(previousDefault);
  assert.equal(migratedDefault.columns.find((column) => column.key === 'machine').freeze, 'left');

  const previousUnfrozen = structuredClone(previousDefault);
  previousUnfrozen.columns.find((column) => column.key === 'machine').freeze = 'none';
  assert.equal(migrateCurrentInventoryTablePreferences(previousUnfrozen).columns.find((column) => column.key === 'machine').freeze, 'left');

  const customized = structuredClone(previousDefault);
  customized.columns.find((column) => column.key === 'brand').visible = true;
  customized.columns.find((column) => column.key === 'machine').visible = false;
  const migratedCustom = migrateCurrentInventoryTablePreferences(customized);
  assert.equal(migratedCustom.columns.find((column) => column.key === 'machine').freeze, 'left');
  assert.equal(migratedCustom.columns.find((column) => column.key === 'brand').visible, true);
  assert.equal(migratedCustom.columns.find((column) => column.key === 'machine').visible, false);
});

test('freezing remains enabled only when the frozen columns leave room for scrolling content', () => {
  const columns = createDefaultInventoryTablePreferences().columns;
  assert.equal(canFreezeInventoryTableColumns(columns, 346), true);
  assert.equal(canFreezeInventoryTableColumns(columns, 345), false);
  columns.find((column) => column.key === 'serial').freeze = 'left';
  assert.equal(canFreezeInventoryTableColumns(columns, 346), false);
});

test('saved compact widths fill the 1396px results area without changing the stored layout', () => {
  const { columns } = createDefaultInventoryTablePreferences();
  const savedWidths = [128, 213, 159, 104, 75, 75, 88, 160];
  columns.filter(column => column.visible).forEach((column, index) => { column.width = savedWidths[index]; });
  const saved = structuredClone(columns);
  const baseWidths = [128, 213, 159, 104, 110, 110, 88, 160];
  for (const containerWidth of [804, 1000, 1192, 1280]) {
    const display = getInventoryTableDisplayColumns(columns, containerWidth - 88);
    assert.deepEqual(display.map(column => column.baseWidth), baseWidths);
    assert.ok(display.find(column => column.key === 'status').width >= 110);
    assert.ok(display.find(column => column.key === 'purchasePrice').width >= 110);
    assert.equal(display.reduce((sum, column) => sum + column.width, 88), Math.max(1160, containerWidth));
  }

  const wide = getInventoryTableDisplayColumns(columns, 1396 - 88);
  assert.equal(wide.reduce((sum, column) => sum + column.width, 88), 1396);
  assert.deepEqual(wide.map(column => column.baseWidth), baseWidths);
  assert.ok(wide.find(column => column.key === 'machine').width >= 186);
  assert.ok(wide.find(column => column.key === 'configuration').width >= 210);
  assert.ok(wide.find(column => column.key === 'status').width >= 125);
  assert.ok(wide.find(column => column.key === 'purchasePrice').width >= 110);
  assert.deepEqual(columns, saved);
});

test('default and viewer layouts fill the available area after hiding and reordering columns', () => {
  const { columns } = createDefaultInventoryTablePreferences();
  for (const selectionWidth of [44, 0]) {
    const fixedWidth = selectionWidth + 44;
    const available = 1396 - fixedWidth;
    const visible = getInventoryTableDisplayColumns(columns, available);
    assert.equal(visible.reduce((sum, column) => sum + column.width, fixedWidth), 1396);
    const reordered = columns.toReversed().map(column => column.key === 'machine' ? { ...column, visible: false } : column);
    const display = getInventoryTableDisplayColumns(reordered, available);
    assert.deepEqual(display.map(column => column.key), ['remarks', 'inbound', 'purchasePrice', 'status', 'warehouse', 'configuration', 'serial']);
    assert.equal(display.reduce((sum, column) => sum + column.width, fixedWidth), 1396);
  }
});

test('a single visible column can fill the table beyond the maximum preference width', () => {
  const { columns } = createDefaultInventoryTablePreferences();
  const display = getInventoryTableDisplayColumns(columns.slice(0, 1), 1308);
  assert.equal(display.length, 1);
  assert.equal(display[0].width, 1308);
  assert.equal(display[0].baseWidth, 186);
});

test('manual resizing changes only the preferred width and all frozen offsets use rendered widths', () => {
  const preferences = createDefaultInventoryTablePreferences();
  const columns = preferences.columns.filter(column => ['machine', 'serial', 'status', 'purchasePrice'].includes(column.key));
  columns[1].freeze = 'left';
  columns[2].freeze = 'right';
  columns[3].freeze = 'right';
  const original = getInventoryTableDisplayColumns(columns, 1308);
  const adjusted = setInventoryTableColumnWidth({ ...preferences, columns }, 'machine', original[0].baseWidth + 10);
  assert.deepEqual(adjusted.columns.map(column => column.width), [196, 174, 144, 110]);
  const display = getInventoryTableDisplayColumns(adjusted.columns, 1308);
  assert.ok(display[0].width > original[0].width);
  const offsets = getInventoryTableFrozenOffsets(display, { selectionWidth: 44, actionsWidth: 44 });
  assert.equal(offsets.serial.left, 44 + display[0].width);
  assert.equal(offsets.status.right, 44 + display[3].width);
  assert.equal(canFreezeInventoryTableColumns(display, 1308), false);
  const pair = getInventoryTableDisplayColumns(columns.slice(0, 2), 1308);
  assert.ok(pair[0].width > 600);
  assert.equal(getInventoryTableFrozenOffsets(pair).serial.left, pair[0].width);
});
