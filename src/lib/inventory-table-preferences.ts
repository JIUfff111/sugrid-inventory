export type InventoryTableColumnKey =
  | 'machine'
  | 'productType'
  | 'brand'
  | 'model'
  | 'year'
  | 'configuration'
  | 'cpu'
  | 'ram'
  | 'storage'
  | 'gpu'
  | 'screen'
  | 'touchScreen'
  | 'remarks'
  | 'machineRemark'
  | 'skuRemark'
  | 'serial'
  | 'sn'
  | 'itemNumber'
  | 'source'
  | 'supplier'
  | 'purchaseNo'
  | 'warehouse'
  | 'purchasePrice'
  | 'status'
  | 'statusOnly'
  | 'destination'
  | 'inbound'
  | 'inboundDate'
  | 'inboundDays';

export type InventoryTableDensity = 'compact' | 'normal' | 'comfortable';
export type InventoryTableFreeze = 'left' | 'none' | 'right';

export interface InventoryTableColumnPreference {
  key: InventoryTableColumnKey;
  visible: boolean;
  width: number;
  freeze: InventoryTableFreeze;
}

export interface InventoryTablePreferences {
  density: InventoryTableDensity;
  columns: InventoryTableColumnPreference[];
}

export const INVENTORY_TABLE_PREFERENCE_KEY = 'inventory-table-preferences:v3';
export const INVENTORY_TABLE_LEGACY_PREFERENCE_KEY = 'inventory-table-preferences:v2';
export const INVENTORY_TABLE_OLDER_LEGACY_PREFERENCE_KEY = 'inventory-table-preferences:v1';
export const INVENTORY_TABLE_COLUMN_MIN_WIDTH = 75;
export const INVENTORY_TABLE_COLUMN_MAX_WIDTH = 600;
export const INVENTORY_TABLE_MAX_FROZEN_COLUMNS = 4;
const PREVIOUS_WIDTHS: Partial<Record<InventoryTableColumnKey, number>> = {
  machine: 180, configuration: 210, remarks: 130, serial: 170, warehouse: 140, status: 160, inbound: 160,
};

export const INVENTORY_TABLE_COLUMN_DEFINITIONS: ReadonlyArray<{
  key: InventoryTableColumnKey;
  label: string;
  defaultWidth: number;
  defaultVisible?: boolean;
}> = [
  { key: 'machine', label: '机器信息（汇总）', defaultWidth: 186 },
  { key: 'productType', label: '产品类型', defaultWidth: 120, defaultVisible: false },
  { key: 'brand', label: '品牌', defaultWidth: 110, defaultVisible: false },
  { key: 'model', label: '型号', defaultWidth: 160, defaultVisible: false },
  { key: 'year', label: '年份', defaultWidth: 85, defaultVisible: false },
  { key: 'configuration', label: '配置（汇总）', defaultWidth: 188 },
  { key: 'cpu', label: 'CPU', defaultWidth: 150, defaultVisible: false },
  { key: 'ram', label: '内存', defaultWidth: 100, defaultVisible: false },
  { key: 'storage', label: '硬盘', defaultWidth: 110, defaultVisible: false },
  { key: 'gpu', label: '显卡', defaultWidth: 150, defaultVisible: false },
  { key: 'screen', label: '屏幕', defaultWidth: 120, defaultVisible: false },
  { key: 'touchScreen', label: '触屏', defaultWidth: 90, defaultVisible: false },
  { key: 'remarks', label: '备注（汇总）', defaultWidth: 80 },
  { key: 'machineRemark', label: '机器备注', defaultWidth: 190, defaultVisible: false },
  { key: 'skuRemark', label: 'SKU 备注', defaultWidth: 190, defaultVisible: false },
  { key: 'serial', label: 'SN / 编号（汇总）', defaultWidth: 174 },
  { key: 'sn', label: 'SN / IMEI', defaultWidth: 165, defaultVisible: false },
  { key: 'itemNumber', label: '编号', defaultWidth: 120, defaultVisible: false },
  { key: 'source', label: '采购来源（汇总）', defaultWidth: 210, defaultVisible: false },
  { key: 'supplier', label: '供应商', defaultWidth: 150, defaultVisible: false },
  { key: 'purchaseNo', label: '采购单号', defaultWidth: 150, defaultVisible: false },
  { key: 'warehouse', label: '仓库', defaultWidth: 98 },
  { key: 'purchasePrice', label: '采购价', defaultWidth: 110 },
  { key: 'status', label: '去向与业务资格（汇总）', defaultWidth: 144 },
  { key: 'statusOnly', label: '状态与业务资格', defaultWidth: 125, defaultVisible: false },
  { key: 'destination', label: '当前去向', defaultWidth: 170, defaultVisible: false },
  { key: 'inbound', label: '入库日期 / 库龄（汇总）', defaultWidth: 120 },
  { key: 'inboundDate', label: '首次入库日期', defaultWidth: 130, defaultVisible: false },
  { key: 'inboundDays', label: '在仓 / 首次入库天数', defaultWidth: 100, defaultVisible: false },
];

