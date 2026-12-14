import { uniqueMachineScanTokens } from '@/lib/machine-scan';
import { confirmedLocation, inventoryDestinationSql, inventoryOperationEligibleSql, stockEligibleSql, type InventoryBusinessOperation } from '@/lib/inventory-status';

const operations = new Map<string, InventoryBusinessOperation>([
  ['sales', 'sales'], ['sale', 'sales'], ['rental', 'rentals'], ['rentals', 'rentals'],
  ['transfer', 'transfers'], ['transfers', 'transfers'], ['supplier-return', 'supplierReturns'], ['supplierReturns', 'supplierReturns'],
]);

const destinations = ['current_stock','renting','external','sold','in_transit','after_sale','returned','returning','unverified'];

// Movement order follows the ledger, even for backdated rental returns. Corrections
// cancel only their own movements. An unmatched cancellation leaves the date unknown.
export const inventoryTimingSelect = `
  i.inboundDate,
  (SELECT r.rentalEndDate FROM rental_records r WHERE r.id=i.rentalRecordId AND r.inventoryId=i.id
    AND r.deleted=0 AND r.status='renting') AS dueDate,
  (SELECT CASE
    WHEN m.movementType='rental_return' THEN COALESCE((SELECT r.returnDate FROM rental_records r
      WHERE r.id=m.referenceId AND r.inventoryId=i.id AND r.status='returned'), '')
    WHEN m.movementType IN ('transfer_in','sales_return','after_sale_restock')
      OR (m.movementType IN ('custom_status_end','custom_status_transition') AND json_valid(m.snapshot)
        AND CASE WHEN json_valid(m.snapshot) THEN COALESCE(json_extract(m.snapshot,'$.previousStatus.locationType'),
          json_extract(m.snapshot,'$.statusRecord.locationType')) END='external')
      THEN COALESCE(date(m.createdAt,'+8 hours'),'')
    ELSE '' END
    FROM inventory_movements m WHERE m.inventoryId=i.id AND (
      m.movementType IN ('rental_return','transfer_in','sales_return','after_sale_restock',
        'sale','sale_out','supplier_return','supplier_return_out','rental_out','exchange_out','transfer_out','after_sale_receive')
      OR (m.movementType='sale_cancel' AND NOT EXISTS (SELECT 1 FROM inventory_movements sale
        WHERE sale.inventoryId=m.inventoryId AND sale.referenceType='sales_record' AND m.referenceType=sale.referenceType
          AND sale.referenceId=m.referenceId AND sale.referenceId<>'' AND sale.movementType IN ('sale','sale_out') AND sale.rowid<m.rowid))
      OR (m.movementType IN ('custom_status_start','custom_status_end','custom_status_transition') AND
        CASE WHEN json_valid(m.snapshot) THEN
          NOT EXISTS (SELECT 1 FROM inventory_status_records hist WHERE hist.inventoryId=i.id
            AND hist.id=COALESCE(json_extract(m.snapshot,'$.previousStatus.id'),json_extract(m.snapshot,'$.statusRecord.id'))
            AND hist.locationType='warehouse' AND ${confirmedLocation('hist')})
          OR (m.movementType='custom_status_transition' AND json_extract(m.snapshot,'$.nextStatus.locationType') IS NOT 'warehouse')
        ELSE 1 END))
    AND NOT EXISTS (SELECT 1 FROM inventory_movements cancelled WHERE m.movementType IN ('sale','sale_out','custom_status_end')
      AND m.referenceType='sales_record' AND m.referenceId<>'' AND cancelled.inventoryId=m.inventoryId
      AND cancelled.referenceType=m.referenceType AND cancelled.referenceId=m.referenceId
      AND cancelled.movementType='sale_cancel' AND cancelled.rowid>m.rowid)
    AND NOT EXISTS (SELECT 1 FROM inventory_movements undo WHERE undo.inventoryId=m.inventoryId
      AND undo.referenceType='inventory_status_undo' AND undo.referenceId=m.id AND undo.movementType='custom_status_undo')
    ORDER BY m.rowid DESC LIMIT 1) AS lastEntry`;

export type InventoryTiming = { inboundDate: string; lastEntry: string | null; dueDate: string | null; destination: string };

function businessDate(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:[T ]|$)/.test(value)) return null;
  const date = value.slice(0, 10);
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : null;
}

export function inventoryTiming<T extends InventoryTiming>(row: T) {
  const { lastEntry, ...item } = row;
  const day = 86400000;
  const today = Math.floor((Date.now() + 8 * 3600000) / day) * day;
  const first = businessDate(row.inboundDate);
  const entry = lastEntry === null ? first : businessDate(lastEntry);
  const due = row.destination === 'renting' ? businessDate(row.dueDate) : null;
  return {
    ...item,
    inboundDays: first !== null && first <= today ? (today - first) / day : null,
    daysInWarehouse: row.destination === 'current_stock' && entry !== null && entry <= today && (first === null || first <= entry)
      ? (today - entry) / day : null,
    dueDate: due === null ? null : row.dueDate,
    overdue: due !== null && due < today,
  };
}

