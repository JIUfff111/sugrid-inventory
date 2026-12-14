import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { assertInventoryView, authErrorResponse, AuthError, requireRole, requireUser, warehouseScope } from '@/lib/auth';
import { changeStatus, StatusConflict } from '@/lib/inventory-status-actions';
import { errorResponse, successResponse } from '@/lib/api-helpers';

function failure(error: unknown) {
  const message = error instanceof StatusConflict ? error.blocked[0]?.reason ?? error.message : error instanceof Error ? error.message : '状态操作失败';
  return authErrorResponse(error) || NextResponse.json(errorResponse('VALIDATION_ERROR', message), { status: 400 });
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser();
    assertInventoryView(user);
    const inventoryId = request.nextUrl.searchParams.get('inventoryId');
    if (user.role === 'viewer' && !inventoryId?.trim()) throw new AuthError('FORBIDDEN', '普通用户只能查看单台库存机器的状态记录');
    const scope = warehouseScope(user, null, 'i');
    const items = db.prepare(`SELECT r.*,d.name,d.color,d.allowStockOperations,i.sn,i.brand,i.model,i.year,i.warehouseId AS currentWarehouseId FROM inventory_status_records r
      JOIN inventory i ON i.id = r.inventoryId JOIN inventory_status_definitions d ON d.id = r.definitionId
      WHERE ${scope.sql} ${user.role === 'viewer' ? 'AND i.deleted = 0' : ''} ${inventoryId ? 'AND r.inventoryId = ?' : ''}
      ORDER BY r.createdAt DESC, r.rowid DESC LIMIT 1000`).all(...scope.params, ...(inventoryId ? [inventoryId] : []));
    return NextResponse.json(successResponse({ items }));
  } catch (error) { return failure(error); }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireRole('admin');
    assertInventoryView(user);
    const body = await request.json();
    const result = changeStatus({ ...body, action: 'register', inventoryIds: [body.inventoryId] }, user, 'register');
    return NextResponse.json(successResponse({ ...result.items[0], movementIds: result.movementIds, revisions: result.revisions }), { status: 201 });
  } catch (error) { return failure(error); }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireRole('admin');
    assertInventoryView(user);
    const body = await request.json();
    if (!['restore', 'transition', 'undo'].includes(body.action)) throw new Error('不支持的状态操作');
    let inventoryId = String(body.inventoryId || '').trim();
    if (!inventoryId && body.id) {
      const record = db.prepare('SELECT inventoryId FROM inventory_status_records WHERE id=?').get(String(body.id)) as { inventoryId: string } | undefined;
      inventoryId = record?.inventoryId || '';
    }
    if (body.action === 'transition' && !['warehouse', 'custom'].includes(body.targetType)) throw new Error('请选择机器处理后的去向');
    const result = changeStatus({ ...body, inventoryIds: [inventoryId], targetType: body.action === 'restore' ? 'warehouse' : body.targetType },
      user, body.action === 'undo' ? 'undo' : 'singleTransition');
    return NextResponse.json(successResponse({ ...result.items[0], movementIds: result.movementIds, revisions: result.revisions }));
  } catch (error) { return failure(error); }
}
