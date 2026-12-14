'use client';

import Link from 'next/link';
import { useCallback, useContext, useEffect, useState } from 'react';
import { InventoryNavigationContext } from '@/components/WorkspaceContext';
import { inventoryListHref } from './inventory/inventoryListQuery';
import { destinationLabels } from '@/lib/inventory-destinations';
import {
  AlertTriangle,
  ArrowRight,
  CircleDollarSign,
  Plus,
  RefreshCw,
  Warehouse,
} from 'lucide-react';
import { formatDisplayDateTime } from '@/lib/display-date-time';

type DashboardPeriodKey = 'last7Days' | 'thisMonth' | 'lastMonth' | 'custom';

type DashboardPeriod = {
  key: DashboardPeriodKey;
  label: string;
  dateFrom: string;
  dateTo: string;
};

type DashboardStats = {
  inStock: number;
  inStockCost: number;
  pendingOrderCount: number;
  pendingReturnCount: number;
  salesQuantity: number;
  salesAmount: number;
  salesProfit: number;
};

type PendingOrder = {
  id: string;
  purchaseNo: string;
  supplierName: string;
  purchaseDate: string;
  totalQuantity: number;
  totalAmount: number;
  createdAt: string;
};

type DashboardPayload = {
  canViewInventory: boolean;
  period: DashboardPeriod;
  updatedAt: string;
  stats: DashboardStats;
  pendingOrders: PendingOrder[];
};

const EMPTY_STATS: DashboardStats = {
  inStock: 0,
  inStockCost: 0,
  pendingOrderCount: 0,
  pendingReturnCount: 0,
  salesQuantity: 0,
  salesAmount: 0,
  salesProfit: 0,
};

const EMPTY_PAYLOAD: DashboardPayload = {
  canViewInventory: false,
  period: { key: 'thisMonth', label: '本月', dateFrom: '', dateTo: '' },
  updatedAt: '',
  stats: EMPTY_STATS,
  pendingOrders: [],
};

const money = (value: number) => `¥${value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`;
const dateText = (value: string) => value?.slice(0, 10) || '-';