export interface InventoryFilters {
  brand?: string;
  model?: string;
  inboundFrom?: string;
  inboundTo?: string;
  productType?: string;
  cpu?: string;
  ram?: string;
  storage?: string;
  gpu?: string;
  screen?: string;
  color?: string;
  snContains?: string;
  itemNumberContains?: string;
  remarks?: string;
  touchScreen?: string;
}

const containsFilters: Array<[keyof InventoryFilters, string]> = [
  ['productType', 'i.productType'],
  ['cpu', 'i.cpu'],
  ['ram', 'i.ram'],
  ['storage', 'i.storage'],
  ['gpu', 'i.gpu'],
  ['screen', 'i.screen'],
  ['color', 'i.color'],
  ['snContains', 'i.sn'],
  ['itemNumberContains', 'i.itemNumber'],
];

const stringFilterKeys: Array<keyof InventoryFilters> = [
  'brand', 'model', 'inboundFrom', 'inboundTo', 'productType', 'cpu', 'ram', 'storage', 'gpu', 'screen', 'color',
  'snContains', 'itemNumberContains', 'remarks', 'touchScreen',
];

function containsPattern(value: string) {
  return `%${value.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_')}%`;
}

export function inventoryFiltersFromParams(searchParams: URLSearchParams): InventoryFilters {
  return Object.fromEntries(stringFilterKeys
    .map(key => [key, searchParams.get(key)?.trim() || undefined])
    .filter(([, value]) => value !== undefined)) as InventoryFilters;
}

export function validateInventoryQuery(searchParams: URLSearchParams) {
  const business = searchParams.get('business');
  if (business && business !== 'paused' && !operations.has(business)) return '业务资格无效';
  const statuses = searchParams.getAll('customStatusId');
  if (statuses.length > 500 || statuses.some(value => value.length > 120)) return '自定义状态筛选无效';
  if ((searchParams.get('inventoryId') || '').length > 120) return '机器档案 ID 无效';
  for (const key of ['search', 'configSearch', ...stringFilterKeys]) {
    if ((searchParams.get(key) || '').length > 200) return `${key === 'configSearch' ? '配置搜索' : '筛选条件'}不能超过 200 个字符`;
  }
  const serials = uniqueMachineScanTokens(searchParams.getAll('sn').map(value => value.trim()).filter(Boolean));
  if (serials.length > 100) return '一次最多查询 100 个 SN';
  if (serials.some(value => value.length > 200)) return 'SN 长度不能超过 200 个字符';
  if (searchParams.get('touchScreen') && !['0', '1'].includes(searchParams.get('touchScreen')!)) return '触屏筛选值无效';
  const inboundFrom = searchParams.get('inboundFrom')?.trim() || '';
  const inboundTo = searchParams.get('inboundTo')?.trim() || '';
  const validDate = (value: string) => !value || /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!validDate(inboundFrom) || !validDate(inboundTo)) return '入库日期格式无效';
  if (inboundFrom && inboundTo && inboundFrom > inboundTo) return '入库日期范围无效，请检查开始和结束日期';
  return null;
}

export function getInventoryWhere(searchParams: URLSearchParams) {
  const search = searchParams.get('search')?.trim() || '';
  const status = searchParams.get('status')?.trim() || '';
  const configSearch = searchParams.get('configSearch')?.trim() || '';
  const serials = uniqueMachineScanTokens(searchParams.getAll('sn').map(value => value.trim()).filter(Boolean));
  const filters = inventoryFiltersFromParams(searchParams);
  const where = getWhere(search, status, filters, serials, configSearch, searchParams.get('searchMode')?.trim() || '');
  const inventoryId = searchParams.get('inventoryId')?.trim();
  if (inventoryId) {
    where.clause += ' AND i.id = ?';
    where.params.push(inventoryId);
  }
  const statuses = [...new Set(searchParams.getAll('customStatusId').map(value => value.trim()).filter(Boolean))];
  if (statuses.length) {
    where.clause += ` AND EXISTS (SELECT 1 FROM inventory_status_records cr WHERE cr.id=i.currentStatusRecordId
      AND cr.inventoryId=i.id AND cr.definitionId IN (${statuses.map(() => '?').join(',')}) AND cr.closedAt IS NULL)`;
    where.params.push(...statuses);
  }
  for (const key of ['business','availableFor']) {
    const value = searchParams.get(key);
    if (!value) continue;
    const operation = operations.get(value);
    if (operation) where.clause += ` AND ${inventoryOperationEligibleSql(operation)}`;
    else if (key === 'business' && value === 'paused') {
      where.clause += ` AND i.status='custom' AND EXISTS (SELECT 1 FROM inventory_status_records cr
        JOIN inventory_status_definitions d ON d.id=cr.definitionId WHERE cr.id=i.currentStatusRecordId
        AND cr.inventoryId=i.id AND cr.closedAt IS NULL AND COALESCE(cr.allowSales,d.allowStockOperations)=0
        AND COALESCE(cr.allowRentals,d.allowStockOperations)=0 AND COALESCE(cr.allowTransfers,d.allowStockOperations)=0
        AND COALESCE(cr.allowSupplierReturns,d.allowStockOperations)=0)`;
    } else where.clause += ` AND ${stockEligibleSql()}`;
  }
  return where;
}

