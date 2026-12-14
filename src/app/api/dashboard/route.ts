import { requireRole, authErrorResponse, warehouseScope } from '@/lib/auth';
/**
 * 首页工作台数据
 * GET /api/dashboard
 */

import { NextResponse } from 'next/server';
import db from '@/lib/db';
import { errorResponse, successResponse } from '@/lib/api-helpers';
import { querySalesRecords } from '@/lib/sales-records';
import { warehouseStockSql } from '@/lib/inventory-status';
import { DashboardPeriodError, resolveDashboardPeriod } from '@/lib/dashboard-period';

type CountRow = {
  inStock?: number | null;
  inStockCost?: number | null;
};

type RecentOrderRow = {
  id: string;
  purchaseNo: string;
  supplierName: string;
  purchaseDate: string;
  totalQuantity: number;
  totalAmount: number;
  isInbounded: number;
  createdAt: string;
};

type PendingReturnRow = {
  total: number | null;
};

function numberValue(value: number | null | undefined) {
  return Number(value || 0);
}

export async function GET(request: Request) {
  try {
    const user = await requireRole('admin');
    const canViewInventory = user.isSystemAccount || user.canViewInventory;
    const period = resolveDashboardPeriod(new URL(request.url).searchParams);
    const scope = warehouseScope(user, new URL(request.url).searchParams.get('warehouseId'), 'i');
    const inventory = canViewInventory ? db.prepare(`
      SELECT
        COUNT(*) AS inStock,
        COALESCE(SUM(ROUND(i.purchasePrice * 100)), 0)/100.0 AS inStockCost
      FROM inventory i
      WHERE i.deleted = 0 AND ${scope.sql} AND ${warehouseStockSql('i')}
    `).get(...scope.params) as CountRow : { inStock: 0, inStockCost: 0 };

    const orderStats = db.prepare(`
      SELECT COUNT(*) AS pending
      FROM purchase_orders
      WHERE deleted = 0 AND isInbounded = 0
    `).get() as { pending: number | null };

    const pendingReturns = canViewInventory
      ? db.prepare("SELECT COUNT(*) AS total FROM return_orders WHERE deleted = 0 AND status = 'returning'").get() as PendingReturnRow
      : { total: 0 };

    const salesStats = querySalesRecords(db, {
      search: '',
      dateFrom: period.dateFrom,
      dateTo: period.dateTo,
      channel: '',
      warehouseId: '',
      status: '',
    }).summary;

    const pendingOrders = db.prepare(`
      SELECT id, purchaseNo, supplierName, purchaseDate, totalQuantity,
        totalAmount, isInbounded, createdAt
      FROM purchase_orders
      WHERE deleted = 0 AND isInbounded = 0
      ORDER BY purchaseDate ASC, createdAt ASC
      LIMIT 5
    `).all() as RecentOrderRow[];

    const stats = {
      inStock: numberValue(inventory.inStock),
      inStockCost: numberValue(inventory.inStockCost),
      pendingOrderCount: numberValue(orderStats.pending),
      pendingReturnCount: numberValue(pendingReturns.total),
      salesQuantity: salesStats.quantity,
      salesAmount: salesStats.amount,
      salesProfit: salesStats.profit,
    };

    return NextResponse.json(successResponse({
      canViewInventory,
      period,
      updatedAt: new Date().toISOString(),
      stats,
      pendingOrders,
    }));
  } catch (error: unknown) {
    if (error instanceof DashboardPeriodError) {
      return NextResponse.json(errorResponse('VALIDATION_ERROR', error.message), { status: 400 });
    }
    const authFailure = authErrorResponse(error);
    if (authFailure) return authFailure;
    console.error('GET /api/dashboard error:', error);
    return NextResponse.json(
      errorResponse('DATABASE_ERROR', error instanceof Error ? error.message : '获取首页数据失败'),
      { status: 500 },
    );
  }
}