export default function HomePage() {
  const { query: inventoryQuery } = useContext(InventoryNavigationContext);
  const destination = new URLSearchParams(inventoryQuery).get('status');
  const [payload, setPayload] = useState<DashboardPayload>(EMPTY_PAYLOAD);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [period, setPeriod] = useState<DashboardPeriodKey>('thisMonth');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [appliedCustom, setAppliedCustom] = useState<{ dateFrom: string; dateTo: string } | null>(null);
  const [periodError, setPeriodError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const loadDashboard = useCallback(async () => {
    setError('');
    if (period === 'custom' && !appliedCustom) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const params = new URLSearchParams({ period });
      if (period === 'custom' && appliedCustom) {
        params.set('dateFrom', appliedCustom.dateFrom);
        params.set('dateTo', appliedCustom.dateTo);
      }
      const response = await fetch(`/api/dashboard?${params.toString()}`, { cache: 'no-store' });
      const result = await response.json() as { success?: boolean; data?: DashboardPayload; error?: { message?: string } };
      if (!response.ok || !result.success || !result.data) {
        throw new Error(result.error?.message || '首页数据加载失败');
      }
      setPayload(result.data);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '首页数据加载失败');
    } finally {
      setLoading(false);
    }
  }, [appliedCustom, period, reloadKey]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const changePeriod = (nextPeriod: DashboardPeriodKey) => {
    setPeriodError('');
    if (nextPeriod === 'custom') {
      setCustomFrom(payload.period.dateFrom);
      setCustomTo(payload.period.dateTo);
      setAppliedCustom(null);
    } else {
      setAppliedCustom(null);
    }
    setPeriod(nextPeriod);
  };

  const applyCustomPeriod = () => {
    if (!customFrom || !customTo) {
      setPeriodError('请选择开始日期和结束日期');
      return;
    }
    if (customFrom > customTo) {
      setPeriodError('开始日期不能晚于结束日期');
      return;
    }
    setPeriodError('');
    setAppliedCustom({ dateFrom: customFrom, dateTo: customTo });
  };

  const { canViewInventory, stats, pendingOrders } = payload;
  const pendingCount = stats.pendingOrderCount + stats.pendingReturnCount;

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-deep">经营概览</h1>
          <p className="mt-2 text-[12px] text-ink-soft">
            {payload.updatedAt
              ? `最近更新 ${formatDisplayDateTime(payload.updatedAt, '-')}`
              : '查看待处理事项与本期经营表现'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
            disabled={loading}
            title="刷新经营概览"
            aria-label="刷新经营概览"
            className="rounded-lg border border-line bg-white/70 p-2 text-ink-soft transition-colors hover:bg-white hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <Link href="/orders" className="btn-primary inline-flex items-center gap-2 text-[13px]">
            <Plus className="h-4 w-4" />
            新增采购单
          </Link>
        </div>
      </header>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-danger/20 bg-danger/5 px-4 py-3 text-[13px] text-danger">
          <span>{error}</span>
          <button type="button" onClick={() => setReloadKey((key) => key + 1)} className="font-medium underline underline-offset-2">重试</button>
        </div>
      )}

      <section className="glass overflow-hidden" aria-label="待处理事项">
        <div className="flex items-center justify-between gap-3 border-b border-line/70 px-5 py-4">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold text-ink-deep">待处理事项</h2>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${pendingCount ? 'bg-warn/10 text-warn' : 'bg-line/60 text-ink-soft'}`}>
              {pendingCount}
            </span>
          </div>
          {loading && <span className="text-[12px] text-ink-soft">更新中</span>}
        </div>

        {loading && pendingCount === 0 ? (
          <div className="px-5 py-8 text-center text-[13px] text-ink-soft">正在加载待处理事项…</div>
        ) : pendingCount === 0 ? (
          <div className="px-5 py-8 text-center text-[13px] text-ink-soft">当前没有待处理事项</div>
        ) : (
          <div className="divide-y divide-line/60">
            {stats.pendingReturnCount > 0 && (
              <Link href="/sales/return" className="flex items-center gap-3 px-5 py-4 transition-colors hover:bg-white/50">
                <span className="rounded-lg bg-danger/10 p-2 text-danger"><AlertTriangle className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-ink-deep">供应商退货待完成</span>
                  <span className="mt-1 block text-[12px] text-ink-soft">{stats.pendingReturnCount} 张退货单正在处理中</span>
                </span>
                <span className="font-mono text-[13px] font-semibold text-danger">{stats.pendingReturnCount} 张</span>
                <span className="hidden items-center gap-1 text-[12px] font-medium text-primary sm:flex">去处理 <ArrowRight className="h-3.5 w-3.5" /></span>
              </Link>
            )}

            {stats.pendingOrderCount > 0 && (
              <div>
                <div className="flex items-center justify-between gap-3 px-5 py-3">
                  <div>
                    <h3 className="text-[13px] font-medium text-ink-deep">采购待入库</h3>
                    <p className="mt-1 text-[12px] text-ink-soft">{stats.pendingOrderCount} 张采购单尚未完成入库</p>
                  </div>
                  <Link href="/orders" className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-primary">
                    采购订单 <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
                <ul className="divide-y divide-line/50 border-t border-line/60">
                  {pendingOrders.map((order) => (
                    <li key={order.id}>
                      <Link href="/orders" className="grid grid-cols-1 gap-2 px-5 py-3 transition-colors hover:bg-white/50 sm:grid-cols-[minmax(180px,1.5fr)_minmax(120px,1fr)_auto_auto] sm:items-center sm:gap-4">
                        <span className="min-w-0">
                          <span className="block truncate font-mono text-[12px] font-medium text-primary">{order.purchaseNo}</span>
                          <span className="mt-1 block truncate text-[12px] text-ink-soft">{order.supplierName || '未记录供应商'}</span>
                        </span>
                        <span className="text-[12px] text-ink-soft">{dateText(order.purchaseDate || order.createdAt)}</span>
                        <span className="text-[12px] text-ink-deep">{order.totalQuantity} 台 · {money(order.totalAmount)}</span>
                        <ArrowRight className="hidden h-3.5 w-3.5 text-ink-soft sm:block" />
                      </Link>
                    </li>
                  ))}
                </ul>
                {stats.pendingOrderCount > pendingOrders.length && (
                  <Link href="/orders" className="block border-t border-line/60 px-5 py-3 text-[12px] font-medium text-primary hover:bg-white/50">
                    还有 {stats.pendingOrderCount - pendingOrders.length} 张采购单待处理
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <section className="glass p-5" aria-label="本期经营表现">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-ink-deep">经营表现</h2>
            <p className="mt-1 text-[12px] text-ink-soft">
              {payload.period.dateFrom && payload.period.dateTo
                ? `${payload.period.dateFrom} 至 ${payload.period.dateTo} · ${payload.period.label}`
                : '选择统计周期查看销售表现'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="dashboard-period">统计周期</label>
            <select
              id="dashboard-period"
              value={period}
              onChange={(event) => changePeriod(event.target.value as DashboardPeriodKey)}
              className="h-9 rounded-lg border border-line bg-white px-3 text-[12px] text-ink-deep"
            >
              <option value="last7Days">近 7 天</option>
              <option value="thisMonth">本月</option>
              <option value="lastMonth">上月</option>
              <option value="custom">自选日期</option>
            </select>
            {period === 'custom' && (
              <>
                <label className="sr-only" htmlFor="dashboard-date-from">开始日期</label>
                <input
                  id="dashboard-date-from"
                  type="date"
                  value={customFrom}
                  onChange={(event) => {
                    setCustomFrom(event.target.value);
                    setAppliedCustom(null);
                  }}
                  className="h-9 rounded-lg border border-line bg-white px-2 text-[12px] text-ink-deep"
                />
                <span className="text-[12px] text-ink-soft">至</span>
                <label className="sr-only" htmlFor="dashboard-date-to">结束日期</label>
                <input
                  id="dashboard-date-to"
                  type="date"
                  value={customTo}
                  onChange={(event) => {
                    setCustomTo(event.target.value);
                    setAppliedCustom(null);
                  }}
                  className="h-9 rounded-lg border border-line bg-white px-2 text-[12px] text-ink-deep"
                />
                <button type="button" onClick={applyCustomPeriod} className="btn-secondary h-9 px-3 text-[12px]">
                  应用
                </button>
              </>
            )}
          </div>
        </div>

        {periodError && <p className="mt-3 text-[12px] text-danger" role="alert">{periodError}</p>}

        <dl className="mt-5 grid grid-cols-1 divide-y divide-line/70 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <div className="py-4 sm:py-1 sm:pr-5">
            <dt className="text-[12px] text-ink-soft">出库毛利（估算）</dt>
            <dd className="mt-2 font-mono text-3xl font-bold text-ink-deep">{money(stats.salesProfit)}</dd>
            <p className="mt-2 text-[11px] text-ink-soft">销售额减出库成本，未扣退款及其他费用</p>
          </div>
          <div className="py-4 sm:px-5 sm:py-1">
            <dt className="text-[12px] text-ink-soft">销售额</dt>
            <dd className="mt-2 font-mono text-2xl font-semibold text-ink-deep">{money(stats.salesAmount)}</dd>
          </div>
          <div className="py-4 sm:pl-5 sm:py-1">
            <dt className="text-[12px] text-ink-soft">有效销售台数</dt>
            <dd className="mt-2 font-mono text-2xl font-semibold text-ink-deep">{stats.salesQuantity}</dd>
          </div>
        </dl>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3">
          <p className="text-[11px] text-ink-soft">撤销记录和换货重复交付不计入；退款及平台费用未扣除</p>
          <Link href="/sales/records" className="inline-flex items-center gap-1 text-[12px] font-medium text-primary">
            查看销售记录 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </section>

      {canViewInventory && (
        <section className="glass p-5" aria-label="当前库存摘要">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-ink-deep">当前库存</h2>
              <p className="mt-1 text-[12px] text-ink-soft">在库数量与采购成本快照</p>
            </div>
            <Link href={inventoryListHref(inventoryQuery)} className="inline-flex items-center gap-1 text-[12px] font-medium text-primary">
              查看库存清单{destination && ` · ${destinationLabels[destination]}`} <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <dl className="mt-4 grid grid-cols-2 divide-x divide-line/70">
            <div className="pr-4">
              <dt className="flex items-center gap-2 text-[12px] text-ink-soft"><Warehouse className="h-4 w-4" />在库机器</dt>
              <dd className="mt-2 font-mono text-2xl font-semibold text-ink-deep">{stats.inStock}</dd>
            </div>
            <div className="pl-4">
              <dt className="flex items-center gap-2 text-[12px] text-ink-soft"><CircleDollarSign className="h-4 w-4" />在库台账成本</dt>
              <dd className="mt-2 font-mono text-2xl font-semibold text-ink-deep">{money(stats.inStockCost)}</dd>
            </div>
          </dl>
        </section>
      )}

    </div>
  );
}
