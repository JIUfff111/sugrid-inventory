import { generateId } from '@/lib/api-helpers';
import db from '@/lib/db';
import { isValidRentalDate } from '@/lib/rental-duration';

export type RentalPaymentTerms = { paymentPlan: 'prepaid' | 'postpaid'; collectionDate: string | null };
export type RentalSettlementAction = 'settlement_terms' | 'settlement_payment' | 'settlement_refund'
  | 'settlement_adjustment' | 'settlement_deposit' | 'settlement_reverse';
type EntryKind = 'payment' | 'refund' | 'adjustment' | 'deposit' | 'reversal' | 'terms';

export class RentalSettlementError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

type CentsTotals = {
  startDate: string | null;
  agreedDueFrom: string | null;
  agreedDueTo: string | null;
  actualEndDate: string | null;
  paymentPlan: RentalPaymentTerms['paymentPlan'] | null;
  collectionDate: string | null;
  agreedCents: number;
  adjustedCents: number;
  dueCents: number;
  paidCents: number;
  outstandingCents: number;
  refundDueCents: number;
  depositCents: number;
  handledDepositCents: number;
  ended: number;
  completed: number;
  completedAt: string | null;
};

export type RentalSettlementEntry = {
  id: string;
  kind: EntryKind;
  amount: number;
  occurredOn: string;
  note: string | null;
  refundedAmount: number;
  retainedAmount: number;
  appliedToRentAmount: number;
  reversesEntryId: string | null;
  reversedAt: string | null;
  details: { before: RentalPaymentTerms | null; after: RentalPaymentTerms } | null;
  actorName: string;
  createdAt: string;
};

export type RentalSettlement = {
  plan: RentalPaymentTerms['paymentPlan'] | null;
  collectionDate: string | null;
  collectionOverdue: boolean;
  rentStatus: 'unknown' | 'unpaid' | 'partially_paid' | 'paid' | 'refund_due';
  agreedAmount: number;
  adjustedAmount: number;
  dueAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  refundDueAmount: number;
  depositStatus: 'none' | 'pending' | 'handled';
  depositAmount: number;
  unhandledDepositAmount: number;
  completedAt: string | null;
  status: 'renting' | 'ended' | 'completed';
  entries: RentalSettlementEntry[];
};

