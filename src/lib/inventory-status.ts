import db from '@/lib/db';
import { formatDateTime, generateId } from '@/lib/api-helpers';
import type { CapabilityFlags } from '@/lib/inventory-destinations';

export type InventoryBusinessOperation = 'sales' | 'rentals' | 'transfers' | 'supplierReturns';

const operationColumns: Record<InventoryBusinessOperation, string> = {
  sales: 'allowSales',
  rentals: 'allowRentals',
  transfers: 'allowTransfers',
  supplierReturns: 'allowSupplierReturns',
};

// The warehouse default added by migration 32 was not a physical location confirmation.
export function confirmedLocation(record: string) {
  return `(${record}.locationType = 'external' OR (${record}.locationType = 'warehouse' AND (
    CASE WHEN json_valid(${record}.definitionSnapshot) THEN json_extract(${record}.definitionSnapshot,'$.locationConfirmed') END = 1
    OR EXISTS (SELECT 1 FROM inventory_movements proof WHERE proof.inventoryId=${record}.inventoryId
      AND proof.movementType='custom_status_transition' AND proof.referenceId=${record}.id
      AND CASE WHEN json_valid(proof.snapshot) THEN json_extract(proof.snapshot,'$.nextStatus.id')=${record}.id
        AND json_extract(proof.snapshot,'$.nextStatus.locationType')='warehouse' END)
  )))`;
}

function openTransfers(alias: string, excludeTransferId?: string) {
  const exclusion = excludeTransferId ? ` AND t.id <> '${excludeTransferId.replaceAll("'", "''")}'` : '';
  return `FROM transfer_items ti JOIN transfers t ON t.id=ti.transferId WHERE ti.inventoryId=${alias}.id
    AND t.status IN ('pending','approved','in_transit')${exclusion}`;
}

function activeRentals(alias: string) {
  return `FROM rental_records rr WHERE rr.inventoryId=${alias}.id AND rr.deleted=0 AND rr.status='renting'`;
}

function storedAfterSale(alias: string) {
  return `FROM after_sale_stock astock JOIN after_sale_records ar ON ar.id=astock.afterSaleId
    WHERE astock.inventoryId=${alias}.id AND ar.inventoryId=${alias}.id AND ar.deleted=0 AND astock.stockStatus='stored'`;
}

/** The lifecycle status is preserved for legacy callers. Each machine has exactly one physical destination. */
export function inventoryDestinationSql(alias = 'i') {
  const transfers = openTransfers(alias);
  const rentals = activeRentals(alias);
  const stored = storedAfterSale(alias);
  return `(CASE
    WHEN EXISTS (SELECT 1 ${rentals} AND (${alias}.status<>'renting' OR rr.id IS NOT ${alias}.rentalRecordId))
      OR (${alias}.status<>'after_sale' AND EXISTS (SELECT 1 ${stored}))
      OR EXISTS (SELECT 1 ${transfers} AND (${alias}.status NOT IN ('in_stock','custom') OR t.sourceWarehouseId IS NOT ${alias}.warehouseId))
      OR (SELECT COUNT(*) ${transfers})>1 THEN 'unverified'
    WHEN EXISTS (SELECT 1 ${transfers} AND t.status='in_transit') THEN 'in_transit'
    WHEN ${alias}.status='in_stock' AND ${alias}.currentStatusRecordId IS NULL AND ${alias}.warehouseId IS NOT NULL THEN 'current_stock'
    WHEN ${alias}.status='custom' THEN COALESCE((SELECT CASE WHEN loc.locationType='external' THEN 'external' ELSE 'current_stock' END
      FROM inventory_status_records loc WHERE loc.id=${alias}.currentStatusRecordId AND loc.inventoryId=${alias}.id
      AND loc.warehouseId=${alias}.warehouseId AND loc.closedAt IS NULL AND ${confirmedLocation('loc')}),'unverified')
    WHEN ${alias}.status='renting' AND EXISTS (SELECT 1 ${rentals} AND rr.id=${alias}.rentalRecordId) THEN 'renting'
    WHEN ${alias}.status='after_sale' AND (EXISTS (SELECT 1 ${stored} AND (ar.status IN ('received','processing') OR (ar.status='resolved' AND ar.resolutionType='exchange')))
      OR EXISTS (SELECT 1 FROM after_sale_records pending WHERE pending.inventoryId=${alias}.id AND pending.deleted=0 AND pending.status='created')) THEN 'after_sale'
    WHEN ${alias}.status IN ('sold','returning','returned') THEN ${alias}.status
    ELSE 'unverified' END)`;
}

