export type AnalysisItem = {
  id: string;
  sn: string;
  itemNumber: string | null;
  brand: string;
  model: string;
  year: number | null;
  status: string;
  destination: string;
  customStatusId: string | null;
  customStatusName: string | null;
  warehouseName: string | null;
  supplierName: string | null;
  purchasePrice: number;
  inboundDate: string;
  inboundDays: number | null;
  daysInWarehouse: number | null;
  dueDate: string | null;
  overdue: boolean;
  available: number;
};

export const groupLabels = {
  byModel: '品牌型号', byBrand: '品牌', byDestination: '去向', byCustomStatus: '自定义状态',
  bySupplier: '供应商', byAge: '连续在仓天数',
};
export type Dimension = keyof typeof groupLabels;
export type Group = { id: string; name: string; count: number; inStock: number; cost: number };
export type AnalysisData = Record<Dimension, Group[]> & {
  summary: { total: number; totalCost: number; averageCost: number };
  details: AnalysisItem[];
  warehouseName: string | null;
  statusNames: string[];
};

export function ageBand(days: number | null) {
  if (days === null) return '日期待核实';
  if (days <= 7) return '0–7 天';
  if (days <= 30) return '8–30 天';
  if (days < 90) return '31–89 天';
  return '90 天及以上';
}

// Use the same keys to build groups and to select their members on drill-down.
export function groupId(row: AnalysisItem, dimension: Dimension) {
  switch (dimension) {
    case 'byBrand': return row.brand?.trim() || '';
    case 'byModel': return JSON.stringify([row.brand?.trim(), row.model?.trim()]);
    case 'bySupplier': return row.supplierName?.trim() || '';
    case 'byDestination': return row.destination;
    case 'byCustomStatus': return row.customStatusId || '';
    case 'byAge': return row.destination === 'current_stock' ? ageBand(row.daysInWarehouse) : null;
  }
}

export const attentionFilters = {
  stale: { label: '在仓 ≥90 天', matches: (row: AnalysisItem) => (row.daysInWarehouse ?? 0) >= 90 },
  overdue: { label: '逾期未还', matches: (row: AnalysisItem) => row.overdue },
  verify: { label: '待核实', matches: (row: AnalysisItem) => row.destination === 'unverified' || row.inboundDays === null
    || (row.destination === 'current_stock' && row.daysInWarehouse === null) || (row.destination === 'renting' && !row.dueDate) },
};

export function summarizeCosts(rows: AnalysisItem[]) {
  const cents = rows.reduce((sum, row) => sum + Math.round(row.purchasePrice * 100), 0);
  return { total: rows.length, totalCost: cents / 100, averageCost: rows.length ? Math.round(cents / rows.length) / 100 : 0 };
}
