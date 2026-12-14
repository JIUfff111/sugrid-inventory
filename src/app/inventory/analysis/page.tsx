'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Download, RefreshCw } from 'lucide-react';
import { useWorkspace } from '@/components/WorkspaceContext';
import { formatProductName } from '@/lib/product-name';
import { destinationLabels } from '@/lib/inventory-destinations';
import { csvCell } from '@/lib/inventory-export';
import {
  attentionFilters, groupId, groupLabels, summarizeCosts,
  type AnalysisData, type AnalysisItem, type Dimension,
} from '@/lib/inventory-analysis';
import { BUSINESS_OPTIONS, readInventoryListQuery } from '../inventoryListQuery';

const filterLabels: Record<string, string> = {
  brand: '品牌', model: '型号', inboundFrom: '入库自', inboundTo: '入库至', productType: '类型',
  cpu: 'CPU', ram: '内存', storage: '硬盘', gpu: '显卡', screen: '屏幕', color: '颜色',
  snContains: 'SN 包含', itemNumberContains: '编号包含', remarks: '备注', touchScreen: '触屏',
};
const groupSize = 6;
const detailSize = 20;
type Drill = { label: string; matches: (row: AnalysisItem) => boolean };
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });

function scopeDescription(query: string, data: AnalysisData) {
  const params = new URLSearchParams(query);
  const { status, business, search, configSearch, inventoryId } = readInventoryListQuery(params);
  return [
    data.warehouseName || '全部授权仓库', destinationLabels[status],
    search && `机器 ${search}`, configSearch && `配置 ${configSearch}`, inventoryId && '指定机器',
    data.statusNames.join(' 或 '), business && BUSINESS_OPTIONS.find(item => item.value === business)?.label,
    ...Object.entries(filterLabels).map(([key, label]) => {
      const value = params.get(key);
      if (!value) return '';
      if (key === 'touchScreen') return value === '1' ? '触屏' : '非触屏';
      return `${label} ${value}`;
    }),
  ].filter(Boolean).join(' / ');
}

