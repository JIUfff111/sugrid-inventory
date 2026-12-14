import { createHash } from 'node:crypto';
import db from '@/lib/db';
import { assertWarehouseAccess, type AuthUser } from '@/lib/auth';
import { formatDateTime, generateId } from '@/lib/api-helpers';
import { endCustomStatus, inventoryDestinationSql, inventoryOperationEligibleSql, serializeInventoryStatus, warehouseStockSql } from '@/lib/inventory-status';

type Body = Record<string, unknown>;
type Machine = {
  id: string; sn: string; brand: string; model: string; year: number | null; status: string; deleted: number;
  warehouseId: string; warehouseName: string; currentStatusRecordId: string | null; purchasePrice: number;
};
type RecordRow = { id: string; definitionId: string; location: string; locationType: string; responsiblePerson: string; name: string };
type Movement = { id: string; movementType: string; referenceType: string; referenceId: string; warehouseId: string; actorId: string };
type Entry = {
  item: Machine; current: RecordRow | undefined; latest: Movement | undefined; revision: string;
  inStock: number; saleable: number; destination: string;
};
type Blocked = { id: string; sn?: string; reason: string };
type Operation = 'register' | 'transition' | 'singleTransition' | 'apply' | 'undo';
const capabilities = ['sales', 'rentals', 'transfers', 'supplierReturns'] as const;
const definitionFields = ['id', 'name', 'color', 'allowStockOperations', 'isActive', 'updatedAt'] as const;

export class StatusConflict extends Error {
  constructor(readonly blocked: Blocked[], readonly definitionChanged = false) {
    super(definitionChanged ? '目标状态已变更或停用，请重新选择状态并核对业务资格' : '机器状态或业务占用已变化，请核对冲突后重试');
  }
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function field(value: unknown, key: string) {
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key)) return (value as Body)[key];
}

function machineIds(value: unknown) {
  if (!Array.isArray(value) || !value.length) throw new Error('请至少选择一台机器');
  if (value.length > 100) throw new Error('一次最多处理 100 台机器');
  const ids = value.map(text);
  if (ids.some(id => !id)) throw new Error('机器列表包含无效记录');
  if (new Set(ids).size !== ids.length) throw new Error('机器列表包含重复记录');
  return ids;
}

function readForm(body: Body, user: AuthUser, operation: Operation) {
  const targetType = body.targetType ?? 'custom';
  const resultNote = text(body.resultNote);
  if (resultNote.length > 500) throw new Error('处理结果不能超过 500 个字符');
  if (targetType === 'warehouse' && operation !== 'register') return { targetType: 'warehouse', resultNote } as const;
  if (targetType !== 'custom') throw new Error('请选择机器处理后的去向');
  const definitionId = text(body.targetDefinitionId) || text(body.definitionId);
  const definition = db.prepare('SELECT * FROM inventory_status_definitions WHERE id=? AND isActive=1').get(definitionId) as { name: string; allowStockOperations: number } | undefined;
  // An edit can share the previous timestamp. Compare the selected values inside the write transaction.
  if (operation === 'apply' || operation === 'transition' || Object.hasOwn(body, 'expectedDefinition')) {
    if (!definition || definitionFields.some(key => field(body.expectedDefinition, key) !== field(definition, key))) {
      throw new StatusConflict([], true);
    }
  }
  if (!definition) throw new Error('请选择已启用的机器状态');
  const reason = text(body.reason);
  const location = text(body.location);
  const remark = text(body.remark) || null;
  const expectedReturnDate = text(body.expectedReturnDate) || null;
  // Older registration clients supplied only a free-text location and the definition's defaults.
  const legacy = operation === 'register' && body.locationType === undefined && body.businessCapabilities === undefined;
  const locationType = legacy ? 'warehouse' : body.locationType;
  if (locationType !== 'warehouse' && locationType !== 'external') throw new Error('请选择机器实际位置');
  const responsiblePerson = text(body.responsiblePerson) || (locationType === 'warehouse' ? user.realName || user.username || '' : '');
  if (locationType === 'external' && (!location || !responsiblePerson)) throw new Error('外部保管须填写实际地点和保管方');
  if ([reason, location, responsiblePerson, remark || ''].some(value => value.length > 500)) throw new Error('登记信息不能超过 500 个字符');
  if (expectedReturnDate && (!/^\d{4}-\d{2}-\d{2}$/.test(expectedReturnDate) || Number.isNaN(Date.parse(expectedReturnDate)) || new Date(expectedReturnDate).toISOString().slice(0, 10) !== expectedReturnDate)) {
    throw new Error('预计归还日期格式不正确');
  }
  const flags = capabilities.map(key => {
    if (legacy) return Number(definition.allowStockOperations) === 1 ? 1 : 0;
    const enabled = field(body.businessCapabilities, key);
    if (typeof enabled !== 'boolean') throw new Error('请确认销售、出租、调拨和退供四项资格');
    return Number(enabled);
  });
  return { targetType: 'custom', definitionId, definition: { ...definition, locationConfirmed: !legacy }, flags, reason, location,
    locationType, responsiblePerson, expectedReturnDate, remark, resultNote } as const;
}

