import { createPaginatedResponse, parsePaginationParams } from '@/lib/api-helpers';
import db from '@/lib/db';
import { parseRentalOrderKey, readRentalOrderInfo } from '@/lib/rental-order-info';
import { readRentalSettlementEntries, rentalSettlementCtes, rentalSettlementCtesFor, rentalSettlementColumns, serializeRentalSettlement, type RentalSettlement } from '@/lib/rental-settlement';

type RentalRow = {
  id: string;
  rentalTotalPrice: number;
  daysUntilDue: number | null;
  isOverdue: number;
  isDueSoon: number;
  renewalTotal?: number;
};

type DueStatus = 'overdue' | 'today' | 'soon' | 'normal';
type DueFilter = Exclude<DueStatus, 'normal'> | 'all';
type StatusFilter = 'all' | 'renting' | 'returned' | 'purchased' | 'closed';
type SettlementFilter = 'all' | 'receipts' | 'pending' | 'completed';

export type RentalWorkspaceOrder = {
  key: string;
  rentalNo: string;
  customerName: string;
  totalCount: number;
  matchedCount: number;
  activeCount: number;
  returnedCount: number;
  boughtOutCount: number;
  nearestDueDate: string | null;
  latestReturnDate: string | null;
  startDate: string | null;
  agreedDueFrom: string | null;
  agreedDueTo: string | null;
  actualEndDate: string | null;
  orderUpdatedAt: string | null;
  totalPrice: number;
  settlement: RentalSettlement;
};

type RentalWorkspaceOrderRow = Omit<RentalWorkspaceOrder, 'settlement'> & Parameters<typeof serializeRentalSettlement>[0];

type WorkspaceParams = {
  view: 'orders' | 'machines';
  status: StatusFilter;
  settlement: SettlementFilter;
  due: DueFilter;
  search: string;
  page: number;
  pageSize: number;
};

export function parseRentalWorkspaceParams(params: URLSearchParams): WorkspaceParams | null {
  const view = params.get('view')?.trim() || 'orders';
  const status = params.get('status')?.trim() || 'all';
  const due = params.get('due')?.trim() || 'all';
  const settlement = params.get('settlement')?.trim() || 'all';
  if (view !== 'orders' && view !== 'machines') return null;
  if (status !== 'all' && status !== 'renting' && status !== 'returned' && status !== 'purchased' && status !== 'closed') return null;
  if (due !== 'all' && due !== 'overdue' && due !== 'today' && due !== 'soon') return null;
  if (settlement !== 'all' && settlement !== 'receipts' && settlement !== 'pending' && settlement !== 'completed') return null;
  return { view, status, settlement, due, search: params.get('search')?.trim() || '', ...parsePaginationParams(params) };
}

const inventoryJoin = 'LEFT JOIN inventory i ON i.id = r.inventoryId';
const orderJoin = 'LEFT JOIN rental_orders ro ON ro.id = r.rentalOrderId';
const rentalOrderKey = `CASE WHEN NULLIF(r.rentalOrderId, '') IS NULL THEN 'legacy:' || r.id ELSE 'order:' || r.rentalOrderId END`;
const rentalEndDay = 'date(r.rentalEndDate)';
const orderMachineCount = '(SELECT COUNT(*) FROM rental_records siblings WHERE siblings.rentalOrderId = r.rentalOrderId AND siblings.deleted = 0)';
const renewalTotal = '(SELECT COALESCE(SUM(totalAmount), 0) FROM rental_renewals WHERE rentalRecordId = r.id)';

function rentalRowsSelect(today: string, soon: string, includeWorkspaceFields = false) {
  return `SELECT r.*, COALESCE(ro.rentalNo, r.rentalNo) AS displayRentalNo,
    ro.handlerUserId, ro.handlerName, ro.salespersonName, ro.sourceType, ro.platformName, ro.platformOrderNo,
    ${includeWorkspaceFields ? `CASE WHEN NULLIF(r.rentalOrderId, '') IS NULL THEN 1 ELSE ${orderMachineCount} END` : orderMachineCount} AS orderMachineCount,
    sr.transactionType AS saleTransactionType, sr.buyoutBuyerName, sr.buyoutSource,
    sr.depositRefundAmount, sr.depositAppliedAmount, sr.depositRetainedAmount, sr.settlementAdjustment, sr.settlementNote,
    i.year AS year, i.color AS color, i.warehouseId AS warehouseId,
    CASE WHEN i.deleted = 0 THEN i.sn END AS currentInventorySn,
    CAST(julianday(${rentalEndDay}) - julianday(${today}) AS INTEGER) AS daysUntilDue,
    CASE WHEN r.status = 'renting' AND ${rentalEndDay} < ${today} THEN 1 ELSE 0 END AS isOverdue,
    CASE WHEN r.status = 'renting' AND ${rentalEndDay} >= ${today} AND ${rentalEndDay} <= ${soon} THEN 1 ELSE 0 END AS isDueSoon
    ${includeWorkspaceFields ? `, ${rentalOrderKey} AS orderKey, ${renewalTotal} AS renewalTotal` : ''}
    FROM rental_records r ${inventoryJoin} ${orderJoin}
    LEFT JOIN sales_records sr ON sr.id = r.salesRecordId`;
}

