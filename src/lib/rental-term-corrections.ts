import db from '@/lib/db';
import { generateId } from '@/lib/api-helpers';
import { addRentalDays, calculateRentalDuration, isValidRentalDate, normalizeRentalPricingMode, type RentalPricingMode } from '@/lib/rental-duration';
import { parseRentalOrderKey, RentalOrderChangeError } from '@/lib/rental-order-info';
import { assertRentalTermsCanChange, getRentalSettlement } from '@/lib/rental-settlement';

type PriceMode = 'original_unit' | 'custom_unit' | 'custom_total';
type RentalTermsRow = {
  id: string; sn: string; rentalStartDate: string; rentalEndDate: string;
  rentalType: string; rentalDuration: number; rentalUnitPrice: number; rentalTotalPrice: number; returnDate: string | null;
};
type RenewalTermsRow = {
  id: string; periodStartDate: string; previousEndDate: string; newEndDate: string; billingUnit: string;
  duration: number; priceMode: PriceMode; unitPrice: number; totalAmount: number;
};
type Period = {
  renewalId?: string;
  periodLabel: string;
  startDate: string;
  endDate: string;
  billingUnit: RentalPricingMode;
  duration: number;
  priceMode?: PriceMode;
  unitPrice: number;
  totalAmount: number;
};
type Correction = { rentalId: string; renewalId?: string; expected: Record<string, unknown>; changes: Record<string, unknown> };

const inputFields = new Set(['startDate', 'endDate', 'unitPrice', 'totalAmount']);
const roundMoney = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;

function readObject(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) return raw as Record<string, unknown>;
}

function correctionInput(raw: unknown): Correction {
  const input = readObject(raw);
  const rentalId = typeof input?.rentalId === 'string' ? input.rentalId.trim() : '';
  const renewalId = typeof input?.renewalId === 'string' ? input.renewalId.trim() : undefined;
  const expected = readObject(input?.expected);
  const changes = readObject(input?.changes);
  if (!rentalId || rentalId.length > 200 || (input?.renewalId !== undefined && (!renewalId || renewalId.length > 200)) || !expected || !changes
    || !Object.keys(changes).length || Object.keys(changes).some(field => !inputFields.has(field))) {
    throw new RentalOrderChangeError('租期更正的机器、期次或修改内容无效');
  }
  return { rentalId, renewalId, expected, changes };
}

function expectedPeriod(expected: Record<string, unknown>, period: Period) {
  return expected.startDate === period.startDate && expected.endDate === period.endDate && expected.billingUnit === period.billingUnit
    && expected.unitPrice === period.unitPrice && expected.totalAmount === period.totalAmount && expected.priceMode === period.priceMode
    && (expected.duration === undefined || expected.duration === period.duration);
}

function readRate(raw: unknown, allowZero: boolean, message: string) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || (!allowZero && raw === 0)
    || !Number.isSafeInteger(Math.round(raw * 100)) || roundMoney(raw) !== raw) throw new RentalOrderChangeError(message);
  return raw;
}

function revisePeriod(period: Period, changes: Record<string, unknown>, sn: string): Period {
  const startDate = Object.hasOwn(changes, 'startDate') ? changes.startDate : period.startDate;
  const endDate = Object.hasOwn(changes, 'endDate') ? changes.endDate : period.endDate;
  if (typeof startDate !== 'string' || typeof endDate !== 'string' || !isValidRentalDate(startDate) || !isValidRentalDate(endDate)
    || (period.renewalId ? endDate < startDate : endDate <= startDate)) {
    throw new RentalOrderChangeError(`SN [${sn}] 的${period.periodLabel}起止日期无效`);
  }
  const datesChanged = startDate !== period.startDate || endDate !== period.endDate;
  let duration = period.duration;
  if (datesChanged && period.billingUnit !== 'fixed') {
    const billingStart = period.renewalId ? addRentalDays(startDate, -1) : startDate;
    duration = billingStart ? calculateRentalDuration(billingStart, endDate, period.billingUnit) : 0;
    if (!duration) throw new RentalOrderChangeError(`SN [${sn}] 的${period.periodLabel}未达到一个完整计费单位`);
  }
  const byTotal = period.billingUnit === 'fixed' || period.priceMode === 'custom_total';
  const rateKey = byTotal ? 'totalAmount' : 'unitPrice';
  if (Object.hasOwn(changes, byTotal ? 'unitPrice' : 'totalAmount')) throw new RentalOrderChangeError(`SN [${sn}] 的${period.periodLabel}请按原计费方式修改租金`);
  const hasRate = Object.hasOwn(changes, rateKey);
  const rate = hasRate ? readRate(changes[rateKey], !!period.renewalId, `SN [${sn}] 的${period.periodLabel}租金金额无效`) : period[rateKey];
  const rateChanged = hasRate && rate !== period[rateKey];
  const priceMode = period.priceMode === 'original_unit' && rateChanged ? 'custom_unit' : period.priceMode;
  const unitPrice = byTotal ? period.billingUnit === 'fixed' ? 0 : datesChanged || rateChanged ? roundMoney(rate / duration) : period.unitPrice : rate;
  const totalAmount = byTotal ? rate : datesChanged || rateChanged ? roundMoney(rate * duration) : period.totalAmount;
  if (!Number.isSafeInteger(Math.round(totalAmount * 100))) throw new RentalOrderChangeError(`SN [${sn}] 的${period.periodLabel}租金金额超出范围`);
  return { ...period, startDate, endDate, duration, priceMode, unitPrice, totalAmount };
}