function inspect(ids: string[], user: AuthUser, operation: Operation, body: Body) {
  const eligible: Entry[] = [];
  const blocked: Blocked[] = [];
  const checkRecords = Object.hasOwn(body, 'expectedRecordIds');
  // The original single-machine PATCH allowed inventoryId alone. New batch transitions need a condition for every machine.
  const checkRevisions = Object.hasOwn(body, 'revisions') || body.action === 'apply' || operation === 'undo'
    || (operation === 'transition' && body.action !== 'preview' && !checkRecords);
  const lookup = db.prepare(`SELECT i.*, COALESCE(w.name,w.warehouseName,w.code) AS warehouseName
    FROM inventory i LEFT JOIN warehouses w ON w.id=i.warehouseId WHERE i.id=?`);
  const facts = db.prepare(`SELECT ${inventoryDestinationSql('i')} AS destination, ${inventoryOperationEligibleSql('sales', 'i')} AS saleable,
    (SELECT transferId FROM transfer_items WHERE inventoryId=i.id ORDER BY rowid DESC LIMIT 1) AS transferId,
    CASE WHEN EXISTS (SELECT 1 FROM transfer_items ti JOIN transfers t ON t.id=ti.transferId WHERE ti.inventoryId=i.id AND t.status IN ('pending','approved','in_transit')) THEN '已被调拨单占用，请先处理调拨'
         WHEN EXISTS (SELECT 1 FROM after_sale_records WHERE reservedReplacementId=i.id AND deleted=0) THEN '已被售后换货预留'
         WHEN EXISTS (SELECT 1 FROM after_sale_stock astock JOIN after_sale_records ar ON ar.id=astock.afterSaleId
           WHERE astock.inventoryId=i.id AND ar.inventoryId=i.id AND ar.deleted=0 AND astock.stockStatus='stored') THEN '售后暂存，请在售后单办理回库'
         WHEN EXISTS (SELECT 1 FROM rental_records WHERE inventoryId=i.id AND deleted=0 AND status='renting') THEN '出租在外，请在租赁单办理归还'
    END AS conflict FROM inventory i WHERE i.id=?`);
  const activeRecord = db.prepare(`SELECT r.*, d.name FROM inventory_status_records r JOIN inventory_status_definitions d ON d.id=r.definitionId
    WHERE r.inventoryId=? AND r.closedAt IS NULL`);
  // Multiple changes can share a timestamp down to the second. Use ledger order to detect intervening activity.
  const latestMovement = db.prepare(`SELECT id,movementType,referenceType,referenceId,warehouseId,actorId
    FROM inventory_movements WHERE inventoryId=? ORDER BY rowid DESC LIMIT 1`);
  for (const id of ids) {
    const item = lookup.get(id) as Machine | undefined;
    if (!item) { blocked.push({ id, reason: '机器不存在或已删除' }); continue; }
    try { assertWarehouseAccess(user, item.warehouseId); }
    catch { blocked.push({ id, reason: '无权管理该仓库中的机器' }); continue; }
    const { conflict, destination, saleable, transferId } = facts.get(id) as { conflict: string | null; destination: string; saleable: number; transferId: string | null };
    const inStock = Number(destination === 'current_stock');
    const current = activeRecord.get(id) as RecordRow | undefined;
    const latest = latestMovement.get(id) as Movement | undefined;
    const revision = createHash('sha256').update(JSON.stringify([item, current, latest?.id, transferId, destination, saleable])).digest('hex');
    const expectedRecord = field(body.expectedRecordIds, id);
    const expectedRevision = field(body.revisions, id);
    if (item.deleted || conflict) {
      blocked.push({ id, sn: item.sn, reason: item.deleted ? '机器已删除' : String(conflict) });
      continue;
    }
    let reason: string | undefined;
    if (!['in_stock', 'custom'].includes(item.status)) {
      const labels: Record<string, string> = { sold: '已售', returning: '退供中', returned: '已退供', after_sale: '售后中', renting: '出租在外' };
      reason = `${labels[item.status] || '机器已由单据管理'}，请在关联单据中纠错`;
    } else if ((current?.id ?? null) !== item.currentStatusRecordId || (item.status === 'custom') !== !!current) reason = '状态记录冲突，请核对机器历史';
    else if (operation === 'register' && current) reason = '已登记自定义状态，请转状态';
    else if ((operation === 'transition' || operation === 'singleTransition' || body.targetType === 'warehouse') && !current) reason = '机器当前没有可结束的状态';
    else if ((checkRecords && expectedRecord !== item.currentStatusRecordId)
      || (Object.hasOwn(body, 'expectedRecordId') && body.expectedRecordId !== item.currentStatusRecordId)
      || (Object.hasOwn(body, 'id') && body.id !== item.currentStatusRecordId)) reason = '当前状态已变化，请刷新后重新选择';
    else if ((checkRevisions && expectedRevision !== revision)
      || (Object.hasOwn(body, 'revision') && body.revision !== revision)) reason = '记录已变化，请核对后续业务并按最新状态纠错';
    else if (operation === 'undo' && (!latest || latest.id !== field(body.movementIds, id) || latest.warehouseId !== item.warehouseId || latest.actorId !== user.id)) {
      reason = '有后续操作或登记人已变化，请按最新记录纠错';
    }
    if (reason) blocked.push({ id, sn: item.sn, reason });
    else eligible.push({ item, current, latest, revision, inStock, saleable, destination });
  }
  return { eligible, blocked };
}

