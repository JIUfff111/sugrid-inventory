/**
 * 采购订单 API
 * POST   /api/purchase-orders       创建采购单（草稿或确认入库）
 * GET    /api/purchase-orders       获取采购单列表或详情
 * PATCH  /api/purchase-orders       更新草稿或确认入库
 * DELETE /api/purchase-orders?id=   删除草稿
 */

import { NextRequest, NextResponse } from 'next/server';
import db from '@/lib/db';
import { canonicalSKUBrand } from '@/lib/sku-brand';
import { getSKUProductType, requiresComputerSpecs } from '@/lib/sku-display';
import { mergeManualSKUOptions, normalizeManualSKUOptions } from '@/lib/manual-sku-options';
import { AuthError, requireRole } from '@/lib/auth';
import {
  successResponse,
  errorResponse,
  ErrorCode,
  generateId,
  parsePaginationParams,
  createPaginatedResponse,
  formatDateTime,
} from '@/lib/api-helpers';

type PurchaseItemInput = {
  id?: string;
  skuId?: string;
  manualSkuId?: string;
  productType?: string;
  brand?: string;
  model?: string;
  year?: number | string | null;
  cpu?: string;
  ram?: string;
  gpu?: string | null;
  storage?: string;
  screen?: string;
  color?: string;
  touchScreen?: boolean | null;
  sn?: string;
  itemNumber?: string;
  purchasePrice?: number | string;
  remark?: string | null;
  skuRemark?: string | null;
};

type NormalizedItem = {
  id: string;
  skuId: string | null;
  manualSkuId: string | null;
  productType: string;
  brand: string;
  model: string;
  year: number | null;
  cpu: string;
  ram: string;
  gpu: string | null;
  storage: string;
  screen: string;
  color: string;
  touchScreen: number | null;
  sn: string;
  itemNumber: string;
  purchasePrice: number;
  remark: string | null;
  skuRemark: string | null;
};

type OrderBody = {
  id?: unknown;
  supplierId?: unknown;
  warehouseId?: unknown;
  supplierOrderNo?: unknown;
  purchaseDate?: unknown;
  purchasedBy?: unknown;
  remark?: unknown;
  items?: unknown;
  status?: unknown;
  action?: unknown;
};

type OrderRow = {
  id: string;
  purchaseNo: string;
  supplierOrderNo: string;
  supplierId: string;
  supplierName: string;
  purchaseDate: string;
  warehouseId: string;
  warehouseName: string | null;
  purchasedBy: string;
  purchasedByName: string | null;
  totalAmount: number;
  totalQuantity: number;
  isInbounded: number;
  remark: string | null;
  createdAt: string;
  updatedAt: string;
};

type PurchaseItemRow = {
  id: string;
  skuId: string | null;
  manualSkuId: string | null;
  productType: string;
  brand: string;
  model: string;
  year: number | null;
  cpu: string;
  ram: string;
  gpu: string | null;
  storage: string;
  screen: string;
  color: string;
  touchScreen: number | null;
  sn: string;
  itemNumber: string | null;
  purchasePrice: number;
  remark: string | null;
  skuRemark: string | null;
  createdAt: string;
};

type DraftItemRow = PurchaseItemRow & { purchaseOrderId: string; deleted: number };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


function resolvePurchasedBy(value: unknown, actorId: string): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (raw === '当前用户') return actorId;
  const user = db.prepare(`
    SELECT id FROM users
    WHERE id = ? OR username = ? OR realName = ?
    LIMIT 1
  `).get(raw, raw, raw) as { id: string } | undefined;
  return user?.id || null;
}

