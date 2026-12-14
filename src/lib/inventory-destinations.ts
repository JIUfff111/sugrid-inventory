export const destinationLabels: Record<string, string> = {
  all: '全部档案', current_stock: '当前在库', renting: '出租在外', external: '外部保管', sold: '已售',
  in_transit: '调拨在途', after_sale: '售后中', returning: '退供中', returned: '已退供', unverified: '待核实',
};

export type CapabilityFlags = Partial<Record<'allowSales' | 'allowRentals' | 'allowTransfers' | 'allowSupplierReturns' | 'allowStockOperations', number | boolean | null>>;

export function inventoryBusinessCapabilityText(item: CapabilityFlags & {
  status: string;
  statusRecord?: CapabilityFlags | null;
}) {
  const labels = [
    item.allowSales && '销售',
    item.allowRentals && '出租',
    item.allowTransfers && '调拨',
    item.allowSupplierReturns && '退供',
  ].filter(Boolean);
  if (labels.length) return `可${labels.join('、')}`;
  const record = item.statusRecord;
  if (item.status === 'custom' && record) {
    const operations = [record.allowSales, record.allowRentals, record.allowTransfers, record.allowSupplierReturns];
    if (operations.every(value => Number(value ?? record.allowStockOperations) === 0)) return '全部暂停';
  }
  return '暂不可办';
}