export function getWhere(
  search: string,
  status: string,
  filters: InventoryFilters = {},
  serials: string[] = [],
  configSearch = '',
  searchMode = '',
): { clause: string; params: (string | number)[] } {
  const conditions = ['i.deleted = 0'];
  const params: (string | number)[] = [];

  if (serials.length) {
    const placeholders = serials.map(() => '?').join(',');
    const normalizedSerials = serials.map(value => value.toLocaleLowerCase());
    conditions.push(`(lower(i.sn) IN (${placeholders}) OR lower(COALESCE(i.itemNumber,'')) IN (${placeholders}))`);
    params.push(...normalizedSerials, ...normalizedSerials);
  } else if (search && searchMode === 'machine') {
    const pattern = containsPattern(search);
    conditions.push("(i.sn LIKE ? ESCAPE '!' OR i.itemNumber LIKE ? ESCAPE '!')");
    params.push(pattern, pattern);
  } else if (search) {
    const pattern = containsPattern(search);
    conditions.push(`(
      i.sn LIKE ? ESCAPE '!' OR i.itemNumber LIKE ? ESCAPE '!' OR i.brand LIKE ? ESCAPE '!' OR i.model LIKE ? ESCAPE '!' OR i.year LIKE ? ESCAPE '!' OR
      i.cpu LIKE ? ESCAPE '!' OR i.ram LIKE ? ESCAPE '!' OR i.gpu LIKE ? ESCAPE '!' OR
      i.storage LIKE ? ESCAPE '!' OR i.screen LIKE ? ESCAPE '!' OR i.color LIKE ? ESCAPE '!' OR i.supplierName LIKE ? ESCAPE '!' OR
      po.purchaseNo LIKE ? ESCAPE '!' OR i.saleOrderNo LIKE ? ESCAPE '!' OR i.remark LIKE ? ESCAPE '!' OR
      i.skuRemark LIKE ? ESCAPE '!'
    )`);
    params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern,
      pattern, pattern, pattern, pattern, pattern, pattern, pattern);
  }

  if (configSearch) {
    const terms = configSearch.split(/\s+/).filter(Boolean);
    for (const term of terms) {
      const pattern = containsPattern(term);
      conditions.push(`(
        i.productType LIKE ? ESCAPE '!' OR i.brand LIKE ? ESCAPE '!' OR i.model LIKE ? ESCAPE '!' OR
        i.year LIKE ? ESCAPE '!' OR i.cpu LIKE ? ESCAPE '!' OR i.ram LIKE ? ESCAPE '!' OR
        i.storage LIKE ? ESCAPE '!' OR i.gpu LIKE ? ESCAPE '!' OR i.screen LIKE ? ESCAPE '!' OR i.color LIKE ? ESCAPE '!' OR
        i.supplierName LIKE ? ESCAPE '!' OR po.purchaseNo LIKE ? ESCAPE '!' OR i.saleOrderNo LIKE ? ESCAPE '!' OR
        i.remark LIKE ? ESCAPE '!' OR i.skuRemark LIKE ? ESCAPE '!'
      )`);
      params.push(
        pattern, pattern, pattern, pattern, pattern, pattern, pattern,
        pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern,
      );
    }
  }

  if (destinations.includes(status)) { conditions.push(`${inventoryDestinationSql()} = ?`); params.push(status); }
  else if (status && status !== 'all') { conditions.push('i.status = ?'); params.push(status); }

  if (filters.brand) { conditions.push('i.brand = ?'); params.push(filters.brand); }
  if (filters.model) { conditions.push('i.model = ?'); params.push(filters.model); }
  if (filters.inboundFrom) { conditions.push('date(i.inboundDate) >= date(?)'); params.push(filters.inboundFrom); }
  if (filters.inboundTo) { conditions.push('date(i.inboundDate) <= date(?)'); params.push(filters.inboundTo); }

  for (const [key, column] of containsFilters) {
    const value = filters[key];
    if (value) {
      conditions.push(`${column} LIKE ? ESCAPE '!'`);
      params.push(containsPattern(value));
    }
  }
  if (filters.remarks) {
    conditions.push("(i.remark LIKE ? ESCAPE '!' OR i.skuRemark LIKE ? ESCAPE '!')");
    const pattern = containsPattern(filters.remarks);
    params.push(pattern, pattern);
  }
  if (filters.touchScreen) {
    conditions.push('i.touchScreen = ?');
    params.push(Number(filters.touchScreen));
  }

  return { clause: `WHERE ${conditions.join(' AND ')}`, params };
}