function generatePurchaseNo(): string {
  const today = new Date();
  const dateStr = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`;
  const prefix = `CG${dateStr}`;
  const row = db.prepare(`
    SELECT purchaseNo FROM purchase_orders
    WHERE purchaseNo LIKE ? ORDER BY purchaseNo DESC LIMIT 1
  `).get(`${prefix}%`) as { purchaseNo: string } | undefined;
  const next = row ? parseInt(row.purchaseNo.slice(prefix.length), 10) + 1 : 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

function normalizeItems(items: unknown): NormalizedItem[] {
  if (!Array.isArray(items)) return [];
  return items.map((item: PurchaseItemInput) => ({
    id: typeof item?.id === 'string' ? item.id.trim() : '',
    skuId: typeof item?.skuId === 'string' ? item.skuId.trim() || null : null,
    manualSkuId: typeof item?.manualSkuId === 'string' ? item.manualSkuId.trim() || null : null,
    productType: String(item?.productType || '笔记本电脑').trim(),
    brand: canonicalSKUBrand(String(item?.brand || '')),
    model: String(item?.model || '').trim(),
    year: item?.year === undefined || item?.year === null || item?.year === ''
      ? null
      : Number.isInteger(Number(item.year)) ? Number(item.year) : null,
    cpu: String(item?.cpu || '').trim(),
    ram: String(item?.ram || '').trim(),
    gpu: item?.gpu === undefined || item?.gpu === null ? null : String(item.gpu).trim() || null,
    storage: String(item?.storage || '').trim(),
    screen: String(item?.screen || '').trim(),
    color: String(item?.color || '').trim(),
    touchScreen: item?.touchScreen === undefined || item?.touchScreen === null
      ? null
      : item.touchScreen ? 1 : 0,
    sn: String(item?.sn || '').trim(),
    itemNumber: String(item?.itemNumber || '').trim(),
    purchasePrice: item?.purchasePrice === undefined || item?.purchasePrice === null || item?.purchasePrice === ''
      ? 0
      : Number(item.purchasePrice),
    remark: item?.remark === undefined || item?.remark === null ? null : String(item.remark).trim() || null,
    skuRemark: item?.skuRemark === undefined || item?.skuRemark === null ? null : String(item.skuRemark).trim() || null,
  }));
}

function resolveMatchedSkuId(item: NormalizedItem): string | null {
  if (item.manualSkuId) return null;
  const candidates = db.prepare(`
    SELECT id, productType FROM skus
    WHERE deleted = 0 AND brand = ? AND model = ? AND year IS ?
    ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id
  `).all(item.brand, item.model, item.year, item.skuId || '') as Array<{ id: string; productType: string }>;
  const productType = getSKUProductType(item.productType);
  return candidates.find((candidate) => getSKUProductType(candidate.productType) === productType)?.id || null;
}

function validateManualSkuReferences(items: NormalizedItem[], orderId?: string, requireActive = false): string | null {
  for (const item of items) {
    if (!item.manualSkuId) continue;
    if (item.skuId) return '手工 SKU 不能同时关联内置 SKU';
    const sku = db.prepare(`
      SELECT productType, brand, model, year, isActive, deleted FROM manual_skus
      WHERE id = ?
    `).get(item.manualSkuId) as { productType: string; brand: string; model: string; year: number | null; isActive: number; deleted: number } | undefined;
    if (!sku) return '手工 SKU 已停用或不存在，请重新选择';
    if (requireActive && (!sku.isActive || sku.deleted)) return '手工 SKU 已停用或删除，确认入库前请重新选择有效型号';
    const existingDraftReference = Boolean(orderId && item.id && db.prepare(`
      SELECT 1 FROM purchase_items WHERE id = ? AND purchaseOrderId = ? AND manualSkuId = ? AND deleted = 0
    `).get(item.id, orderId, item.manualSkuId));
    if ((!sku.isActive || sku.deleted) && !existingDraftReference) return '手工 SKU 已停用或不存在，请重新选择';
    if (getSKUProductType(sku.productType) !== getSKUProductType(item.productType) ||
        canonicalSKUBrand(sku.brand) !== item.brand || sku.model !== item.model || (sku.year ?? null) !== item.year) {
      return '手工 SKU 与机器品牌、型号或年份不一致，请重新选择';
    }
  }
  return null;
}

function validateOrderFields(body: OrderBody): string | null {
  if (!String(body?.supplierId || '').trim()) return '供应商不能为空';
  if (!String(body?.purchaseDate || '').trim()) return '采购时间不能为空';
  if (!String(body?.purchasedBy || '').trim()) return '采购人不能为空';
  return null;
}

function validateItems(items: NormalizedItem[], requireSnAndPrice: boolean): string | null {
  if (items.length === 0) return '至少添加一台机器';
  for (const item of items) {
    if (item.productType === '手机' && (!item.storage || !item.color)) return '手机容量和颜色不能为空';
    if (item.color.length > 160 || /[\r\n\u0000-\u001f\u007f]/.test(item.color)) return '手机颜色格式不正确';
    if (item.productType === '显卡' && !item.gpu) return '显卡规格不能为空';
    if (!item.brand || !item.model ||
        (requiresComputerSpecs(item.productType) && (!item.cpu || !item.ram || (!item.storage && !item.skuId && !item.manualSkuId)))) {
      return '机器配置缺少必填项';
    }
    if (!Number.isFinite(item.purchasePrice) || item.purchasePrice < 0) return '采购价格格式不正确';
    if (item.itemNumber.length > 120 || /[\r\n\u0000-\u001f\u007f]/.test(item.itemNumber)) return '编号格式不正确（最多 120 个字符且不能换行）';
    if (item.manualSkuId) {
      const options = normalizeManualSKUOptions({
        cpuOptions: [item.cpu], ramOptions: [item.ram], gpuOptions: [item.gpu || ''],
        storageOptions: [item.storage], screenOptions: [item.screen], colorOptions: [item.color],
      });
      if (options.error) return `手工 SKU 配置无效：${options.error}`;
    }
    if (requireSnAndPrice && !item.sn) return '确认入库时所有机器必须填写 SN';
    if (requireSnAndPrice && item.productType !== '显卡' && item.purchasePrice <= 0) return '确认入库时非显卡商品必须填写采购价格';
  }
  return null;
}

function findSupplier(supplierId: string) {
  return db.prepare('SELECT id, supplierName FROM suppliers WHERE id = ? AND deleted = 0').get(supplierId) as
    { id: string; supplierName: string } | undefined;
}

type SnConflictReason = {
  source: 'batch_duplicate' | 'inventory' | 'purchase_draft';
  message: string;
  recordId?: string;
  purchaseNo?: string;
  status?: string;
  conflictingItemIndex?: number;
};

type SnConflict = { itemIndex: number; sn: string; reasons: SnConflictReason[] };

class PurchaseSnConflictError extends Error {
  constructor(readonly conflicts: SnConflict[]) {
    super('采购单中存在重复 SN');
    this.name = 'PurchaseSnConflictError';
  }
}

function checkSnConflicts(items: NormalizedItem[], allowedItemIds = new Set<string>()): SnConflict[] {
  const conflicts = new Map<number, SnConflict>();
  const addReason = (itemIndex: number, reason: SnConflictReason) => {
    const item = items[itemIndex];
    if (!item?.sn) return;
    let conflict = conflicts.get(itemIndex);
    if (!conflict) {
      conflict = { itemIndex, sn: item.sn, reasons: [] };
      conflicts.set(itemIndex, conflict);
    }
    if (!conflict.reasons.some((existing) => existing.source === reason.source && existing.recordId === reason.recordId && existing.conflictingItemIndex === reason.conflictingItemIndex)) {
      conflict.reasons.push(reason);
    }
  };

  const seen = new Map<string, number>();
  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex];
    const sn = item.sn.trim();
    if (!sn) continue;
    const normalizedSN = sn.toLowerCase();
    const firstIndex = seen.get(normalizedSN);
    if (firstIndex !== undefined) {
      addReason(firstIndex, { source: 'batch_duplicate', message: `与第 ${itemIndex + 1} 条明细重复`, conflictingItemIndex: itemIndex });
      addReason(itemIndex, { source: 'batch_duplicate', message: `与第 ${firstIndex + 1} 条明细重复`, conflictingItemIndex: firstIndex });
    } else {
      seen.set(normalizedSN, itemIndex);
    }

    const inventoryRows = db.prepare(`
      SELECT id, status FROM inventory
      WHERE lower(trim(sn)) = lower(trim(?)) AND deleted = 0
      ORDER BY createdAt, id
    `).all(sn) as Array<{ id: string; status: string }>;
    for (const inventory of inventoryRows) {
      addReason(itemIndex, {
        source: 'inventory',
        message: `已被库存档案占用（状态：${inventory.status}，档案 ID：${inventory.id}）`,
        recordId: inventory.id,
        status: inventory.status,
      });
    }

    const purchaseItems = db.prepare(`
      SELECT pi.id, po.id AS orderId, po.purchaseNo FROM purchase_items pi
      JOIN purchase_orders po ON po.id = pi.purchaseOrderId
      WHERE lower(trim(pi.sn)) = lower(trim(?)) AND pi.deleted = 0 AND po.deleted = 0 AND po.isInbounded = 0
      ORDER BY pi.createdAt, pi.id
    `).all(sn) as Array<{ id: string; orderId: string; purchaseNo: string }>;
    for (const purchaseItem of purchaseItems) {
      if (allowedItemIds.has(purchaseItem.id)) continue;
      addReason(itemIndex, {
        source: 'purchase_draft',
        message: `正在未入库采购草稿 ${purchaseItem.purchaseNo || purchaseItem.orderId} 中使用（明细 ID：${purchaseItem.id}）`,
        recordId: purchaseItem.id,
        purchaseNo: purchaseItem.purchaseNo,
      });
    }
  }
  return [...conflicts.values()].sort((a, b) => a.itemIndex - b.itemIndex);
}

function duplicateSnError(conflicts: SnConflict[]) {
  return NextResponse.json(errorResponse(
    ErrorCode.DUPLICATE_ENTRY,
    `发现 ${conflicts.length} 条 SN 冲突，本次采购单未入库。修改或移除冲突明细后重试。`,
    { kind: 'sn_conflicts', conflicts },
  ), { status: 409 });
}

function checkItemNumberConflicts(items: NormalizedItem[], allowedItemIds = new Set<string>()): string | null {
  const seen = new Set<string>();
  const history = db.prepare(`SELECT id,itemNumber FROM purchase_items
    WHERE itemNumber IS NOT NULL AND trim(itemNumber) <> ''`).all() as Array<{ id: string; itemNumber: string }>;
  const inventoryRows = db.prepare(`SELECT id,purchaseItemId,itemNumber FROM inventory
    WHERE deleted=0 AND itemNumber IS NOT NULL AND trim(itemNumber) <> ''`).all() as Array<{ id: string; purchaseItemId: string; itemNumber: string }>;
  for (const item of items) {
    if (!item.itemNumber) continue;
    const normalized = item.itemNumber.trim().toLowerCase();
    if (seen.has(normalized)) return `本次提交中编号 [${item.itemNumber}] 重复`;
    seen.add(normalized);
    const previous = history.find(row => row.itemNumber.trim().toLowerCase() === normalized && !allowedItemIds.has(row.id));
    if (previous) return `编号 [${item.itemNumber}] 已在采购历史中使用，编号需全库唯一`;
    if (inventoryRows.some(row => row.itemNumber.trim().toLowerCase() === normalized && !allowedItemIds.has(row.purchaseItemId))) {
      return `编号 [${item.itemNumber}] 已被库存机器使用`;
    }
  }
  return null;
}

function orderRow(id: string) {
  return db.prepare(`
    SELECT po.id, po.purchaseNo, po.supplierOrderNo, po.supplierId, po.supplierName,
      po.purchaseDate, po.warehouseId,
      COALESCE(NULLIF(w.name, ''), NULLIF(w.warehouseName, ''), w.code) AS warehouseName,
      po.purchasedBy,
      COALESCE(NULLIF(p.realName, ''), NULLIF(p.username, ''), po.purchasedBy) AS purchasedByName,
      po.totalAmount, po.totalQuantity, po.isInbounded,
      po.remark, po.createdAt, po.updatedAt
    FROM purchase_orders po
    LEFT JOIN warehouses w ON w.id = po.warehouseId
    LEFT JOIN users p ON p.id = po.purchasedBy
    WHERE po.id = ? AND po.deleted = 0
  `).get(id) as OrderRow | undefined;
}

function orderDetail(id: string) {
  const order = orderRow(id);
  if (!order) return undefined;
  const items = (db.prepare(`
    SELECT pi.id, pi.skuId, pi.manualSkuId, pi.productType, pi.brand, pi.model, pi.year,
      pi.cpu, pi.ram, pi.gpu, pi.storage, pi.screen, pi.color, pi.touchScreen, pi.sn, pi.itemNumber,
      pi.purchasePrice, pi.remark, pi.skuRemark, pi.createdAt,
      inv.id AS inventoryId, inv.status AS inventoryStatus,
      COALESCE(NULLIF(iw.name, ''), NULLIF(iw.warehouseName, ''), iw.code) AS inventoryWarehouseName
    FROM purchase_items pi
    LEFT JOIN inventory inv ON inv.id = (
      SELECT candidate.id
      FROM inventory candidate
      WHERE candidate.purchaseItemId = pi.id AND candidate.deleted = 0
      ORDER BY candidate.createdAt DESC, candidate.id DESC
      LIMIT 1
    )
    LEFT JOIN warehouses iw ON iw.id = inv.warehouseId
    WHERE pi.purchaseOrderId = ? AND pi.deleted = 0
    ORDER BY pi.createdAt, pi.id
  `).all(id) as Array<PurchaseItemRow & {
    inventoryId: string | null;
    inventoryStatus: string | null;
    inventoryWarehouseName: string | null;
  }>).map((item) => ({
    ...item,
    sn: String(item.sn || '').startsWith('__draft_') ? '' : item.sn,
    itemNumber: item.itemNumber || '',
    touchScreen: item.touchScreen === null || item.touchScreen === undefined
      ? undefined
      : Boolean(item.touchScreen),
  }));
  return { ...order, items };
}

function inventoryIdsForOrder(orderId: string) {
  return (db.prepare(`
    SELECT id
    FROM inventory
    WHERE purchaseOrderId = ? AND deleted = 0
    ORDER BY createdAt, id
  `).all(orderId) as Array<{ id: string }>).map((row) => row.id);
}

function insertItemsAndInventory(order: Pick<OrderRow, 'id' | 'supplierId' | 'supplierName' | 'purchaseDate'> & { warehouseId: string; actorId: string }, items: NormalizedItem[], inbound: boolean, now: string) {
  const insertItem = db.prepare(`
    INSERT INTO purchase_items (
      id, purchaseOrderId, productType, brand, model, year, cpu, ram, gpu, storage,
      screen, color, touchScreen, sn, itemNumber, purchasePrice, remark, skuRemark, skuId, manualSkuId, recordedBy, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertInventory = db.prepare(`
    INSERT INTO inventory (
      id, purchaseOrderId, purchaseItemId, sn, productType, brand, model, year,
      cpu, ram, gpu, storage, screen, color, touchScreen, purchasePrice, itemNumber,
      supplierId, supplierName, status, inboundDate, remark, skuRemark,
      deleted, createdAt, updatedAt, warehouseId, manualSkuId
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const item of items) {
    const itemId = generateId('pi');
    const sn = item.sn || `__draft_${itemId}`;
    insertItem.run(
      itemId, order.id, item.productType, item.brand, item.model, item.year, item.cpu, item.ram,
      item.gpu, item.storage, item.screen, item.color || null, item.touchScreen, sn, item.itemNumber || null, item.purchasePrice,
      item.remark, item.skuRemark, resolveMatchedSkuId(item), item.manualSkuId, order.actorId, now
    );
    if (inbound) {
      const inventoryId = generateId('inv');
      insertInventory.run(
        inventoryId, order.id, itemId, sn, item.productType, item.brand, item.model, item.year,
        item.cpu, item.ram, item.gpu, item.storage, item.screen, item.color || null, item.touchScreen,
        item.purchasePrice, item.itemNumber || null, order.supplierId, order.supplierName, 'in_stock', order.purchaseDate,
        item.remark, item.skuRemark, 0, now, now, order.warehouseId, item.manualSkuId
      );
      recordInbound(inventoryId, order, now);
      mergeManualSKUOptions(db, item, order.actorId, now);
    }
  }
}

function replaceDraftItemsAndInventory(
  order: Pick<OrderRow, 'id' | 'supplierId' | 'supplierName' | 'purchaseDate'> & { warehouseId: string; actorId: string },
  items: NormalizedItem[],
  inbound: boolean,
  now: string,
) {
  const existing = db.prepare(`
    SELECT id, purchaseOrderId, productType, brand, model, year, cpu, ram, gpu, storage,
      screen, color, touchScreen, sn, itemNumber, purchasePrice, remark, skuRemark, manualSkuId, createdAt, deleted
    FROM purchase_items WHERE purchaseOrderId = ? AND deleted = 0
  `).all(order.id) as DraftItemRow[];
  const existingById = new Map(existing.map((item) => [item.id, item]));
  const reused = items
    .map((item) => item.id ? existingById.get(item.id) : undefined)
    .filter((item): item is DraftItemRow => Boolean(item));
  const reusedIds = new Set(reused.map((item) => item.id));

  // Move reused rows to unique temporary values first, so two edited rows may swap SNs safely.
  const moveToTemporarySn = db.prepare('UPDATE purchase_items SET sn = ? WHERE id = ? AND purchaseOrderId = ? AND deleted = 0');
  reused.forEach((item, index) => {
    moveToTemporarySn.run(`__rewrite_${order.id}_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`, item.id, order.id);
  });
  const releaseItemNumber = db.prepare('UPDATE purchase_items SET itemNumber = NULL WHERE id = ? AND purchaseOrderId = ? AND deleted = 0');
  reused.forEach(item => releaseItemNumber.run(item.id, order.id));

  const markRemoved = db.prepare('UPDATE purchase_items SET deleted = 1 WHERE id = ? AND purchaseOrderId = ? AND deleted = 0');
  existing.filter((item) => !reusedIds.has(item.id)).forEach((item) => markRemoved.run(item.id, order.id));

  const updateItem = db.prepare(`
    UPDATE purchase_items SET productType = ?, brand = ?, model = ?, year = ?, cpu = ?, ram = ?,
      gpu = ?, storage = ?, screen = ?, color = ?, touchScreen = ?, sn = ?, itemNumber = ?, purchasePrice = ?,
      remark = ?, skuRemark = ?, skuId = ?, manualSkuId = ?, deleted = 0
    WHERE id = ? AND purchaseOrderId = ?
  `);
  const insertItem = db.prepare(`
    INSERT INTO purchase_items (
      id, purchaseOrderId, productType, brand, model, year, cpu, ram, gpu, storage,
      screen, color, touchScreen, sn, itemNumber, purchasePrice, remark, skuRemark, skuId, manualSkuId, recordedBy, deleted, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);
  const insertInventory = db.prepare(`
    INSERT INTO inventory (
      id, purchaseOrderId, purchaseItemId, sn, productType, brand, model, year,
      cpu, ram, gpu, storage, screen, color, touchScreen, purchasePrice, itemNumber,
      supplierId, supplierName, status, inboundDate, remark, skuRemark,
      deleted, createdAt, updatedAt, warehouseId, manualSkuId
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const item of items) {
    const itemId = item.id && existingById.has(item.id) ? item.id : generateId('pi');
    const sn = item.sn || `__draft_${itemId}`;
    const skuId = resolveMatchedSkuId(item);
    if (existingById.has(itemId)) {
      updateItem.run(
        item.productType, item.brand, item.model, item.year, item.cpu, item.ram, item.gpu,
        item.storage, item.screen, item.color || null, item.touchScreen, sn, item.itemNumber || null, item.purchasePrice,
        item.remark, item.skuRemark, skuId, item.manualSkuId, itemId, order.id,
      );
    } else {
      insertItem.run(
        itemId, order.id, item.productType, item.brand, item.model, item.year, item.cpu, item.ram,
        item.gpu, item.storage, item.screen, item.color || null, item.touchScreen, sn, item.itemNumber || null, item.purchasePrice,
        item.remark, item.skuRemark, skuId, item.manualSkuId, order.actorId, now,
      );
    }
    if (inbound) {
      const inventoryId = generateId('inv');
      insertInventory.run(
        inventoryId, order.id, itemId, sn, item.productType, item.brand, item.model, item.year,
        item.cpu, item.ram, item.gpu, item.storage, item.screen, item.color || null, item.touchScreen,
        item.purchasePrice, item.itemNumber || null, order.supplierId, order.supplierName, 'in_stock', order.purchaseDate,
        item.remark, item.skuRemark, 0, now, now, order.warehouseId, item.manualSkuId,
      );
      recordInbound(inventoryId, order, now);
      mergeManualSKUOptions(db, item, order.actorId, now);
    }
  }
}

function resolveWarehouse(value: unknown): string {
  const requested = typeof value === 'string' ? value.trim() : '';
  const warehouse = requested
    ? db.prepare("SELECT id FROM warehouses WHERE id = ? AND status = 'active'").get(requested)
    : db.prepare("SELECT id FROM warehouses WHERE status = 'active' ORDER BY isDefault DESC, createdAt, id LIMIT 1").get();
  if (!warehouse) throw new Error('入库仓库不存在或已停用');
  return (warehouse as { id: string }).id;
}
function recordInbound(inventoryId: string, order: { id: string; warehouseId: string; actorId: string }, now: string) {
  db.prepare(`INSERT INTO inventory_movements (id, inventoryId, warehouseId, toWarehouseId, movementType, referenceType, referenceId, actorId, createdAt)
    VALUES (?, ?, ?, ?, 'purchase_in', 'purchase_order', ?, ?, ?)`)
    .run(generateId('movement'), inventoryId, order.warehouseId, order.warehouseId, order.id, order.actorId, now);
}
function duplicateError(message: string) {
  return NextResponse.json(errorResponse(ErrorCode.DUPLICATE_ENTRY, message), { status: 400 });
}

export async function POST(request: NextRequest) {
  let items: NormalizedItem[] = [];
  try {
    const actor = await requireRole('admin');
    const body = await request.json() as OrderBody;
    const status = body?.status === 'completed' ? 'completed' : 'draft';
    const fieldError = validateOrderFields(body);
    if (fieldError) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, fieldError), { status: 400 });
    const purchasedBy = resolvePurchasedBy(body.purchasedBy, actor.id);
    if (!purchasedBy) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购人不存在'), { status: 400 });
    items = normalizeItems(body.items);
    const itemError = validateItems(items, status === 'completed');
    if (itemError) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, itemError), { status: 400 });
    const manualSkuError = validateManualSkuReferences(items, undefined, status === 'completed');
    if (manualSkuError) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, manualSkuError), { status: 400 });
    const supplier = findSupplier(String(body.supplierId).trim());
    if (!supplier) return NextResponse.json(errorResponse(ErrorCode.SUPPLIER_NOT_FOUND, '供应商不存在'), { status: 400 });
    const snConflicts = checkSnConflicts(items);
    if (snConflicts.length) return duplicateSnError(snConflicts);
    const itemNumberConflict = checkItemNumberConflicts(items);
    if (itemNumberConflict) return duplicateError(itemNumberConflict);

    const now = formatDateTime();
    const orderId = generateId('po');
    const purchaseNo = generatePurchaseNo();
    const order = {
      id: orderId,
      actorId: actor.id,
      warehouseId: resolveWarehouse(body.warehouseId),
      supplierId: supplier.id,
      supplierName: supplier.supplierName,
      purchaseDate: String(body.purchaseDate).trim(),
    };
    const totalAmount = items.reduce((sum, item) => sum + item.purchasePrice, 0);
    const userId = actor.id;

    const insertOrder = db.transaction(() => {
      const currentConflicts = checkSnConflicts(items);
      if (currentConflicts.length) throw new PurchaseSnConflictError(currentConflicts);
      db.prepare(`
        INSERT INTO purchase_orders (
          id, purchaseNo, supplierOrderNo, supplierId, supplierName, purchaseDate, warehouseId,
          purchasedBy, totalAmount, totalQuantity, isInbounded, remark, deleted,
          createdBy, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
      `).run(
        orderId, purchaseNo, String(body.supplierOrderNo ?? '').trim(), supplier.id,
        supplier.supplierName, order.purchaseDate, order.warehouseId, purchasedBy, totalAmount, items.length,
        status === 'completed' ? 1 : 0, String(body.remark || '').trim() || null,
        userId, now, now
      );
      insertItemsAndInventory(order, items, status === 'completed', now);
    });
    insertOrder.immediate();

    return NextResponse.json(successResponse({
      id: orderId,
      purchaseNo,
      status,
      totalAmount,
      itemCount: items.length,
      inventoryIds: status === 'completed' ? inventoryIdsForOrder(orderId) : [],
    }), { status: 201 });
  } catch (error: unknown) {
    if (error instanceof PurchaseSnConflictError) return duplicateSnError(error.conflicts);
    if (error instanceof AuthError) return NextResponse.json(errorResponse(error.code, error.message), { status: error.status });
    if (error instanceof Error && /配置选项已满/.test(error.message)) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, error.message), { status: 400 });
    }
    if (error instanceof Error && /UNIQUE constraint failed: inventory\.sn/i.test(error.message)) {
      const currentConflicts = checkSnConflicts(items);
      if (currentConflicts.length) return duplicateSnError(currentConflicts);
      return duplicateError('数据库唯一约束仍判定本次 SN 已被占用，本次采购单未入库。请到“设置 > 数据管理 > 库存机器”开启“显示已删除”检查残留档案；若数据库刚更新，请确认服务与 db:init 使用同一个数据库后重启。');
    }
    if (error instanceof Error && /idx_purchase_items_item_number|idx_inventory_item_number_active/.test(error.message)) return duplicateError('编号已被使用，请填写未使用的编号');
    console.error('POST /api/purchase-orders error:', error);
    return NextResponse.json(errorResponse(ErrorCode.DATABASE_ERROR, errorMessage(error) || '创建采购单失败'), { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    await requireRole('admin');
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id')?.trim();
    if (id) {
      const detail = orderDetail(id);
      if (!detail) return NextResponse.json(errorResponse(ErrorCode.PURCHASE_ORDER_NOT_FOUND, '采购单不存在'), { status: 404 });
      return NextResponse.json(successResponse(detail));
    }

    const { page, pageSize } = parsePaginationParams(searchParams);
    const isInbounded = searchParams.get('isInbounded');
    const search = searchParams.get('search')?.trim() || '';
    const supplierId = searchParams.get('supplierId')?.trim() || '';
    const purchaseDateFrom = searchParams.get('purchaseDateFrom')?.trim() || '';
    const purchaseDateTo = searchParams.get('purchaseDateTo')?.trim() || '';
    const amountMinValue = searchParams.get('amountMin')?.trim() || '';
    const amountMaxValue = searchParams.get('amountMax')?.trim() || '';
    const sortBy = searchParams.get('sortBy')?.trim() || 'createdAt';
    const sortDir = searchParams.get('sortDir')?.trim() || 'desc';
    const sortColumns: Record<string, string> = {
      createdAt: 'po.createdAt',
      purchaseDate: 'po.purchaseDate',
      totalAmount: 'po.totalAmount',
      totalQuantity: 'po.totalQuantity',
    };
    if (!Object.hasOwn(sortColumns, sortBy) || !['asc', 'desc'].includes(sortDir)) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购单排序参数无效'), { status: 400 });
    }
    const offset = (page - 1) * pageSize;
    const conditions = ['po.deleted = 0'];
    const params: Array<string | number> = [];
    const machineMatchCondition = `(
      (substr(pi.sn, 1, 8) <> '__draft_' AND instr(lower(pi.sn), lower(?)) > 0)
      OR instr(lower(COALESCE(pi.itemNumber, '')), lower(?)) > 0
      OR instr(lower(pi.brand), lower(?)) > 0
      OR instr(lower(pi.model), lower(?)) > 0
      OR instr(lower(COALESCE(pi.color, '')), lower(?)) > 0
      OR instr(lower(pi.brand || ' ' || pi.model), lower(?)) > 0
    )`;
    if (isInbounded !== null && isInbounded !== '') {
      if (isInbounded !== '0' && isInbounded !== '1') {
        return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购单状态筛选值无效'), { status: 400 });
      }
      conditions.push('po.isInbounded = ?');
      params.push(Number(isInbounded));
    }
    if (search) {
      conditions.push(`(
        instr(lower(po.purchaseNo), lower(?)) > 0
        OR instr(lower(po.supplierOrderNo), lower(?)) > 0
        OR instr(lower(po.supplierName), lower(?)) > 0
        OR EXISTS (
          SELECT 1 FROM purchase_items pi
          WHERE pi.purchaseOrderId = po.id AND pi.deleted = 0 AND ${machineMatchCondition}
        )
      )`);
      params.push(search, search, search, search, search, search, search, search, search);
    }
    if (supplierId) {
      conditions.push('po.supplierId = ?');
      params.push(supplierId);
    }

    const validDate = (value: string) => {
      if (!value) return true;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsedDate = new Date(`${value}T00:00:00.000Z`);
      return Number.isFinite(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === value;
    };
    if (!validDate(purchaseDateFrom) || !validDate(purchaseDateTo)) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购日期筛选格式无效'), { status: 400 });
    }
    if (purchaseDateFrom && purchaseDateTo && purchaseDateFrom > purchaseDateTo) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购日期起始范围无效'), { status: 400 });
    }
    if (purchaseDateFrom) {
      conditions.push('po.purchaseDate >= ?');
      params.push(purchaseDateFrom);
    }
    if (purchaseDateTo) {
      conditions.push('po.purchaseDate <= ?');
      params.push(purchaseDateTo);
    }

    const amountMin = amountMinValue ? Number(amountMinValue) : null;
    const amountMax = amountMaxValue ? Number(amountMaxValue) : null;
    if (amountMinValue && (!Number.isFinite(amountMin) || amountMin! < 0)) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '最低金额筛选值无效'), { status: 400 });
    }
    if (amountMaxValue && (!Number.isFinite(amountMax) || amountMax! < 0)) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '最高金额筛选值无效'), { status: 400 });
    }
    if (amountMin !== null && amountMax !== null && amountMin > amountMax) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '金额区间无效'), { status: 400 });
    }
    if (amountMin !== null) {
      conditions.push('po.totalAmount >= ?');
      params.push(amountMin);
    }
    if (amountMax !== null) {
      conditions.push('po.totalAmount <= ?');
      params.push(amountMax);
    }
    const where = `WHERE ${conditions.join(' AND ')}`;
    const rows = db.prepare(`
      SELECT po.id, po.purchaseNo, po.supplierOrderNo, po.supplierId, po.supplierName,
        po.purchaseDate, po.warehouseId,
        COALESCE(NULLIF(w.name, ''), NULLIF(w.warehouseName, ''), w.code) AS warehouseName,
        po.purchasedBy,
        COALESCE(NULLIF(p.realName, ''), NULLIF(p.username, ''), po.purchasedBy) AS purchasedByName,
        po.totalAmount, po.totalQuantity,
        po.isInbounded, po.remark, po.createdAt,
        (SELECT COUNT(*) FROM purchase_items pi WHERE pi.purchaseOrderId = po.id AND pi.deleted = 0) AS itemCount
      FROM purchase_orders po
      LEFT JOIN warehouses w ON w.id = po.warehouseId
      LEFT JOIN users p ON p.id = po.purchasedBy
      ${where}
      ORDER BY ${sortColumns[sortBy]} ${sortDir.toUpperCase()}, po.createdAt DESC, po.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset) as Array<OrderRow & { itemCount: number }>;
    const aggregate = db.prepare(`
      SELECT COUNT(*) AS orderCount,
        COALESCE(SUM(po.totalQuantity), 0) AS machineCount,
        COALESCE(SUM(po.totalAmount), 0) AS totalAmount,
        COALESCE(SUM(CASE WHEN po.isInbounded = 0 THEN 1 ELSE 0 END), 0) AS draftCount
      FROM purchase_orders po ${where}
    `).get(...params) as {
      orderCount: number;
      machineCount: number;
      totalAmount: number;
      draftCount: number;
    };

    const machineSummaries = new Map<string, Array<{ productType: string; brand: string; model: string; count: number }>>();
    const machineGroupCounts = new Map<string, number>();
    const matchedItems = new Map<string, Array<{
      id: string;
      sn: string;
      itemNumber: string;
      productType: string;
      brand: string;
      model: string;
      color: string;
      matchKind: 'sn' | 'itemNumber' | 'model';
    }>>();
    const matchedItemCounts = new Map<string, number>();
    if (rows.length > 0) {
      const orderIds = rows.map((row) => row.id);
      const placeholders = orderIds.map(() => '?').join(', ');
      const groups = db.prepare(`
        SELECT pi.purchaseOrderId, pi.productType, pi.brand, pi.model, COUNT(*) AS count
        FROM purchase_items pi
        WHERE pi.deleted = 0 AND pi.purchaseOrderId IN (${placeholders})
        GROUP BY pi.purchaseOrderId, pi.productType, pi.brand, pi.model
        ORDER BY count DESC, pi.brand, pi.model
      `).all(...orderIds) as Array<{
        purchaseOrderId: string;
        productType: string;
        brand: string;
        model: string;
        count: number;
      }>;
      for (const group of groups) {
        const count = machineGroupCounts.get(group.purchaseOrderId) || 0;
        machineGroupCounts.set(group.purchaseOrderId, count + 1);
        const summary = machineSummaries.get(group.purchaseOrderId) || [];
        if (summary.length < 3) {
          summary.push({ productType: group.productType, brand: group.brand, model: group.model, count: group.count });
          machineSummaries.set(group.purchaseOrderId, summary);
        }
      }

      if (search) {
        const matches = db.prepare(`
          WITH matching AS (
            SELECT pi.purchaseOrderId, pi.id, pi.sn, pi.itemNumber, pi.productType, pi.brand, pi.model, pi.color,
              CASE
                WHEN substr(pi.sn, 1, 8) <> '__draft_' AND lower(pi.sn) = lower(?) THEN 0
                WHEN lower(COALESCE(pi.itemNumber, '')) = lower(?) THEN 1
                WHEN substr(pi.sn, 1, 8) <> '__draft_' AND instr(lower(pi.sn), lower(?)) > 0 THEN 2
                WHEN instr(lower(COALESCE(pi.itemNumber, '')), lower(?)) > 0 THEN 3
                ELSE 4
              END AS matchRank
            FROM purchase_items pi
            WHERE pi.deleted = 0 AND pi.purchaseOrderId IN (${placeholders})
              AND ${machineMatchCondition}
          ),
          ranked AS (
            SELECT matching.*,
              COUNT(*) OVER (PARTITION BY purchaseOrderId) AS matchedItemCount,
              ROW_NUMBER() OVER (PARTITION BY purchaseOrderId ORDER BY matchRank, id) AS matchPosition
            FROM matching
          )
          SELECT * FROM ranked WHERE matchPosition <= 3
          ORDER BY purchaseOrderId, matchPosition
        `).all(search, search, search, search, ...orderIds, search, search, search, search, search, search) as Array<{
          purchaseOrderId: string;
          id: string;
          sn: string;
          itemNumber: string | null;
          productType: string;
          brand: string;
          model: string;
          color: string | null;
          matchRank: number;
          matchedItemCount: number;
        }>;
        for (const item of matches) {
          const list = matchedItems.get(item.purchaseOrderId) || [];
          list.push({
            id: item.id,
            sn: item.sn.startsWith('__draft_') ? '' : item.sn,
            itemNumber: item.itemNumber || '',
            productType: item.productType,
            brand: item.brand,
            model: item.model,
            color: item.color || '',
            matchKind: item.matchRank === 0 || item.matchRank === 2
              ? 'sn'
              : item.matchRank === 1 || item.matchRank === 3 ? 'itemNumber' : 'model',
          });
          matchedItems.set(item.purchaseOrderId, list);
          matchedItemCounts.set(item.purchaseOrderId, item.matchedItemCount);
        }
      }
    }

    const items = rows.map((row) => ({
      ...row,
      machineSummary: machineSummaries.get(row.id) || [],
      machineGroupCount: machineGroupCounts.get(row.id) || 0,
      matchedItems: matchedItems.get(row.id) || [],
      matchedItemCount: matchedItemCounts.get(row.id) || 0,
    }));
    return NextResponse.json(successResponse({
      ...createPaginatedResponse(items, aggregate.orderCount, page, pageSize),
      summary: aggregate,
    }));
  } catch (error: unknown) {
    if (error instanceof AuthError) return NextResponse.json(errorResponse(error.code, error.message), { status: error.status });
    console.error('GET /api/purchase-orders error:', error);
    return NextResponse.json(errorResponse(ErrorCode.DATABASE_ERROR, errorMessage(error) || '获取采购单失败'), { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  let items: NormalizedItem[] = [];
  let incomingIds = new Set<string>();
  try {
    const actor = await requireRole('admin');
    const body = await request.json() as OrderBody;
    const id = String(body?.id || '').trim();
    if (!id) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购单 ID 不能为空'), { status: 400 });
    const existing = orderRow(id);
    if (!existing) return NextResponse.json(errorResponse(ErrorCode.PURCHASE_ORDER_NOT_FOUND, '采购单不存在'), { status: 404 });
    if (existing.isInbounded) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '已入库采购单不能再次编辑'), { status: 400 });

    const fieldError = validateOrderFields(body);
    if (fieldError) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, fieldError), { status: 400 });
    const purchasedBy = resolvePurchasedBy(body.purchasedBy, actor.id);
    if (!purchasedBy) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购人不存在'), { status: 400 });
    const action = body?.action === 'inbound' ? 'inbound' : 'draft';
    items = normalizeItems(body.items);
    const itemError = validateItems(items, action === 'inbound');
    if (itemError) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, itemError), { status: 400 });
    const manualSkuError = validateManualSkuReferences(items, id, action === 'inbound');
    if (manualSkuError) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, manualSkuError), { status: 400 });
    const existingItems = db.prepare('SELECT id FROM purchase_items WHERE purchaseOrderId = ? AND deleted = 0').all(id) as Array<{ id: string }>;
    const existingItemIds = new Set(existingItems.map((item) => item.id));
    incomingIds = new Set<string>();
    for (const item of items) {
      if (!item.id) continue;
      if (!existingItemIds.has(item.id)) item.id = '';
      if (item.id && incomingIds.has(item.id)) {
        return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '机器明细不能重复引用'), { status: 400 });
      }
      if (item.id) incomingIds.add(item.id);
    }
    const snConflicts = checkSnConflicts(items, incomingIds);
    if (snConflicts.length) return duplicateSnError(snConflicts);
    const itemNumberConflict = checkItemNumberConflicts(items, incomingIds);
    if (itemNumberConflict) return duplicateError(itemNumberConflict);
    const supplier = findSupplier(String(body.supplierId).trim());
    if (!supplier) return NextResponse.json(errorResponse(ErrorCode.SUPPLIER_NOT_FOUND, '供应商不存在'), { status: 400 });

    const now = formatDateTime();
    const totalAmount = items.reduce((sum, item) => sum + item.purchasePrice, 0);
    const updatedOrder = {
      ...existing,
      actorId: actor.id,
      warehouseId: resolveWarehouse(body.warehouseId),
      supplierId: supplier.id,
      supplierName: supplier.supplierName,
      purchaseDate: String(body.purchaseDate).trim(),
      purchasedBy,
    };

    const updateDraft = db.transaction(() => {
      const currentConflicts = checkSnConflicts(items, incomingIds);
      if (currentConflicts.length) throw new PurchaseSnConflictError(currentConflicts);
      db.prepare(`
        UPDATE purchase_orders SET supplierOrderNo = ?, supplierId = ?, supplierName = ?,
          purchaseDate = ?, warehouseId = ?, purchasedBy = ?, totalAmount = ?, totalQuantity = ?, isInbounded = ?,
          remark = ?, updatedAt = ? WHERE id = ? AND deleted = 0
      `).run(
        String(body.supplierOrderNo ?? '').trim(), supplier.id, supplier.supplierName,
        updatedOrder.purchaseDate, updatedOrder.warehouseId, purchasedBy, totalAmount, items.length, action === 'inbound' ? 1 : 0,
        String(body.remark || '').trim() || null, now, id
      );
      replaceDraftItemsAndInventory(updatedOrder, items, action === 'inbound', now);
    });
    updateDraft.immediate();

    return NextResponse.json(successResponse({
      ...orderDetail(id),
      status: action,
      inventoryIds: action === 'inbound' ? inventoryIdsForOrder(id) : [],
    }));
  } catch (error: unknown) {
    if (error instanceof PurchaseSnConflictError) return duplicateSnError(error.conflicts);
    if (error instanceof AuthError) return NextResponse.json(errorResponse(error.code, error.message), { status: error.status });
    if (error instanceof Error && /配置选项已满/.test(error.message)) {
      return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, error.message), { status: 400 });
    }
    if (error instanceof Error && /UNIQUE constraint failed: inventory\.sn/i.test(error.message)) {
      const currentConflicts = checkSnConflicts(items, incomingIds);
      if (currentConflicts.length) return duplicateSnError(currentConflicts);
      return duplicateError('数据库唯一约束仍判定本次 SN 已被占用，本次采购单未入库。请到“设置 > 数据管理 > 库存机器”开启“显示已删除”检查残留档案；若数据库刚更新，请确认服务与 db:init 使用同一个数据库后重启。');
    }
    if (error instanceof Error && /idx_purchase_items_item_number|idx_inventory_item_number_active/.test(error.message)) return duplicateError('编号已被使用，请填写未使用的编号');
    console.error('PATCH /api/purchase-orders error:', error);
    return NextResponse.json(errorResponse(ErrorCode.DATABASE_ERROR, errorMessage(error) || '更新采购单失败'), { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await requireRole('admin');
    const id = new URL(request.url).searchParams.get('id')?.trim();
    if (!id) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '采购单 ID 不能为空'), { status: 400 });
    const existing = orderRow(id);
    if (!existing) return NextResponse.json(errorResponse(ErrorCode.PURCHASE_ORDER_NOT_FOUND, '采购单不存在'), { status: 404 });
    if (existing.isInbounded) return NextResponse.json(errorResponse(ErrorCode.VALIDATION_ERROR, '已入库采购单不能删除'), { status: 400 });
    db.transaction(() => {
      // 保留草稿明细及 SN 唯一值，删除采购单只做逻辑删除。
      db.prepare('UPDATE purchase_items SET deleted = 1 WHERE purchaseOrderId = ? AND deleted = 0').run(id);
      db.prepare('UPDATE purchase_orders SET deleted = 1, updatedAt = ? WHERE id = ?').run(formatDateTime(), id);
    })();
    return NextResponse.json(successResponse({ id }));
  } catch (error: unknown) {
    if (error instanceof AuthError) return NextResponse.json(errorResponse(error.code, error.message), { status: error.status });
    console.error('DELETE /api/purchase-orders error:', error);
    return NextResponse.json(errorResponse(ErrorCode.DATABASE_ERROR, errorMessage(error) || '删除采购单失败'), { status: 500 });
  }
}

