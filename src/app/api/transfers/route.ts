import { assertInventoryOperationEligible, endCustomStatus, inventoryOperationEligibleSql } from '@/lib/inventory-status';
import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { errorResponse, ErrorCode, generateId, successResponse } from '@/lib/api-helpers';
import { assertInventoryView, AuthError, requireRole } from '@/lib/auth';

function authError(error: unknown) { return error instanceof AuthError ? NextResponse.json(errorResponse(error.code, error.message), { status: error.status }) : null; }
function idsOf(value: unknown) { return Array.isArray(value) ? [...new Set(value.map((item) => typeof item === 'string' ? item.trim() : String((item as { id?: unknown })?.id || '').trim()).filter(Boolean))] : []; }
function userWarehouseIds(userId: string) { return new Set((db.prepare('SELECT warehouseId FROM user_warehouses WHERE userId = ?').all(userId) as Array<{ warehouseId: string }>).map((row) => row.warehouseId)); }

type TransferBatch = { sourceWarehouseId: string; inventoryIds: string[] };
type TransferPreviewItem = { id: string; sn: string; sourceWarehouseId: string; eligible: boolean; reason: string | null };

function transferBlockReason(inventoryId: string, sourceWarehouseId: string, accessibleWarehouseIds: Set<string> | null) {
  if (accessibleWarehouseIds && !accessibleWarehouseIds.has(sourceWarehouseId)) {
    return { sn: inventoryId, reason: '当前账号没有该来源仓的操作权限' };
  }
  const item = db.prepare(`SELECT i.id,i.sn,i.status,i.deleted,i.warehouseId,w.status AS warehouseStatus,
      ${inventoryOperationEligibleSql('transfers')} AS eligible
    FROM inventory i LEFT JOIN warehouses w ON w.id=i.warehouseId WHERE i.id=?`).get(inventoryId) as {
      sn: string; status: string; deleted: number; warehouseId: string; warehouseStatus: string | null; eligible: number;
    } | undefined;
  if (!item || item.deleted || (accessibleWarehouseIds && !accessibleWarehouseIds.has(item.warehouseId))) {
    return { sn: inventoryId, reason: '机器不存在或无权查看' };
  }
  if (item.warehouseId !== sourceWarehouseId) return { sn: item.sn, reason: '机器所属仓库已变化' };
  if (item.warehouseStatus !== 'active') return { sn: item.sn, reason: '机器管理仓已停用' };
  if (item.eligible) return { sn: item.sn, reason: null };
  const reservation = db.prepare(`SELECT t.transferNo FROM transfer_items ti JOIN transfers t ON t.id=ti.transferId
    WHERE ti.inventoryId=? AND t.status IN ('pending','approved','in_transit') LIMIT 1`).get(inventoryId) as { transferNo: string } | undefined;
  if (reservation) return { sn: item.sn, reason: `已被调拨单 ${reservation.transferNo} 占用` };
  if (db.prepare('SELECT 1 FROM after_sale_records WHERE reservedReplacementId=? AND deleted=0').get(inventoryId)) {
    return { sn: item.sn, reason: '已预留为售后换货机' };
  }
  if (item.status === 'custom') {
    const status = db.prepare(`SELECT d.name,csr.allowTransfers,d.allowStockOperations FROM inventory_status_records csr
      JOIN inventory_status_definitions d ON d.id=csr.definitionId
      WHERE csr.id=(SELECT currentStatusRecordId FROM inventory WHERE id=?) AND csr.inventoryId=? AND csr.closedAt IS NULL`)
      .get(inventoryId, inventoryId) as { name: string; allowTransfers: number | null; allowStockOperations: number } | undefined;
    if (!status) return { sn: item.sn, reason: '当前机器状态记录不完整，请先核对状态登记' };
    if (Number(status.allowTransfers ?? status.allowStockOperations) !== 1) return { sn: item.sn, reason: `“${status.name}”状态未开放调拨` };
  }
  const labels: Record<string, string> = { sold: '已售', renting: '出租在外', returned: '已退供', returning: '退供处理中', after_sale: '售后处理中' };
  const reason = labels[item.status] ? `机器当前为“${labels[item.status]}”，不可调拨` : '机器去向或业务资格待核实，请核对后再调拨';
  return { sn: item.sn, reason };
}

