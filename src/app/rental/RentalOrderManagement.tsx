import { useRef, useState, type FormEvent } from 'react';
import CustomSelect, { type SelectOption } from '@/components/CustomSelect';
import { useWorkspaceDirty } from '@/components/WorkspaceContext';
import { formatDisplayDateTime } from '@/lib/display-date-time';
import { addRentalDays, calculateRentalDuration, isValidRentalDate, normalizeRentalPricingMode } from '@/lib/rental-duration';

export type RentalOrderInfo = {
  customerName: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  handlerUserId: string | null;
  handlerName: string | null;
  salespersonName: string | null;
  sourceType: string | null;
  platformName: string | null;
  platformOrderNo: string | null;
  remark: string | null;
};

export type RentalOrderDates = {
  startDate: string | null;
  agreedDueFrom: string | null;
  agreedDueTo: string | null;
  nearestDueDate: string | null;
  actualEndDate: string | null;
};

export type PaymentPlan = 'prepaid' | 'postpaid';

type SettlementEntry = {
  id: string;
  kind: string;
  amount: number;
  refundedAmount?: number;
  retainedAmount?: number;
  appliedToRentAmount?: number;
  occurredOn: string;
  note: string | null;
  createdAt: string;
  actorName: string | null;
  reversedAt?: string | null;
  details?: { before: { paymentPlan: PaymentPlan; collectionDate: string | null } | null; after: { paymentPlan: PaymentPlan; collectionDate: string | null } } | null;
};

export type RentalSettlement = {
  plan: PaymentPlan | null;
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
  entries: SettlementEntry[];
};

type Mutation = Record<string, unknown>;
type Submit = (body: Mutation, message: string) => Promise<void>;

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const formatMoney = (value: number) => currency.format(value || 0);
const pricePattern = /^\d+(?:\.\d{1,2})?$/;
const signedPricePattern = /^-?\d+(?:\.\d{1,2})?$/;
const paymentPlans = [{ value: 'prepaid', label: '预付' }, { value: 'postpaid', label: '后结' }];

export function RentalCollectionFields({ plan, collectionDate, onPlan, onCollectionDate, required = false, disabled = false }: {
  plan: PaymentPlan | '';
  collectionDate: string;
  onPlan: (plan: PaymentPlan) => void;
  onCollectionDate: (date: string) => void;
  required?: boolean;
  disabled?: boolean;
}) {
  return <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
    <legend className="mb-1.5 text-sm font-medium">收款约定</legend>
    <div className="flex items-center gap-4">{paymentPlans.map(option => <label key={option.value} className="inline-flex items-center gap-1.5 text-sm">
      <input type="radio" name="payment-plan" value={option.value} checked={plan === option.value} required={required}
        onChange={() => onPlan(option.value as PaymentPlan)} className="accent-primary" />{option.label}
    </label>)}</div>
    <label className="text-sm">约定收款日{plan === 'postpaid' ? ' *' : ''}<input type="date" className="field mt-1" value={collectionDate}
      required={plan === 'postpaid'} onChange={event => onCollectionDate(event.target.value)} /></label>
  </fieldset>;
}

export function RentalDates({ startDate, agreedDueFrom, agreedDueTo, nearestDueDate, actualEndDate }: RentalOrderDates) {
  const due = agreedDueFrom && agreedDueTo && agreedDueFrom !== agreedDueTo ? `${agreedDueFrom} 至 ${agreedDueTo}` : agreedDueTo || agreedDueFrom;
  return <dl className="space-y-0.5 text-xs tabular-nums text-ink-soft">
    <DateValue label="起租" value={startDate} />
    <DateValue label="约定到期" value={due} />
    {nearestDueDate && agreedDueFrom && agreedDueFrom !== agreedDueTo && <DateValue label="在租最近到期" value={nearestDueDate} />}
    {actualEndDate && <DateValue label="实际结束" value={actualEndDate} />}
  </dl>;
}

function DateValue({ label, value }: { label: string; value: string | null }) {
  return <div className="flex flex-wrap items-baseline gap-x-1.5"><dt>{label}</dt><dd className="text-ink-deep">{value || '未记录'}</dd></div>;
}

