import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { requireRole, warehouseScope, authErrorResponse, assertInventoryView } from '@/lib/auth';
import { errorResponse, successResponse } from '@/lib/api-helpers';
import { getInventoryWhere, inventoryTiming, inventoryTimingSelect, validateInventoryQuery, type InventoryTiming } from '@/lib/inventory-query';
import { inventoryDestinationSql, stockEligibleSql } from '@/lib/inventory-status';
import { destinationLabels } from '@/lib/inventory-destinations';
import { groupId, summarizeCosts, type AnalysisItem, type Dimension, type Group } from '@/lib/inventory-analysis';

function groupName(row: AnalysisItem, dimension: Dimension, id: string) {
  if (dimension === 'byDestination') return destinationLabels[id];
  if (dimension === 'byCustomStatus') return row.customStatusName || '无自定义状态';
  if (dimension === 'byModel') return [row.brand, row.model].filter(Boolean).join(' ') || '未填写';
  return id || '未填写';
}

function groupRows(rows: AnalysisItem[], dimension: Dimension) {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const id = groupId(row, dimension);
    if (id === null) continue;
    const group = groups.get(id) ?? { id, name: groupName(row, dimension, id), count: 0, cost: 0, inStock: 0 };
    group.count++;
    group.cost += Math.round(row.purchasePrice * 100);
    if (row.destination === 'current_stock') group.inStock++;
    groups.set(id, group);
  }
  return Array.from(groups.values(), group => ({ ...group, cost: group.cost / 100 }))
    .sort((a, b) => b.count - a.count || b.cost - a.cost || a.name.localeCompare(b.name, 'zh-CN'));
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireRole('admin', 'warehouse_manager');
    assertInventoryView(user);
    const params = request.nextUrl.searchParams;
    const warehouseId = params.get('warehouseId');
    const scope = warehouseScope(user, warehouseId, 'i');
    const invalid = validateInventoryQuery(params);
    if (invalid) return NextResponse.json(errorResponse('VALIDATION_ERROR', invalid), { status: 400 });
    const where = getInventoryWhere(params);
    const records = db.prepare(`
      SELECT i.id,i.sn,i.itemNumber,i.brand,i.model,i.year,i.status,i.purchasePrice,i.supplierName,
        w.name AS warehouseName,d.id AS customStatusId,d.name AS customStatusName,
        ${inventoryDestinationSql()} AS destination,${stockEligibleSql()} AS available,${inventoryTimingSelect}
      FROM inventory i
      LEFT JOIN purchase_orders po ON po.id=i.purchaseOrderId
      LEFT JOIN warehouses w ON w.id=i.warehouseId
      LEFT JOIN inventory_status_records r ON r.id=i.currentStatusRecordId AND r.inventoryId=i.id AND r.closedAt IS NULL
      LEFT JOIN inventory_status_definitions d ON d.id=r.definitionId
      ${where.clause} AND ${scope.sql} ORDER BY i.createdAt DESC,i.id
    `).all(...where.params, ...scope.params) as Array<AnalysisItem & InventoryTiming>;
    const details = records.map(row => inventoryTiming(row));
    const byDestination = groupRows(details, 'byDestination');
    const places = new Map(byDestination.map(group => [group.id, group]));
    const custom = summarizeCosts(details.filter(item => item.status === 'custom'));
    const available = summarizeCosts(details.filter(item => item.available));
    const warehouse = warehouseId && db.prepare('SELECT name FROM warehouses WHERE id=?').get(warehouseId) as { name: string } | undefined;
    const ids = params.getAll('customStatusId').filter(Boolean);
    const definitions = ids.length ? db.prepare(`SELECT name FROM inventory_status_definitions WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as Array<{ name: string }> : [];
    return NextResponse.json(successResponse({
      warehouseName: warehouse ? warehouse.name : null,
      statusNames: definitions.map(record => record.name),
      summary: {
        ...summarizeCosts(details),
        custom: custom.total, customCost: custom.totalCost,
        available: available.total, availableCost: available.totalCost,
        inStock: places.get('current_stock')?.count || 0,
        inStockCost: places.get('current_stock')?.cost || 0,
        sold: places.get('sold')?.count || 0,
        returning: places.get('returning')?.count || 0,
        renting: places.get('renting')?.count || 0,
        afterSale: places.get('after_sale')?.count || 0,
        reserved: details.filter(item => item.status === 'reserved').length,
      },
      byBrand: groupRows(details, 'byBrand'),
      byModel: groupRows(details, 'byModel'),
      bySupplier: groupRows(details, 'bySupplier'),
      byCustomStatus: groupRows(details, 'byCustomStatus').sort((a, b) => Number(!a.id) - Number(!b.id)),
      byAge: groupRows(details, 'byAge'),
      byDestination, details,
    }));
  } catch (error) {
    return authErrorResponse(error) || NextResponse.json(
      errorResponse('DATABASE_ERROR', error instanceof Error ? error.message : '获取库存分析失败'), { status: 500 },
    );
  }
}