// Integer cents and one projection keep list filters, reminders and write validation in agreement.
export function rentalSettlementCtesFor(scope?: 'order' | 'legacy') {
  const assetsScope = scope === 'order' ? ' AND r.rentalOrderId = @id'
    : scope === 'legacy' ? " AND r.id = @id AND NULLIF(r.rentalOrderId, '') IS NULL" : '';
  const entriesScope = scope === 'order' ? 'WHERE e.rentalOrderId = @id' : scope === 'legacy' ? 'WHERE 0' : '';
  return `
  settlement_assets AS (
    SELECT CASE WHEN NULLIF(r.rentalOrderId, '') IS NULL THEN 'legacy:' || r.id ELSE 'order:' || r.rentalOrderId END AS key,
      NULLIF(r.rentalOrderId, '') AS orderId,
      MIN(date(r.rentalStartDate)) AS startDate, MIN(date(r.rentalEndDate)) AS agreedDueFrom,
      MAX(date(r.rentalEndDate)) AS agreedDueTo,
      MAX(CASE WHEN r.status IN ('returned', 'purchased') THEN date(r.returnDate) END) AS actualEndDate,
      MAX(CASE WHEN r.status IN ('returned', 'purchased') THEN COALESCE(
        (SELECT MAX(event.createdAt) FROM rental_events event WHERE event.rentalRecordId = r.id
          AND event.eventType = CASE r.status WHEN 'returned' THEN 'returned' ELSE 'buyout' END),
        CASE WHEN r.returnDate IS NOT NULL THEN r.updatedAt END
      ) END) AS lastDispositionAt,
      COUNT(*) = COUNT(CASE WHEN r.status IN ('returned','purchased') THEN 1 END) AS ended,
      SUM(CAST(ROUND(COALESCE(r.rentalTotalPrice, 0) * 100) AS INTEGER) + COALESCE(
        (SELECT SUM(CAST(ROUND(rr.totalAmount * 100) AS INTEGER)) FROM rental_renewals rr WHERE rr.rentalRecordId = r.id), 0)) AS agreedCents,
      SUM(CAST(ROUND(COALESCE(r.deposit, 0) * 100) AS INTEGER)) AS depositCents,
      SUM(CASE WHEN sr.id IS NOT NULL THEN CAST(ROUND((COALESCE(sr.depositRefundAmount, 0)
        + COALESCE(sr.depositAppliedAmount, 0) + COALESCE(sr.depositRetainedAmount, 0)) * 100) AS INTEGER) ELSE 0 END) AS buyoutDepositCents
    FROM rental_records r
    LEFT JOIN sales_records sr ON r.status = 'purchased' AND sr.id = r.salesRecordId AND sr.status = 'completed'
      AND sr.transactionType = 'rental_buyout' AND sr.deleted = 0
    WHERE r.deleted = 0${assetsScope} GROUP BY key
  ),
  settlement_entries AS (
    SELECT e.rentalOrderId,
      SUM(CASE WHEN e.kind = 'adjustment' AND reversal.id IS NULL THEN e.amountCents ELSE 0 END) AS adjustedCents,
      SUM(CASE WHEN reversal.id IS NOT NULL THEN 0 WHEN e.kind = 'payment' THEN e.amountCents
        WHEN e.kind = 'refund' THEN -e.amountCents WHEN e.kind = 'deposit' THEN e.depositAppliedCents ELSE 0 END) AS paidCents,
      SUM(CASE WHEN e.kind = 'deposit' AND reversal.id IS NULL THEN e.amountCents ELSE 0 END) AS handledDepositCents,
      MAX(CASE WHEN e.kind <> 'terms' THEN e.createdAt END) AS lastEntryAt
    FROM rental_settlement_entries e LEFT JOIN rental_settlement_entries reversal ON reversal.reversesEntryId = e.id
      AND reversal.rentalOrderId = e.rentalOrderId
    ${entriesScope}
    GROUP BY e.rentalOrderId
  ),
  settlement_totals AS (
    SELECT a.*, s.paymentPlan, s.collectionDate,
      COALESCE(e.adjustedCents, 0) AS adjustedCents, COALESCE(e.paidCents, 0) AS paidCents,
      a.agreedCents + COALESCE(e.adjustedCents, 0) AS dueCents,
      a.buyoutDepositCents + COALESCE(e.handledDepositCents, 0) AS handledDepositCents,
      MAX(COALESCE(a.lastDispositionAt, ''), COALESCE(e.lastEntryAt, s.createdAt, '')) AS lastSettlementAt
    FROM settlement_assets a LEFT JOIN rental_order_settlements s ON s.id = a.orderId
    LEFT JOIN settlement_entries e ON e.rentalOrderId = a.orderId
  ),
  rental_settlement AS (
    SELECT t.*, MAX(0, t.dueCents - t.paidCents) AS outstandingCents,
      MAX(0, t.paidCents - t.dueCents) AS refundDueCents,
      CASE WHEN ended = 1 AND paymentPlan IS NOT NULL AND dueCents = paidCents AND depositCents = handledDepositCents THEN 1 ELSE 0 END AS completed,
      CASE WHEN ended = 1 AND paymentPlan IS NOT NULL AND dueCents = paidCents AND depositCents = handledDepositCents THEN NULLIF(lastSettlementAt, '') END AS completedAt
    FROM settlement_totals t
  )`;
}

export const rentalSettlementCtes = rentalSettlementCtesFor();

export const rentalSettlementColumns = `s.startDate, s.agreedDueFrom, s.agreedDueTo, CASE WHEN s.ended THEN s.actualEndDate END AS actualEndDate,
  s.paymentPlan, s.collectionDate,
  s.agreedCents, s.adjustedCents, s.dueCents, s.paidCents, s.outstandingCents, s.refundDueCents,
  s.depositCents, s.handledDepositCents, s.ended, s.completed, s.completedAt`;