const rentLabels = { unknown: '待核对', unpaid: '待收款', partially_paid: '部分收款', paid: '租金已结清', refund_due: '待退款' } as const;
const depositLabels = { none: '无待处理押金', pending: '押金待处理', handled: '押金已处理' } as const;

export function RentalSettlementStatus({ settlement, active, highlight = false }: { settlement?: RentalSettlement; active: boolean; highlight?: boolean }) {
  const machineLabel = active ? '租赁中' : '租赁结束';
  const financialLabel = settlement ? rentLabels[settlement.rentStatus] : '待核对';
  const complete = settlement?.status === 'completed';
  return <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-medium text-ink-deep">{machineLabel}</span>
    <span className={`rounded-md px-1.5 py-0.5 font-medium ${complete ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>
      {complete ? '订单完结' : `${financialLabel}${highlight && settlement?.outstandingAmount ? ` ${formatMoney(settlement.outstandingAmount)}` : ''}`}
    </span>
    {!complete && settlement?.depositStatus === 'pending' && <span className="text-amber-900">押金待处理</span>}
    {!complete && settlement?.collectionOverdue && <span className="font-medium text-danger">收款逾期</span>}
  </div>;
}

export function RentalInfoForm({ initial, revision, orderKey, handlerOptions, handlerError, saving, onSubmit }: {
  initial: RentalOrderInfo;
  revision: string;
  orderKey: string;
  handlerOptions: SelectOption[];
  handlerError: string;
  saving: boolean;
  onSubmit: Submit;
}) {
  const [form, setForm] = useState(initial);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const set = (key: keyof RentalOrderInfo, value: string) => setForm(current => ({ ...current, [key]: value }));
  const availableOptions = form.handlerUserId && !handlerOptions.some(option => option.value === form.handlerUserId)
    ? [{ value: form.handlerUserId, label: form.handlerName || '原经手账号' }, ...handlerOptions]
    : handlerOptions;
  const options = [{ value: '', label: '未记录' }, ...availableOptions];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      await onSubmit({ ...form, reason: reason.trim(), action: 'edit_order_info', orderKey, expectedRevision: revision }, '订单信息已保存');
    } catch (cause) { setError(errorMessage(cause)); }
  };
  return <form id="rental-info-form" onSubmit={event => void submit(event)} className="space-y-4">
    <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 text-sm font-semibold">客户信息</legend>
      <label className="text-sm">客户姓名<input className="field mt-1" value={form.customerName || ''} onChange={event => set('customerName', event.target.value)} maxLength={150} required /></label>
      <label className="text-sm">联系电话<input type="tel" className="field mt-1" value={form.customerPhone || ''} onChange={event => set('customerPhone', event.target.value)} maxLength={80} required /></label>
      <label className="text-sm sm:col-span-2">客户地址<input className="field mt-1" value={form.customerAddress || ''} onChange={event => set('customerAddress', event.target.value)} maxLength={500} required /></label>
    </fieldset>
    <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 text-sm font-semibold">经办与来源</legend>
      <div className="space-y-1 text-sm"><p>经手账号</p><CustomSelect options={options} value={form.handlerUserId || ''} onChange={value => set('handlerUserId', value)} aria-label="经手账号" disabled={saving} />
        {handlerError && <p className="text-xs text-danger">{handlerError}</p>}</div>
      <label className="text-sm">业务员<input className="field mt-1" value={form.salespersonName || ''} onChange={event => set('salespersonName', event.target.value)} maxLength={80} /></label>
      <label className="text-sm sm:col-span-2">租赁来源<select className="field mt-1" value={form.sourceType || ''} onChange={event => set('sourceType', event.target.value)}>
        <option value="">未记录</option><option value="offline">线下</option><option value="online">线上</option>
      </select></label>
      {form.sourceType === 'online' && <>
        <label className="text-sm">线上平台<input className="field mt-1" value={form.platformName || ''} onChange={event => set('platformName', event.target.value)} maxLength={100} required /></label>
        <label className="text-sm">平台订单号<input className="field mt-1" value={form.platformOrderNo || ''} onChange={event => set('platformOrderNo', event.target.value)} maxLength={120} required /></label>
      </>}
      <label className="text-sm sm:col-span-2">备注<textarea className="field mt-1 min-h-20 resize-y" value={form.remark || ''} onChange={event => set('remark', event.target.value)} maxLength={1000} /></label>
      <label className="text-sm sm:col-span-2">修改原因（选填）<input className="field mt-1" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></label>
    </fieldset>
    {error && <FormError message={error} />}
  </form>;
}

type Billing = 'day' | 'month' | 'fixed';
type PeriodTerms = { startDate: string; endDate: string; billingUnit: Billing; duration: number; unitPrice: number; totalAmount: number; priceMode?: string };
type Period = PeriodTerms & { key: string; rentalId: string; renewalId?: string; label: string };

type PeriodMachine = {
  id: string;
  sn: string;
  rentalStartDate: string;
  rentalEndDate: string;
  rentalType: string;
  rentalDuration: number;
  rentalUnitPrice: number;
  rentalTotalPrice: number;
  renewals?: { id: string; periodStartDate: string; previousEndDate: string; newEndDate: string; billingUnit: Billing; duration: number; priceMode: string; unitPrice: number; totalAmount: number }[];
};

function machinePeriods(machine: PeriodMachine): Period[] {
  const renewals = [...(machine.renewals || [])].sort((a, b) => a.periodStartDate.localeCompare(b.periodStartDate));
  const firstEnd = renewals[0] ? renewals[0].previousEndDate || addRentalDays(renewals[0].periodStartDate, -1) : machine.rentalEndDate;
  return [{
    key: machine.id, rentalId: machine.id, label: '初始租期', startDate: machine.rentalStartDate, endDate: firstEnd || machine.rentalEndDate,
    billingUnit: normalizeRentalPricingMode(machine.rentalType) ?? 'day', duration: machine.rentalDuration, unitPrice: machine.rentalUnitPrice, totalAmount: machine.rentalTotalPrice,
  }, ...renewals.map((renewal, index) => ({
    key: renewal.id, rentalId: machine.id, renewalId: renewal.id, label: `第 ${index + 1} 次续租`, startDate: renewal.periodStartDate,
    endDate: renewal.newEndDate, billingUnit: normalizeRentalPricingMode(renewal.billingUnit) ?? 'day', duration: renewal.duration, unitPrice: renewal.unitPrice,
    totalAmount: renewal.totalAmount, priceMode: renewal.priceMode,
  }))];
}

const isFixed = (period: Period) => period.billingUnit === 'fixed' || period.priceMode === 'custom_total';
type PeriodInput = { startDate: string; endDate: string; price: string };
const initialPeriodInput = (period: Period): PeriodInput => ({
  startDate: period.startDate, endDate: period.endDate, price: String(isFixed(period) ? period.totalAmount : period.unitPrice),
});

function periodAmount(period: Period, input: PeriodInput) {
  if (!pricePattern.test(input.price) || !Number.isSafeInteger(Math.round(Number(input.price) * 100))) return null;
  if (!isValidRentalDate(input.startDate) || !isValidRentalDate(input.endDate) || (period.renewalId ? input.endDate < input.startDate : input.endDate <= input.startDate)) return null;
  if (period.billingUnit === 'fixed') return Number(input.price);
  const billableStartDate = period.renewalId ? addRentalDays(input.startDate, -1) : input.startDate;
  const { billingUnit } = period;
  const datesChanged = input.startDate !== period.startDate || input.endDate !== period.endDate;
  const duration = datesChanged ? calculateRentalDuration(billableStartDate || '', input.endDate, billingUnit) : period.duration;
  if (duration <= 0) return null;
  const cents = Math.round(Number(input.price) * (isFixed(period) ? 1 : duration) * 100);
  return Number.isSafeInteger(cents) ? cents / 100 : null;
}

function periodChange(period: Period, input: PeriodInput, mode: 'dates' | 'prices') {
  const expected: PeriodTerms = { startDate: period.startDate, endDate: period.endDate, billingUnit: period.billingUnit, duration: period.duration,
    unitPrice: period.unitPrice, totalAmount: period.totalAmount, ...(period.priceMode === undefined ? {} : { priceMode: period.priceMode }) };
  const changes: { startDate?: string; endDate?: string; unitPrice?: number; totalAmount?: number } = {};
  if (mode === 'dates') {
    if (input.startDate !== period.startDate) changes.startDate = input.startDate;
    if (input.endDate !== period.endDate) changes.endDate = input.endDate;
  } else if (Number(input.price) !== Number(initialPeriodInput(period).price)) {
    changes[isFixed(period) ? 'totalAmount' : 'unitPrice'] = Number(input.price);
  }
  if (!Object.keys(changes).length) return null;
  return { rentalId: period.rentalId, ...(period.renewalId ? { renewalId: period.renewalId } : {}), expected, changes };
}

export function RentalPeriodCorrectionForm({ machines, initialMachineId, orderKey, saving, rentPaid, onSubmit, onOpenSettlement }: {
  machines: PeriodMachine[];
  initialMachineId?: string;
  orderKey: string;
  saving: boolean;
  rentPaid: boolean;
  onSubmit: Submit;
  onOpenSettlement: () => void;
}) {
  const [mode, setMode] = useState<'dates' | 'prices'>('dates');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(machines.length === 1 ? [machines[0].id]
    : initialMachineId ? [initialMachineId] : []));
  const [inputs, setInputs] = useState<Record<string, PeriodInput>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const groups = machines.map(machine => ({ machine, periods: machinePeriods(machine) }));
  const periods = groups.flatMap(group => group.periods);
  const inputFor = (period: Period) => ({ ...initialPeriodInput(period), ...inputs[period.key],
    ...(mode === 'dates' ? { price: initialPeriodInput(period).price } : { startDate: period.startDate, endDate: period.endDate }),
  });
  const toggle = (key: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const update = (period: Period, key: keyof PeriodInput, value: string) => setInputs(current => ({ ...current,
    [period.key]: { ...initialPeriodInput(period), ...current[period.key], [key]: value },
  }));
  const calculate = (period: Period) => periodAmount(period, inputFor(period));
  const affected = periods.filter(period => selected.has(period.key));
  const difference = affected.reduce((sum, period) => sum + Math.round(((calculate(period) ?? period.totalAmount) - period.totalAmount) * 100), 0) / 100;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (affected.some(period => calculate(period) === null)) return setError('请检查所选租期的日期和金额。按月计费至少满一个计费月。');
    const items = affected.map(period => periodChange(period, inputFor(period), mode)).filter(Boolean);
    if (!items.length) return setError('请选择需要更正的租赁期间，并至少修改一项。');
    if (items.length > 100) return setError('单次最多更正 100 个租赁期间。');
    if (rentPaid && affected.some(period => calculate(period) !== period.totalAmount)) return setError('租金已结清。请在收款与结算中登记租金调整。');
    if (!reason.trim()) return setError('请填写更正原因。');
    try {
      await onSubmit({ action: 'correct_periods', orderKey, reason: reason.trim(), items }, '租赁条款已更正');
    } catch (cause) { setError(errorMessage(cause)); }
  };
  return <form id="rental-period-form" onSubmit={event => void submit(event)} className="space-y-4">
    <fieldset disabled={saving} className="space-y-4">
      <legend className="mb-2 text-sm font-semibold">更正内容</legend>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={`btn-secondary ${mode === 'dates' ? 'border-primary text-primary' : ''}`} aria-pressed={mode === 'dates'} onClick={() => setMode('dates')}>更正租期</button>
        <button type="button" className={`btn-secondary ${mode === 'prices' ? 'border-primary text-primary' : ''}`} disabled={rentPaid} aria-pressed={mode === 'prices'} onClick={() => setMode('prices')}>更正租金</button>
        {periods.length > 1 && <button type="button" className="btn-ghost text-xs" onClick={() => setSelected(selected.size === periods.length ? new Set() : new Set(periods.map(period => period.key)))}>{selected.size === periods.length ? '取消全选' : '全选期间'}</button>}
      </div>
      {rentPaid && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-950">租金已结清。可以更正租期；变更金额请在 <button type="button" onClick={onOpenSettlement} className="font-semibold underline">收款与结算</button> 登记租金调整。</p>}
      {mode === 'dates' && <p className="text-xs text-ink-soft">调整相邻期间的分界日时，请同时选择两期并保持首尾相接。按日、按月计费会重算金额，固定金额保持原值。</p>}
      {groups.map(({ machine, periods: rows }) => <section key={machine.id} className="divide-y divide-line rounded-lg border border-line bg-white">
        <h3 className="break-all px-3 py-2 font-mono text-xs font-semibold">SN {machine.sn}</h3>
        {rows.map(period => {
          const checked = selected.has(period.key);
          const value = inputFor(period);
          const amount = checked ? calculate(period) : period.totalAmount;
          const priceLabel = isFixed(period) ? '本期约定金额' : period.billingUnit === 'month' ? '每月租金' : '每日租金';
          return <div key={period.key} className={`space-y-2 px-3 py-3 ${checked ? 'bg-blue-50/40' : ''}`}>
            <label className="flex flex-wrap items-baseline gap-x-2 text-sm"><input type="checkbox" className="accent-primary" checked={checked} onChange={() => toggle(period.key)} />
              <span className="font-medium">{period.label}</span><span className="text-xs text-ink-soft">{period.startDate} 至 {period.endDate} · {formatMoney(period.totalAmount)}</span>
            </label>
            {checked && <>
              {mode === 'dates' ? <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs">新起租日<input type="date" value={value.startDate} onChange={event => update(period, 'startDate', event.target.value)} className="field mt-1" required /></label>
                <label className="text-xs">新到期日<input type="date" value={value.endDate} onChange={event => update(period, 'endDate', event.target.value)} className="field mt-1" required /></label>
              </div> : <label className="block text-xs">{priceLabel}<input type="number" min={period.renewalId ? '0' : '0.01'} step="0.01"
                value={value.price} onChange={event => update(period, 'price', event.target.value)} className="field mt-1" required /></label>}
              <p className="text-xs text-ink-soft">本期金额 {formatMoney(period.totalAmount)} → <strong className="text-ink-deep">{amount === null ? '待核对' : formatMoney(amount)}</strong></p>
            </>}
          </div>;
        })}
      </section>)}
      <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs">已选 {selected.size} 期 · 租金合计变动 <strong>{difference > 0 ? '+' : ''}{formatMoney(difference)}</strong></p>
      <label className="block text-sm">更正原因<textarea value={reason} onChange={event => setReason(event.target.value)} className="field mt-1 min-h-20 resize-y" maxLength={500} required /></label>
    </fieldset>
    {error && <FormError message={error} />}
  </form>;
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : '保存失败，请重试。';
}

function FormError({ message }: { message: string }) {
  return <p role="alert" className="rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-sm text-danger">{message}</p>;
}

type SettlementAction = 'terms' | 'payment' | 'refund' | 'adjustment' | 'deposit' | 'reverse';
const settlementLabels = {
  terms: '编辑收款约定', payment: '登记收款', refund: '登记退款', adjustment: '登记租金调整', deposit: '处理押金', reverse: '冲正流水',
} as const;

export function RentalSettlementPanel({ settlement, rentalOrderId, today, saving, onSubmit }: {
  settlement: RentalSettlement;
  rentalOrderId: string | null;
  today: string;
  saving: boolean;
  onSubmit: Submit;
}) {
  const [action, setAction] = useState<SettlementAction | null>(null);
  const [plan, setPlan] = useState<PaymentPlan | ''>(settlement.plan || '');
  const [collectionDate, setCollectionDate] = useState(settlement.collectionDate || '');
  const [occurredOn, setOccurredOn] = useState(today);
  const [amount, setAmount] = useState('');
  const [deposit, setDeposit] = useState({ refundedAmount: '', retainedAmount: '', appliedToRentAmount: '' });
  const [note, setNote] = useState('');
  const [reversal, setReversal] = useState<SettlementEntry | null>(null);
  const [error, setError] = useState('');
  const operation = useRef<{ fingerprint: string; id: string } | null>(null);
  useWorkspaceDirty(Boolean(action));
  const begin = (next: SettlementAction, entry?: SettlementEntry) => {
    setAction(next); setError(''); setPlan(settlement.plan || ''); setCollectionDate(settlement.collectionDate || '');
    setOccurredOn(today); setAmount(''); setDeposit({ refundedAmount: '', retainedAmount: '', appliedToRentAmount: '' });
    setNote(''); setReversal(entry || null); operation.current = null;
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!action || !rentalOrderId) return;
    setError('');
    const body: Mutation = { rentalOrderId, action: `settlement_${action}` };
    if (action === 'terms') Object.assign(body, { paymentPlan: plan, collectionDate: collectionDate || null });
    else if (action === 'reverse') Object.assign(body, { entryId: reversal?.id, reason: note.trim() });
    else {
      Object.assign(body, { occurredOn, note: note.trim() });
      if (action === 'deposit') Object.assign(body, {
        refundedAmount: Number(deposit.refundedAmount || 0), retainedAmount: Number(deposit.retainedAmount || 0), appliedToRentAmount: Number(deposit.appliedToRentAmount || 0),
      });
      else {
        if (!(action === 'adjustment' ? signedPricePattern : pricePattern).test(amount) || !Number.isSafeInteger(Math.round(Number(amount) * 100)) || Number(amount) === 0) {
          return setError('请输入有效的金额，最多两位小数。');
        }
        body.amount = Number(amount);
      }
    }
    const fingerprint = JSON.stringify(body);
    if (operation.current?.fingerprint !== fingerprint) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
      operation.current = { fingerprint, id };
    }
    body.operationId = operation.current.id;
    try {
      await onSubmit(body, `${settlementLabels[action]}已保存`);
      setAction(null);
    } catch (cause) { setError(errorMessage(cause)); }
  };
  const noteRequired = action === 'adjustment' || action === 'refund' || action === 'reverse' || (action === 'deposit' && Number(deposit.retainedAmount) > 0);
  const hasPlan = Boolean(settlement.plan);
  const allocateDeposit = settlement.unhandledDepositAmount;
  return <div className="space-y-4">
    <section className="space-y-2 rounded-lg border border-line bg-white p-3">
      <RentalSettlementStatus settlement={settlement} active={settlement.status === 'renting'} highlight />
      <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
        <DateValue label="收款方式" value={settlement.plan === 'postpaid' ? '后结' : settlement.plan === 'prepaid' ? '预付' : null} />
        <DateValue label="约定收款日" value={settlement.collectionDate} />
        <DateValue label="租金应收" value={formatMoney(settlement.dueAmount)} />
        <DateValue label="已收租金" value={settlement.rentStatus === 'unknown' ? null : formatMoney(settlement.paidAmount)} />
        <DateValue label="押金" value={`${formatMoney(settlement.depositAmount)} · ${depositLabels[settlement.depositStatus]}`} />
        {allocateDeposit > 0 && <DateValue label="待处理押金" value={formatMoney(allocateDeposit)} />}
        {settlement.adjustedAmount !== 0 && <DateValue label="累计租金调整" value={formatMoney(settlement.adjustedAmount)} />}
        {settlement.refundDueAmount > 0 && <DateValue label="租金待退" value={formatMoney(settlement.refundDueAmount)} />}
        {settlement.completedAt && <DateValue label="完结时间" value={formatDisplayDateTime(settlement.completedAt)} />}
      </dl>
      {!hasPlan && rentalOrderId && <p className="text-xs text-ink-soft">历史订单的收款记录待核对。请先确认收款约定，再补录实际收款或退款。</p>}
    </section>
    {!action && rentalOrderId && <div className="flex flex-wrap gap-2">
      <button type="button" className="btn-secondary" onClick={() => begin('terms')}>{settlementLabels.terms}</button>
      {hasPlan && settlement.outstandingAmount > 0 && <button type="button" className="btn-primary" onClick={() => begin('payment')}>{settlementLabels.payment}</button>}
      {hasPlan && settlement.refundDueAmount > 0 && <button type="button" className="btn-primary" onClick={() => begin('refund')}>{settlementLabels.refund}</button>}
      {hasPlan && <button type="button" className="btn-secondary" onClick={() => begin('adjustment')}>{settlementLabels.adjustment}</button>}
      {hasPlan && settlement.status === 'ended' && settlement.depositStatus === 'pending' && <button type="button" className="btn-secondary" onClick={() => begin('deposit')}>{settlementLabels.deposit}</button>}
    </div>}
    {action && <form onSubmit={event => void submit(event)} className="space-y-3 rounded-lg border border-line bg-white p-3">
      <h3 className="text-sm font-semibold">{settlementLabels[action]}</h3>
      <fieldset disabled={saving} className="space-y-3">
        {action === 'terms' ? <RentalCollectionFields plan={plan} collectionDate={collectionDate} onPlan={setPlan} onCollectionDate={setCollectionDate} required /> : <>
          {action !== 'reverse' && <label className="block text-sm">发生日期<input type="date" className="field mt-1" max={today} value={occurredOn} onChange={event => setOccurredOn(event.target.value)} required /></label>}
          {action === 'deposit' ? <div className="grid gap-2 sm:grid-cols-3">
            <p className="text-xs text-ink-soft sm:col-span-3">本次待分配押金 {formatMoney(allocateDeposit)}，三项合计须等于待处理金额。</p>
            {([{ key: 'refundedAmount', label: '押金退还' }, { key: 'appliedToRentAmount', label: '押金抵租金' }, { key: 'retainedAmount', label: '押金留存' }] as const).map(({ key, label }) => <label key={key} className="text-sm">{label}
              <input type="number" min="0" step="0.01" className="field mt-1" value={deposit[key]} onChange={event => setDeposit({ ...deposit, [key]: event.target.value })} />
            </label>)}
          </div> : action === 'reverse' ? <p className="text-xs text-ink-soft">冲正 {reversal?.occurredOn} 的{entryLabel(reversal?.kind)} {formatMoney(reversal?.amount || 0)}，原流水仍可查看。</p> : <label className="block text-sm">
            {action === 'adjustment' ? '租金调整额（补收填正数，减免填负数）' : action === 'refund' ? '本次实退' : '本次实收'}
            <input type="number" min={action === 'adjustment' ? undefined : '0.01'} step="0.01" className="field mt-1" value={amount} onChange={event => setAmount(event.target.value)} required />
          </label>}
          <label className="block text-sm">{noteRequired ? '原因或说明' : '备注'}<textarea className="field mt-1 min-h-16 resize-y" value={note} onChange={event => setNote(event.target.value)} maxLength={500} required={noteRequired} /></label>
        </>}
      </fieldset>
      {error && <FormError message={error} />}
      <div className="flex justify-end gap-2"><button type="button" disabled={saving} onClick={() => setAction(null)} className="btn-ghost">取消</button><button type="submit" disabled={saving} className="btn-primary">{saving ? '保存中…' : '确认保存'}</button></div>
    </form>}
    <section className="space-y-2"><h3 className="text-sm font-semibold">结算流水</h3>
      {settlement.entries?.length ? <ol className="divide-y divide-line rounded-lg border border-line bg-white">
        {settlement.entries.map(entry => <li key={entry.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-xs">
          <div className="min-w-0 flex-1 space-y-1"><p className="font-medium">{entryLabel(entry.kind)}{entry.kind !== 'terms' && entry.kind !== 'reversal' && ` ${formatMoney(entry.amount)}`}{entry.reversedAt && ' · 已冲正'}</p>
            <p className="text-ink-soft">发生于 {entry.occurredOn} · 登记于 {formatDisplayDateTime(entry.createdAt)}{entry.actorName ? ` · ${entry.actorName}` : ''}</p>
            {entry.kind === 'deposit' && <p className="text-ink-soft">退还 {formatMoney(entry.refundedAmount || 0)} · 抵租 {formatMoney(entry.appliedToRentAmount || 0)} · 留存 {formatMoney(entry.retainedAmount || 0)}</p>}
            {entry.details && <p className="text-ink-soft">{collectionTermsText(entry.details.before)} → {collectionTermsText(entry.details.after)}</p>}
            {entry.note && <p className="whitespace-pre-wrap break-words text-ink-soft">{entry.note}</p>}
          </div>
          {rentalOrderId && !action && !entry.reversedAt && !['reversal', 'terms'].includes(entry.kind) && <button type="button" className="btn-ghost text-xs" onClick={() => begin('reverse', entry)}>冲正</button>}
        </li>)}
      </ol> : <p className="text-xs text-ink-soft">暂无结算流水</p>}
    </section>
  </div>;
}

function entryLabel(kind?: string) {
  const labels: Record<string, string> = { terms: '修改收款约定', payment: '租金收款', refund: '租金退款', adjustment: '租金调整', deposit: '押金处理', reversal: '流水冲正' };
  return labels[kind || ''] || '结算登记';
}

function collectionTermsText(terms: NonNullable<SettlementEntry['details']>['before']) {
  return terms ? `${terms.paymentPlan === 'postpaid' ? '后结' : '预付'}${terms.collectionDate ? ` · ${terms.collectionDate}` : ''}` : '未记录';
}

function eventData(value?: string | null): Record<string, string | number | null> {
  try {
    const result: unknown = JSON.parse(value || '{}');
    if (!result || typeof result !== 'object' || Array.isArray(result)) return {};
    return Object.fromEntries(Object.entries(result).filter(([, field]) => typeof field === 'string' || typeof field === 'number' || field === null));
  } catch { return {}; }
}

export function RentalTermChange({ before, after }: { before?: string | null; after?: string | null }) {
  const previous = eventData(before);
  const current = eventData(after);
  if (!previous.rentalStartDate || !current.rentalStartDate) return null;
  return <div className="mt-1 space-y-0.5 text-xs text-ink-soft">
    {current.periodLabel && <p>{current.periodLabel}</p>}
    {(previous.rentalStartDate !== current.rentalStartDate || previous.rentalEndDate !== current.rentalEndDate) && <p>租期 {previous.rentalStartDate} 至 {previous.rentalEndDate} → {current.rentalStartDate} 至 {current.rentalEndDate}</p>}
    {previous.rentalUnitPrice !== current.rentalUnitPrice && current.rentalType !== 'fixed' && <p>单价 {formatMoney(Number(previous.rentalUnitPrice))} → {formatMoney(Number(current.rentalUnitPrice))}</p>}
    {previous.rentalTotalPrice !== current.rentalTotalPrice && <p>本期金额 {formatMoney(Number(previous.rentalTotalPrice))} → {formatMoney(Number(current.rentalTotalPrice))}</p>}
  </div>;
}

const orderInfoLabels = {
  customerName: '客户姓名', customerPhone: '联系电话', customerAddress: '客户地址', handlerName: '经手账号', salespersonName: '业务员',
  sourceType: '租赁来源', platformName: '线上平台', platformOrderNo: '平台订单号', remark: '备注',
};

export function RentalInfoChange({ before, after }: { before?: string | null; after?: string | null }) {
  const previous = eventData(before);
  const current = eventData(after);
  const display = (value: string | number | null) => value === 'online' ? '线上' : value === 'offline' ? '线下' : value || '未记录';
  return <dl className="mt-1 space-y-0.5 text-xs text-ink-soft">{Object.entries(orderInfoLabels).filter(([key]) => key in current).map(([key, label]) => <div key={key} className="flex gap-2">
    <dt className="shrink-0">{label}</dt><dd className="break-words">{display(previous[key])} → {display(current[key])}</dd>
  </div>)}</dl>;
}