export function warehouseStockSql(alias = 'i') {
  return `(${inventoryDestinationSql(alias)}='current_stock')`;
}

export function listInventoryStatusDefinitions(
  scope: { sql: string; params: Array<string | number> },
  activeOnly = false,
) {
  const activeCondition = activeOnly ? 'WHERE d.isActive = 1' : '';
  return db.prepare(`
    SELECT d.*, COUNT(DISTINCT i.id) AS machineCount
    FROM inventory_status_definitions d
    LEFT JOIN inventory_status_records r ON r.definitionId = d.id AND r.closedAt IS NULL
    LEFT JOIN inventory i ON i.currentStatusRecordId = r.id AND i.status = 'custom' AND i.deleted = 0 AND ${scope.sql}
    ${activeCondition}
    GROUP BY d.id
    ORDER BY d.createdAt, d.id
  `).all(...scope.params);
}

/** SQL fragments only accept application-owned aliases and operation names. */
function stockEligibilitySql(alias: string, eligibleCustomStatusSql: string, excludeTransferId?: string) {
  // A shipment already on the road supplies location evidence for its own receipt only.
  const receipt = excludeTransferId ? ` OR EXISTS (SELECT 1 ${openTransfers(alias)}
    AND t.id='${excludeTransferId.replaceAll("'", "''")}' AND t.status='in_transit' AND t.sourceWarehouseId=${alias}.warehouseId)` : '';
  return `(${alias}.deleted = 0 AND EXISTS (SELECT 1 FROM warehouses eligible_warehouse WHERE eligible_warehouse.id=${alias}.warehouseId AND eligible_warehouse.status='active')
  AND ((${alias}.status = 'in_stock' AND ${alias}.currentStatusRecordId IS NULL) OR (${alias}.status = 'custom' AND EXISTS (
    SELECT 1 FROM inventory_status_records csr JOIN inventory_status_definitions csd ON csd.id = csr.definitionId
    WHERE csr.id = ${alias}.currentStatusRecordId AND csr.inventoryId = ${alias}.id AND csr.closedAt IS NULL
      AND csr.warehouseId=${alias}.warehouseId AND (${confirmedLocation('csr')}${receipt}) AND (${eligibleCustomStatusSql})
  ))) AND NOT EXISTS (SELECT 1 ${openTransfers(alias, excludeTransferId)})
    AND NOT EXISTS (SELECT 1 ${activeRentals(alias)}) AND NOT EXISTS (SELECT 1 ${storedAfterSale(alias)})
    AND NOT EXISTS (SELECT 1 FROM after_sale_records exchange_lock
      WHERE exchange_lock.reservedReplacementId = ${alias}.id AND exchange_lock.deleted = 0))`;
}

export function stockEligibleSql(alias = 'i', excludeTransferId?: string) {
  const anyOperation = (Object.values(operationColumns) as string[])
    .map(column => `COALESCE(csr.${column}, csd.allowStockOperations) = 1`)
    .join(' OR ');
  return stockEligibilitySql(alias, anyOperation, excludeTransferId);
}

export function inventoryOperationEligibleSql(operation: InventoryBusinessOperation, alias = 'i', excludeTransferId?: string) {
  return stockEligibilitySql(alias, `COALESCE(csr.${operationColumns[operation]}, csd.allowStockOperations) = 1`, excludeTransferId);
}

export function assertInventoryOperationEligible(inventoryId: string, operation: InventoryBusinessOperation, excludeTransferId?: string) {
  const row = db.prepare(`SELECT i.* FROM inventory i WHERE i.id = ? AND ${inventoryOperationEligibleSql(operation, 'i', excludeTransferId)}`).get(inventoryId) as { id: string; sn: string; status: string; warehouseId: string; currentStatusRecordId: string | null } | undefined;
  if (!row) throw new Error('机器当前不可参与该项业务，状态、位置或业务占用已变化，请刷新后重试');
  return row;
}

export function assertStockEligible(inventoryId: string, excludeTransferId?: string) {
  const row = db.prepare(`SELECT i.* FROM inventory i WHERE i.id = ? AND ${stockEligibleSql('i', excludeTransferId)}`).get(inventoryId) as { id: string; sn: string; status: string; warehouseId: string; currentStatusRecordId: string | null } | undefined;
  if (!row) throw new Error('机器当前不可参与在库业务，状态或调拨占用已变化，请刷新后重试');
  return row;
}