function describe({ item, current, revision, destination }: Entry) {
  return { id: item.id, sn: item.sn, brand: item.brand, model: item.model, year: item.year, warehouseId: item.warehouseId,
    warehouseName: item.warehouseName, status: item.status, currentStatusRecordId: item.currentStatusRecordId,
    customStatusName: current?.name, location: current?.location, responsiblePerson: current?.responsiblePerson, destination, revision };
}

export function resolveStatusSerials(value: unknown, user: AuthUser, includeCustom: boolean) {
  if (!Array.isArray(value) || !value.length) throw new Error('请先提供机器 SN');
  if (value.length > 100) throw new Error('一次最多识别 100 个 SN');
  const findBySerial = db.prepare(`SELECT id FROM inventory WHERE lower(sn)=lower(?) OR lower(COALESCE(itemNumber,''))=lower(?)
    ORDER BY CASE WHEN lower(sn)=lower(?) THEN 0 ELSE 1 END LIMIT 1`);
  const ids: string[] = [];
  const blocked: Blocked[] = [];
  const serials = new Map<string, string>();
  for (const input of value) {
    const sn = text(input);
    if (!sn || sn.length > 200) { blocked.push({ id: sn || '无效 SN', sn, reason: 'SN 为空或长度无效' }); continue; }
    const found = findBySerial.get(sn, sn, sn) as { id: string } | undefined;
    if (!found) { blocked.push({ id: sn, sn, reason: '系统中未找到此 SN' }); continue; }
    ids.push(found.id);
    serials.set(found.id, sn);
  }
  const result = inspect(ids, user, includeCustom ? 'apply' : 'register', {});
  return { eligible: result.eligible.map(describe), blocked: [...blocked, ...result.blocked.map(row => ({ ...row, sn: row.sn || serials.get(row.id) }))] };
}