function exportDetails(items: AnalysisItem[]) {
  const header = ['SN / IMEI', '编号', '品牌', '型号', '年份', '归属仓', '去向', '自定义状态', '采购价', '供应商',
    '首次入库日期', '首次入库距今（天）', '连续在仓（天）', '租赁到期日', '逾期未还'];
  const rows = items.map(item => [
    item.sn, item.itemNumber, item.brand, item.model, item.year, item.warehouseName,
    destinationLabels[item.destination], item.customStatusName, item.purchasePrice, item.supplierName,
    item.inboundDays === null ? '待核实' : item.inboundDate, item.inboundDays ?? '待核实', item.destination === 'current_stock' ? item.daysInWarehouse ?? '待核实' : '',
    item.destination === 'renting' ? item.dueDate || '待核实' : '', item.overdue ? '是' : '',
  ]);
  const csv = [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `库存分析-${items.length}台.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function InventoryAnalysisPage() {
  const { searchParams } = useWorkspace();
  const params = new URLSearchParams(searchParams);
  if (!params.has('status')) params.set('status', readInventoryListQuery(params).status);
  const returnHref = `/inventory?${params}`;
  params.delete('scrollTop');
  const query = params.toString();
  return <AnalysisWorkspace key={query} query={query} returnHref={returnHref} />;
}

function AnalysisWorkspace({ query, returnHref }: { query: string; returnHref: string }) {
  const { active } = useWorkspace();
  const [data, setData] = useState<AnalysisData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [dimension, setDimension] = useState<Dimension>('byModel');
  const [sort, setSort] = useState<'cost' | 'count'>('cost');
  const [groupPage, setGroupPage] = useState(1);
  const [detailPage, setDetailPage] = useState(1);
  const [drill, setDrill] = useState<Drill | null>(null);
  const header = useRef<HTMLHeadingElement>(null);
  const returnPosition = useRef<{ top: number; origin: string } | null>(null);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError('');
      try {
        const response = await fetch(`/api/inventory/analysis?${query}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error?.message || '加载库存分析失败');
        if (!controller.signal.aborted) setData(result.data);
      } catch (reason) {
        if (controller.signal.aborted) return;
        setData(null);
        setError(reason instanceof Error ? reason.message : '加载库存分析失败');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [active, query, reloadKey]);

  const groups = useMemo(() => [...(data?.[dimension] || [])].sort((a, b) => b[sort] - a[sort]), [data, dimension, sort]);
  const items = useMemo(() => {
    if (!data) return [];
    return drill ? data.details.filter(drill.matches) : data.details;
  }, [data, drill]);
  const attention = useMemo(() => Object.values(attentionFilters).map(filter => ({
    filter, ...summarizeCosts(data?.details.filter(filter.matches) || []),
  })), [data]);
  const summary = useMemo(() => summarizeCosts(items), [items]);
  const totalPages = Math.max(1, drill ? Math.ceil(items.length / detailSize) : Math.ceil(groups.length / groupSize));
  const page = Math.min(totalPages, drill ? detailPage : groupPage);
  const start = (page - 1) * (drill ? detailSize : groupSize);
  const groupCost = dimension === 'byAge'
    ? data?.byDestination.find(place => place.id === 'current_stock')?.cost || 0 : summary.totalCost;

  function showDetails(next: Drill, origin: string) {
    const container = header.current?.closest('[data-workspace-id="inventory-analysis"]');
    returnPosition.current = { top: container?.scrollTop || 0, origin };
    setDetailPage(1);
    setDrill(next);
  }

  useLayoutEffect(() => {
    const container = header.current?.closest('[data-workspace-id="inventory-analysis"]');
    const restore = returnPosition.current;
    if (!container || !restore) return;
    if (drill) {
      container.scrollTop = 0;
      header.current?.focus({ preventScroll: true });
    } else {
      container.scrollTop = restore.top;
      container.querySelector<HTMLElement>(`[data-origin="${restore.origin}"]`)?.focus({ preventScroll: true });
      returnPosition.current = null;
    }
  }, [drill]);

  return (
    <div className="mx-auto min-w-0 max-w-[1400px] space-y-3 text-[13px] text-ink-deep">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          {drill ? <button className="inline-flex items-center gap-1 text-primary" onClick={() => setDrill(null)}><ArrowLeft size={14} />返回分析</button>
            : <Link className="inline-flex items-center gap-1 text-primary" href={returnHref} scroll={false}><ArrowLeft size={14} />返回库存清单</Link>}
          <h1 ref={header} tabIndex={-1} className="mt-1 text-xl font-bold [overflow-wrap:anywhere]">{drill ? `${drill.label} · 机器明细` : '库存分析'}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setReloadKey(value => value + 1)} disabled={loading} className="btn-ghost inline-flex items-center gap-1.5"><RefreshCw size={15} className={loading ? 'animate-spin' : ''} />刷新</button>
          <button onClick={() => exportDetails(items)} disabled={loading || !items.length} className="btn-primary inline-flex items-center gap-1.5"><Download size={15} />导出明细</button>
        </div>
      </header>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {!data && loading && <p role="status">正在加载库存分析…</p>}
      {data && <>
        <section className="glass px-4 py-3" aria-label="分析范围" aria-busy={loading}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-ink-soft [overflow-wrap:anywhere]">{scopeDescription(query, data)}</p>
            {!drill && !!items.length && <button className="inline-flex items-center gap-1 text-primary" data-origin="all" onClick={() => showDetails({ label: '全部匹配', matches: () => true }, 'all')}>查看匹配清单<ChevronRight size={15} /></button>}
          </div>
          <dl className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(140px,100%),1fr))] gap-3 text-xs text-ink-soft [&_dd]:mt-1 [&_dd]:text-lg [&_dd]:font-semibold [&_dd]:text-ink-deep [&_dd]:tabular-nums [&_dd]:[overflow-wrap:anywhere]">
            <div><dt>匹配数量</dt><dd>{summary.total} 台</dd></div>
            <div><dt>采购成本合计</dt><dd>{money.format(summary.totalCost)}</dd></div>
            <div><dt>平均采购价</dt><dd>{items.length ? money.format(summary.averageCost) : '—'}</dd></div>
          </dl>
          {!drill && attention.some(row => row.total) && <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 border-t border-line/70 pt-3">
            {attention.map(({ filter, total, totalCost }, index) => total > 0 && (
              <button key={filter.label} data-origin={`attention-${index}`} className="text-primary hover:underline" onClick={() => showDetails(filter, `attention-${index}`)}>
                {filter.label} · {total} 台 · {money.format(totalCost)} ›
              </button>
            ))}
          </div>}
        </section>
        <section className="glass overflow-hidden" aria-label={drill ? '机器明细' : '采购成本分组'}>
          {!drill && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-2.5">
            <label className="flex items-center gap-2">分组
              <select className="field w-auto py-1.5 text-[13px]" value={dimension} onChange={event => { setDimension(event.target.value as Dimension); setGroupPage(1); }}>
                {Object.entries(groupLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select>
            </label>
            {dimension === 'byAge' && <span className="text-xs text-ink-soft">仅统计当前在库，按在库采购成本计算占比</span>}
            <div className="flex gap-1 rounded-lg bg-line/40 p-1" role="group" aria-label="降序排列">
              {(['cost', 'count'] as const).map(key => <button key={key} aria-pressed={sort === key} className="rounded-md px-2 py-1 text-ink-soft aria-pressed:bg-white aria-pressed:text-primary aria-pressed:shadow-sm" onClick={() => { setSort(key); setGroupPage(1); }}>
                {key === 'cost' ? '采购成本' : '台数'} ↓
              </button>)}
            </div>
          </div>}
          {!(drill ? items.length : groups.length) ? <p className="p-8 text-center text-ink-soft">{!drill && dimension === 'byAge' ? '当前筛选范围内没有在库机器' : '没有匹配的机器'}</p>
            : drill ? <DetailsTable rows={items.slice(start, start + detailSize)} /> : (
              <div className="overflow-x-auto">
                <table className="data-table w-full tabular-nums [&_th:not(:first-child)]:text-right! max-sm:[&_th]:px-2! max-sm:[&_td]:px-2!">
                  <thead><tr><th>{groupLabels[dimension]}</th><th>台数</th><th className="hidden md:table-cell">平均采购价</th><th>采购成本</th><th className="hidden lg:table-cell">金额占比</th></tr></thead>
                  <tbody>{groups.slice(start, start + groupSize).map((group, index) => {
                    const share = groupCost ? group.cost / groupCost * 100 : 0;
                    const origin = `group-${start + index}`;
                    return <tr key={group.id}>
                      <td><button className="text-left font-medium text-primary [overflow-wrap:anywhere] hover:underline" data-origin={origin} onClick={() => showDetails({
                        label: group.name, matches: row => groupId(row, dimension) === group.id,
                      }, origin)}>{group.name} ›</button></td>
                      <td className="text-right">{group.count}</td>
                      <td className="hidden text-right md:table-cell">{money.format(Math.round(group.cost * 100 / group.count) / 100)}</td>
                      <td className="text-right font-medium">{money.format(group.cost)}<small className="block text-ink-soft lg:hidden">占 {share.toFixed(1)}%</small></td>
                      <td className="hidden lg:table-cell"><div className="flex items-center justify-end gap-2">
                        <span aria-hidden="true" className="h-1.5 w-20 overflow-hidden rounded-full bg-line/70"><span className="block h-full rounded-full bg-primary" style={{ width: `${share}%` }} /></span>
                        <span className="w-14 text-right">{share.toFixed(1)}%</span>
                      </div></td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            )}
          {totalPages > 1 && <nav aria-label="结果分页" className="flex flex-wrap items-center justify-end gap-3 border-t border-line/70 px-4 py-2.5">
            <span className="mr-auto text-ink-soft" aria-live="polite">共 {drill ? `${items.length} 台` : `${groups.length} 组`} · {page} / {totalPages} 页</span>
            <button className="btn-ghost" disabled={page === 1} onClick={() => drill ? setDetailPage(page - 1) : setGroupPage(page - 1)}>上一页</button>
            <button className="btn-ghost" disabled={page === totalPages} onClick={() => drill ? setDetailPage(page + 1) : setGroupPage(page + 1)}>下一页</button>
          </nav>}
        </section>
      </>}
    </div>
  );
}

function DetailsTable({ rows }: { rows: AnalysisItem[] }) {
  const days = (value: number | null) => value === null ? '待核实' : `${value} 天`;
  return <div className="overflow-x-auto">
    <table className="data-table w-full tabular-nums [&_small]:block [&_small]:text-ink-soft [&_td]:[overflow-wrap:anywhere] max-sm:[&_th]:px-2! max-sm:[&_td]:px-2!">
      <thead><tr><th>机器 / SN</th><th>去向及状态</th><th className="hidden lg:table-cell">归属仓 / 供应商</th><th className="hidden lg:table-cell">首次入库距今 / 连续在仓</th><th className="text-right!">采购价</th></tr></thead>
      <tbody>{rows.map(item => <tr key={item.id}>
        <td className="[overflow-wrap:anywhere]">{formatProductName(item)}<small>{[item.itemNumber, item.sn].filter(Boolean).join(' · ')}</small>
          <span className="lg:hidden"><small>{item.warehouseName} · {item.supplierName || '未填写供应商'}</small>
            <small>首次入库 {item.inboundDays === null ? '待核实' : `${item.inboundDate} · 距今 ${days(item.inboundDays)}`}</small>
            {item.destination === 'current_stock' && <small>连续在仓 {days(item.daysInWarehouse)}</small>}
          </span></td>
        <td>{destinationLabels[item.destination]}<small>{item.customStatusName}</small>
          {item.destination === 'renting' && <span className={`block text-xs ${item.overdue ? 'text-danger' : 'text-ink-soft'}`}>{item.overdue ? '逾期未还' : '到期日'} {item.dueDate || '待核实'}</span>}</td>
        <td className="hidden lg:table-cell">{item.warehouseName || '—'}<small>{item.supplierName || '未填写供应商'}</small></td>
        <td className="hidden lg:table-cell">{days(item.inboundDays)} / {item.destination === 'current_stock' ? days(item.daysInWarehouse) : '—'}<small>{item.inboundDays !== null && item.inboundDate}</small></td>
        <td className="whitespace-nowrap text-right">{money.format(item.purchasePrice)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}
