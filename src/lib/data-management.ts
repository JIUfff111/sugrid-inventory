import db from '@/lib/db';
import { generateId, formatDateTime } from '@/lib/api-helpers';
import { hashPassword } from '@/lib/auth';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type DataResource = {
  key: string;
  label: string;
  table: string;
  fields: string[];
  writable: string[];
  searchFields: string[];
  orderBy: string;
  required?: string[];
  deletable?: boolean;
  hardDeletable?: boolean;
  creatable?: boolean;
};

/** Client supplied table names never reach SQL; every resource is defined here. */
export const DATA_RESOURCES: Record<string, DataResource> = {
  users: {
    key: 'users', label: '用户资料', table: 'users',
    fields: ['id', 'username', 'realName', 'role', 'status', 'isSystemAccount', 'canViewInventory', 'canEditInventory', 'createdAt', 'updatedAt', 'deletedAt', 'deletedBy'],
    writable: ['realName', 'role', 'status', 'canViewInventory', 'canEditInventory'], searchFields: ['username', 'realName', 'role', 'status'], orderBy: 'createdAt DESC', required: ['username', 'role', 'status'],
  },
  warehouses: {
    key: 'warehouses', label: '仓库', table: 'warehouses',
    fields: ['id', 'code', 'name', 'warehouseCode', 'warehouseName', 'address', 'remark', 'status', 'isDefault', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['name', 'address', 'remark', 'status'], searchFields: ['code', 'name', 'warehouseName', 'address', 'status'], orderBy: 'createdAt DESC', required: ['code', 'name', 'status'],
  },
  user_warehouses: {
    key: 'user_warehouses', label: '仓库权限', table: 'user_warehouses',
    fields: ['id', 'userId', 'warehouseId', 'createdBy', 'createdAt'],
    writable: ['userId', 'warehouseId'], searchFields: ['id', 'userId', 'warehouseId'], orderBy: 'createdAt DESC',
    required: ['userId', 'warehouseId'], hardDeletable: true,
  },
  suppliers: {
    key: 'suppliers', label: '供应商', table: 'suppliers',
    fields: ['id', 'supplierName', 'contactPerson', 'contactPhone', 'address', 'remark', 'status', 'deleted', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['supplierName', 'contactPerson', 'contactPhone', 'address', 'remark', 'status', 'deleted'], searchFields: ['supplierName', 'contactPerson', 'contactPhone', 'status'], orderBy: 'createdAt DESC', required: ['supplierName', 'status'],
  },
  sales_channels: {
    key: 'sales_channels', label: '销售渠道', table: 'sales_channels',
    fields: ['id', 'channelName', 'channelType', 'contactInfo', 'remark', 'status', 'usageCount', 'deleted', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['channelName', 'channelType', 'contactInfo', 'remark', 'status', 'deleted'], searchFields: ['channelName', 'channelType', 'status'], orderBy: 'createdAt DESC', required: ['channelName', 'status'],
  },
  skus: {
    key: 'skus', label: '内置 SKU', table: 'skus',
    fields: ['id', 'productType', 'brand', 'model', 'year', 'cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions', 'priceMin', 'priceMax', 'deleted', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['productType', 'brand', 'model', 'year', 'cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions', 'priceMin', 'priceMax', 'deleted'], searchFields: ['productType', 'brand', 'model', 'year'], orderBy: 'updatedAt DESC', required: ['productType', 'brand', 'model'],
  },
  manual_skus: {
    key: 'manual_skus', label: '手工 SKU', table: 'manual_skus',
    fields: ['id', 'productType', 'brand', 'model', 'year', 'cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions', 'isActive', 'deleted', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt'],
    writable: ['productType', 'brand', 'model', 'year', 'cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions', 'isActive', 'deleted'], searchFields: ['productType', 'brand', 'model', 'year'], orderBy: 'updatedAt DESC', required: ['productType', 'brand', 'model'],
  },
  purchase_orders: {
    key: 'purchase_orders', label: '采购单', table: 'purchase_orders',
    fields: ['id', 'purchaseNo', 'supplierOrderNo', 'supplierId', 'supplierName', 'purchaseDate', 'warehouseId', 'purchasedBy', 'totalAmount', 'totalQuantity', 'isInbounded', 'remark', 'deleted', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['supplierOrderNo', 'remark'], creatable: false, searchFields: ['purchaseNo', 'supplierOrderNo', 'supplierName', 'purchaseDate', 'remark'], orderBy: 'createdAt DESC', required: ['purchaseNo', 'supplierId', 'supplierName', 'purchaseDate', 'purchasedBy'],
  },
  purchase_items: {
    key: 'purchase_items', label: '采购明细', table: 'purchase_items',
    fields: ['id', 'purchaseOrderId', 'productType', 'brand', 'model', 'year', 'cpu', 'ram', 'gpu', 'storage', 'screen', 'color', 'touchScreen', 'sn', 'itemNumber', 'purchasePrice', 'skuRemark', 'remark', 'skuId', 'manualSkuId', 'recordedBy', 'deleted', 'createdAt'],
    writable: ['skuRemark', 'remark'], creatable: false, searchFields: ['sn', 'itemNumber', 'brand', 'model', 'color', 'purchaseOrderId'], orderBy: 'createdAt DESC', required: ['purchaseOrderId', 'productType', 'brand', 'model', 'cpu', 'ram', 'storage', 'screen', 'color', 'sn', 'purchasePrice'],
  },
  inventory: {
    key: 'inventory', label: '库存机器', table: 'inventory',
    fields: ['id', 'purchaseOrderId', 'purchaseItemId', 'sn', 'itemNumber', 'productType', 'brand', 'model', 'year', 'cpu', 'ram', 'gpu', 'storage', 'screen', 'color', 'touchScreen', 'purchasePrice', 'supplierId', 'supplierName', 'status', 'warehouseId', 'inboundDate', 'soldDate', 'sellingPrice', 'saleChannel', 'saleOrderNo', 'profit', 'rentalRecordId', 'remark', 'skuRemark', 'manualSkuId', 'deleted', 'createdAt', 'updatedAt'],
    writable: ['remark', 'skuRemark'], deletable: false, creatable: false, searchFields: ['sn', 'itemNumber', 'brand', 'model', 'year', 'cpu', 'ram', 'gpu', 'storage', 'screen', 'color', 'supplierName', 'status', 'saleOrderNo'], orderBy: 'createdAt DESC', required: ['purchaseOrderId', 'purchaseItemId', 'sn', 'productType', 'brand', 'model', 'cpu', 'ram', 'storage', 'screen', 'color', 'purchasePrice', 'supplierId', 'supplierName', 'status', 'inboundDate'],
  },
  sales_records: {
    key: 'sales_records', label: '销售记录', table: 'sales_records',
    fields: ['id', 'recordNo', 'saleChannel', 'saleOrderNo', 'saleDate', 'items', 'totalQuantity', 'totalCost', 'totalAmount', 'totalProfit', 'remark', 'deleted', 'createdBy', 'createdAt', 'trackingNo', 'status', 'cancelledAt', 'cancelledBy', 'cancelReason', 'transactionType', 'buyoutBuyerName', 'buyoutSource', 'depositRefundAmount', 'depositAppliedAmount', 'depositRetainedAmount', 'settlementAdjustment', 'settlementNote'],
    writable: ['remark'], deletable: false, creatable: false, searchFields: ['recordNo', 'saleChannel', 'saleOrderNo', 'saleDate', 'trackingNo', 'status', 'transactionType', 'buyoutBuyerName', 'buyoutSource'], orderBy: 'createdAt DESC', required: ['recordNo', 'saleChannel', 'saleOrderNo', 'saleDate', 'items'],
  },
  sales_record_items: {
    key: 'sales_record_items', label: '销售明细', table: 'sales_record_items',
    fields: ['id', 'salesRecordId', 'saleRecordId', 'inventoryId', 'sn', 'purchasePrice', 'sellingPrice', 'profit', 'warehouseId', 'snapshot', 'afterSaleId', 'itemType', 'originalInventoryId', 'remark', 'createdAt'],
    writable: ['remark'], deletable: false, creatable: false, searchFields: ['sn', 'salesRecordId', 'inventoryId', 'itemType'], orderBy: 'createdAt DESC', required: ['salesRecordId', 'inventoryId', 'sn'],
  },
  rental_orders: {
    key: 'rental_orders', label: '租赁主单', table: 'rental_orders',
    fields: ['id', 'rentalNo', 'customerName', 'customerPhone', 'customerAddress', 'handlerUserId', 'handlerName', 'salespersonName', 'sourceType', 'platformName', 'platformOrderNo', 'rentalStartDate', 'rentalEndDate', 'rentalType', 'remark', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['remark'], deletable: false, creatable: false, searchFields: ['rentalNo', 'customerName', 'customerPhone', 'handlerName', 'salespersonName', 'platformName', 'platformOrderNo'], orderBy: 'createdAt DESC', required: ['rentalNo', 'customerName', 'customerPhone', 'customerAddress', 'rentalStartDate', 'rentalEndDate', 'rentalType', 'createdBy'],
  },
  rental_records: {
    key: 'rental_records', label: '租赁记录', table: 'rental_records',
    fields: ['id', 'rentalOrderId', 'rentalNo', 'inventoryId', 'sn', 'brand', 'model', 'config', 'purchasePrice', 'customerName', 'customerPhone', 'customerAddress', 'rentalStartDate', 'rentalEndDate', 'rentalType', 'rentalUnitPrice', 'rentalDuration', 'rentalTotalPrice', 'deposit', 'status', 'returnDate', 'returnType', 'sellingPrice', 'priceDifference', 'saleChannel', 'saleOrderNo', 'salesRecordId', 'remark', 'deleted', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['remark'], deletable: false, creatable: false, searchFields: ['rentalNo', 'sn', 'brand', 'model', 'customerName', 'customerPhone', 'status'], orderBy: 'createdAt DESC', required: ['rentalNo', 'inventoryId', 'sn', 'brand', 'model', 'config', 'purchasePrice', 'customerName', 'customerPhone', 'customerAddress', 'rentalStartDate', 'rentalEndDate', 'rentalType', 'rentalUnitPrice', 'rentalDuration', 'rentalTotalPrice', 'deposit'],
  },
  rental_renewals: {
    key: 'rental_renewals', label: '续租条款记录', table: 'rental_renewals',
    fields: ['id', 'batchId', 'rentalRecordId', 'rentalOrderId', 'periodStartDate', 'previousEndDate', 'newEndDate', 'billingUnit', 'duration', 'priceMode', 'unitPrice', 'totalAmount', 'depositBefore', 'depositDelta', 'depositAfter', 'depositChangeReason', 'note', 'actorId', 'createdAt'],
    writable: [], deletable: false, creatable: false, searchFields: ['batchId', 'rentalRecordId', 'rentalOrderId', 'periodStartDate', 'newEndDate', 'note'], orderBy: 'createdAt DESC', required: ['id', 'batchId', 'rentalRecordId', 'periodStartDate', 'previousEndDate', 'newEndDate', 'billingUnit', 'duration', 'priceMode', 'unitPrice', 'totalAmount', 'depositBefore', 'depositAfter', 'actorId', 'createdAt'],
  },
  rental_events: {
    key: 'rental_events', label: '租赁操作历史', table: 'rental_events',
    fields: ['id', 'rentalRecordId', 'rentalOrderId', 'eventType', 'note', 'beforeData', 'afterData', 'actorId', 'createdAt'],
    writable: [], deletable: false, creatable: false, searchFields: ['rentalRecordId', 'rentalOrderId', 'eventType', 'note', 'actorId'], orderBy: 'createdAt DESC', required: ['id', 'rentalRecordId', 'eventType', 'actorId', 'createdAt'],
  },
  rental_order_settlements: {
    key: 'rental_order_settlements', label: '租赁收款约定', table: 'rental_order_settlements',
    fields: ['id', 'paymentPlan', 'collectionDate', 'createdAt', 'updatedBy', 'updatedAt'],
    writable: [], deletable: false, creatable: false, searchFields: ['id', 'paymentPlan', 'collectionDate'], orderBy: 'createdAt ASC, id ASC',
    required: ['id', 'paymentPlan', 'createdAt', 'updatedBy', 'updatedAt'],
  },
  rental_settlement_entries: {
    key: 'rental_settlement_entries', label: '租赁结算流水', table: 'rental_settlement_entries',
    fields: ['id', 'rentalOrderId', 'kind', 'amountCents', 'occurredOn', 'note', 'depositRefundedCents', 'depositRetainedCents', 'depositAppliedCents', 'reversesEntryId', 'operationId', 'requestData', 'details', 'actorId', 'createdAt'],
    writable: [], deletable: false, creatable: false, searchFields: ['id', 'rentalOrderId', 'kind', 'occurredOn', 'note'],
    orderBy: 'CASE WHEN reversesEntryId IS NULL THEN 0 ELSE 1 END, createdAt ASC, id ASC',
    required: ['id', 'rentalOrderId', 'kind', 'amountCents', 'occurredOn', 'operationId', 'requestData', 'actorId', 'createdAt'],
  },
  after_sale_records: {
    key: 'after_sale_records', label: '售后记录', table: 'after_sale_records',
    fields: ['id', 'afterSaleNo', 'inventoryId', 'sn', 'salesRecordId', 'saleOrderNo', 'customerName', 'customerPhone', 'issueType', 'issueDescription', 'resolutionType', 'replacementInventoryId', 'reservedReplacementId', 'reservedReplacementSn', 'shippedReplacementTrackingNo', 'status', 'refundAmount', 'resolutionNote', 'resolvedAt', 'deleted', 'createdBy', 'createdAt', 'updatedAt', 'receivedAt', 'receivedBy', 'receivedCondition', 'receivedNote', 'returnTrackingNo', 'processingAt', 'processingBy', 'processingNote'],
    writable: ['resolutionNote'], deletable: false, creatable: false, searchFields: ['afterSaleNo', 'returnTrackingNo', 'shippedReplacementTrackingNo', 'reservedReplacementSn', 'sn', 'saleOrderNo', 'customerName', 'customerPhone', 'issueType', 'status'], orderBy: 'createdAt DESC', required: ['afterSaleNo', 'inventoryId', 'sn', 'customerName', 'customerPhone', 'resolutionType'],
  },
  after_sale_stock: {
    key: 'after_sale_stock', label: '售后暂存', table: 'after_sale_stock',
    fields: ['id', 'afterSaleId', 'afterSaleRecordId', 'inventoryId', 'stockStatus', 'receivedAt', 'receivedBy', 'condition', 'note', 'createdAt', 'updatedAt'],
    writable: ['condition', 'note'], deletable: false, creatable: false, searchFields: ['inventoryId', 'afterSaleId', 'stockStatus', 'condition'], orderBy: 'createdAt DESC', required: ['afterSaleId', 'inventoryId', 'stockStatus'],
  },
  return_orders: {
    key: 'return_orders', label: '供应商退货', table: 'return_orders',
    fields: ['id', 'returnNo', 'items', 'purchaseOrderId', 'purchaseOrderNo', 'supplierId', 'supplierName', 'returnReason', 'returnDescription', 'refundAmount', 'status', 'completedAt', 'deleted', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['returnDescription'], deletable: false, creatable: false, searchFields: ['returnNo', 'purchaseOrderNo', 'supplierName', 'returnReason', 'status'], orderBy: 'createdAt DESC', required: ['returnNo', 'items', 'purchaseOrderId', 'purchaseOrderNo', 'supplierId', 'supplierName', 'returnReason', 'refundAmount'],
  },
  return_receipts: {
    key: 'return_receipts', label: '退货入库凭证', table: 'return_receipts',
    fields: ['id', 'receiptNo', 'returnOrderId', 'returnId', 'inventoryId', 'sn', 'status', 'receivedAt', 'receivedBy', 'condition', 'note', 'createdAt', 'salesRecordId', 'warehouseId', 'purchasePrice', 'reason', 'snapshot'],
    writable: ['condition', 'note'], deletable: false, creatable: false, searchFields: ['receiptNo', 'sn', 'inventoryId', 'status', 'reason'], orderBy: 'createdAt DESC', required: ['receiptNo', 'status'],
  },
  transfers: {
    key: 'transfers', label: '调拨单', table: 'transfers',
    fields: ['id', 'transferNo', 'sourceWarehouseId', 'targetWarehouseId', 'status', 'remark', 'createdBy', 'approvedBy', 'approvedAt', 'completedAt', 'createdAt', 'updatedAt'],
    writable: ['remark'], deletable: false, creatable: false, searchFields: ['transferNo', 'sourceWarehouseId', 'targetWarehouseId', 'status'], orderBy: 'createdAt DESC', required: ['transferNo', 'sourceWarehouseId', 'targetWarehouseId', 'status'],
  },
  transfer_items: {
    key: 'transfer_items', label: '调拨明细', table: 'transfer_items',
    fields: ['id', 'transferId', 'inventoryId', 'sn', 'status', 'remark', 'createdAt', 'updatedAt'],
    writable: ['remark'], deletable: false, creatable: false, searchFields: ['transferId', 'inventoryId', 'sn', 'status'], orderBy: 'createdAt DESC', required: ['transferId', 'inventoryId', 'sn', 'status'],
  },
  inventory_status_definitions: {
    key: 'inventory_status_definitions', label: '库存状态定义', table: 'inventory_status_definitions',
    fields: ['id', 'name', 'color', 'allowStockOperations', 'isActive', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt'],
    writable: ['name', 'color', 'allowStockOperations', 'isActive'], searchFields: ['name', 'color'], orderBy: 'createdAt DESC', required: ['name', 'color'],
  },
  inventory_status_records: {
    key: 'inventory_status_records', label: '库存状态记录', table: 'inventory_status_records',
    fields: ['id', 'inventoryId', 'definitionId', 'definitionSnapshot', 'reason', 'location', 'locationType', 'allowSales', 'allowRentals', 'allowTransfers', 'allowSupplierReturns', 'responsiblePerson', 'expectedReturnDate', 'remark', 'warehouseId', 'createdBy', 'createdAt', 'closedAt', 'closedBy', 'resultNote', 'closingReferenceType', 'closingReferenceId'],
    writable: ['remark', 'resultNote'], deletable: false, creatable: false, searchFields: ['inventoryId', 'reason', 'location', 'responsiblePerson'], orderBy: 'createdAt DESC', required: ['inventoryId', 'definitionId', 'definitionSnapshot', 'reason', 'location', 'responsiblePerson', 'warehouseId', 'createdBy'],
  },
  label_templates: {
    key: 'label_templates', label: '标签模板', table: 'label_templates',
    fields: ['id', 'templateName', 'templateType', 'width', 'height', 'orientation', 'fields', 'isDefault', 'deleted', 'createdBy', 'createdAt', 'updatedAt'],
    writable: ['templateName', 'templateType', 'width', 'height', 'orientation', 'fields', 'isDefault', 'deleted'], searchFields: ['templateName', 'templateType', 'orientation'], orderBy: 'createdAt DESC', required: ['templateName', 'templateType', 'width', 'height', 'orientation', 'fields'],
  },
  login_events: {
    key: 'login_events', label: '登录记录', table: 'login_events',
    fields: ['id', 'userId', 'username', 'result', 'browser', 'os', 'createdAt'],
    writable: [], searchFields: ['userId', 'username', 'result', 'browser', 'os'], orderBy: 'createdAt DESC',
  },
  inventory_movements: {
    key: 'inventory_movements', label: '机器生命周期', table: 'inventory_movements',
    fields: ['id', 'inventoryId', 'sn', 'warehouseId', 'fromWarehouseId', 'toWarehouseId', 'movementType', 'statusFrom', 'statusTo', 'referenceType', 'referenceId', 'actorId', 'note', 'snapshot', 'createdAt'],
    writable: [], searchFields: ['inventoryId', 'sn', 'movementType', 'referenceType', 'referenceId', 'actorId', 'note'], orderBy: 'createdAt DESC',
  },
  data_management_audit: {
    key: 'data_management_audit', label: '数据操作记录', table: 'data_management_audit',
    fields: ['id', 'actorId', 'action', 'resource', 'recordId', 'recordCount', 'fileName', 'fileSha256', 'summary', 'createdAt'],
    writable: [], searchFields: ['actorId', 'action', 'resource', 'recordId', 'fileName'], orderBy: 'createdAt DESC',
  },
};

export const DATA_RESOURCE_KEYS = Object.keys(DATA_RESOURCES);
const SENSITIVE_FIELDS = new Set(['password', 'passwordhash', 'token', 'tokenhash', 'sessiontoken', 'rawtoken', 'accesstoken', 'refreshtoken', 'secret', 'sessioncookie', 'cookie']);

function isSensitiveField(key: string) {
  return SENSITIVE_FIELDS.has(key.replace(/[^a-z0-9]/gi, '').toLowerCase());
}

export function getResource(key: string) {
  return DATA_RESOURCES[key];
}

function sanitizeNested(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => sanitizeNested(item));
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      if (!isSensitiveField(key)) output[key] = sanitizeNested(nested);
    }
    return output;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { return JSON.stringify(sanitizeNested(JSON.parse(trimmed))); } catch { /* keep opaque text unchanged */ }
    }
  }
  return value;
}

function nestedSensitivePaths(value: unknown, path: string): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => nestedSensitivePaths(item, `${path}[${index}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, nested]) => isSensitiveField(key)
      ? [`${path}.${key}`]
      : nestedSensitivePaths(nested, `${path}.${key}`));
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { return nestedSensitivePaths(JSON.parse(trimmed), path); } catch { /* keep opaque text unchanged */ }
    }
  }
  return [];
}

export function sanitizeRow(row: Record<string, unknown>) {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) if (!isSensitiveField(key)) output[key] = sanitizeNested(value);
  return output;
}

export function sanitizeRecord(record: Record<string, unknown>, resource: DataResource) {
  const output: Record<string, unknown> = {};
  for (const field of resource.fields) {
    if (!isSensitiveField(field) && Object.prototype.hasOwnProperty.call(record, field)) output[field] = sanitizeNested(record[field]);
  }
  return output;
}

export function normalizeValue(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

const SKU_OPTION_FIELDS = ['cpuOptions', 'ramOptions', 'gpuOptions', 'storageOptions', 'screenOptions', 'colorOptions'];

function normalizeSkuOptionLists(resource: DataResource, record: Record<string, unknown>) {
  if (resource.key !== 'skus' && resource.key !== 'manual_skus') return;
  for (const field of SKU_OPTION_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
    const value = record[field];
    if (value === null || value === undefined || value === '') {
      record[field] = '[]';
      continue;
    }
    if (Array.isArray(value)) {
      record[field] = JSON.stringify(value);
      continue;
    }
    if (typeof value !== 'string') continue;
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) record[field] = JSON.stringify(parsed);
    } catch {
      // Preserve invalid input so preview validation can report the field.
    }
  }
}

function validateSkuOptionLists(resource: DataResource, record: Record<string, unknown>) {
  if (resource.key !== 'skus' && resource.key !== 'manual_skus') return [];
  const errors: string[] = [];
  for (const field of SKU_OPTION_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
    const value = record[field];
    let parsed = value;
    if (typeof value === 'string') {
      try { parsed = JSON.parse(value); }
      catch { parsed = null; }
    }
    if (!Array.isArray(parsed) || parsed.some(option => typeof option !== 'string')) {
      errors.push(`字段 ${field} 必须是字符串数组或 JSON 字符串数组`);
    }
  }
  return errors;
}

const IMPORT_USER_REFERENCE_FIELDS: Record<string, string[]> = {
  user_warehouses: ['createdBy'],
  warehouses: ['createdBy'],
  suppliers: ['createdBy'],
  sales_channels: ['createdBy'],
  skus: ['createdBy'],
  manual_skus: ['createdBy', 'updatedBy'],
  purchase_orders: ['supplierId', 'purchasedBy', 'createdBy'],
  purchase_items: ['recordedBy'],
  sales_records: ['createdBy', 'cancelledBy'],
  rental_records: ['createdBy'],
  rental_renewals: ['actorId'],
  rental_orders: ['createdBy'],
  rental_events: ['actorId'],
  rental_order_settlements: ['updatedBy'],
  rental_settlement_entries: ['actorId'],
  after_sale_records: ['createdBy', 'receivedBy'],
  after_sale_stock: ['receivedBy'],
  return_orders: ['createdBy'],
  return_receipts: ['receivedBy'],
  transfers: ['createdBy', 'approvedBy'],
  inventory_movements: ['actorId'],
  inventory_status_definitions: ['createdBy', 'updatedBy'],
  inventory_status_records: ['createdBy', 'closedBy'],
  label_templates: ['createdBy'],
  login_events: ['userId'],
  data_management_audit: ['actorId'],
};

const IMPORT_AUDIT_FALLBACK_FIELDS = new Set(['createdBy', 'updatedBy', 'recordedBy', 'purchasedBy', 'actorId']);
const IMPORT_AUDIT_FIELD_LABELS: Record<string, string> = {
  createdBy: '创建人', updatedBy: '最后修改人', recordedBy: '录入人', purchasedBy: '采购人', actorId: '操作人',
  receivedBy: '接收人', approvedBy: '审批人', cancelledBy: '撤销人', closedBy: '结束人', userId: '用户',
};

export type ImportNormalization = { record: Record<string, unknown>; warnings: string[] };

/** Viewer permissions are fixed even when an imported file contains stale or elevated flags. */
export function forceViewerPermissions(data: Record<string, unknown>, existingRole?: string) {
  if (String(data.role ?? existingRole ?? '') === 'viewer') {
    data.canViewInventory = 1;
    data.canEditInventory = 0;
  }
}

/**
 * A resource export can be moved between databases where the source account
 * IDs do not exist. Audit references are metadata, so keep them when they
 * resolve and use the importing system administrator when they do not. Business
 * references such as supplierId, warehouseId, and inventoryId stay strict.
 */
export function normalizeImportRecord(
  resource: DataResource,
  raw: Record<string, unknown>,
  actorId: string | undefined,
  incomingIds: Map<string, Set<string>> = new Map(),
): ImportNormalization {
  const record = { ...raw };
  const warnings: string[] = [];
  normalizeSkuOptionLists(resource, record);
  if (resource.key === 'after_sale_records' && (record.issueType === undefined || record.issueType === null)) record.issueType = '';
  if (resource.key === 'users') {
    const id = String(record.id ?? '').trim();
    const existingRole = id ? (db.prepare('SELECT role FROM users WHERE id = ?').get(id) as { role: string } | undefined)?.role : undefined;
    if (String(record.role ?? existingRole ?? '') === 'viewer' &&
        ((record.canViewInventory !== undefined && Number(record.canViewInventory) !== 1) ||
         (record.canEditInventory !== undefined && Number(record.canEditInventory) !== 0))) {
      warnings.push('普通用户库存权限已固定为仅查看');
    }
    forceViewerPermissions(record, existingRole);
  }
  if (!actorId) return { record, warnings };
  const userIds = incomingIds.get('users') || new Set<string>();
  for (const field of IMPORT_USER_REFERENCE_FIELDS[resource.key] || []) {
    if (!resource.fields.includes(field)) continue;
    const value = record[field];
    const missing = value === undefined || value === null || String(value).trim() === '';
    const resolves = !missing && (userIds.has(String(value).trim()) || Boolean(db.prepare('SELECT 1 FROM users WHERE id = ?').get(String(value).trim())));
    if (!missing && resolves) continue;
    if (IMPORT_AUDIT_FALLBACK_FIELDS.has(field)) {
      record[field] = actorId;
      warnings.push(`${IMPORT_AUDIT_FIELD_LABELS[field] || field}缺少对应账号，已使用当前操作人`);
    } else if (!missing) {
      record[field] = null;
      warnings.push(`${IMPORT_AUDIT_FIELD_LABELS[field] || field}缺少对应账号，已留空`);
    }
  }
  return { record, warnings };
}

export function listResource(resource: DataResource, query: URLSearchParams) {
  const page = Math.max(1, Number.parseInt(query.get('page') || '1', 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.get('pageSize') || '20', 10) || 20));
  const { whereSql, params } = resourceWhere(resource, query);
  const total = Number((db.prepare(`SELECT COUNT(*) AS total FROM ${resource.table} ${whereSql}`).get(...params) as { total: number }).total || 0);
  const offset = (Math.min(page, Math.max(1, Math.ceil(total / pageSize))) - 1) * pageSize;
  const rows = db.prepare(`SELECT ${resource.fields.join(',')} FROM ${resource.table} ${whereSql} ORDER BY ${resource.orderBy} LIMIT ? OFFSET ?`).all(...params, pageSize, offset) as Record<string, unknown>[];
  return { items: rows.map(sanitizeRow), total, page: Math.floor(offset / pageSize) + 1, pageSize, totalPages: Math.ceil(total / pageSize) };
}

export function resourceWhere(resource: DataResource, query: URLSearchParams) {
  const where: string[] = [];
  const params: unknown[] = [];
  const search = query.get('search')?.trim() || '';
  if (search && resource.searchFields.length) {
    where.push('(' + resource.searchFields.map((field) => `CAST(${field} AS TEXT) LIKE ?`).join(' OR ') + ')');
    params.push(...resource.searchFields.map(() => `%${search}%`));
  }
  if (resource.fields.includes('deleted') && query.get('includeDeleted') !== '1') where.push('deleted = 0');
  if (resource.key === 'users' && query.get('includeDeleted') !== '1') where.push("status <> 'deleted'");
  for (const field of ['status', 'deleted', 'warehouseId'] as const) {
    const value = query.get(field);
    if (value !== null && value !== '' && resource.fields.includes(field)) { where.push(`${field} = ?`); params.push(value); }
  }
  const dateField = ['purchaseDate', 'saleDate', 'rentalStartDate', 'inboundDate', 'receivedAt', 'completedAt', 'createdAt', 'updatedAt']
    .find(field => resource.fields.includes(field));
  const dateFrom = query.get('dateFrom')?.trim();
  const dateTo = query.get('dateTo')?.trim();
  if (dateField && dateFrom) { where.push(`date(${dateField}) >= date(?)`); params.push(dateFrom); }
  if (dateField && dateTo) { where.push(`date(${dateField}) <= date(?)`); params.push(dateTo); }
  return { whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

export function recordExists(resource: DataResource, id: string) {
  return Boolean(db.prepare(`SELECT 1 FROM ${resource.table} WHERE id = ?`).get(id));
}

export function validateRecord(resource: DataResource, raw: Record<string, unknown>, mode: 'insert' | 'upsert' = 'insert') {
  const errors: string[] = [];
  const isAssetItem = ['purchase_items', 'inventory'].includes(resource.key);
  const productType = String(raw.productType || '').trim();
  const isGraphicsCard = isAssetItem && productType === '显卡';
  const isPhone = isAssetItem && productType === '手机';
  const computerSpecFields = new Set(['cpu', 'ram', 'storage', 'screen']);
  for (const field of resource.required || []) {
    if ((isGraphicsCard || isPhone) && computerSpecFields.has(field) && !(isPhone && field === 'storage')) continue;
    if (!isPhone && field === 'color') continue;
    if ((mode === 'insert' || Object.prototype.hasOwnProperty.call(raw, field)) && (raw[field] === undefined || raw[field] === null || String(raw[field]).trim() === '')) errors.push(`缺少必填字段 ${field}`);
  }
  for (const field of Object.keys(raw)) {
    if (!resource.fields.includes(field) || isSensitiveField(field)) errors.push(`字段 ${field} 不允许导入`);
  }
  return errors;
}

/**
 * Import-only checks.  The generic resource API intentionally accepts a
 * field-shaped object, but an import must fail loudly when a file contains a
 * misspelled column, an authentication field, a duplicate natural key, or a
 * reference that cannot be resolved.  Silently dropping those fields would
 * make a migration appear successful while losing data.
 */
const IMPORT_UNIQUE_FIELDS: Record<string, string[]> = {
  users: ['username'],
  warehouses: ['code'],
  suppliers: ['supplierName'],
  sales_channels: ['channelName'],
  purchase_orders: ['purchaseNo'],
  inventory: ['sn'],
  sales_records: ['recordNo'],
  rental_orders: ['rentalNo'],
  rental_records: ['rentalNo'],
  after_sale_records: ['afterSaleNo'],
  return_orders: ['returnNo'],
  return_receipts: ['receiptNo'],
  transfers: ['transferNo'],
  inventory_status_definitions: ['name'],
  label_templates: ['templateName'],
  after_sale_stock: ['afterSaleId'],
};

const IMPORT_FOREIGN_KEYS: Record<string, Record<string, { table: string; column?: string }>> = {
  user_warehouses: { userId: { table: 'users' }, warehouseId: { table: 'warehouses' }, createdBy: { table: 'users' } },
  warehouses: { createdBy: { table: 'users' } },
  suppliers: { createdBy: { table: 'users' } },
  sales_channels: { createdBy: { table: 'users' } },
  skus: { createdBy: { table: 'users' } },
  manual_skus: { createdBy: { table: 'users' }, updatedBy: { table: 'users' } },
  purchase_orders: { supplierId: { table: 'suppliers' }, warehouseId: { table: 'warehouses' }, purchasedBy: { table: 'users' }, createdBy: { table: 'users' } },
  purchase_items: {
    purchaseOrderId: { table: 'purchase_orders' }, skuId: { table: 'skus' },
    manualSkuId: { table: 'manual_skus' }, recordedBy: { table: 'users' },
  },
  inventory: {
    purchaseOrderId: { table: 'purchase_orders' }, purchaseItemId: { table: 'purchase_items' },
    supplierId: { table: 'suppliers' }, warehouseId: { table: 'warehouses' }, manualSkuId: { table: 'manual_skus' },
  },
  sales_records: { createdBy: { table: 'users' }, cancelledBy: { table: 'users' } },
  sales_record_items: {
    salesRecordId: { table: 'sales_records' }, saleRecordId: { table: 'sales_records' },
    inventoryId: { table: 'inventory' }, afterSaleId: { table: 'after_sale_records' }, originalInventoryId: { table: 'inventory' },
  },
  rental_records: { rentalOrderId: { table: 'rental_orders' }, inventoryId: { table: 'inventory' }, salesRecordId: { table: 'sales_records' }, createdBy: { table: 'users' } },
  rental_orders: { createdBy: { table: 'users' } },
  rental_events: { rentalRecordId: { table: 'rental_records' }, rentalOrderId: { table: 'rental_orders' }, actorId: { table: 'users' } },
  rental_renewals: { rentalRecordId: { table: 'rental_records' }, rentalOrderId: { table: 'rental_orders' }, actorId: { table: 'users' } },
  rental_order_settlements: { id: { table: 'rental_orders' }, updatedBy: { table: 'users' } },
  rental_settlement_entries: { rentalOrderId: { table: 'rental_orders' }, reversesEntryId: { table: 'rental_settlement_entries' }, actorId: { table: 'users' } },
  after_sale_records: {
    inventoryId: { table: 'inventory' }, salesRecordId: { table: 'sales_records' },
    replacementInventoryId: { table: 'inventory' }, reservedReplacementId: { table: 'inventory' }, createdBy: { table: 'users' },
  },
  after_sale_stock: {
    afterSaleId: { table: 'after_sale_records' }, afterSaleRecordId: { table: 'after_sale_records' },
    inventoryId: { table: 'inventory' }, receivedBy: { table: 'users' },
  },
  return_orders: { purchaseOrderId: { table: 'purchase_orders' }, supplierId: { table: 'suppliers' }, createdBy: { table: 'users' } },
  return_receipts: {
    returnOrderId: { table: 'return_orders' }, returnId: { table: 'return_orders' }, inventoryId: { table: 'inventory' },
    salesRecordId: { table: 'sales_records' }, warehouseId: { table: 'warehouses' }, receivedBy: { table: 'users' },
  },
  transfers: {
    sourceWarehouseId: { table: 'warehouses' }, targetWarehouseId: { table: 'warehouses' },
    createdBy: { table: 'users' }, approvedBy: { table: 'users' },
  },
  transfer_items: { transferId: { table: 'transfers' }, inventoryId: { table: 'inventory' } },
  inventory_status_definitions: { createdBy: { table: 'users' }, updatedBy: { table: 'users' } },
  inventory_status_records: {
    inventoryId: { table: 'inventory' }, definitionId: { table: 'inventory_status_definitions' },
    warehouseId: { table: 'warehouses' }, createdBy: { table: 'users' }, closedBy: { table: 'users' },
  },
  label_templates: { createdBy: { table: 'users' } },
  login_events: { userId: { table: 'users' } },
};

type ImportValidationContext = {
  mode: 'insert' | 'upsert';
  incomingIds: Map<string, Set<string>>;
  seenUnique: Map<string, Map<string, Map<string, string>>>;
  seenComposite: Map<string, Map<string, string>>;
  payloadRecords?: Map<string, Map<string, Record<string, unknown>>>;
  seenItemNumbers?: Map<string, Array<{ resource: 'purchase_items' | 'inventory'; id: string; purchaseItemId: string }>>;
};

function nonEmptyImportValue(value: unknown) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function compositeIdentity(values: unknown[]) {
  return values.map(value => value === undefined || value === null ? '' : String(value).trim().toLocaleLowerCase()).join('\u0000');
}

type ItemNumberOwner = { resource: 'purchase_items' | 'inventory'; id: string; purchaseItemId: string };

function normalizeItemNumber(value: unknown) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function itemNumberIdentity(value: unknown) {
  return normalizeItemNumber(value).toLocaleLowerCase();
}

function areItemNumberMirrors(left: ItemNumberOwner, right: ItemNumberOwner) {
  if (left.resource === right.resource) return false;
  const purchaseItem = left.resource === 'purchase_items' ? left : right;
  const inventory = left.resource === 'inventory' ? left : right;
  return Boolean(purchaseItem.id) && inventory.purchaseItemId === purchaseItem.id;
}

function itemNumberOwner(resource: DataResource, raw: Record<string, unknown>): ItemNumberOwner | null {
  if (resource.key !== 'purchase_items' && resource.key !== 'inventory') return null;
  return {
    resource: resource.key,
    id: typeof raw.id === 'string' ? raw.id.trim() : '',
    purchaseItemId: resource.key === 'purchase_items'
      ? (typeof raw.id === 'string' ? raw.id.trim() : '')
      : String(raw.purchaseItemId ?? '').trim(),
  };
}

function getEffectiveItemNumber(resource: DataResource, raw: Record<string, unknown>, mode: 'insert' | 'upsert') {
  if (Object.prototype.hasOwnProperty.call(raw, 'itemNumber')) return normalizeItemNumber(raw.itemNumber);
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (mode === 'upsert' && id && ['purchase_items', 'inventory'].includes(resource.key)) {
    const existing = db.prepare(`SELECT itemNumber FROM ${resource.table} WHERE id = ?`).get(id) as { itemNumber?: string | null } | undefined;
    return normalizeItemNumber(existing?.itemNumber);
  }
  return '';
}

function validateItemNumber(resource: DataResource, raw: Record<string, unknown>, context: ImportValidationContext) {
  if (!['purchase_items', 'inventory'].includes(resource.key)) return [];
  const itemNumber = normalizeItemNumber(raw.itemNumber);
  const errors: string[] = [];
  if (raw.itemNumber !== undefined && raw.itemNumber !== null && typeof raw.itemNumber !== 'string') {
    errors.push('编号必须是文本');
  }
  if (itemNumber.length > 120 || /[\r\n\u0000-\u001f\u007f]/.test(itemNumber)) {
    errors.push('编号格式不正确（最多 120 个字符且不能包含控制字符或换行）');
  }
  const owner = itemNumberOwner(resource, raw);
  if (!owner) return errors;
  const current = context.mode === 'upsert' && owner.id
    ? db.prepare(`SELECT itemNumber FROM ${resource.table} WHERE id = ?`).get(owner.id) as { itemNumber?: string | null } | undefined
    : undefined;
  if (current && Object.prototype.hasOwnProperty.call(raw, 'itemNumber') &&
      !resource.writable.includes('itemNumber') && normalizeItemNumber(current.itemNumber) !== itemNumber) {
    errors.push('编号属于采购/入库业务字段，不允许通过数据管理导入修改');
  }
  if (itemNumber) {
    const identity = itemNumberIdentity(itemNumber);
    const existingPurchaseItems = db.prepare(`SELECT id,itemNumber FROM purchase_items
      WHERE itemNumber IS NOT NULL AND trim(itemNumber) <> '' AND lower(trim(itemNumber)) = lower(trim(?))`).all(itemNumber) as Array<{ id: string; itemNumber: string }>;
    const existingInventory = db.prepare(`SELECT id,purchaseItemId,itemNumber FROM inventory
      WHERE itemNumber IS NOT NULL AND trim(itemNumber) <> '' AND lower(trim(itemNumber)) = lower(trim(?))`).all(itemNumber) as Array<{ id: string; purchaseItemId: string; itemNumber: string }>;
    const existingOwners: ItemNumberOwner[] = [
      ...existingPurchaseItems.map(row => ({ resource: 'purchase_items' as const, id: row.id, purchaseItemId: row.id })),
      ...existingInventory.map(row => ({ resource: 'inventory' as const, id: row.id, purchaseItemId: row.purchaseItemId })),
    ];
    for (const existing of existingOwners) {
      const isSameRecord = context.mode === 'upsert' && owner.resource === existing.resource && owner.id && owner.id === existing.id;
      if (isSameRecord || areItemNumberMirrors(owner, existing)) continue;
      errors.push(`编号 [${itemNumber}] 已存在于其他记录，编号需全库唯一`);
      break;
    }

    const seen = context.seenItemNumbers?.get(identity) || [];
    if (seen.some(previous => !areItemNumberMirrors(owner, previous))) {
      errors.push(`编号 [${itemNumber}] 在导入文件中重复`);
    }
    if (!seen.some(previous => previous.resource === owner.resource && previous.id === owner.id)) {
      seen.push(owner);
      context.seenItemNumbers?.set(identity, seen);
    }
  }

  const effectiveNumber = getEffectiveItemNumber(resource, raw, context.mode);
  const shouldCheckMirror = Object.prototype.hasOwnProperty.call(raw, 'itemNumber') || context.mode === 'insert';
  if (shouldCheckMirror) {
    const counterpart = resource.key === 'purchase_items'
      ? context.payloadRecords?.get('inventory')?.get(owner.id)
      : context.payloadRecords?.get('purchase_items')?.get(owner.purchaseItemId);
    if (counterpart) {
      const counterpartResource = resource.key === 'purchase_items' ? DATA_RESOURCES.inventory : DATA_RESOURCES.purchase_items;
      const counterpartNumber = getEffectiveItemNumber(counterpartResource, counterpart, context.mode);
      if (effectiveNumber !== counterpartNumber) errors.push('编号与关联的采购明细和库存机器不一致');
    } else if (resource.key === 'inventory' && owner.purchaseItemId) {
      const purchaseItem = db.prepare('SELECT id,itemNumber FROM purchase_items WHERE id = ?').get(owner.purchaseItemId) as { id: string; itemNumber?: string | null } | undefined;
      if (purchaseItem && effectiveNumber !== normalizeItemNumber(purchaseItem.itemNumber)) errors.push('编号必须与关联的采购明细保持一致');
    } else if (resource.key === 'purchase_items' && owner.id) {
      const inventoryItems = db.prepare('SELECT id,itemNumber FROM inventory WHERE purchaseItemId = ?').all(owner.id) as Array<{ id: string; itemNumber?: string | null }>;
      if (inventoryItems.some(item => effectiveNumber !== normalizeItemNumber(item.itemNumber))) errors.push('编号必须与关联的库存机器保持一致');
    }
  }
  return errors;
}

function validateImportCompositeConflicts(resource: DataResource, raw: Record<string, unknown>, context: ImportValidationContext) {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const errors: string[] = [];
  const check = (rule: string, identity: string | null, label: string, findExisting: () => { id?: string } | undefined) => {
    if (!identity) return;
    const seen = context.seenComposite.get(rule) || new Map<string, string>();
    const previousId = seen.get(identity);
    if (previousId && previousId !== id) errors.push(`${label}在导入文件中重复`);
    if (!previousId) seen.set(identity, id || `row:${seen.size}`);
    context.seenComposite.set(rule, seen);
    const existing = findExisting();
    if (existing && !(context.mode === 'upsert' && id && existing.id === id)) errors.push(`${label}已存在`);
  };

  if (resource.key === 'manual_skus' && ['productType', 'brand', 'model'].every(field => nonEmptyImportValue(raw[field]))) {
    const productType = String(raw.productType).trim();
    const brand = String(raw.brand).trim();
    const model = String(raw.model).trim();
    const year = nonEmptyImportValue(raw.year) ? Number(raw.year) : null;
    check(
      'manual_skus_identity',
      compositeIdentity([productType, brand, model, year || 0]),
      '手工 SKU 身份',
      () => db.prepare(`SELECT id FROM manual_skus
        WHERE deleted = 0 AND productType = ? AND lower(trim(brand)) = lower(trim(?))
          AND lower(trim(model)) = lower(trim(?)) AND COALESCE(year, 0) = COALESCE(?, 0)
        LIMIT 1`).get(productType, brand, model, year) as { id?: string } | undefined,
    );
  }

  if (resource.key === 'skus' && ['productType', 'brand', 'model'].every(field => nonEmptyImportValue(raw[field]))) {
    const productType = String(raw.productType).trim();
    const brand = String(raw.brand).trim();
    const model = String(raw.model).trim();
    const year = nonEmptyImportValue(raw.year) ? Number(raw.year) : null;
    check(
      'skus_identity',
      compositeIdentity([productType, brand, model, year || 0]),
      '内置 SKU 身份',
      () => db.prepare(`SELECT id FROM skus
        WHERE deleted = 0 AND productType = ? AND lower(trim(brand)) = lower(trim(?))
          AND lower(trim(model)) = lower(trim(?)) AND COALESCE(year, 0) = COALESCE(?, 0)
        LIMIT 1`).get(productType, brand, model, year) as { id?: string } | undefined,
    );
  }

  if (resource.key === 'user_warehouses' && nonEmptyImportValue(raw.userId) && nonEmptyImportValue(raw.warehouseId)) {
    const userId = String(raw.userId).trim();
    const warehouseId = String(raw.warehouseId).trim();
    check(
      'user_warehouses_assignment',
      compositeIdentity([userId, warehouseId]),
      '仓库权限',
      () => db.prepare('SELECT id FROM user_warehouses WHERE userId = ? AND warehouseId = ? LIMIT 1').get(userId, warehouseId) as { id?: string } | undefined,
    );
  }

  if (resource.key === 'warehouses' && nonEmptyImportValue(raw.name) && String(raw.status || 'active') !== 'disabled') {
    const name = String(raw.name).trim();
    check(
      'warehouses_name',
      compositeIdentity([name]),
      '仓库名称',
      () => db.prepare("SELECT id FROM warehouses WHERE lower(trim(name)) = lower(trim(?)) AND status <> 'disabled' LIMIT 1").get(name) as { id?: string } | undefined,
    );
  }

  if (resource.key === 'inventory_status_records' && nonEmptyImportValue(raw.inventoryId) && !nonEmptyImportValue(raw.closedAt)) {
    const inventoryId = String(raw.inventoryId).trim();
    check(
      'inventory_status_records_active',
      compositeIdentity([inventoryId]),
      '机器进行中的自定义状态',
      () => db.prepare('SELECT id FROM inventory_status_records WHERE inventoryId = ? AND closedAt IS NULL LIMIT 1').get(inventoryId) as { id?: string } | undefined,
    );
  }

  return errors;
}

export function validateImportRecord(
  resource: DataResource,
  raw: Record<string, unknown>,
  context: ImportValidationContext,
) {
  const errors = validateRecord(resource, raw, context.mode);
  errors.push(...validateSkuOptionLists(resource, raw));
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  for (const [field, value] of Object.entries(raw)) {
    const paths = nestedSensitivePaths(value, field);
    for (const sensitivePath of paths) errors.push(`字段 ${sensitivePath} 包含认证敏感信息，不允许导入`);
  }

  for (const field of IMPORT_UNIQUE_FIELDS[resource.key] || []) {
    if (!nonEmptyImportValue(raw[field])) continue;
    const value = String(raw[field]).trim();
    const seenForResource = context.seenUnique.get(resource.key) || new Map<string, Map<string, string>>();
    const seenForField = seenForResource.get(field) || new Map<string, string>();
    const previousId = seenForField.get(value);
    if (previousId && previousId !== id) errors.push(`字段 ${field} 在导入文件中重复：${value}`);
    seenForResource.set(field, seenForField);
    context.seenUnique.set(resource.key, seenForResource);
    if (!previousId) seenForField.set(value, id || `row:${seenForField.size}`);

    const existing = db.prepare(`SELECT id FROM ${resource.table} WHERE ${field} = ?`).get(value) as { id?: string } | undefined;
    if (existing && !(context.mode === 'upsert' && id && existing.id === id)) {
      errors.push(`字段 ${field} 已存在：${value}`);
    }
  }

  errors.push(...validateItemNumber(resource, raw, context));

  for (const [field, foreignKey] of Object.entries(IMPORT_FOREIGN_KEYS[resource.key] || {})) {
    if (!nonEmptyImportValue(raw[field])) continue;
    const value = String(raw[field]).trim();
    const incoming = context.incomingIds.get(foreignKey.table);
    const existsInPayload = incoming?.has(value) || false;
    const existsInDatabase = Boolean(db.prepare(`SELECT 1 FROM ${foreignKey.table} WHERE id = ?`).get(value));
    if (!existsInPayload && !existsInDatabase) errors.push(`字段 ${field} 引用不存在的 ${foreignKey.table}：${value}`);
  }
  errors.push(...validateImportCompositeConflicts(resource, raw, context));
  if (resource.key === 'user_warehouses' && nonEmptyImportValue(raw.warehouseId)) {
    const warehouseId = String(raw.warehouseId).trim();
    const incomingWarehouse = context.payloadRecords?.get('warehouses')?.get(warehouseId);
    const warehouse = incomingWarehouse || db.prepare('SELECT status FROM warehouses WHERE id = ?').get(warehouseId) as { status?: string } | undefined;
    if (warehouse && warehouse.status !== 'active') errors.push('只能给账号分配启用中的仓库');
  }
  if (resource.key === 'user_warehouses' && nonEmptyImportValue(raw.userId)) {
    const userId = String(raw.userId).trim();
    const incomingUser = context.payloadRecords?.get('users')?.get(userId);
    const user = incomingUser || db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role?: string } | undefined;
    if (user?.role === 'admin') errors.push('管理员已拥有全部仓库权限，无需单独分配');
    if (user?.role === 'viewer') errors.push('普通用户查看全部仓库库存，无需分配仓库权限');
  }

  return [...new Set(errors)];
}

export type ExistingManagedUser = {
  id: string;
  role: string;
  status: string;
  isSystemAccount: number;
};

/** Shared user invariants for the data-management write and import paths. */
export function validateManagedUserMutation(data: Record<string, unknown>, existing?: ExistingManagedUser, hasIncomingWarehouseAssignment = false) {
  const errors: string[] = [];
  if (data.username !== undefined) {
    const username = String(data.username).trim();
    if (username.length < 3 || username.length > 64) errors.push('账号长度应为 3-64 个字符');
    if (!/^[\p{L}\p{N}._-]+$/u.test(username)) errors.push('账号只能包含中文、字母、数字、点、下划线或短横线');
    const conflict = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id <> ?').get(username, existing?.id || '') as { id: string } | undefined;
    if (conflict) errors.push('账号已存在');
  }
  if (data.role !== undefined && !['admin', 'warehouse_manager', 'viewer'].includes(String(data.role))) errors.push('角色不受支持');
  if (data.status !== undefined && !['active', 'pending', 'rejected', 'disabled', 'deleted'].includes(String(data.status))) errors.push('账号状态不受支持');
  if (existing?.isSystemAccount && (data.role !== undefined || data.status !== undefined)) {
    if (data.role !== undefined && String(data.role) !== existing.role) errors.push('内置系统管理员的角色不能修改');
    if (data.status !== undefined && String(data.status) !== existing.status) errors.push('内置系统管理员的状态不能修改');
  }
  const role = String(data.role ?? existing?.role ?? 'warehouse_manager');
  const status = String(data.status ?? existing?.status ?? 'pending');
  if (role === 'warehouse_manager' && status === 'active' && existing && !hasIncomingWarehouseAssignment) {
    const assignment = db.prepare('SELECT COUNT(*) AS count FROM user_warehouses WHERE userId = ?').get(existing.id) as { count: number };
    if (!Number(assignment.count)) errors.push('分仓管启用前必须分配至少一个仓库');
  }
  if (existing && existing.role === 'admin' && existing.status === 'active' &&
      ((data.role !== undefined && String(data.role) !== 'admin') || (data.status !== undefined && String(data.status) !== 'active'))) {
    const admins = Number((db.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND status = 'active'").get() as { total: number }).total || 0);
    if (admins <= 1) errors.push('必须保留至少一个有效管理员');
  }
  return errors;
}

export function writeAudit(actorId: string, action: string, resource: string, recordId: string | null, details: Record<string, unknown> = {}) {
  db.prepare(`INSERT INTO data_management_audit (id,actorId,action,resource,recordId,recordCount,fileName,fileSha256,summary,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(generateId('data_audit'), actorId, action, resource, recordId, Number(details.recordCount || 0), details.fileName || null, details.fileSha256 || null, JSON.stringify(details), formatDateTime());
}

export async function createBackup(actorId: string, reason: string) {
  const dbPath = process.env.INVENTORY_DB_PATH || path.join(process.cwd(), 'data', 'inventory.db');
  const backupDir = path.join(path.dirname(dbPath), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const fileName = `inventory-${reason}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  const backupPath = path.join(backupDir, fileName);
  const backupFn = (db as unknown as { backup?: (destination: string) => Promise<void> }).backup;
  if (typeof backupFn !== 'function') throw new Error('当前 SQLite 驱动不支持安全备份');
  await backupFn.call(db, backupPath);
  const digest = createHash('sha256').update(fs.readFileSync(backupPath)).digest('hex');
  writeAudit(actorId, 'backup', 'database', null, { fileName, fileSha256: digest, reason });
  return { fileName, path: backupPath, sha256: digest };
}

export function parseCsv(text: string): Record<string, unknown>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) { row.push(cell); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); if (row.some((value) => value !== '')) rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); if (row.some((value) => value !== '')) rows.push(row); }
  const headers = (rows.shift() || []).map((header, index) => index === 0 ? header.replace(/^\uFEFF/, '') : header);
  return rows.map((values) => Object.fromEntries(headers.map((key, index) => [key, values[index] ?? ''])));
}

export function deletionReferences(resource: DataResource, id: string) {
  const relations: Record<string, Array<{ table: string; field: string; label: string; condition?: string }>> = {
    suppliers: [{ table: 'purchase_orders', field: 'supplierId', label: '采购单' }],
    warehouses: [
      { table: 'inventory', field: 'warehouseId', label: '库存机器' },
      { table: 'transfers', field: 'sourceWarehouseId', label: '调拨单（来源仓）' },
      { table: 'transfers', field: 'targetWarehouseId', label: '调拨单（目标仓）' },
      { table: 'user_warehouses', field: 'warehouseId', label: '账号仓库权限' },
    ],
    skus: [{ table: 'purchase_items', field: 'skuId', label: '采购明细' }],
    manual_skus: [
      { table: 'purchase_items', field: 'manualSkuId', label: '采购明细' },
      { table: 'inventory', field: 'manualSkuId', label: '库存机器' },
    ],
    purchase_orders: [
      { table: 'purchase_items', field: 'purchaseOrderId', label: '采购明细', condition: 'deleted = 0' },
      { table: 'inventory', field: 'purchaseOrderId', label: '库存机器' },
      { table: 'return_orders', field: 'purchaseOrderId', label: '供应商退货' },
    ],
    sales_records: [
      { table: 'sales_record_items', field: 'salesRecordId', label: '销售明细' },
      { table: 'rental_records', field: 'salesRecordId', label: '租赁记录' },
      { table: 'after_sale_records', field: 'salesRecordId', label: '售后记录' },
      { table: 'return_receipts', field: 'salesRecordId', label: '客户退货凭证' },
    ],
    rental_records: [
      { table: 'rental_renewals', field: 'rentalRecordId', label: '续租条款' },
      { table: 'rental_events', field: 'rentalRecordId', label: '租赁操作历史' },
    ],
    rental_orders: [
      { table: 'rental_renewals', field: 'rentalOrderId', label: '续租条款' },
      { table: 'rental_events', field: 'rentalOrderId', label: '租赁操作历史' },
      { table: 'rental_order_settlements', field: 'id', label: '租赁收款约定' },
      { table: 'rental_settlement_entries', field: 'rentalOrderId', label: '租赁结算流水' },
    ],
    after_sale_records: [
      { table: 'after_sale_stock', field: 'afterSaleId', label: '售后暂存记录' },
      { table: 'sales_record_items', field: 'afterSaleId', label: '换货交付明细' },
    ],
    return_orders: [
      { table: 'return_receipts', field: 'returnOrderId', label: '退货入库凭证' },
      { table: 'return_receipts', field: 'returnId', label: '退货入库凭证' },
    ],
    transfers: [{ table: 'transfer_items', field: 'transferId', label: '调拨明细' }],
    inventory_status_definitions: [{ table: 'inventory_status_records', field: 'definitionId', label: '机器状态记录' }],
  };
  const found: Array<{ label: string; count: number }> = [];
  for (const relation of relations[resource.key] || []) {
    const condition = relation.condition ? ` AND ${relation.condition}` : '';
    const count = Number((db.prepare(`SELECT COUNT(*) AS total FROM ${relation.table} WHERE ${relation.field} = ?${condition}`).get(id) as { total: number }).total || 0);
    if (count) found.push({ label: relation.label, count });
  }
  if (resource.key === 'purchase_orders') {
    // Mixed-order supplier returns keep the first purchase order in the legacy
    // header and store every machine's actual source order in the items snapshot.
    // Check only snapshots whose header points elsewhere to avoid counting the
    // same return order twice.
    const snapshots = db.prepare('SELECT items FROM return_orders WHERE purchaseOrderId <> ?').all(id) as Array<{ items: string | null }>;
    const count = snapshots.filter(({ items }) => {
      if (!items) return false;
      try {
        const parsed: unknown = JSON.parse(items);
        return Array.isArray(parsed) && parsed.some((item) =>
          item && typeof item === 'object' && 'purchaseOrderId' in item &&
          String((item as { purchaseOrderId?: unknown }).purchaseOrderId || '') === id
        );
      } catch {
        return false;
      }
    }).length;
    if (count) found.push({ label: '供应商退货明细', count });
  }
  return found;
}

export function toCsv(rows: Record<string, unknown>[]) {
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const escape = (value: unknown) => {
    const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return '\uFEFF' + [headers, ...rows.map((row) => headers.map((header) => row[header]))].map((line) => line.map(escape).join(',')).join('\r\n');
}

export function importPayload(resourceKey: string | null, content: unknown) {
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return importPayload(resourceKey, JSON.parse(trimmed));
      } catch {
        // Invalid JSON can still be a CSV file whose first cell starts with a brace.
      }
    }
    if (resourceKey && getResource(resourceKey)) return [{ resource: resourceKey, records: parseCsv(content) }];
    return [];
  }
  if (Array.isArray(content)) {
    return resourceKey && getResource(resourceKey) ? [{ resource: resourceKey, records: content }] : [];
  }
  if (typeof content === 'object' && content !== null && !Array.isArray(content)) {
    const bundle = content as Record<string, unknown>;
    if (resourceKey) {
      const resources = bundle.resources && typeof bundle.resources === 'object' ? bundle.resources as Record<string, unknown> : null;
      const selected = resources?.[resourceKey];
      if (Array.isArray(selected)) return [{ resource: resourceKey, records: selected }];
      return [{ resource: resourceKey, records: Array.isArray(bundle.records) ? bundle.records : [bundle] }];
    }
    return Object.entries(bundle.resources || bundle).filter(([key, value]) => getResource(key) && Array.isArray(value)).map(([resource, records]) => ({ resource, records: records as unknown[] }));
  }
  return [];
}

export function userImportDefaults(resource: DataResource, data: Record<string, unknown>) {
  if (resource.key !== 'users') return data;
  return { ...data, isSystemAccount: 0, status: 'pending', password: hashPassword(randomBytes(24).toString('base64url')) };
}

export function dbIntegrityErrors() {
  const foreignKeys = db.pragma('foreign_key_check') as unknown[];
  const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
  return { foreignKeys, integrity, ok: foreignKeys.length === 0 && integrity.every((row) => row.integrity_check === 'ok') };
}