export const INVENTORY_TABLE_COLUMN_GROUPS: ReadonlyArray<{
  summary: InventoryTableColumnKey;
  details: InventoryTableColumnKey[];
}> = [
  { summary: 'machine', details: ['productType', 'brand', 'model', 'year'] },
  { summary: 'configuration', details: ['cpu', 'ram', 'storage', 'gpu', 'screen', 'touchScreen'] },
  { summary: 'remarks', details: ['machineRemark', 'skuRemark'] },
  { summary: 'serial', details: ['sn', 'itemNumber'] },
  { summary: 'source', details: ['supplier', 'purchaseNo'] },
  { summary: 'status', details: ['statusOnly', 'destination'] },
  { summary: 'inbound', details: ['inboundDate', 'inboundDays'] },
];

export function inventoryTablePreferenceStorageKey(userId: string) {
  return `${INVENTORY_TABLE_PREFERENCE_KEY}:${encodeURIComponent(userId)}`;
}

export function legacyInventoryTablePreferenceStorageKey(userId: string) {
  return `${INVENTORY_TABLE_LEGACY_PREFERENCE_KEY}:${encodeURIComponent(userId)}`;
}

export function olderLegacyInventoryTablePreferenceStorageKey(userId: string) {
  return `${INVENTORY_TABLE_OLDER_LEGACY_PREFERENCE_KEY}:${encodeURIComponent(userId)}`;
}

export function clampInventoryTableColumnWidth(value: unknown, fallback: number) {
  const width = Number(value);
  if (!Number.isFinite(width)) return fallback;
  return Math.min(INVENTORY_TABLE_COLUMN_MAX_WIDTH, Math.max(INVENTORY_TABLE_COLUMN_MIN_WIDTH, Math.round(width)));
}

// 表格按查找机器的顺序排列，导出和历史偏好仍使用原字段顺序。
const DEFAULT_GROUP_ORDER: InventoryTableColumnKey[] = [
  'machine', 'serial', 'configuration', 'warehouse', 'status', 'purchasePrice', 'inbound', 'remarks', 'source',
];
const defaultColumnOrder = DEFAULT_GROUP_ORDER.flatMap((key) => [
  key, ...(INVENTORY_TABLE_COLUMN_GROUPS.find((group) => group.summary === key)?.details ?? []),
]);
const orderedDefinitions = [...INVENTORY_TABLE_COLUMN_DEFINITIONS].sort((a, b) =>
  defaultColumnOrder.indexOf(a.key) - defaultColumnOrder.indexOf(b.key));

export function createDefaultInventoryTablePreferences(): InventoryTablePreferences {
  return {
    density: 'normal',
    columns: orderedDefinitions.map(({ key, defaultWidth, defaultVisible }) => ({
      key,
      visible: defaultVisible !== false,
      width: defaultWidth,
      freeze: key === 'machine' ? 'left' : 'none',
    })),
  };
}

