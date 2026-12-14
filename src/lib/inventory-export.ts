import { INVENTORY_TABLE_COLUMN_DEFINITIONS, type InventoryTableColumnKey } from '@/lib/inventory-table-preferences';
import { destinationLabels } from '@/lib/inventory-destinations';
import { formatProductName } from '@/lib/product-name';

export type InventoryExportRow = {
  id: string;
  productType: string;
  brand: string;
  model: string;
  year: string | number | null;
  cpu: string | null;
  ram: string | null;
  storage: string | null;
  gpu: string | null;
  screen: string | null;
  color: string | null;
  touchScreen: number | null;
  sn: string;
  itemNumber: string | null;
  remark: string | null;
  skuRemark: string | null;
  supplierName: string | null;
  purchaseNo: string | null;
  warehouseName: string | null;
  purchasePrice: number | null;
  status: string;
  businessLabel: string;
  customStatusName: string | null;
  customStatusLocation: string | null;
  afterSaleStockStatus: string | null;
  saleChannel: string | null;
  inboundDate: string;
  inboundDays: number | null;
  destination: string;
  daysInWarehouse: number | null;
  overdue: boolean;
};

export const INVENTORY_EXPORT_COLUMNS: ReadonlyArray<{ key: InventoryTableColumnKey; label: string }> =
  INVENTORY_TABLE_COLUMN_DEFINITIONS.map(({ key, label }) => ({ key, label }));

const STATUS_LABELS: Record<string, string> = {
  in_stock: '在库', sold: '已售', returning: '退货中', renting: '租赁中', reserved: '已预留',
  returned: '已退货', after_sale: '售后中', on_way: '在途', custom: '自定义状态',
};

function destination(row: InventoryExportRow) {
  const label = destinationLabels[row.destination] || '待核实';
  const detail = row.destination === 'after_sale' && row.afterSaleStockStatus === 'stored' ? '暂存'
    : row.destination === 'sold' ? row.saleChannel
    : row.destination === 'renting' && row.overdue ? '逾期未还'
    : row.destination === 'current_stock' ? row.customStatusLocation || row.warehouseName
    : row.customStatusLocation;
  return [label, detail].filter(Boolean).join(' · ');
}

export function inventoryExportValue(key: InventoryTableColumnKey, row: InventoryExportRow) {
  const status = row.customStatusName && (row.status === 'custom' || row.status === 'returning')
    ? `${row.status === 'returning' ? '退货中 · ' : ''}${row.customStatusName}`
    : STATUS_LABELS[row.status] || row.status || '未知';
  const configurations = [row.cpu, row.ram, row.storage, row.color && `颜色 ${row.color}`, row.gpu, row.screen, row.touchScreen ? '触屏' : ''].filter(Boolean).join(' · ');
  const remarks = [row.remark && `机器备注：${row.remark}`, row.skuRemark && `SKU备注：${row.skuRemark}`].filter(Boolean).join('；');
  const source = [row.supplierName, row.purchaseNo].filter(Boolean).join(' · ');
  const serial = [row.sn, row.itemNumber && `编号：${row.itemNumber}`].filter(Boolean).join(' · ');
  const first = row.inboundDays === null ? '待核实' : `${row.inboundDays} 天`;
  const stay = row.daysInWarehouse === null ? '待核实' : `${row.daysInWarehouse} 天`;
  const inboundDate = row.inboundDays === null ? '待核实' : row.inboundDate;
  const inbound = `${inboundDate} · 首次入库距今 ${first}`
    + (row.destination === 'current_stock' ? ` · 连续在仓 ${stay}` : '');
  const statusLabel = row.destination === 'in_transit' || row.destination === 'unverified' ? destinationLabels[row.destination] : status;
  const values: Record<InventoryTableColumnKey, unknown> = {
    machine: formatProductName(row, '未命名商品'), productType: row.productType, brand: row.brand, model: row.model, year: row.year,
    configuration: configurations, cpu: row.cpu, ram: row.ram, storage: row.storage, gpu: row.gpu, screen: row.screen,
    touchScreen: row.touchScreen == null ? '' : Number(row.touchScreen) ? '是' : '否',
    remarks, machineRemark: row.remark, skuRemark: row.skuRemark, serial, sn: row.sn, itemNumber: row.itemNumber,
    source, supplier: row.supplierName, purchaseNo: row.purchaseNo, warehouse: row.warehouseName,
    purchasePrice: row.purchasePrice, destination: destination(row),
    status: [destination(row), row.customStatusName, row.businessLabel].filter(Boolean).join(' · '),
    statusOnly: `${statusLabel} · ${row.businessLabel}`,
    inbound, inboundDate, inboundDays: row.destination === 'current_stock' ? `连续在仓 ${stay}` : `首次入库距今 ${first}`,
  };
  return values[key] ?? '';
}

export function csvCell(value: unknown) {
  const text = value == null ? '' : String(value);
  const safe = typeof value === 'string' && /^[\t\r\n ]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function inventoryRowsToCsv(rows: InventoryExportRow[], columns: InventoryTableColumnKey[]) {
  const labels = new Map(INVENTORY_EXPORT_COLUMNS.map(column => [column.key, column.label]));
  return `\ufeff${[columns.map(key => csvCell(labels.get(key) || key)), ...rows.map(row => columns.map(key => csvCell(inventoryExportValue(key, row))))]
    .map(line => line.join(',')).join('\r\n')}`;
}