export function rentalSettlementToday() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function serializeRentalSettlement(row: CentsTotals, today: string, entries: RentalSettlementEntry[] = []): RentalSettlement {
  const rentStatus = !row.paymentPlan ? 'unknown' : row.refundDueCents > 0 ? 'refund_due'
    : row.outstandingCents === 0 ? 'paid' : row.paidCents > 0 ? 'partially_paid' : 'unpaid';
  return {
    plan: row.paymentPlan, collectionDate: row.collectionDate,
    collectionOverdue: Boolean(row.paymentPlan && row.collectionDate && row.collectionDate < today && row.outstandingCents > 0),
    rentStatus, agreedAmount: row.agreedCents / 100, adjustedAmount: row.adjustedCents / 100,
    dueAmount: row.dueCents / 100, paidAmount: row.paidCents / 100,
    outstandingAmount: row.outstandingCents / 100, refundDueAmount: row.refundDueCents / 100,
    depositStatus: row.depositCents === row.handledDepositCents ? row.depositCents ? 'handled' : 'none' : 'pending',
    depositAmount: row.depositCents / 100,
    unhandledDepositAmount: Math.max(0, row.depositCents - row.handledDepositCents) / 100,
    completedAt: row.completedAt,
    status: row.completed ? 'completed' : row.ended ? 'ended' : 'renting', entries,
  };
}

type StoredEntry = {
  id: string;
  kind: EntryKind;
  amountCents: number;
  occurredOn: string;
  note: string | null;
  depositRefundedCents: number;
  depositRetainedCents: number;
  depositAppliedCents: number;
  reversesEntryId: string | null;
  reversedAt: string | null;
  requestData: string;
  details: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
};

export function readRentalSettlementEntries(orderId: string): RentalSettlementEntry[] {
  const rows = db.prepare(`SELECT e.*, reversal.createdAt AS reversedAt, COALESCE(NULLIF(u.realName, ''), u.username) AS actorName
    FROM rental_settlement_entries e JOIN users u ON u.id = e.actorId
    LEFT JOIN rental_settlement_entries reversal ON reversal.reversesEntryId = e.id AND reversal.rentalOrderId = e.rentalOrderId
    WHERE e.rentalOrderId = ? ORDER BY e.createdAt DESC, e.rowid DESC`).all(orderId) as StoredEntry[];
  return rows.map(row => ({
    id: row.id, kind: row.kind, amount: row.amountCents / 100, occurredOn: row.occurredOn, note: row.note,
    refundedAmount: row.depositRefundedCents / 100, retainedAmount: row.depositRetainedCents / 100,
    appliedToRentAmount: row.depositAppliedCents / 100, reversesEntryId: row.reversesEntryId, reversedAt: row.reversedAt,
    details: row.details ? JSON.parse(row.details) as RentalSettlementEntry['details'] : null,
    actorName: row.actorName, createdAt: row.createdAt,
  }));
}

export function getRentalCollectionReminders() {
  const today = rentalSettlementToday();
  return db.prepare(`WITH ${rentalSettlementCtes}
    SELECT s.key, o.rentalNo, o.customerName, s.ended, s.collectionDate, s.outstandingCents,
      COALESCE(s.collectionDate < @today, 0) AS overdue
    FROM rental_settlement s JOIN rental_orders o ON o.id = s.orderId
    WHERE s.paymentPlan IS NOT NULL AND s.outstandingCents > 0 AND (s.ended OR s.collectionDate < @today)
    ORDER BY overdue DESC, s.collectionDate IS NULL, s.collectionDate, s.key`).all({ today }) as Array<{
      key: string; rentalNo: string; customerName: string; ended: number; collectionDate: string | null;
      outstandingCents: number; overdue: number;
    }>;
}

function readTotals(orderId: string) {
  return db.prepare(`WITH ${rentalSettlementCtesFor('order')} SELECT ${rentalSettlementColumns}
    FROM rental_settlement s`).get({ id: orderId }) as CentsTotals | undefined;
}

export function getRentalSettlement(orderId: string, includeEntries = false) {
  const totals = readTotals(orderId);
  return totals ? serializeRentalSettlement(totals, rentalSettlementToday(), includeEntries ? readRentalSettlementEntries(orderId) : []) : null;
}

export function assertRentalTermsCanChange(orderId: string | null, amountChanged: boolean) {
  if (!orderId || !amountChanged) return;
  const totals = readTotals(orderId);
  if (totals && (totals.completed || (totals.paymentPlan && totals.paidCents > 0 && totals.dueCents === totals.paidCents))) {
    throw new RentalSettlementError('租金已结清，金额变化请登记租金调整，保留原条款和收款记录', 409);
  }
}