function nextTransferNo(now: string) {
  const prefix = `TR${now.slice(0, 10).replace(/-/g, '')}`;
  let sequence = Date.now() % 10000;
  let transferNo = '';
  do {
    transferNo = `${prefix}${String(sequence).padStart(4, '0')}`;
    sequence = (sequence + 1) % 10000;
  } while (db.prepare('SELECT 1 FROM transfers WHERE transferNo = ?').get(transferNo));
  return transferNo;
}

const transitions: Record<string, { from: string[]; to: string }> = {
  approve: { from: ['pending'], to: 'approved' },
  reject: { from: ['pending'], to: 'rejected' },
  cancel: { from: ['pending', 'approved'], to: 'cancelled' },
  start_transit: { from: ['approved'], to: 'in_transit' },
  complete: { from: ['in_transit'], to: 'completed' },
};

function transitionTransfer(id: string, action: string, actorId: string) {
  const transfer = db.prepare('SELECT status, sourceWarehouseId, targetWarehouseId FROM transfers WHERE id=?').get(id) as
    { status: string; sourceWarehouseId: string; targetWarehouseId: string } | undefined;
  if (!transfer) throw new Error('调拨单不存在');
  const { from, to } = transitions[action];
  if (!from.includes(transfer.status)) throw new Error('调拨单状态已变化，请按审批、发运、签收的顺序操作');

  const { sourceWarehouseId, targetWarehouseId } = transfer;
  const items = db.prepare('SELECT inventoryId FROM transfer_items WHERE transferId=?').all(id) as Array<{ inventoryId: string }>;
  if (action !== 'cancel' && action !== 'reject') {
    const active = db.prepare("SELECT COUNT(*) n FROM warehouses WHERE id IN (?,?) AND status='active'")
      .get(sourceWarehouseId, targetWarehouseId) as { n: number };
    if (active.n !== 2) throw new Error('来源仓或目标仓已停用');
    if (!items.length) throw new Error('调拨单没有机器明细');
    for (const { inventoryId } of items) {
      const machine = assertInventoryOperationEligible(inventoryId, 'transfers', id);
      if (machine.warehouseId !== sourceWarehouseId) throw new Error('机器来源仓已变化');
    }
  }
  const now = new Date().toISOString();
  db.prepare(`UPDATE transfers SET status=?, updatedAt=?,
      approvedBy=CASE WHEN ?='approved' THEN ? ELSE approvedBy END,
      approvedAt=CASE WHEN ?='approved' THEN ? ELSE approvedAt END,
      completedAt=CASE WHEN ?='completed' THEN ? ELSE completedAt END
    WHERE id=?`).run(to, now, to, actorId, to, now, to, now, id);
  db.prepare('UPDATE transfer_items SET status=?, updatedAt=? WHERE transferId=?').run(to, now, id);
  if (action !== 'start_transit' && action !== 'complete') return;

  // Keep the managing warehouse until receipt. Older in-transit orders have no reliable dispatch time.
  const receiving = action === 'complete';
  const move = db.prepare(`INSERT INTO inventory_movements
    (id,inventoryId,warehouseId,fromWarehouseId,toWarehouseId,movementType,referenceType,referenceId,actorId,note,createdAt)
    VALUES (?,?,?,?,?,?,'transfer',?,?,?,?)`);
  const receive = db.prepare(`UPDATE inventory SET warehouseId=?, status='in_stock', updatedAt=?
    WHERE id=? AND warehouseId=? AND status IN ('in_stock','custom') AND deleted=0`);
  for (const { inventoryId } of items) {
    if (receiving) {
      endCustomStatus(inventoryId, actorId, '调拨签收并恢复普通在库', 'transfer', id, 'in_stock');
      if (receive.run(targetWarehouseId, now, inventoryId, sourceWarehouseId).changes !== 1) throw new Error('机器状态或仓库已变化');
    }
    move.run(generateId('movement'), inventoryId, receiving ? targetWarehouseId : sourceWarehouseId,
      sourceWarehouseId, targetWarehouseId, receiving ? 'transfer_in' : 'transfer_out', id, actorId,
      receiving ? '调拨签收入库' : '调拨发运出库', now);
  }
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireRole('admin', 'warehouse_manager');
    assertInventoryView(user);
    const query = new URL(request.url).searchParams;
    const status = query.get('status')?.trim() || '';
    const id = query.get('id')?.trim() || '';
    const conditions = ['1 = 1']; const params: string[] = [];
    if (id) { conditions.push('t.id = ?'); params.push(id); }
    if (status && status !== 'all') { conditions.push('t.status = ?'); params.push(status); }
    if (user.role !== 'admin') { conditions.push('(t.createdBy = ? OR t.sourceWarehouseId IN (SELECT warehouseId FROM user_warehouses WHERE userId = ?))'); params.push(user.id, user.id); }
    const rows = db.prepare(`SELECT t.*, sw.name AS sourceWarehouseName, tw.name AS targetWarehouseName, (SELECT COUNT(*) FROM transfer_items ti WHERE ti.transferId = t.id) AS itemCount FROM transfers t LEFT JOIN warehouses sw ON sw.id = t.sourceWarehouseId LEFT JOIN warehouses tw ON tw.id = t.targetWarehouseId WHERE ${conditions.join(' AND ')} ORDER BY t.createdAt DESC`).all(...params);
    const details = (rows as Array<Record<string, unknown>>).map(row => ({...row, items: db.prepare('SELECT ti.*, i.brand, i.model, i.year FROM transfer_items ti JOIN inventory i ON i.id = ti.inventoryId WHERE ti.transferId = ?').all(row.id)}));
    return NextResponse.json(successResponse(id ? details[0] || null : details));
  } catch (error) { const response = authError(error); if (response) return response; return NextResponse.json(errorResponse(ErrorCode.DATABASE_ERROR, error instanceof Error ? error.message : '获取调拨记录失败'), { status: 500 }); }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireRole('admin', 'warehouse_manager');
    assertInventoryView(user);
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action || '').trim();
    const targetWarehouseId = String(body.targetWarehouseId || '').trim();
    const batches = Array.isArray(body.batches)
      ? body.batches.map((value) => {
        const batch = value && typeof value === 'object' ? value as Record<string, unknown> : {};
        return { sourceWarehouseId: String(batch.sourceWarehouseId || '').trim(), inventoryIds: idsOf(batch.inventoryIds) };
      })
      : [{ sourceWarehouseId: String(body.sourceWarehouseId || '').trim(), inventoryIds: idsOf(body.inventoryIds ?? body.items) }];
    const uniqueIds = new Set<string>();
    const invalidBatch = batches.some((batch: TransferBatch) => {
      if (!batch.sourceWarehouseId || !batch.inventoryIds.length) return true;
      for (const id of batch.inventoryIds) {
        if (uniqueIds.has(id)) return true;
        uniqueIds.add(id);
      }
      return false;
    });
    if (!batches.length || batches.length > 50 || invalidBatch || uniqueIds.size > 200) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '请检查调拨目标仓、来源仓和机器清单；每次最多调拨 200 台机器'), { status: 400 });
    }
    if (action === 'preview') {
      const items: TransferPreviewItem[] = [];
      const accessibleWarehouseIds = user.role === 'admin' ? null : userWarehouseIds(user.id);
      for (const batch of batches as TransferBatch[]) {
        for (const inventoryId of batch.inventoryIds) {
          const result = transferBlockReason(inventoryId, batch.sourceWarehouseId, accessibleWarehouseIds);
          items.push({ id: inventoryId, sn: result.sn, sourceWarehouseId: batch.sourceWarehouseId, eligible: !result.reason, reason: result.reason });
        }
      }
      return NextResponse.json(successResponse({ items, count: items.length }));
    }
    if (action === 'complete') {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '请先提交申请，审批后依次确认发运和签收'), { status: 400 });
    }
    const target = db.prepare("SELECT id FROM warehouses WHERE id = ? AND status = 'active'").get(targetWarehouseId);
    if (!targetWarehouseId || !target || (batches as TransferBatch[]).some(batch => batch.sourceWarehouseId === targetWarehouseId)) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '请选择有效的目标仓，且目标仓不能与任一来源仓相同'), { status: 400 });
    }
    if (batches.some((batch: TransferBatch) => !db.prepare("SELECT id FROM warehouses WHERE id = ? AND status = 'active'").get(batch.sourceWarehouseId))) {
      return NextResponse.json(errorResponse(ErrorCode.NOT_FOUND, '来源仓不存在或已停用'), { status: 404 });
    }
    if (user.role !== 'admin') {
      const accessible = userWarehouseIds(user.id);
      if (batches.some((batch: TransferBatch) => !accessible.has(batch.sourceWarehouseId))) return NextResponse.json(errorResponse(ErrorCode.FORBIDDEN, '只能从授权仓库提交调拨申请'), { status: 403 });
    }

    const now = new Date().toISOString();
    const status = 'pending';
    const remark = String(body.remark || '').trim() || null;
    const transfers: Array<{ id: string; transferNo: string; status: string; sourceWarehouseId: string; itemCount: number }> = [];
    db.transaction(() => {
      const insertTransfer = db.prepare('INSERT INTO transfers (id, transferNo, sourceWarehouseId, targetWarehouseId, status, remark, createdBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const insertItem = db.prepare('INSERT INTO transfer_items (id, transferId, inventoryId, sn, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const batch of batches as TransferBatch[]) {
        const id = generateId('transfer');
        const transferNo = nextTransferNo(now);
        const items = db.prepare(`SELECT id, sn, warehouseId, status, deleted FROM inventory WHERE id IN (${batch.inventoryIds.map(() => '?').join(',')})`).all(...batch.inventoryIds) as Array<{ id: string; sn: string; warehouseId: string; status: string; deleted: number }>;
        if (items.length !== batch.inventoryIds.length) throw new Error('部分所选机器不存在或已从库存移除');
        for (const item of items) {
          if (item.deleted || item.warehouseId !== batch.sourceWarehouseId) throw new Error('所选机器的来源仓已变化，请刷新后重试');
          assertInventoryOperationEligible(item.id, 'transfers');
        }
        insertTransfer.run(id, transferNo, batch.sourceWarehouseId, targetWarehouseId, status, remark, user.id, now, now);
        for (const item of items) insertItem.run(generateId('transfer_item'), id, item.id, item.sn, status, now, now);
        transfers.push({ id, transferNo, status, sourceWarehouseId: batch.sourceWarehouseId, itemCount: items.length });
      }
    }).immediate();
    return NextResponse.json(successResponse({ ...transfers[0], transfers }), { status: 201 });
  } catch (error) { const response = authError(error); if (response) return response; return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, error instanceof Error ? error.message : '创建调拨失败'), { status: 400 }); }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireRole('admin');
    assertInventoryView(user);
    const body = await request.json() as Record<string, unknown>;
    const id = String(body.id || body.transferId || '').trim();
    const action = String(body.action || '').trim();
    if (!id || !Object.hasOwn(transitions, action)) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '调拨操作参数无效'), { status: 400 });
    db.transaction(() => transitionTransfer(id, action, user.id)).immediate();
    return NextResponse.json(successResponse({ id, action }));
  } catch (error) { const response = authError(error); if (response) return response; return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, error instanceof Error ? error.message : '调拨操作失败'), { status: 400 }); }
}