export function statusDetails(inventoryId: string) {
  return db.prepare(`SELECT r.*, d.name, d.color, d.allowStockOperations, d.isActive FROM inventory_status_records r
    JOIN inventory_status_definitions d ON d.id = r.definitionId JOIN inventory i ON i.currentStatusRecordId = r.id
    WHERE i.id = ? AND r.inventoryId=i.id AND r.closedAt IS NULL`).get(inventoryId) || null;
}

/** Caller owns the transaction. Ends metadata without changing the lifecycle status itself. */
export function endCustomStatus(inventoryId: string, actorId: string, resultNote: string, referenceType: string, referenceId: string, statusTo: string) {
  if (!db.inTransaction) throw new Error('状态结束必须处于业务事务中');
  const current = db.prepare('SELECT id, sn, status, warehouseId, currentStatusRecordId FROM inventory WHERE id = ?').get(inventoryId) as { id: string; sn: string; status: string; warehouseId: string; currentStatusRecordId: string | null } | undefined;
  if (!current?.currentStatusRecordId) return;
  const record = db.prepare('SELECT * FROM inventory_status_records WHERE id = ? AND inventoryId = ? AND closedAt IS NULL').get(current.currentStatusRecordId, inventoryId) as Record<string, unknown> | undefined;
  if (!record) throw new Error('当前状态记录已变化');
  const now = formatDateTime();
  const changed = db.prepare(`UPDATE inventory_status_records SET closedAt = ?, closedBy = ?, resultNote = ?, closingReferenceType = ?, closingReferenceId = ? WHERE id = ? AND closedAt IS NULL`).run(now, actorId, resultNote, referenceType, referenceId, current.currentStatusRecordId);
  if (changed.changes !== 1) throw new Error('当前状态记录已结束');
  db.prepare('UPDATE inventory SET currentStatusRecordId = NULL WHERE id = ? AND currentStatusRecordId = ?').run(inventoryId, current.currentStatusRecordId);
  db.prepare(`INSERT INTO inventory_movements (id,inventoryId,warehouseId,movementType,referenceType,referenceId,actorId,note,statusFrom,statusTo,snapshot,createdAt)
    VALUES (?,?,?,'custom_status_end',?,?,?,?,?,?,?,?)`).run(generateId('movement'), inventoryId, current.warehouseId, referenceType, referenceId, actorId, resultNote, current.status, statusTo, JSON.stringify({ sn: current.sn, statusRecord: record, status: statusTo, warehouseId: current.warehouseId }), now);
}

export function effectiveCapabilities(status: string, available: boolean, record: CapabilityFlags | null) {
  const enabled = (field: keyof CapabilityFlags) => record?.[field] == null
    ? Boolean(record?.allowStockOperations)
    : Boolean(record[field]);
  const inStock = status === 'in_stock';
  return {
    allowSales: available && (inStock || enabled('allowSales')), allowRentals: available && (inStock || enabled('allowRentals')),
    allowTransfers: available && (inStock || enabled('allowTransfers')), allowSupplierReturns: available && (inStock || enabled('allowSupplierReturns')),
    allowStockOperations: available,
  };
}

export function serializeInventoryStatus<T extends { id: string }>(row: T) {
  const record = statusDetails(row.id) as Record<string, unknown> | null;
  const exchangeReservation = db.prepare('SELECT id, afterSaleNo FROM after_sale_records WHERE reservedReplacementId = ? AND deleted = 0').get(row.id) as { id: string; afterSaleNo: string } | undefined;
  const state = 'destination' in row && typeof row.destination === 'string' && 'available' in row && 'status' in row
    ? row
    : db.prepare(`SELECT i.status, ${inventoryDestinationSql()} AS destination, ${stockEligibleSql()} AS available
    FROM inventory i WHERE i.id=?`).get(row.id) as { status: string; destination: string; available: number };
  return { ...row, customStatusId: record?.definitionId || null, customStatusName: record?.name || null,
    customStatusColor: record?.color || null, destination: state.destination,
    locationType: state.destination === 'current_stock' ? 'warehouse' : state.destination,
    exchangeReservationId: exchangeReservation?.id || null, exchangeReservationNo: exchangeReservation?.afterSaleNo || null,
    ...effectiveCapabilities(String(state.status), Boolean(state.available), record), statusRecord: record };
}

export function inventoryForRole<T extends { id: string }>(row: T, role: string) {
  const item: Record<string, unknown> = serializeInventoryStatus(row);
  if (role === 'viewer') {
    for (const key of ['purchasePrice', 'sellingPrice', 'profit', 'originalSellingPrice', 'originalPurchasePrice', 'originalProfit']) delete item[key];
  }
  return item;
}