export function parseRentalPaymentTerms(body: Record<string, unknown>, defaultPlan?: RentalPaymentTerms['paymentPlan']): RentalPaymentTerms {
  const paymentPlan = body.paymentPlan === undefined ? defaultPlan : body.paymentPlan;
  const collectionDate = typeof body.collectionDate === 'string' ? body.collectionDate.trim() || null : null;
  if (paymentPlan !== 'prepaid' && paymentPlan !== 'postpaid') throw new RentalSettlementError('请选择预付或后结');
  if (body.collectionDate != null && typeof body.collectionDate !== 'string' || collectionDate && !isValidRentalDate(collectionDate)) {
    throw new RentalSettlementError('约定收款日期无效');
  }
  if (paymentPlan === 'postpaid' && !collectionDate) throw new RentalSettlementError('后结订单请填写约定收款日');
  return { paymentPlan, collectionDate };
}

export function initializeRentalSettlement(orderId: string, terms: RentalPaymentTerms, actorId: string, now: string) {
  db.prepare(`INSERT INTO rental_order_settlements (id, paymentPlan, collectionDate, createdAt, updatedBy, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?)`).run(orderId, terms.paymentPlan, terms.collectionDate, now, actorId, now);
}

function toCents(value: unknown, message: string) {
  const input = typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';
  const cents = Math.round(Number(input) * 100);
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(input) || !Number.isSafeInteger(cents)) throw new RentalSettlementError(message);
  return cents;
}

function text(value: unknown) { return typeof value === 'string' ? value.trim() : ''; }