export function previewStatus(body: Body, user: AuthUser) {
  const operation = body.operation === 'transition' || body.operation === 'apply' ? body.operation : 'register';
  const ids = machineIds(body.inventoryIds);
  return db.transaction(() => {
    const { eligible, blocked } = inspect(ids, user, operation, body);
    const warehouses = [...new Set(eligible.map(row => row.item.warehouseId))];
    const totals = warehouses.length ? db.prepare(`SELECT SUM(inStock) AS inStock, SUM(saleable) AS saleable,
      SUM(inStock * ROUND(purchasePrice * 100)) AS costCents FROM (
        SELECT ${warehouseStockSql('i')} AS inStock, ${inventoryOperationEligibleSql('sales', 'i')} AS saleable, i.purchasePrice
        FROM inventory i WHERE i.deleted=0 AND i.warehouseId IN (${warehouses.map(() => '?').join(',')})
      )`).get(...warehouses) : null;
    const selected = eligible.reduce((sum, row) => {
      sum.inStock += row.inStock;
      sum.saleable += row.saleable;
      sum.costCents += row.inStock * Math.round(row.item.purchasePrice * 100);
      sum.totalCents += Math.round(row.item.purchasePrice * 100);
      return sum;
    }, { inStock: 0, saleable: 0, costCents: 0, totalCents: 0 });
    return { eligible: eligible.map(describe), blocked, totals, selected };
  })();
}