export function normalizeInventoryTablePreferences(value: unknown): InventoryTablePreferences {
  const defaults = createDefaultInventoryTablePreferences();
  if (!value || typeof value !== 'object') return defaults;

  const candidate = value as Partial<InventoryTablePreferences>;
  const rawColumns = Array.isArray(candidate.columns) ? candidate.columns : [];
  const known = new Map(INVENTORY_TABLE_COLUMN_DEFINITIONS.map((definition) => [definition.key, definition]));
  const seen = new Set<InventoryTableColumnKey>();
  const columns: InventoryTableColumnPreference[] = [];

  for (const raw of rawColumns) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<InventoryTableColumnPreference>;
    if (typeof item.key !== 'string' || !known.has(item.key as InventoryTableColumnKey)) continue;
    const key = item.key as InventoryTableColumnKey;
    if (seen.has(key)) continue;
    seen.add(key);
    const fallback = defaults.columns.find((column) => column.key === key)!;
    columns.push({
      key,
      visible: typeof item.visible === 'boolean' ? item.visible : fallback.visible,
      width: clampInventoryTableColumnWidth(item.width, fallback.width),
      freeze: item.freeze === 'left' || item.freeze === 'right' ? item.freeze : 'none',
    });
  }

  for (const fallback of defaults.columns) {
    if (!seen.has(fallback.key)) columns.push(fallback);
  }

  if (!columns.some((column) => column.visible)) columns[0].visible = true;

  let frozenCount = 0;
  for (const column of columns) {
    if (!column.visible || column.freeze === 'none') continue;
    frozenCount += 1;
    if (frozenCount > INVENTORY_TABLE_MAX_FROZEN_COLUMNS) column.freeze = 'none';
  }

  return {
    density: candidate.density === 'compact' || candidate.density === 'comfortable' ? candidate.density : 'normal',
    columns,
  };
}

// 先匹配完整原始记录，再做容错归一化，避免把用户调过的列误判成默认值。
function matchesPreviousLayout(value: unknown, version: 1 | 2 | 3) {
  const candidate = value as Partial<InventoryTablePreferences> | null;
  const columns = candidate?.columns;
  if (candidate?.density !== 'normal' || !Array.isArray(columns) || columns.length !== INVENTORY_TABLE_COLUMN_DEFINITIONS.length) return false;
  return INVENTORY_TABLE_COLUMN_DEFINITIONS.every(({ key, defaultVisible, defaultWidth }, index) => {
    const column = columns[index];
    if (column?.key !== key) return false;
    let visible = defaultVisible !== false;
    if (version === 1 && (key === 'source' || key === 'warehouse')) visible = key === 'source';
    const width = version < 3 && key === 'remarks' ? 190 : PREVIOUS_WIDTHS[key] ?? defaultWidth;
    // v3 曾发布过不冻结和左侧冻结机型两个默认版本。
    const validFreeze = column.freeze === 'none' || (version === 3 && key === 'machine' && column.freeze === 'left');
    return validFreeze && column.visible === visible && column.width === width;
  });
}

export function migrateLegacyInventoryTablePreferences(value: unknown) {
  return matchesPreviousLayout(value, 1) ? createDefaultInventoryTablePreferences() : normalizeInventoryTablePreferences(value);
}

export function migrateStoredInventoryTablePreferences(value: unknown) {
  return matchesPreviousLayout(value, 2) ? createDefaultInventoryTablePreferences() : normalizeInventoryTablePreferences(value);
}

export function migrateCurrentInventoryTablePreferences(value: unknown) {
  return matchesPreviousLayout(value, 3) ? createDefaultInventoryTablePreferences() : normalizeInventoryTablePreferences(value);
}

