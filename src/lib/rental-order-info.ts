import { createHash } from 'node:crypto';
import db from '@/lib/db';
import { generateId } from '@/lib/api-helpers';

export class RentalOrderChangeError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function parseRentalOrderKey(value: unknown) {
  if (typeof value !== 'string') return null;
  const separator = value.indexOf(':');
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1).trim();
  if (separator < 1 || !id || id.length > 200 || (kind !== 'order' && kind !== 'legacy')) return null;
  return { kind, id } as const;
}

const infoFields = [
  'customerName', 'customerPhone', 'customerAddress', 'handlerUserId', 'handlerName',
  'salespersonName', 'sourceType', 'platformName', 'platformOrderNo', 'remark',
] as const;

type RentalOrderInfo = Record<typeof infoFields[number], string | null>;
type OrderInfoRow = RentalOrderInfo & { orderId: string | null; sampleRentalId: string };

function rentalOrderInfoRevision(info: RentalOrderInfo, orderKey: string) {
  return createHash('sha256').update(JSON.stringify([orderKey, ...infoFields.map(field => info[field])])).digest('hex');
}

export function readRentalOrderInfo(orderKey: string) {
  const key = parseRentalOrderKey(orderKey);
  if (!key) return null;
  const orderMatch = key.kind === 'order' ? 'r.rentalOrderId = ? AND ro.id IS NOT NULL' : "r.id = ? AND NULLIF(r.rentalOrderId, '') IS NULL";
  const row = db.prepare(`SELECT ro.id AS orderId, r.id AS sampleRentalId,
    COALESCE(ro.customerName, r.customerName) AS customerName,
    COALESCE(ro.customerPhone, r.customerPhone) AS customerPhone,
    COALESCE(ro.customerAddress, r.customerAddress) AS customerAddress,
    ro.handlerUserId, ro.handlerName, ro.salespersonName, ro.sourceType, ro.platformName, ro.platformOrderNo,
    CASE WHEN ro.id IS NULL THEN r.remark ELSE ro.remark END AS remark
    FROM rental_records r LEFT JOIN rental_orders ro ON ro.id = r.rentalOrderId
    WHERE r.deleted = 0 AND ${orderMatch} ORDER BY r.id LIMIT 1`).get(key.id) as OrderInfoRow | undefined;
  if (!row) return null;
  const { orderId, sampleRentalId, ...info } = row;
  return { orderId, sampleRentalId, info, infoRevision: rentalOrderInfoRevision(info, orderKey) };
}

function readOrderInfoText(body: Record<string, unknown>, field: string, title: string, limit: number, required = false) {
  const rawValue = body[field];
  if (rawValue !== undefined && rawValue !== null && typeof rawValue !== 'string') throw new RentalOrderChangeError(`${title}格式无效`);
  const value = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (value.length > limit || (required && !value)) throw new RentalOrderChangeError(`${title}${required && !value ? '不能为空' : `最多 ${limit} 个字符`}`);
  return value || null;
}