function hasPeriodChange(before: Period, after: Period) {
  return !expectedPeriod(before, after) || before.duration !== after.duration;
}

function hasPriceChange(before: Period, after: Period) {
  return before.totalAmount !== after.totalAmount || (before.billingUnit !== 'fixed'
    && before.priceMode !== 'custom_total' && before.unitPrice !== after.unitPrice);
}

function serializePeriod(period: Period) {
  return {
    periodKey: period.renewalId ?? 'initial', periodLabel: period.periodLabel, priceMode: period.priceMode,
    rentalStartDate: period.startDate, rentalEndDate: period.endDate, rentalType: period.billingUnit,
    rentalDuration: period.duration, rentalUnitPrice: period.unitPrice, rentalTotalPrice: period.totalAmount,
  };
}

export function assertRentalDueAmountValid(orderId: string | null) {
  if (orderId && (getRentalSettlement(orderId)?.dueAmount ?? 0) < 0) {
    throw new RentalOrderChangeError('更正后的租金低于已登记的减免金额，请先核对租金调整');
  }
}

export function correctRentalPeriods(body: Record<string, unknown>, actorId: string, now: string) {
  const key = parseRentalOrderKey(body.orderKey);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!key || !Array.isArray(body.items) || !body.items.length || body.items.length > 100) throw new RentalOrderChangeError('请选择 1 至 100 个待更正的租期');
  if (!reason || reason.length > 500) throw new RentalOrderChangeError('请填写更正原因（最多 500 个字符）');
  const byRental = new Map<string, Map<string | undefined, Correction>>();
  for (const raw of body.items) {
    const input = correctionInput(raw);
    const periods = byRental.get(input.rentalId) ?? new Map<string | undefined, Correction>();
    if (periods.has(input.renewalId)) throw new RentalOrderChangeError('更正清单含重复租期');
    periods.set(input.renewalId, input);
    byRental.set(input.rentalId, periods);
  }

  return db.transaction(() => {
    const orderMatch = key.kind === 'order' ? 'rentalOrderId = ?' : "id = ? AND NULLIF(rentalOrderId, '') IS NULL";
    const rentals = db.prepare(`SELECT id, sn, rentalStartDate, rentalEndDate, rentalType,
      rentalDuration, rentalUnitPrice, rentalTotalPrice, returnDate FROM rental_records WHERE deleted = 0 AND ${orderMatch}`)
      .all(key.id) as RentalTermsRow[];
    if (!rentals.length) throw new RentalOrderChangeError('租赁订单不存在', 404);
    const orderId = key.kind === 'order' ? key.id : null;
    const byId = new Map(rentals.map(rental => [rental.id, rental]));
    const readRenewals = db.prepare(`SELECT id, periodStartDate, previousEndDate, newEndDate, billingUnit, duration, priceMode, unitPrice, totalAmount
      FROM rental_renewals WHERE rentalRecordId = ? ORDER BY periodStartDate, newEndDate, rowid`);
    const updateRental = db.prepare(`UPDATE rental_records SET rentalStartDate = ?, rentalEndDate = ?, rentalDuration = ?,
      rentalUnitPrice = ?, rentalTotalPrice = ?, updatedAt = ? WHERE id = ?`);
    const updateRenewal = db.prepare(`UPDATE rental_renewals SET periodStartDate = ?, previousEndDate = ?, newEndDate = ?,
      duration = ?, priceMode = ?, unitPrice = ?, totalAmount = ? WHERE id = ?`);
    const addEvent = db.prepare(`INSERT INTO rental_events (id, rentalRecordId, rentalOrderId, eventType, note, beforeData, afterData, actorId, createdAt)
      VALUES (?, ?, ?, 'terms_corrected', ?, ?, ?, ?, ?)`);
    const plans = Array.from(byRental, ([rentalId, changesByPeriod]) => {
      const rental = byId.get(rentalId);
      if (!rental) throw new RentalOrderChangeError('选择的机器已不在本租赁订单，请刷新后重试', 409);
      const renewals = readRenewals.all(rental.id) as RenewalTermsRow[];
      const initialBillingUnit = normalizeRentalPricingMode(rental.rentalType);
      if (!initialBillingUnit) throw new RentalOrderChangeError(`SN [${rental.sn}] 的原始计费方式无效`);
      const original: Period[] = [{
        periodLabel: '首期', startDate: rental.rentalStartDate, endDate: renewals[0]?.previousEndDate ?? rental.rentalEndDate,
        billingUnit: initialBillingUnit, duration: rental.rentalDuration,
        unitPrice: rental.rentalUnitPrice, totalAmount: rental.rentalTotalPrice,
      }, ...renewals.map((row, index) => {
        const billingUnit = normalizeRentalPricingMode(row.billingUnit);
        if (!billingUnit) throw new RentalOrderChangeError(`SN [${rental.sn}] 的续租 ${index + 1} 计费方式无效`);
        return { renewalId: row.id, periodLabel: `续租 ${index + 1}`, startDate: row.periodStartDate, endDate: row.newEndDate,
          billingUnit, duration: row.duration, priceMode: row.priceMode, unitPrice: row.unitPrice, totalAmount: row.totalAmount };
      })];
      for (const renewalId of changesByPeriod.keys()) {
        if (!original.some(period => period.renewalId === renewalId)) throw new RentalOrderChangeError('选择的租期已变化，请刷新后重试', 409);
      }
      const revised = original.map(period => {
        const correction = changesByPeriod.get(period.renewalId);
        if (!correction) return period;
        if (!expectedPeriod(correction.expected, period)) throw new RentalOrderChangeError(`SN [${rental.sn}] 的${period.periodLabel}已被修改，请刷新后重试`, 409);
        return revisePeriod(period, correction.changes, rental.sn);
      });
      const initial = revised[0];
      if (initial.startDate !== original[0].startDate && rental.returnDate && initial.startDate > rental.returnDate) {
        throw new RentalOrderChangeError(`SN [${rental.sn}] 的起租日不能晚于已记录的归还或买断日期`);
      }
      for (let index = 1; index < revised.length; index += 1) {
        const previous = revised[index - 1], period = revised[index];
        if ((previous.endDate !== original[index - 1].endDate || period.startDate !== original[index].startDate)
          && addRentalDays(previous.endDate, 1) !== period.startDate) {
          throw new RentalOrderChangeError(`SN [${rental.sn}] 的相邻租期必须连续，请同时更正前后两期的边界`);
        }
      }
      const changes = revised.flatMap((period, index) => {
        const before = original[index];
        if (!hasPeriodChange(before, period)) return [];
        const previousEnd = period.renewalId
          ? period.startDate === before.startDate ? renewals[index - 1].previousEndDate : addRentalDays(period.startDate, -1)
          : null;
        return [{ before, period, previousEnd }];
      });
      const finalDueChanged = revised.at(-1)!.endDate !== original.at(-1)!.endDate;
      const finalDue = finalDueChanged ? revised.at(-1)!.endDate : rental.rentalEndDate;
      return { rental, changes, initial, finalDue, datesChanged: initial.startDate !== rental.rentalStartDate || finalDueChanged };
    }).filter(plan => plan.changes.length);
    if (!plans.length) throw new RentalOrderChangeError('租赁条款没有变化');
    assertRentalTermsCanChange(orderId, plans.some(({ changes }) => changes.some(({ before, period }) => hasPriceChange(before, period))));
    let count = 0;
    let amountDeltaCents = 0;
    for (const { rental, changes, initial, finalDue } of plans) {
      updateRental.run(initial.startDate, finalDue, initial.duration, initial.unitPrice, initial.totalAmount, now, rental.id);
      for (const { before, period, previousEnd } of changes) {
        if (period.renewalId) {
          updateRenewal.run(period.startDate, previousEnd, period.endDate, period.duration, period.priceMode,
            period.unitPrice, period.totalAmount, period.renewalId);
        }
        addEvent.run(generateId('rental_event'), rental.id, orderId, reason, JSON.stringify(serializePeriod(before)), JSON.stringify(serializePeriod(period)), actorId, now);
        amountDeltaCents += Math.round(period.totalAmount * 100) - Math.round(before.totalAmount * 100);
        if (!Number.isSafeInteger(amountDeltaCents)) throw new RentalOrderChangeError('合计租金调整金额超出范围');
        count += 1;
      }
    }
    if (orderId) {
      assertRentalDueAmountValid(orderId);
      if (plans.some(plan => plan.datesChanged)) db.prepare(`UPDATE rental_orders SET
        rentalStartDate = (SELECT MIN(rentalStartDate) FROM rental_records WHERE rentalOrderId = @orderId AND deleted = 0),
        rentalEndDate = (SELECT MAX(rentalEndDate) FROM rental_records WHERE rentalOrderId = @orderId AND deleted = 0), updatedAt = @now
        WHERE id = @orderId`).run({ orderId, now });
      else db.prepare('UPDATE rental_orders SET updatedAt = ? WHERE id = ?').run(now, orderId);
    }
    return { orderKey: `${key.kind}:${key.id}`, count, amountDelta: amountDeltaCents / 100 };
  }).immediate();
}