export const legacyRentalRowsSelect = rentalRowsSelect("date('now', '+8 hours')", "date('now', '+8 hours', '+3 day')");
const workspaceRentalRowsSelect = rentalRowsSelect('@today', '@soon', true);

function rentalDueRange() {
  // Apply the same Beijing date to the entire request, including requests at midnight.
  const beijingNow = Date.now() + 8 * 60 * 60 * 1000;
  return {
    today: new Date(beijingNow).toISOString().slice(0, 10),
    soon: new Date(beijingNow + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  };
}

function rentalDueStatus(row: RentalRow): DueStatus {
  if (row.isOverdue) return 'overdue';
  if (!row.isDueSoon) return 'normal';
  return row.daysUntilDue === 0 ? 'today' : 'soon';
}

function cumulativeRentalAmount(row: RentalRow, total: number) {
  return Math.round((Number(row.rentalTotalPrice || 0) + total + Number.EPSILON) * 100) / 100;
}

export function serializeRentalDetails<T extends RentalRow>(rows: T[], legacy = false) {
  if (!rows.length) return [];
  const movements = db.prepare(`SELECT id, inventoryId, warehouseId, fromWarehouseId, toWarehouseId, movementType, quantity,
    referenceType, referenceId, actorId, note, createdAt FROM inventory_movements
    WHERE referenceType = 'rental' AND referenceId = ? ORDER BY createdAt ASC`);
  const events = db.prepare(`SELECT e.id, e.eventType, e.note, e.beforeData, e.afterData, e.actorId, e.createdAt,
    COALESCE(NULLIF(u.realName, ''), u.username) AS actorName
    FROM rental_events e LEFT JOIN users u ON u.id = e.actorId
    WHERE e.rentalRecordId = ? ORDER BY e.createdAt DESC, e.rowid DESC`);
  const renewals = db.prepare(`SELECT rr.*, COALESCE(u.realName, u.username, '未记录') AS actorName
    FROM rental_renewals rr LEFT JOIN users u ON u.id = rr.actorId
    WHERE rr.rentalRecordId = ? ORDER BY rr.createdAt DESC, rr.rowid DESC`);
  const sumRenewals = db.prepare('SELECT COALESCE(SUM(totalAmount), 0) AS total FROM rental_renewals WHERE rentalRecordId = ?');
  return rows.map(row => {
    const renewalTotal = row.renewalTotal ?? (sumRenewals.get(row.id) as { total: number }).total;
    const dueStatus = legacy
      ? row.isOverdue ? 'overdue' : row.isDueSoon ? 'due_soon' : 'normal'
      : rentalDueStatus(row);
    return {
      ...row,
      dueStatus,
      movements: movements.all(row.id),
      events: events.all(row.id),
      renewals: renewals.all(row.id),
      renewalTotal,
      cumulativeRentalAmount: cumulativeRentalAmount(row, renewalTotal),
    };
  });
}

const searchColumns = [
  'r.rentalNo', 'ro.rentalNo', 'r.sn', 'CASE WHEN i.deleted = 0 THEN i.sn END',
  'r.brand', 'r.model', 'CAST(i.year AS TEXT)', 'i.color',
  'r.customerName', 'r.customerPhone', 'ro.customerName', 'ro.customerPhone',
  'ro.handlerName', 'ro.salespersonName', 'ro.platformName', 'ro.platformOrderNo',
];

function matchingRowsSql(search: string, due: DueFilter) {
  const conditions = [];
  if (search) {
    conditions.push(`(${searchColumns.map(column => `${column} LIKE @pattern ESCAPE '!'`).join(' OR ')})`);
  }
  if (due !== 'all') {
    conditions.push("r.status = 'renting'");
    if (due === 'overdue') conditions.push(`${rentalEndDay} < @today`);
    if (due === 'today') conditions.push(`${rentalEndDay} = @today`);
    if (due === 'soon') conditions.push(`${rentalEndDay} > @today AND ${rentalEndDay} <= @soon`);
  }
  return conditions.join(' AND ') || '1';
}

function orderStatusSql(status: StatusFilter) {
  switch (status) {
    case 'renting': return 'activeCount > 0';
    case 'returned': return 'returnedCount = totalCount';
    case 'purchased': return 'boughtOutCount = totalCount';
    case 'closed': return 'activeCount = 0';
    default: return '1';
  }
}

function rentalOrderGroupsSql(matchingRows: string, status: StatusFilter, extraWhere = '', search = '') {
  return `SELECT ${rentalOrderKey} AS key,
    NULLIF(r.rentalOrderId, '') AS orderId,
    CASE WHEN NULLIF(r.rentalOrderId, '') IS NULL THEN r.id END AS legacyId,
    COALESCE(MAX(ro.rentalNo), MAX(r.rentalNo)) AS rentalNo,
    COALESCE(MAX(ro.customerName), MAX(r.customerName)) AS customerName,
    COUNT(*) AS totalCount,
    SUM(CASE WHEN ${matchingRows} THEN 1 ELSE 0 END) AS matchedCount,
    COUNT(CASE WHEN r.status = 'renting' THEN 1 END) AS activeCount,
    COUNT(CASE WHEN r.status = 'returned' THEN 1 END) AS returnedCount,
    COUNT(CASE WHEN r.status = 'purchased' THEN 1 END) AS boughtOutCount,
    MIN(CASE WHEN r.status = 'renting' THEN ${rentalEndDay} END) AS nearestDueDate,
    MAX(CASE WHEN r.status IN ('returned', 'purchased') THEN date(r.returnDate) END) AS latestReturnDate,
    MAX(ro.updatedAt) AS orderUpdatedAt,
    MAX(r.updatedAt) AS newestUpdate
    FROM rental_records r ${orderJoin} ${search ? inventoryJoin : ''}
    WHERE r.deleted = 0 ${extraWhere}
    GROUP BY orderId, legacyId
    HAVING matchedCount > 0 AND ${orderStatusSql(status)}`;
}

const orderSummaryColumns = `o.key, o.rentalNo, o.customerName, o.totalCount, o.matchedCount, o.activeCount,
  o.returnedCount, o.boughtOutCount, o.nearestDueDate, o.latestReturnDate, o.orderUpdatedAt,
  s.agreedCents / 100.0 AS totalPrice, ${rentalSettlementColumns}`;

const orderSort = `o.activeCount = 0, o.nearestDueDate IS NULL, o.nearestDueDate,
  CASE WHEN o.activeCount = 0 THEN COALESCE(o.latestReturnDate, date(o.newestUpdate)) END DESC, o.newestUpdate DESC, o.key`;

function orderSettlementSql(filter: SettlementFilter) {
  switch (filter) {
    case 'receipts': return 's.ended = 1 AND s.paymentPlan IS NOT NULL AND s.outstandingCents > 0';
    case 'pending': return 's.ended = 1 AND s.completed = 0';
    case 'completed': return 's.completed = 1';
    default: return '1';
  }
}

function serializeWorkspaceOrder(row: RentalWorkspaceOrderRow, today: string, entries?: Parameters<typeof serializeRentalSettlement>[2]): RentalWorkspaceOrder {
  const { key, rentalNo, customerName, totalCount, matchedCount, activeCount, returnedCount, boughtOutCount,
    nearestDueDate, latestReturnDate, orderUpdatedAt, totalPrice, startDate, agreedDueFrom, agreedDueTo, actualEndDate } = row;
  return { key, rentalNo, customerName, totalCount, matchedCount, activeCount, returnedCount, boughtOutCount,
    nearestDueDate, latestReturnDate, orderUpdatedAt, totalPrice, startDate, agreedDueFrom, agreedDueTo, actualEndDate,
    settlement: serializeRentalSettlement(row, today, entries) };
}

function machineStatusSql(status: StatusFilter) {
  if (status === 'all') return '1';
  if (status === 'closed') return "r.status <> 'renting'";
  return 'r.status = @status';
}

export function getRentalWorkspace(params: WorkspaceParams) {
  const { view, status, settlement, due, search, pageSize } = params;
  const dates = rentalDueRange();
  const pattern = `%${search.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_')}%`;
  const binding = { ...dates, pattern, status, pageSize };
  const matchingRows = matchingRowsSql(search, due);
  return db.transaction(() => {
    const summary = db.prepare(`SELECT
        COUNT(CASE WHEN ${rentalEndDay} < @today THEN 1 END) AS overdue,
        COUNT(CASE WHEN ${rentalEndDay} = @today THEN 1 END) AS today,
        COUNT(CASE WHEN ${rentalEndDay} > @today AND ${rentalEndDay} <= @soon THEN 1 END) AS soon
      FROM rental_records r
      WHERE r.deleted = 0 AND r.status = 'renting'`).get(dates) as Record<Exclude<DueFilter, 'all'>, number>;
    const settlementSummary = db.prepare(`WITH ${rentalSettlementCtes} SELECT
      COUNT(CASE WHEN ${orderSettlementSql('receipts')} THEN 1 END) AS pendingReceipts,
      COUNT(CASE WHEN ${orderSettlementSql('pending')} THEN 1 END) AS pendingSettlements,
      COUNT(CASE WHEN s.paymentPlan IS NOT NULL AND s.collectionDate < @today AND s.outstandingCents > 0 THEN 1 END) AS overdueReceipts
      FROM rental_settlement s`).get(dates) as { pendingReceipts: number; pendingSettlements: number; overdueReceipts: number };

    if (view === 'orders') {
      const groups = rentalOrderGroupsSql(matchingRows, status, '', search);
      const matchingOrders = `FROM (${groups}) o JOIN rental_settlement s ON s.key = o.key WHERE ${orderSettlementSql(settlement)}`;
      const { total } = db.prepare(`WITH ${rentalSettlementCtes} SELECT COUNT(*) AS total ${matchingOrders}`).get(binding) as { total: number };
      const page = Math.min(params.page, Math.max(1, Math.ceil(total / pageSize)));
      const rows = db.prepare(`WITH ${rentalSettlementCtes} SELECT ${orderSummaryColumns} ${matchingOrders}
        ORDER BY ${orderSort} LIMIT @pageSize OFFSET @offset`).all({
        ...binding, offset: (page - 1) * pageSize,
      }) as RentalWorkspaceOrderRow[];
      const items = rows.map(row => serializeWorkspaceOrder(row, dates.today));
      return { ...createPaginatedResponse(items, total, page, pageSize), summary, settlementSummary };
    }

    const where = `WHERE r.deleted = 0 AND ${machineStatusSql(status)} AND ${matchingRows}`;
    const joins = search ? `${inventoryJoin} ${orderJoin}` : '';
    const { total } = db.prepare(`SELECT COUNT(*) AS total FROM rental_records r ${joins} ${where}`).get(binding) as { total: number };
    const page = Math.min(params.page, Math.max(1, Math.ceil(total / pageSize)));
    const rows = db.prepare(`${workspaceRentalRowsSelect} ${where}
      ORDER BY r.status <> 'renting',
        CASE WHEN r.status = 'renting' THEN ${rentalEndDay} END ASC NULLS LAST,
        CASE WHEN r.status <> 'renting' THEN COALESCE(date(r.returnDate), date(r.updatedAt)) END DESC,
        r.updatedAt DESC, r.id
      LIMIT @pageSize OFFSET @offset`).all({
      ...binding, offset: (page - 1) * pageSize,
    }) as (RentalRow & { renewalTotal: number })[];
    const items = rows.map(row => ({
      ...row,
      dueStatus: rentalDueStatus(row),
      cumulativeRentalAmount: cumulativeRentalAmount(row, row.renewalTotal),
    }));
    return { ...createPaginatedResponse(items, total, page, pageSize), summary, settlementSummary };
  })();
}

export function getRentalOrderDetail(key: string) {
  const parsed = parseRentalOrderKey(key);
  if (!parsed) return null;
  const { kind, id } = parsed;
  const orderMatch = kind === 'order'
    ? 'r.rentalOrderId = @id'
    : "r.id = @id AND NULLIF(r.rentalOrderId, '') IS NULL";
  const binding = { id, ...rentalDueRange() };
  return db.transaction(() => {
    const groups = rentalOrderGroupsSql('1', 'all', `AND ${orderMatch}`);
    const row = db.prepare(`WITH ${rentalSettlementCtesFor(kind)} SELECT ${orderSummaryColumns}
      FROM (${groups}) o JOIN rental_settlement s ON s.key = o.key`).get(binding) as RentalWorkspaceOrderRow | undefined;
    if (!row) return null;
    const metadata = readRentalOrderInfo(key);
    if (!metadata) return null;
    const entries = metadata.orderId ? readRentalSettlementEntries(metadata.orderId) : [];
    const order = { ...serializeWorkspaceOrder(row, binding.today, entries), info: metadata.info, infoRevision: metadata.infoRevision };
    const rows = db.prepare(`${workspaceRentalRowsSelect} WHERE r.deleted = 0 AND ${orderMatch}
      ORDER BY r.sn COLLATE NOCASE, r.id`).all(binding) as RentalRow[];
    return { order, items: serializeRentalDetails(rows) };
  })();
}

export function getRentalMachineDetail(id: string) {
  const binding = { id, ...rentalDueRange() };
  return db.transaction(() => {
    const row = db.prepare(`${workspaceRentalRowsSelect} WHERE r.deleted = 0 AND r.id = @id`).get(binding) as RentalRow | undefined;
    return row ? serializeRentalDetails([row])[0] : null;
  })();
}