function applyStatus(entry: Entry, form: ReturnType<typeof readForm>, actor: string, now: string) {
  const { item, current } = entry;
  if (current && !form.resultNote) throw new Error('请填写处理结果或纠错说明');
  if (form.targetType === 'warehouse') {
    if (!current) throw new Error('请先核对机器的当前状态');
    endCustomStatus(item.id, actor, form.resultNote, 'inventory_status', current.id, 'in_stock');
    const update = db.prepare("UPDATE inventory SET status='in_stock',updatedAt=? WHERE id=? AND status='custom' AND currentStatusRecordId IS NULL").run(now, item.id);
    if (update.changes !== 1) throw new Error('机器状态已变化');
    return;
  }

  const id = generateId('status_record');
  if (current) {
    const closed = db.prepare(`UPDATE inventory_status_records SET closedAt=?,closedBy=?,resultNote=?,closingReferenceType='inventory_status_transition',closingReferenceId=?
      WHERE id=? AND inventoryId=? AND closedAt IS NULL`).run(now, actor, form.resultNote, id, current.id, item.id);
    if (closed.changes !== 1) throw new Error('当前状态已被其他操作结束');
  }
  const reason = form.reason || (current ? `由“${current.name}”转入` : '');
  db.prepare(`INSERT INTO inventory_status_records(
    id,inventoryId,definitionId,definitionSnapshot,reason,location,responsiblePerson,expectedReturnDate,remark,warehouseId,createdBy,createdAt,
    locationType,allowSales,allowRentals,allowTransfers,allowSupplierReturns
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, item.id, form.definitionId, JSON.stringify(form.definition), reason, form.location,
    form.responsiblePerson, form.expectedReturnDate, form.remark, item.warehouseId, actor, now, form.locationType, ...form.flags);
  const update = db.prepare(`UPDATE inventory SET status='custom',currentStatusRecordId=?,updatedAt=?
    WHERE id=? AND status=? AND currentStatusRecordId IS ? AND deleted=0`).run(id, now, item.id, item.status, item.currentStatusRecordId);
  if (update.changes !== 1) throw new Error('机器状态已变化');
  const record = db.prepare('SELECT * FROM inventory_status_records WHERE id=?').get(id) as Body;
  const note = [current ? `${current.name} → ${form.definition.name}` : form.definition.name,
    current ? form.resultNote : reason, form.location ? `地点：${form.location}` : ''].filter(Boolean).join('；');
  const snapshot = current ? { inventoryId: item.id, sn: item.sn, previousStatus: current, nextStatus: record }
    : { ...item, status: 'custom', currentStatusRecordId: id, statusRecord: { ...record, definition: form.definition } };
  db.prepare(`INSERT INTO inventory_movements(id,inventoryId,warehouseId,movementType,referenceType,referenceId,actorId,note,statusFrom,statusTo,snapshot,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,'custom',?,?)`).run(generateId('movement'), item.id, item.warehouseId,
    current ? 'custom_status_transition' : 'custom_status_start', current ? 'inventory_status_transition' : 'inventory_status',
    id, actor, note, item.status, JSON.stringify(snapshot), now);
}

function undoStatus({ item, latest, current }: Entry, actor: string, now: string) {
  const conflict = new StatusConflict([{ id: item.id, sn: item.sn, reason: '原记录与当前状态不符，请按最新记录纠错' }]);
  if (!latest) throw conflict;
  const start = latest.movementType === 'custom_status_start' && latest.referenceType === 'inventory_status';
  const transition = latest.movementType === 'custom_status_transition' && latest.referenceType === 'inventory_status_transition';
  const restore = latest.movementType === 'custom_status_end' && latest.referenceType === 'inventory_status';
  if (!(start || transition || restore) || (restore ? current : current?.id !== latest.referenceId)) throw conflict;
  const previous = start ? null : db.prepare(`SELECT * FROM inventory_status_records WHERE inventoryId=? AND closedAt IS NOT NULL
    AND closingReferenceType=? AND closingReferenceId=? AND warehouseId=? AND closedBy=?`).get(
    item.id, latest.referenceType, latest.referenceId, item.warehouseId, actor) as RecordRow | undefined;
  if (!start && (!previous || (restore && previous.id !== latest.referenceId))) throw conflict;
  const movementId = generateId('movement');
  const note = start ? '撤销状态登记' : restore ? '撤销恢复普通在库' : '撤销转状态';
  if (current) {
    const closed = db.prepare(`UPDATE inventory_status_records SET closedAt=?,closedBy=?,resultNote=?,closingReferenceType='inventory_status_undo',closingReferenceId=?
      WHERE id=? AND inventoryId=? AND closedAt IS NULL`).run(now, actor, note, movementId, current.id, item.id);
    if (closed.changes !== 1) throw conflict;
  }
  // Reopen the original interval. Its closure details remain in the compensating movement's snapshot.
  if (previous) {
    const reopened = db.prepare(`UPDATE inventory_status_records SET closedAt=NULL,closedBy=NULL,resultNote=NULL,closingReferenceType=NULL,closingReferenceId=NULL
      WHERE id=? AND inventoryId=? AND closedAt IS NOT NULL`).run(previous.id, item.id);
    if (reopened.changes !== 1) throw conflict;
  }
  const status = previous ? 'custom' : 'in_stock';
  const update = db.prepare(`UPDATE inventory SET status=?,currentStatusRecordId=?,updatedAt=? WHERE id=? AND status=? AND currentStatusRecordId IS ?`)
    .run(status, previous?.id ?? null, now, item.id, item.status, item.currentStatusRecordId);
  if (update.changes !== 1) throw conflict;
  db.prepare(`INSERT INTO inventory_movements(id,inventoryId,warehouseId,movementType,referenceType,referenceId,actorId,note,statusFrom,statusTo,snapshot,createdAt)
    VALUES (?,?,?,'custom_status_undo','inventory_status_undo',?,?,?,?,?,?,?)`).run(movementId, item.id, item.warehouseId, latest.id,
    actor, note, item.status, status, JSON.stringify({ sn: item.sn, previousStatus: current, restoredRecord: previous }), now);
}

export function changeStatus(body: Body, user: AuthUser, operation: Operation) {
  const ids = machineIds(body.inventoryIds);
  return db.transaction(() => {
    const { eligible, blocked } = inspect(ids, user, operation, body);
    if (blocked.length) throw new StatusConflict(blocked);
    const now = formatDateTime();
    if (operation === 'undo') {
      for (const entry of eligible) undoStatus(entry, user.id, now);
    } else {
      const form = readForm(body, user, operation);
      for (const entry of eligible) applyStatus(entry, form, user.id, now);
    }
    const after = inspect(ids, user, 'apply', {});
    if (after.blocked.length) throw new StatusConflict(after.blocked);
    const items = after.eligible.map(({ item }) => serializeInventoryStatus(item));
    const movementIds = Object.fromEntries(after.eligible.map(entry => [entry.item.id, entry.latest?.id]));
    const revisions = Object.fromEntries(after.eligible.map(entry => [entry.item.id, entry.revision]));
    return { items, inventoryIds: ids, count: ids.length, movementIds, revisions };
  }).immediate();
}