export function editRentalOrderInfo(body: Record<string, unknown>, actorId: string, now: string) {
  const orderKey = typeof body.orderKey === 'string' ? body.orderKey.trim() : '';
  const expectedRevision = typeof body.expectedRevision === 'string' ? body.expectedRevision : '';
  if (!parseRentalOrderKey(orderKey) || !/^[a-f\d]{64}$/.test(expectedRevision)) throw new RentalOrderChangeError('订单信息版本无效，请重新打开订单');
  const reason = readOrderInfoText(body, 'reason', '修改原因', 500);

  return db.transaction(() => {
    const current = readRentalOrderInfo(orderKey);
    if (!current) throw new RentalOrderChangeError('租赁订单不存在', 404);
    if (current.infoRevision !== expectedRevision) throw new RentalOrderChangeError('订单信息已被修改，请刷新后重试', 409);
    const readField = (field: keyof RentalOrderInfo, title: string, limit: number, required?: boolean) => Object.hasOwn(body, field)
      ? readOrderInfoText(body, field, title, limit, required) : current.info[field];
    const customerName = readField('customerName', '客户名称', 150, true)!;
    const customerPhone = readField('customerPhone', '联系电话', 80, true)!;
    const customerAddress = readField('customerAddress', '客户地址', 500, true)!;
    const handlerUserId = readField('handlerUserId', '经手账号', 200);
    const salespersonName = readField('salespersonName', '业务员', 80);
    const sourceType = readField('sourceType', '订单来源', 16);
    const platformName = readField('platformName', '平台', 100);
    const platformOrderNo = readField('platformOrderNo', '平台订单号', 120);
    const remark = readField('remark', '订单备注', 1000);
    const sourceChanged = sourceType !== current.info.sourceType || platformName !== current.info.platformName || platformOrderNo !== current.info.platformOrderNo;
    if (sourceChanged && sourceType !== null && sourceType !== 'online' && sourceType !== 'offline') throw new RentalOrderChangeError('请选择线上或线下租赁来源');
    if (sourceChanged && sourceType === 'online' && (!platformName || !platformOrderNo)) throw new RentalOrderChangeError('线上租赁请填写平台和平台订单号');
    let handlerName = current.info.handlerName;
    if (handlerUserId !== current.info.handlerUserId) {
      const handler = handlerUserId ? db.prepare(`SELECT COALESCE(NULLIF(TRIM(realName), ''), username) AS name FROM users
        WHERE id = ? AND status = 'active'`).get(handlerUserId) as { name: string } | undefined : undefined;
      if (handlerUserId && !handler) throw new RentalOrderChangeError('经手账号不存在或已停用');
      handlerName = handler?.name ?? null;
    }
    const info: RentalOrderInfo = {
      customerName, customerPhone, customerAddress, handlerUserId, handlerName, salespersonName, sourceType,
      platformName: sourceChanged && sourceType !== 'online' ? null : platformName,
      platformOrderNo: sourceChanged && sourceType !== 'online' ? null : platformOrderNo,
      remark,
    };
    const changedFields = infoFields.filter(field => current.info[field] !== info[field]);
    if (!changedFields.length) throw new RentalOrderChangeError('订单信息没有变化');

    let orderId = current.orderId;
    if (!orderId) {
      // Older backup data can still expose a standalone rental record. Give it an order
      // header before saving fields that have never belonged to a machine row.
      orderId = generateId('rental_order');
      const duplicate = db.prepare('SELECT 1 FROM rental_orders WHERE rentalNo = (SELECT rentalNo FROM rental_records WHERE id = ?)').get(current.sampleRentalId);
      if (duplicate) throw new RentalOrderChangeError('历史租赁单号与现有订单重复，请核对后再修改', 409);
      db.prepare(`INSERT INTO rental_orders (id, rentalNo, customerName, customerPhone, customerAddress,
          rentalStartDate, rentalEndDate, rentalType, remark, createdBy, createdAt, updatedAt)
        SELECT ?, rentalNo, customerName, customerPhone, customerAddress, rentalStartDate, rentalEndDate,
          rentalType, remark, createdBy, createdAt, updatedAt FROM rental_records WHERE id = ?`).run(orderId, current.sampleRentalId);
      db.prepare('UPDATE rental_records SET rentalOrderId = ? WHERE id = ?').run(orderId, current.sampleRentalId);
      db.prepare('UPDATE rental_renewals SET rentalOrderId = ? WHERE rentalRecordId = ? AND rentalOrderId IS NULL').run(orderId, current.sampleRentalId);
      db.prepare('UPDATE rental_events SET rentalOrderId = ? WHERE rentalRecordId = ? AND rentalOrderId IS NULL').run(orderId, current.sampleRentalId);
    }
    db.prepare(`UPDATE rental_orders SET customerName = @customerName, customerPhone = @customerPhone, customerAddress = @customerAddress,
      handlerUserId = @handlerUserId, handlerName = @handlerName, salespersonName = @salespersonName, sourceType = @sourceType,
      platformName = @platformName, platformOrderNo = @platformOrderNo, remark = @remark, updatedAt = @now WHERE id = @orderId`)
      .run({ ...info, now, orderId });
    // Older search and exports still read the machine customer snapshot.
    db.prepare(`UPDATE rental_records SET customerName = ?, customerPhone = ?, customerAddress = ?,
      remark = CASE WHEN remark IS ? THEN ? ELSE remark END, updatedAt = ? WHERE rentalOrderId = ? AND deleted = 0`)
      .run(customerName, customerPhone, customerAddress, current.info.remark, remark, now, orderId);
    const before = JSON.stringify(Object.fromEntries(changedFields.map(field => [field, current.info[field]])));
    const after = JSON.stringify(Object.fromEntries(changedFields.map(field => [field, info[field]])));
    db.prepare(`INSERT INTO rental_events (id, rentalRecordId, rentalOrderId, eventType, note, beforeData, afterData, actorId, createdAt)
      VALUES (?, ?, ?, 'order_info_changed', ?, ?, ?, ?, ?)`).run(generateId('rental_event'), current.sampleRentalId, orderId, reason, before, after, actorId, now);
    const nextKey = `order:${orderId}`;
    return { orderKey: nextKey, changedFields, infoRevision: rentalOrderInfoRevision(info, nextKey) };
  }).immediate();
}