export function applyRentalSettlementAction(action: RentalSettlementAction, body: Record<string, unknown>, actorId: string, now: string) {
  const orderId = text(body.rentalOrderId);
  if (!orderId) throw new RentalSettlementError('请选择租赁订单');
  const today = rentalSettlementToday();
  const occurredOn = text(body.occurredOn) || today;
  if (!isValidRentalDate(occurredOn) || occurredOn > today) throw new RentalSettlementError('登记日期无效或晚于今天');
  const note = text(action === 'settlement_reverse' ? body.reason : body.note);
  if (note.length > 500) throw new RentalSettlementError('操作说明不能超过 500 个字符');
  const suppliedOperation = text(body.operationId);
  if ((action !== 'settlement_terms' || suppliedOperation) && (!/^[\w-]{8,100}$/.test(suppliedOperation))) {
    throw new RentalSettlementError('本次操作标识无效，请重新打开后提交');
  }
  const operationId = suppliedOperation || generateId('terms');
  const depositRefundedCents = action === 'settlement_deposit' ? toCents(body.refundedAmount, '退还押金金额无效') : 0;
  const depositRetainedCents = action === 'settlement_deposit' ? toCents(body.retainedAmount, '留存押金金额无效') : 0;
  const depositAppliedCents = action === 'settlement_deposit' ? toCents(body.appliedToRentAmount, '押金抵租金额无效') : 0;
  const amountCents = action === 'settlement_deposit' ? depositRefundedCents + depositRetainedCents + depositAppliedCents
    : action === 'settlement_payment' || action === 'settlement_refund' || action === 'settlement_adjustment'
      ? toCents(body.amount, '租金金额无效') : 0;
  const terms = action === 'settlement_terms' ? parseRentalPaymentTerms(body) : null;
  const reversesEntryId = action === 'settlement_reverse' ? text(body.entryId) : null;
  const requestData = JSON.stringify({ action, occurredOn: text(body.occurredOn) || null, note, amountCents,
    depositRefundedCents, depositRetainedCents, depositAppliedCents, terms, reversesEntryId });
  return db.transaction(() => {
    const current = readTotals(orderId);
    if (!current) throw new RentalSettlementError('租赁订单不存在', 404);
    const result = () => ({ rentalOrderId: orderId, settlement: getRentalSettlement(orderId, true)! });
    const previous = db.prepare('SELECT actorId, requestData FROM rental_settlement_entries WHERE rentalOrderId = ? AND operationId = ?')
      .get(orderId, operationId) as Pick<StoredEntry, 'actorId' | 'requestData'> | undefined;
    if (previous) {
      if (previous.actorId !== actorId || previous.requestData !== requestData) throw new RentalSettlementError('此操作标识已用于其他登记，请刷新后重试', 409);
      return result();
    }
    let kind: EntryKind;
    let details: string | null = null;
    if (terms) {
      if (current.paymentPlan === terms.paymentPlan && current.collectionDate === terms.collectionDate) return result();
      const before = current.paymentPlan ? { paymentPlan: current.paymentPlan, collectionDate: current.collectionDate } : null;
      if (before) db.prepare('UPDATE rental_order_settlements SET paymentPlan = ?, collectionDate = ?, updatedBy = ?, updatedAt = ? WHERE id = ?')
        .run(terms.paymentPlan, terms.collectionDate, actorId, now, orderId);
      else initializeRentalSettlement(orderId, terms, actorId, now);
      kind = 'terms';
      details = JSON.stringify({ before, after: terms });
    } else {
      if (!current.paymentPlan) throw new RentalSettlementError('请先核对并登记本单的收款安排');
      switch (action) {
        case 'settlement_payment':
          if (amountCents <= 0 || amountCents > current.outstandingCents) throw new RentalSettlementError('收款金额须大于 0 且不能超过待收租金', 409);
          kind = 'payment';
          break;
        case 'settlement_refund':
          if (amountCents <= 0 || amountCents > current.refundDueCents || !note) throw new RentalSettlementError('退款应在待退余额内，并填写退款说明');
          kind = 'refund';
          break;
        case 'settlement_adjustment':
          if (!amountCents || !note || current.dueCents + amountCents < 0 || !Number.isSafeInteger(current.dueCents + amountCents)) {
            throw new RentalSettlementError('请填写非零调整金额和原因，调整后应收不得小于 0');
          }
          kind = 'adjustment';
          break;
        case 'settlement_deposit':
          if (!current.ended) throw new RentalSettlementError('全单租赁结束后方可登记剩余押金处理情况', 409);
          if (amountCents <= 0 || amountCents !== current.depositCents - current.handledDepositCents ||
            depositRefundedCents < 0 || depositRetainedCents < 0 || depositAppliedCents < 0) {
            throw new RentalSettlementError('退回、留存和抵租金额须合计等于剩余待处理押金');
          }
          if (depositAppliedCents > current.outstandingCents || (depositRetainedCents > 0 && !note)) {
            throw new RentalSettlementError('押金抵扣不能超过待收租金，留存押金需填写说明');
          }
          kind = 'deposit';
          break;
        case 'settlement_reverse': {
          if (!reversesEntryId || !note) throw new RentalSettlementError('请选择流水并填写撤销原因');
          const target = db.prepare(`SELECT e.*, reversal.createdAt AS reversedAt FROM rental_settlement_entries e
            LEFT JOIN rental_settlement_entries reversal ON reversal.reversesEntryId = e.id WHERE e.rentalOrderId = ? AND e.id = ?`)
            .get(orderId, reversesEntryId) as StoredEntry | undefined;
          if (!target || target.reversedAt || target.kind === 'reversal' || target.kind === 'terms') throw new RentalSettlementError('该流水不能重复撤销', 409);
          const paidDecrease = target.kind === 'deposit' ? target.depositAppliedCents : target.kind === 'payment' ? target.amountCents : 0;
          if (current.paidCents - paidDecrease < 0 || (target.kind === 'adjustment' && current.dueCents - target.amountCents < 0)) {
            throw new RentalSettlementError('请先核对并撤销关联的退款或调整流水', 409);
          }
          kind = 'reversal';
          break;
        }
        default: throw new RentalSettlementError('不支持的结算操作');
      }
    }
    db.prepare(`INSERT INTO rental_settlement_entries (id, rentalOrderId, kind, amountCents, occurredOn, note,
      depositRefundedCents, depositRetainedCents, depositAppliedCents, reversesEntryId, operationId, requestData, details, actorId, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(generateId('settlement'), orderId, kind, amountCents,
      occurredOn, note || null, depositRefundedCents, depositRetainedCents, depositAppliedCents, reversesEntryId,
      operationId, requestData, details, actorId, now);
    return result();
  }).immediate();
}