export function setInventoryTableColumnVisibility(
  preferences: InventoryTablePreferences,
  key: InventoryTableColumnKey,
  visible: boolean,
) {
  const detailsGroup = INVENTORY_TABLE_COLUMN_GROUPS.find((group) => group.details.includes(key));
  const summaryGroup = INVENTORY_TABLE_COLUMN_GROUPS.find((group) => group.summary === key);
  const columns = preferences.columns.map((column) => {
    if (column.key === key) return { ...column, visible };
    if (!visible && summaryGroup?.details.includes(column.key)) return { ...column, visible: false };
    if (visible && detailsGroup?.summary === column.key) return { ...column, visible: false };
    if (visible && summaryGroup?.details.includes(column.key)) return { ...column, visible: false };
    return column;
  });
  return normalizeInventoryTablePreferences({ ...preferences, columns });
}

export function setInventoryTableColumnWidth(
  preferences: InventoryTablePreferences,
  key: InventoryTableColumnKey,
  width: number,
): InventoryTablePreferences {
  const column = preferences.columns.find((item) => item.key === key);
  if (!column) return preferences;
  const nextWidth = clampInventoryTableColumnWidth(width, column.width);
  if (nextWidth === column.width) return preferences;
  return {
    ...preferences,
    columns: preferences.columns.map((item) => item.key === key ? { ...item, width: nextWidth } : item),
  };
}

// 根据内容长度分配空余空间，固定的选择、详情列不参与分配。
const columnGrowthWeights: Partial<Record<InventoryTableColumnKey, number>> = {
  machine: 7, model: 7, configuration: 8, status: 4, statusOnly: 4, destination: 4,
  purchasePrice: 2, inbound: 2,
};

// 历史设置可能把状态和采购价缩到 75px，先为表头和常用金额留出空间。
export function getInventoryTableDisplayMinWidth(key: InventoryTableColumnKey) {
  return key === 'status' || key === 'purchasePrice' ? 110 : INVENTORY_TABLE_COLUMN_MIN_WIDTH;
}

export function getInventoryTableDisplayColumns(columns: InventoryTableColumnPreference[], availableWidth: number) {
  const visible = columns.filter((column) => column.visible).map((column) => {
    const baseWidth = Math.max(column.width, getInventoryTableDisplayMinWidth(column.key));
    return { ...column, baseWidth, width: baseWidth };
  });
  const baseWidth = visible.reduce((sum, column) => sum + column.baseWidth, 0);
  const extraWidth = Math.round(availableWidth) - baseWidth;
  if (extraWidth <= 0) return visible;

  // 累计取整保证各列之和恰好等于表宽。拖动与键盘调宽使用扩展前的基础宽度。
  const totalWeight = visible.reduce((sum, column) => sum + (columnGrowthWeights[column.key] ?? 1), 0);
  let weight = 0;
  let allocated = 0;
  for (const column of visible) {
    weight += columnGrowthWeights[column.key] ?? 1;
    const target = Math.round(extraWidth * weight / totalWeight);
    column.width += target - allocated;
    allocated = target;
  }
  return visible;
}

export function canFreezeInventoryTableColumns(columns: InventoryTableColumnPreference[], availableWidth: number) {
  const frozenWidth = columns.reduce((width, column) =>
    column.visible && column.freeze !== 'none' ? width + column.width : width, 0);
  // 为中间横向滚动的内容保留约一个常规数据列的宽度。
  return availableWidth >= frozenWidth + 160;
}

export function getInventoryTableFrozenOffsets(
  columns: InventoryTableColumnPreference[],
  options: { selectionWidth?: number; actionsWidth?: number } = {},
) {
  const offsets: Partial<Record<InventoryTableColumnKey, { left?: number; right?: number }>> = {};
  const visible = columns.filter((column) => column.visible);
  let left = options.selectionWidth || 0;
  for (const column of visible) {
    if (column.freeze !== 'left') continue;
    offsets[column.key] = { ...offsets[column.key], left };
    left += column.width;
  }

  let right = options.actionsWidth || 0;
  for (const column of [...visible].reverse()) {
    if (column.freeze !== 'right') continue;
    offsets[column.key] = { ...offsets[column.key], right };
    right += column.width;
  }
  return offsets;
}
