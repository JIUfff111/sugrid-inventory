/**
 * 采购订单页面
 * 路径: /orders
 */
'use client';

import { useCallback, useRef, useState, useEffect } from 'react';
import { Plus, Search, Package, FileText, ArrowLeft, Pencil, Trash2, RefreshCw, CheckCircle2, Check, X, Shuffle, AlertTriangle, ChevronDown, ChevronUp, ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { inventoryMachineHref } from '../inventory/inventoryListQuery';
import SKUSelector, { SelectedConfig } from '@/components/SKUSelector';
import CustomSelect from '@/components/CustomSelect';
import BatchInput from '@/components/BatchInput';
import BusinessDialog from '@/components/BusinessDialog';
import ConfirmDialog from '@/components/ConfirmDialog';
import Toast from '@/components/Toast';
import { useInventoryLabelPrinter } from '@/components/InventoryLabelPrint';
import { useWorkspaceDirty } from '@/components/WorkspaceContext';
import { formatProductName } from '@/lib/product-name';
import { filterPurchaseMachines, purchaseMachineFocusTerm } from '@/lib/purchase-order-view';
import { formatCPUDisplay, formatGPUDisplay, formatScreenDisplay, requiresComputerSpecs, SKU_PRODUCT_TYPES } from '@/lib/sku-display';
import { COMMON_RAM_OPTIONS, COMMON_STORAGE_OPTIONS } from '@/lib/hardware-options';
import { generateInternalSN } from '@/lib/internal-sn';

interface PurchaseOrderMatchedItem {
  id: string;
  sn: string;
  itemNumber: string;
  productType: string;
  brand: string;
  model: string;
  color: string;
  matchKind: 'sn' | 'itemNumber' | 'model';
}

interface PurchaseOrder {
  id: string;
  purchaseNo: string;
  supplierOrderNo: string;
  supplierName: string;
  purchaseDate: string;
  purchasedBy: string;
  purchasedByName?: string | null;
  warehouseId?: string | null;
  warehouseName?: string | null;
  remark?: string | null;
  totalAmount: number;
  totalQuantity: number;
  isInbounded: number;
  createdAt: string;
  itemCount?: number;
  machineSummary?: Array<{ productType: string; brand: string; model: string; count: number }>;
  machineGroupCount?: number;
  matchedItems?: PurchaseOrderMatchedItem[];
  matchedItemCount?: number;
}

interface PurchaseOrderMachineDetail {
  id: string;
  productType: string;
  brand: string;
  model: string;
  year?: number | null;
  cpu: string;
  ram: string;
  gpu: string | null;
  storage: string;
  screen: string;
  color: string | null;
  touchScreen?: boolean;
  sn: string;
  itemNumber: string;
  purchasePrice: number;
  remark: string | null;
  skuRemark: string | null;
  inventoryId?: string | null;
  inventoryStatus?: string | null;
  inventoryWarehouseName?: string | null;
}

interface PurchaseOrderDetail extends PurchaseOrder {
  items: PurchaseOrderMachineDetail[];
}

interface PurchaseOrderSummary {
  orderCount: number;
  machineCount: number;
  totalAmount: number;
  draftCount: number;
}

interface MachineItem {
  id: string;
  skuId?: string;
  manualSkuId?: string;
  productType: string;
  brand: string;
  model: string;
  year?: number;
  cpu: string;
  ram: string;
  gpu: string;
  storage: string;
  screen: string;
  color: string;
  touchScreen?: boolean; // 可选：用户可以不选择
  sn: string;
  itemNumber?: string;
  purchasePrice: number;
  remark: string;
  skuRemark?: string; // SKU 补充信息
}

type MachinePayload = Omit<MachineItem, 'id'>;
type SupplierOption = { id: string; supplierName: string };
type WarehouseOption = { id: string; name: string; status: string; isDefault: number | boolean };
type BatchPresetConfig = Omit<MachinePayload, 'sn' | 'purchasePrice' | 'remark'>;
type PurchaseSnConflictReason = {
  source: 'batch_duplicate' | 'inventory' | 'purchase_draft';
  message: string;
  recordId?: string;
  purchaseNo?: string;
  status?: string;
  conflictingItemIndex?: number;
  conflictingItemId?: string;
};
type PurchaseSnConflict = {
  itemIndex: number;
  machineItemId: string;
  sn: string;
  reasons: PurchaseSnConflictReason[];
};

function localDateInput() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function PurchaseInfoField({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg bg-paper/65 px-3 py-2.5">
      <dt className="text-[11px] text-ink-soft">{label}</dt>
      <dd className={`mt-1 break-words text-[13px] font-medium text-ink-deep ${mono ? 'font-mono' : ''}`}>{value || '未记录'}</dd>
    </div>
  );
}

function purchaseConfigSummary(item: PurchaseOrderMachineDetail) {
  if (item.productType === '手机') return [item.storage, item.color].filter(Boolean).join(' · ') || '手机规格未记录';
  if (!requiresComputerSpecs(item.productType)) {
    return item.gpu ? `显卡 ${formatGPUDisplay(item.gpu)}` : '显卡配置未记录';
  }
  return [
    formatCPUDisplay(item.cpu) && `CPU ${formatCPUDisplay(item.cpu)}`,
    item.ram && `内存 ${item.ram}`,
    item.storage && `硬盘 ${item.storage}`,
    formatGPUDisplay(item.gpu) && `显卡 ${formatGPUDisplay(item.gpu)}`,
    formatScreenDisplay(item.screen) && `屏幕 ${formatScreenDisplay(item.screen)}`,
    item.touchScreen === undefined ? '' : item.touchScreen ? '触屏' : '非触屏',
  ].filter(Boolean).join(' · ') || '配置未记录';
}

export default function OrdersPage() {
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [summary, setSummary] = useState<PurchaseOrderSummary | null>(null);
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState('desc');
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false);
  const listRequestId = useRef(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');
  const [purchaseDateFrom, setPurchaseDateFrom] = useState('');
  const [purchaseDateTo, setPurchaseDateTo] = useState('');
  const [amountMin, setAmountMin] = useState('');
  const [amountMax, setAmountMax] = useState('');
  const [isCreating, setIsCreating] = useState(false); // 是否处于新增/编辑模式
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [deleteOrderId, setDeleteOrderId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [viewingOrderId, setViewingOrderId] = useState<string | null>(null);
  const [viewingOrder, setViewingOrder] = useState<PurchaseOrderDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailMachineSearch, setDetailMachineSearch] = useState('');
  const [focusedPurchaseItemId, setFocusedPurchaseItemId] = useState<string | null>(null);
  const [expandedPurchaseItemIds, setExpandedPurchaseItemIds] = useState<Set<string>>(() => new Set());
  const detailRequestId = useRef(0);
  const [orderToast, setOrderToast] = useState<{ show: boolean; type: 'success' | 'error'; message: string }>({ show: false, type: 'success', message: '' });
  const [pendingPrintIds, setPendingPrintIds] = useState<string[]>([]);
  const [printPromptOpen, setPrintPromptOpen] = useState(false);
  const [printError, setPrintError] = useState('');
  const { printLabels, printing, printPortal } = useInventoryLabelPrinter();

  const openOrderDetail = async (id: string, matchedItem?: PurchaseOrderMatchedItem) => {
    const requestId = ++detailRequestId.current;
    setViewingOrderId(id);
    setViewingOrder(null);
    setExpandedPurchaseItemIds(new Set());
    setFocusedPurchaseItemId(matchedItem?.id || null);
    setDetailMachineSearch(matchedItem ? purchaseMachineFocusTerm(matchedItem) : '');
    setDetailLoading(true);
    setDetailError('');
    try {
      const response = await fetch(`/api/purchase-orders?id=${encodeURIComponent(id)}`);
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error?.message || '加载采购单详情失败');
      if (detailRequestId.current === requestId) setViewingOrder(result.data as PurchaseOrderDetail);
    } catch (error) {
      if (detailRequestId.current === requestId) {
        setDetailError(error instanceof Error ? error.message : '加载采购单详情失败，请重试');
      }
    } finally {
      if (detailRequestId.current === requestId) setDetailLoading(false);
    }
  };

  const closeOrderDetail = () => {
    detailRequestId.current += 1;
    setViewingOrderId(null);
    setViewingOrder(null);
    setExpandedPurchaseItemIds(new Set());
    setFocusedPurchaseItemId(null);
    setDetailMachineSearch('');
    setDetailLoading(false);
    setDetailError('');
  };

  const visibleDetailItems = filterPurchaseMachines(viewingOrder?.items || [], detailMachineSearch);

  const printInboundLabels = async () => {
    setPrintPromptOpen(false);
    setPrintError('');
    try {
      await printLabels(pendingPrintIds);
      setPendingPrintIds([]);
    } catch (error) {
      setPrintError(error instanceof Error ? error.message : '打开打印失败，请重试');
    }
  };

  const loadOrders = useCallback(async () => {
    const requestId = ++listRequestId.current;
    try {
      setLoading(true);
      setListError('');
      const params = new URLSearchParams({ page: String(page), pageSize: '20', sortBy, sortDir: sortOrder });
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter) params.set('isInbounded', statusFilter);
      if (supplierFilter) params.set('supplierId', supplierFilter);
      if (purchaseDateFrom) params.set('purchaseDateFrom', purchaseDateFrom);
      if (purchaseDateTo) params.set('purchaseDateTo', purchaseDateTo);
      if (amountMin.trim()) params.set('amountMin', amountMin.trim());
      if (amountMax.trim()) params.set('amountMax', amountMax.trim());
      const response = await fetch(`/api/purchase-orders?${params.toString()}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error?.message || '加载采购单失败');
      if (listRequestId.current !== requestId) return;
      const nextPageCount = Number(result.data.totalPages || 0);
      if (nextPageCount > 0 && page > nextPageCount) {
        setPage(nextPageCount);
        return;
      }
      setOrders(result.data.items || []);
      setTotal(Number(result.data.total || 0));
      setTotalPages(nextPageCount);
      setSummary(result.data.summary || null);
    } catch (error) {
      if (listRequestId.current !== requestId) return;
      setOrders([]);
      setTotal(0);
      setTotalPages(0);
      setSummary(null);
      setListError(error instanceof Error ? error.message : '加载采购单失败，请重试');
    } finally {
      if (listRequestId.current === requestId) setLoading(false);
    }
  }, [page, sortBy, sortOrder, search, statusFilter, supplierFilter, purchaseDateFrom, purchaseDateTo, amountMin, amountMax]);

  useEffect(() => {
    let cancelled = false;
    const loadSuppliers = async () => {
      try {
        const response = await fetch('/api/suppliers?page=1&pageSize=100&status=active');
        const result = await response.json();
        if (response.ok && result.success && !cancelled) {
          setSuppliers((result.data.items || []) as SupplierOption[]);
        }
      } catch (error) {
        console.error('加载供应商筛选项失败:', error);
      }
    };
    void loadSuppliers();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (isCreating) return;
    const timer = window.setTimeout(() => { void loadOrders(); }, 250);
    return () => {
      window.clearTimeout(timer);
      listRequestId.current += 1;
    };
  }, [isCreating, loadOrders]);

  // 新增采购单
  const handleAddOrder = () => {
    setEditingOrderId(null);
    setIsCreating(true);
  };

  const handleEditOrder = (id: string) => {
    setEditingOrderId(id);
    setIsCreating(true);
  };

  // 取消新增
  const handleCancelCreate = () => {
    setShowCancelConfirm(true);
  };

  // 确认取消
  const confirmCancel = () => {
    setShowCancelConfirm(false);
    setIsCreating(false);
    setEditingOrderId(null);
  };

  const handleDeleteOrder = async (id: string) => {
    setDeleteOrderId(id);
  };

  const confirmDeleteOrder = async () => {
    if (!deleteOrderId || deleteBusy) return;
    try {
      setDeleteBusy(true);
      const response = await fetch(`/api/purchase-orders?id=${encodeURIComponent(deleteOrderId)}`, { method: 'DELETE' });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error?.message || '删除失败');
      setOrderToast({ show: true, type: 'success', message: '采购草稿已删除' });
      setDeleteOrderId(null);
      await loadOrders();
    } catch (error) {
      setOrderToast({ show: true, type: 'error', message: error instanceof Error ? error.message : '删除失败，请重试' });
    } finally {
      setDeleteBusy(false);
    }
  };

  const clearFilters = () => {
    setPage(1);
    setSearch('');
    setStatusFilter('');
    setSupplierFilter('');
    setPurchaseDateFrom('');
    setPurchaseDateTo('');
    setAmountMin('');
    setAmountMax('');
  };

  const hasOrderFilters = Boolean(
    search.trim() || statusFilter || supplierFilter || purchaseDateFrom || purchaseDateTo || amountMin || amountMax
  );

  // 如果处于新增模式，显示表单
  if (isCreating) {
    return (
      <>
        <div className="max-w-[1400px] mx-auto">
          <PurchaseOrderForm
            onCancel={handleCancelCreate}
            orderId={editingOrderId}
            onSuccess={(result) => {
              setIsCreating(false);
              setEditingOrderId(null);
              if (result.inventoryIds.length > 0) {
                setPendingPrintIds(result.inventoryIds);
                setPrintPromptOpen(true);
              }
            }}
          />
        </div>
        
        {/* 取消确认对话框 */}
        <ConfirmDialog
          isOpen={showCancelConfirm}
          title="确认返回"
          message="确定要返回列表吗？未保存的数据将丢失。"
          confirmText="确定返回"
          cancelText="继续编辑"
          onConfirm={confirmCancel}
          onCancel={() => setShowCancelConfirm(false)}
          danger={true}
        />
      </>
    );
  }

  // 否则显示列表
  return (
    <div className="max-w-[1400px] mx-auto">
      {printPortal}
      <ConfirmDialog
        isOpen={printPromptOpen}
        title="入库成功，是否打印标签？"
        message={`本次已入库 ${pendingPrintIds.length} 台机器，使用默认标签模板打印。`}
        confirmText="确认打印"
        cancelText="暂不打印"
        onConfirm={() => { void printInboundLabels(); }}
        onCancel={() => { setPrintPromptOpen(false); }}
      />
      <ConfirmDialog
        isOpen={Boolean(deleteOrderId)}
        title="删除采购草稿"
        message="确定删除这个采购草稿吗？已入库的采购单不能删除。"
        confirmText={deleteBusy ? '正在删除…' : '删除草稿'}
        cancelText="取消"
        onConfirm={() => { void confirmDeleteOrder(); }}
        onCancel={() => { if (!deleteBusy) setDeleteOrderId(null); }}
        danger
      />
      <Toast isOpen={orderToast.show} type={orderToast.type} message={orderToast.message} onClose={() => setOrderToast({ show: false, type: 'success', message: '' })} />
      {viewingOrderId && (
        <BusinessDialog
          title={viewingOrder ? `采购单详情 · ${viewingOrder.purchaseNo}` : '采购单详情'}
          description={viewingOrder ? `${viewingOrder.supplierName || '未记录供应商'} · ${viewingOrder.purchaseDate || '未记录采购日期'}` : '查看采购单信息和逐台机器明细'}
          onClose={closeOrderDetail}
          size="wide"
          placement="side"
          footer={
            <>
              {viewingOrder && !viewingOrder.isInbounded && (
                <button
                  type="button"
                  onClick={() => {
                    const orderId = viewingOrder.id;
                    closeOrderDetail();
                    handleEditOrder(orderId);
                  }}
                  className="btn-primary"
                >
                  <Pencil className="mr-1.5 inline h-4 w-4" />继续编辑草稿
                </button>
              )}
              <button type="button" onClick={closeOrderDetail} className="btn-secondary">关闭</button>
            </>
          }
        >
          {detailLoading ? (
            <div role="status" className="flex min-h-48 items-center justify-center gap-2 text-[13px] text-ink-soft">
              <RefreshCw aria-hidden className="h-4 w-4 animate-spin" />正在加载采购明细…
            </div>
          ) : detailError ? (
            <div role="alert" className="rounded-xl border border-danger/20 bg-danger/5 p-4 text-[13px] text-danger">
              <p>{detailError}</p>
              <button type="button" onClick={() => { void openOrderDetail(viewingOrderId); }} className="mt-3 rounded-lg border border-danger/20 bg-white px-3 py-1.5 font-medium transition hover:bg-danger/5">
                重试加载
              </button>
            </div>
          ) : viewingOrder ? (
            <div className="space-y-5 motion-safe:animate-fade-in">
              <section aria-label="采购单汇总" className="grid grid-cols-3 gap-2 sm:gap-3">
                <div className="rounded-xl border border-line/70 bg-white/75 p-3">
                  <p className="text-[11px] text-ink-soft">入库状态</p>
                  <p className={`mt-1.5 inline-flex rounded-full px-2 py-1 text-[11px] font-medium ${viewingOrder.isInbounded ? 'bg-success/10 text-success' : 'bg-warning/10 text-warning'}`}>
                    {viewingOrder.isInbounded ? '已入库' : '草稿，未入库'}
                  </p>
                </div>
                <div className="rounded-xl border border-line/70 bg-white/75 p-3">
                  <p className="text-[11px] text-ink-soft">机器数量</p>
                  <p className="mt-1.5 text-lg font-semibold text-ink-deep">{viewingOrder.totalQuantity || viewingOrder.items.length}<span className="ml-1 text-xs font-normal text-ink-soft">台</span></p>
                </div>
                <div className="rounded-xl border border-primary/15 bg-primary/5 p-3">
                  <p className="text-[11px] text-ink-soft">采购总额</p>
                  <p className="mt-1.5 truncate font-mono text-[15px] font-semibold text-ink-deep">¥{Number(viewingOrder.totalAmount || 0).toFixed(2)}</p>
                </div>
              </section>

              <section className="rounded-xl border border-line/70 bg-white/55 p-3 sm:p-4">
                <div className="mb-3 flex items-center gap-2">
                  <FileText aria-hidden className="h-4 w-4 text-primary" />
                  <h3 className="text-[13px] font-semibold text-ink-deep">采购单信息</h3>
                </div>
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <PurchaseInfoField label="采购单号" value={viewingOrder.purchaseNo} mono />
                  <PurchaseInfoField label="供应商" value={viewingOrder.supplierName} />
                  <PurchaseInfoField label="供应商采购单号" value={viewingOrder.supplierOrderNo || ''} mono />
                  <PurchaseInfoField label="采购日期" value={viewingOrder.purchaseDate || ''} />
                  <PurchaseInfoField label="采购经手人" value={viewingOrder.purchasedByName || viewingOrder.purchasedBy || ''} />
                  <PurchaseInfoField label="入库仓库" value={viewingOrder.warehouseName || viewingOrder.warehouseId || ''} />
                </dl>
                <div className="mt-2 rounded-lg border border-line/60 bg-paper/45 px-3 py-2.5">
                  <p className="text-[11px] text-ink-soft">采购单备注</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-5 text-ink-deep">{viewingOrder.remark || '无采购单备注'}</p>
                </div>
              </section>

              <section>
                <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <h3 className="text-[13px] font-semibold text-ink-deep">机器采购明细</h3>
                    <p className="mt-0.5 text-[11px] text-ink-soft">按 SN、编号或型号定位机器，再展开查看完整配置和备注</p>
                  </div>
                  <span className="rounded-full bg-paper px-2.5 py-1 text-[11px] text-ink-soft">
                    {detailMachineSearch.trim() ? `匹配 ${visibleDetailItems.length} / ${viewingOrder.items.length} 台` : `共 ${viewingOrder.items.length} 台`}
                  </span>
                </div>
                {viewingOrder.items.length > 0 && (
                  <div className="relative mb-3">
                    <Search aria-hidden className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
                    <input
                      type="search"
                      aria-label="在本单机器中搜索"
                      placeholder="在本单按 SN、编号、品牌、型号或配置搜索"
                      value={detailMachineSearch}
                      onChange={(event) => { setDetailMachineSearch(event.target.value); setFocusedPurchaseItemId(null); }}
                      className="w-full rounded-lg border border-line bg-white py-2.5 pl-10 pr-3 text-[12px] text-ink-deep outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                )}
                {viewingOrder.items.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line bg-white/45 px-4 py-8 text-center text-[13px] text-ink-soft">这张采购单没有可显示的机器明细</div>
                ) : visibleDetailItems.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line bg-white/45 px-4 py-8 text-center text-[13px] text-ink-soft">
                    <p>本单没有匹配的机器</p>
                    <button type="button" onClick={() => setDetailMachineSearch('')} className="mt-2 text-primary hover:underline">查看全部机器</button>
                  </div>
                ) : (
                  <ol className="space-y-2">
                    {visibleDetailItems.map((item) => {
                      const index = viewingOrder.items.indexOf(item);
                      const expanded = expandedPurchaseItemIds.has(item.id);
                      const focused = focusedPurchaseItemId === item.id;
                      const computerFields = [
                        ['CPU', formatCPUDisplay(item.cpu) || '未填写'],
                        ['内存', item.ram || '未填写'],
                        ['硬盘', item.storage || '未填写'],
                        ['显卡', formatGPUDisplay(item.gpu) || '未填写'],
                        ['屏幕', formatScreenDisplay(item.screen) || '未填写'],
                        ['触屏', item.touchScreen === undefined ? '未记录' : item.touchScreen ? '是' : '否'],
                      ];
                      return (
                        <li key={item.id} className={`rounded-xl border bg-white/75 p-3 sm:p-4 ${focused ? 'border-primary bg-primary/5 ring-2 ring-primary/10' : 'border-line/70'}`}>
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="mb-1 flex flex-wrap items-center gap-2">
                                <span className="text-[11px] text-ink-soft">第 {index + 1} 台</span>
                                <span className="rounded-md bg-primary/8 px-2 py-0.5 text-[10px] font-medium text-primary">{item.productType || '未记录类型'}</span>
                                {focused && <span className="rounded-md bg-primary px-2 py-0.5 text-[10px] font-medium text-white">搜索命中</span>}
                              </div>
                              <h4 className="break-words text-[14px] font-semibold text-ink-deep">{formatProductName(item)}</h4>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              <div className="text-right">
                                <p className="text-[10px] text-ink-soft">单台采购价</p>
                                <p className="mt-0.5 font-mono text-[15px] font-semibold text-ink-deep">¥{Number(item.purchasePrice || 0).toFixed(2)}</p>
                              </div>
                              <button
                                type="button"
                                aria-expanded={expanded}
                                aria-controls={expanded ? `purchase-item-detail-${item.id}` : undefined}
                                onClick={() => setExpandedPurchaseItemIds(current => {
                                  const next = new Set(current);
                                  if (next.has(item.id)) next.delete(item.id);
                                  else next.add(item.id);
                                  return next;
                                })}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium text-primary transition hover:bg-primary/8"
                              >
                                {expanded ? <ChevronUp aria-hidden className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden className="h-3.5 w-3.5" />}
                                {expanded ? '收起详情' : '完整信息'}
                              </button>
                            </div>
                          </div>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <span className="max-w-full break-all rounded-md bg-paper px-2 py-1 font-mono text-[11px] text-ink-deep">SN {item.sn || '未记录'}</span>
                            {item.itemNumber && <span className="max-w-full break-all rounded-md bg-paper px-2 py-1 font-mono text-[11px] text-ink-deep">编号 {item.itemNumber}</span>}
                            {item.inventoryId && (
                              <Link href={inventoryMachineHref(item.inventoryId)} className="rounded-md bg-success/10 px-2 py-1 text-[11px] font-medium text-success hover:underline">
                                查看库存记录{item.inventoryWarehouseName ? ` · ${item.inventoryWarehouseName}` : ''}
                              </Link>
                            )}
                          </div>
                          <p className="mt-2 break-words text-[11px] leading-5 text-ink-soft">{purchaseConfigSummary(item)}</p>
                          {expanded && (
                            <div id={`purchase-item-detail-${item.id}`} className="mt-3 border-t border-line/60 pt-3 motion-safe:animate-fade-in">
                              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                {item.productType === '手机'
                                  ? [['存储容量', item.storage || '未填写'], ['颜色', item.color || '未填写']].map(([label, value]) => <PurchaseInfoField key={label} label={label} value={value} />)
                                  : requiresComputerSpecs(item.productType)
                                    ? computerFields.map(([label, value]) => <PurchaseInfoField key={label} label={label} value={value} />)
                                    : item.gpu && <PurchaseInfoField label="显卡型号" value={formatGPUDisplay(item.gpu)} />}
                              </dl>
                              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                <div className="rounded-lg border border-line/60 bg-paper/45 px-3 py-2.5">
                                  <p className="text-[11px] text-ink-soft">机器备注</p>
                                  <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-5 text-ink-deep">{item.remark || '无单台备注'}</p>
                                </div>
                                <div className="rounded-lg border border-line/60 bg-paper/45 px-3 py-2.5">
                                  <p className="text-[11px] text-ink-soft">SKU 补充信息</p>
                                  <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-5 text-ink-deep">{item.skuRemark || '无补充信息'}</p>
                                </div>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>
            </div>
          ) : null}
        </BusinessDialog>
      )}
      {(printing || printError || pendingPrintIds.length > 0) && !printPromptOpen && (
        <div role="status" className={`mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-[13px] ${printError ? 'border-danger/20 bg-danger/5 text-danger' : 'border-primary/20 bg-primary/5 text-ink-soft'}`}>
          <span>{printing ? '正在准备标签并打开打印窗口…' : printError || `入库成功，可打印本次 ${pendingPrintIds.length} 张标签`}</span>
          {!printing && <button type="button" onClick={() => { void printInboundLabels(); }} className="btn-ghost !py-1.5">{printError ? '重试打印' : '打印标签'}</button>}
        </div>
      )}
      {/* 页面标题 */}
      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-wide text-ink-deep mb-2">
          采购订单
        </h1>
        <p className="text-[13px] text-ink-soft">
          查看采购金额、机器构成与入库状态；按机器 SN、编号或型号反查采购单
        </p>
      </header>

      {/* 操作栏 */}
      <div className="sticky top-2 z-20 glass p-4 mb-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-xl">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-soft" />
            <input
              type="search"
              aria-label="搜索采购单或机器"
              placeholder="采购单号、供应商、机器 SN／编号／型号"
              value={search}
              onChange={(event) => { setPage(1); setSearch(event.target.value); }}
              className="w-full pl-10 pr-4 py-2.5 bg-white/60 border border-line rounded-lg text-[13px]
                       placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20
                       focus:border-primary transition-all"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadOrders()}
            disabled={loading}
            className="p-2.5 text-ink-soft hover:text-primary hover:bg-white/60 border border-line/70 rounded-lg transition-all disabled:opacity-50"
            title="刷新"
            aria-label="刷新采购订单"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={handleAddOrder}
            className="flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-lg
                     text-[13px] font-medium hover:bg-primary-hover transition-all ripple-hover
                     shadow-sm hover:shadow-md"
          >
            <Plus className="w-4 h-4" />
            新增采购单
          </button>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-5">
          <label className="block">
            <span className="block mb-1.5 text-[11px] text-ink-soft">状态</span>
            <CustomSelect
              value={statusFilter}
              onChange={(value) => { setPage(1); setStatusFilter(value); }}
              options={[
                { value: '', label: '全部状态' },
                { value: '0', label: '草稿' },
                { value: '1', label: '已入库' },
              ]}
              placeholder="全部状态"
            />
          </label>
          <label className="block">
            <span className="block mb-1.5 text-[11px] text-ink-soft">供应商</span>
            <CustomSelect
              value={supplierFilter}
              onChange={(value) => { setPage(1); setSupplierFilter(value); }}
              options={[
                { value: '', label: '全部供应商' },
                ...suppliers.map((supplier) => ({ value: supplier.id, label: supplier.supplierName })),
              ]}
              placeholder="全部供应商"
              searchable
            />
          </label>
          <label className="block">
            <span className="block mb-1.5 text-[11px] text-ink-soft">采购日期起</span>
            <input
              type="date"
              value={purchaseDateFrom}
              onChange={(event) => { setPage(1); setPurchaseDateFrom(event.target.value); }}
              className="w-full min-w-0 px-3 py-[11px] bg-white/60 border border-line rounded-lg text-[12px]
                       focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
            />
          </label>
          <label className="block">
            <span className="block mb-1.5 text-[11px] text-ink-soft">采购日期止</span>
            <input
              type="date"
              value={purchaseDateTo}
              onChange={(event) => { setPage(1); setPurchaseDateTo(event.target.value); }}
              className="w-full min-w-0 px-3 py-[11px] bg-white/60 border border-line rounded-lg text-[12px]
                       focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
            />
          </label>
          <div className="flex items-end gap-2">
            <button
              type="button"
              aria-expanded={advancedFiltersOpen}
              onClick={() => setAdvancedFiltersOpen((open) => !open)}
              className="flex min-h-10 items-center gap-1 rounded-lg border border-line bg-white/60 px-3 text-[12px] text-ink-soft transition hover:text-primary"
            >
              {advancedFiltersOpen ? <ChevronUp aria-hidden className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden className="h-3.5 w-3.5" />}
              金额筛选{amountMin || amountMax ? ' · 已设置' : ''}
            </button>
            {hasOrderFilters && (
              <button type="button" onClick={clearFilters} className="min-h-10 whitespace-nowrap px-2 text-[12px] text-primary hover:underline">
                清空条件
              </button>
            )}
          </div>
        </div>
        {advancedFiltersOpen && (
          <div className="mt-3 grid grid-cols-2 gap-3 border-t border-line/60 pt-3 sm:max-w-md">
          <label className="block">
            <span className="block mb-1.5 text-[11px] text-ink-soft">最低金额</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={amountMin}
              onChange={(event) => { setPage(1); setAmountMin(event.target.value); }}
              placeholder="不限"
              className="w-full min-w-0 px-3 py-[11px] bg-white/60 border border-line rounded-lg text-[12px]
                       placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
            />
          </label>
            <label className="block">
              <span className="block mb-1.5 text-[11px] text-ink-soft">最高金额</span>
              <input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={amountMax}
                onChange={(event) => { setPage(1); setAmountMax(event.target.value); }}
                placeholder="不限"
                className="w-full min-w-0 px-3 py-[11px] bg-white/60 border border-line rounded-lg text-[12px]
                         placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
              />
            </label>
          </div>
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[13px] font-semibold text-ink-deep">采购记录 · {total} 张</p>
          {summary && (
            <p className="mt-1 text-[11px] text-ink-soft">
              涉及 {summary.machineCount} 台机器 · 采购总额 ¥{Number(summary.totalAmount || 0).toFixed(2)}
              {summary.draftCount > 0 ? ` · ${summary.draftCount} 张草稿` : ''}
            </p>
          )}
        </div>
        <label className="w-52">
          <span className="mb-1 block text-[11px] text-ink-soft">排序</span>
          <CustomSelect
            value={`${sortBy}:${sortOrder}`}
            onChange={(value) => {
              const [nextBy, nextOrder] = value.split(':');
              setPage(1);
              setSortBy(nextBy);
              setSortOrder(nextOrder);
            }}
            options={[
              { value: 'createdAt:desc', label: '最近创建' },
              { value: 'purchaseDate:desc', label: '采购日期：近到远' },
              { value: 'purchaseDate:asc', label: '采购日期：远到近' },
              { value: 'totalAmount:desc', label: '金额：高到低' },
              { value: 'totalAmount:asc', label: '金额：低到高' },
              { value: 'totalQuantity:desc', label: '数量：多到少' },
            ]}
          />
        </label>
      </div>
      <div className="glass overflow-hidden">
        {loading ? (
          <div role="status" className="p-12 text-center text-[13px] text-ink-soft">正在加载采购单…</div>
        ) : listError ? (
          <div role="alert" className="p-8 text-center text-[13px] text-danger">
            <p>采购单加载失败：{listError}</p>
            <button type="button" onClick={() => { void loadOrders(); }} className="mt-3 rounded-lg border border-danger/20 bg-white px-3 py-2 font-medium hover:bg-danger/5">重试加载</button>
          </div>
        ) : orders.length === 0 ? (
          <div className="p-12 text-center">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary-alpha-12 mb-4">
              <Package className="w-8 h-8 text-primary" />
            </div>
            <p className="text-ink-soft text-[13px] mb-4">{hasOrderFilters ? '没有符合条件的采购单' : '暂无采购订单数据，点击右上角新增采购单'}</p>
            <p className="text-[12px] text-ink-soft/60">{hasOrderFilters ? '请调整 SN／编号／型号或其他筛选条件' : '等待准备入库的采购单会显示在这里'}</p>
            {hasOrderFilters && <button type="button" onClick={clearFilters} className="mt-3 text-[12px] font-medium text-primary hover:underline">清空筛选条件</button>}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] text-left">
              <thead className="border-b border-line bg-paper/60">
                <tr className="text-[12px] text-ink-soft">
                  <th className="w-[23%] px-4 py-3 font-medium">采购单与供应商</th>
                  <th className="w-[32%] px-4 py-3 font-medium">机器构成与匹配结果</th>
                  <th className="w-[23%] px-4 py-3 font-medium">金额与采购信息</th>
                  <th className="w-[9%] px-4 py-3 font-medium">状态</th>
                  <th className="w-[13%] px-4 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {orders.map((order) => (
                  <tr key={order.id} className="align-top text-[12px] text-ink hover:bg-white/50">
                    <td className="px-4 py-4">
                      <button
                        type="button"
                        onClick={() => { void openOrderDetail(order.id); }}
                        aria-label={`查看采购单 ${order.purchaseNo} 详情`}
                        className="rounded-sm text-left font-mono text-[13px] font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                      >
                        {order.purchaseNo}
                      </button>
                      <p className="mt-1 break-words font-medium text-ink-deep">{order.supplierName || '未记录供应商'}</p>
                      {order.supplierOrderNo && <p className="mt-1 break-all text-[11px] text-ink-soft">供应商单号 {order.supplierOrderNo}</p>}
                    </td>
                    <td className="px-4 py-4">
                      <p className="font-semibold text-ink-deep">{order.totalQuantity || order.itemCount || 0} 台机器</p>
                      {(order.matchedItems?.length || 0) > 0 && (
                        <div className="mt-2 space-y-1.5 rounded-lg border border-primary/15 bg-primary/5 p-2">
                          <p className="text-[10px] font-medium text-primary">
                            匹配 {order.matchedItemCount || order.matchedItems?.length} 台机器
                          </p>
                          {order.matchedItems?.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => { void openOrderDetail(order.id, item); }}
                              className="block w-full rounded-md bg-white/75 px-2 py-1.5 text-left text-[11px] text-primary hover:bg-white hover:underline"
                              title="在采购明细中定位这台机器"
                            >
                              <span className="font-medium">{item.brand} {item.model}</span>
                              {item.color && <span className="ml-2">颜色 {item.color}</span>}
                              {item.sn && <span className="ml-2 break-all font-mono">SN {item.sn}</span>}
                              {item.itemNumber && <span className="ml-2 break-all font-mono">编号 {item.itemNumber}</span>}
                            </button>
                          ))}
                          {(order.matchedItemCount || 0) > (order.matchedItems?.length || 0) && (
                            <p className="text-[10px] text-ink-soft">另有 {(order.matchedItemCount || 0) - (order.matchedItems?.length || 0)} 台匹配，打开明细可继续查找</p>
                          )}
                        </div>
                      )}
                      <div className="mt-2 space-y-1 text-[11px] text-ink-soft">
                        {(order.machineSummary || []).map((group, index) => (
                          <p key={`${group.productType}-${group.brand}-${group.model}-${index}`} className="break-words">
                            {group.brand} {group.model || group.productType} <span className="font-medium text-ink-deep">× {group.count}</span>
                          </p>
                        ))}
                        {(order.machineGroupCount || 0) > (order.machineSummary?.length || 0) && (
                          <p>另有 {(order.machineGroupCount || 0) - (order.machineSummary?.length || 0)} 种机型</p>
                        )}
                        {!order.machineSummary?.length && <p>机器构成未记录</p>}
                      </div>
                    </td>
                    <td className="px-4 py-4">
                      <p className="font-mono text-[15px] font-semibold text-ink-deep">¥{Number(order.totalAmount || 0).toFixed(2)}</p>
                      <p className="mt-2 text-ink-soft">采购日期 {order.purchaseDate || '未记录'}</p>
                      <p className="mt-1 text-ink-soft">经手人 {order.purchasedByName || order.purchasedBy || '未记录'}</p>
                      <p className="mt-1 text-ink-soft">仓库 {order.warehouseName || '未记录'}</p>
                    </td>
                    <td className="px-4 py-4">
                      <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] ${order.isInbounded ? 'bg-success/10 text-success' : 'bg-warning/10 text-warning'}`}>
                        {order.isInbounded ? <CheckCircle2 aria-hidden className="h-3 w-3" /> : null}
                        {order.isInbounded ? '已入库' : '草稿'}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex flex-col items-end gap-1">
                        <button type="button" onClick={() => { void openOrderDetail(order.id); }} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[12px] text-primary hover:bg-primary/10" aria-label={`查看采购单 ${order.purchaseNo} 详情`}>
                          <FileText aria-hidden className="h-3.5 w-3.5" />查看详情
                        </button>
                        {!order.isInbounded && (
                          <>
                            <button type="button" onClick={() => handleEditOrder(order.id)} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[12px] text-primary hover:bg-primary/10">
                              <Pencil aria-hidden className="h-3.5 w-3.5" />继续编辑
                            </button>
                            <button type="button" onClick={() => handleDeleteOrder(order.id)} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[12px] text-danger hover:bg-danger/10">
                              <Trash2 aria-hidden className="h-3.5 w-3.5" />删除草稿
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loading && !listError && totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 bg-white/40 px-4 py-3 text-[11px] text-ink-soft">
            <span>第 {(page - 1) * 20 + 1}–{Math.min(page * 20, total)} 条，共 {total} 条</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1} aria-label="上一页" className="rounded-lg border border-line bg-white p-1.5 text-ink-deep disabled:opacity-40"><ChevronLeft aria-hidden className="h-4 w-4" /></button>
              <span>第 {page} / {totalPages} 页</span>
              <button type="button" onClick={() => setPage((current) => Math.min(totalPages, current + 1))} disabled={page >= totalPages} aria-label="下一页" className="rounded-lg border border-line bg-white p-1.5 text-ink-deep disabled:opacity-40"><ChevronRight aria-hidden className="h-4 w-4" /></button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 采购单表单组件（内嵌在页面中）
 */
interface PurchaseOrderFormProps {
  onCancel: () => void;
  orderId: string | null;
  onSuccess: (result: { inventoryIds: string[] }) => void;
}

function PurchaseOrderForm({ onCancel, orderId, onSuccess }: PurchaseOrderFormProps) {
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [warehousesLoaded, setWarehousesLoaded] = useState(false);
  const [formData, setFormData] = useState({
    supplierId: '',
    warehouseId: 'warehouse_main',
    supplierOrderNo: '',
    purchaseDate: localDateInput(),
    purchasedBy: '当前用户',
    remark: ''
  });
  const [machineItems, setMachineItems] = useState<MachineItem[]>([]);
  const [baseline, setBaseline] = useState(() => JSON.stringify({ formData, machineItems }));
  const loadedOrder = useRef<string | null>(null);
  const [showInboundConfirm, setShowInboundConfirm] = useState(false);
  const submitLock = useRef(false);
  const [showSKUSelector, setShowSKUSelector] = useState(false);
  const [showManualSKUSelector, setShowManualSKUSelector] = useState(false);
  const [manualSKUStartInCustomMode, setManualSKUStartInCustomMode] = useState(false);
  const [showBatchInput, setShowBatchInput] = useState(false);
  const [batchPresetConfig, setBatchPresetConfig] = useState<BatchPresetConfig | null>(null); // 批量输入的预设配置
  const [editingMachineId, setEditingMachineId] = useState<string | null>(null);
  const [editingMachineDraft, setEditingMachineDraft] = useState<MachineItem | null>(null);
  const [snConflicts, setSnConflicts] = useState<PurchaseSnConflict[]>([]);
  const [snConflictReviewOpen, setSnConflictReviewOpen] = useState(false);
  const editingMachineStorageRequired = Boolean(editingMachineDraft && (
    editingMachineDraft.productType === '手机' ||
    (requiresComputerSpecs(editingMachineDraft.productType) && !editingMachineDraft.skuId && !editingMachineDraft.manualSkuId)
  ));
  const [saving, setSaving] = useState(false); // 保存中状态
  useWorkspaceDirty(JSON.stringify({ formData, machineItems }) !== baseline || showSKUSelector || showManualSKUSelector || showBatchInput || editingMachineDraft !== null);
  const [toast, setToast] = useState<{ show: boolean; type: 'success' | 'error' | 'warning' | 'info'; message: string }>({
    show: false,
    type: 'success',
    message: ''
  });

  useEffect(() => {
    if (!orderId || loadedOrder.current === orderId) return;
    const controller = new AbortController();
    const loadOrder = async () => {
      try {
        const response = await fetch(`/api/purchase-orders?id=${encodeURIComponent(orderId)}`, { signal: controller.signal });
        const result = await response.json();
        if (!result.success) throw new Error(result.error?.message || '加载采购单失败');
        if (controller.signal.aborted) return;
        const order = result.data;
        const loadedForm = {
          supplierId: order.supplierId || '',
          warehouseId: order.warehouseId || 'warehouse_main',
          supplierOrderNo: order.supplierOrderNo || '',
          purchaseDate: order.purchaseDate || localDateInput(),
          purchasedBy: order.purchasedBy || '当前用户',
          remark: order.remark || '',
        };
        const loadedItems = (order.items || []).map((item: MachineItem, index: number) => ({
          ...item,
          id: item.id || `loaded_${index}_${Date.now()}`,
          skuId: item.skuId || undefined,
          manualSkuId: item.manualSkuId || undefined,
          productType: item.productType || '笔记本电脑',
          brand: item.brand || '',
          model: item.model || '',
          year: item.year === null || item.year === undefined ? undefined : Number(item.year),
          cpu: item.cpu || '',
          ram: item.ram || '',
          gpu: item.gpu || '',
          storage: item.storage || '',
          screen: item.screen || '',
          color: item.color || '',
          touchScreen: item.touchScreen,
          sn: item.sn || '',
          itemNumber: item.itemNumber || '',
          purchasePrice: Number(item.purchasePrice) || 0,
          remark: item.remark || '',
          skuRemark: item.skuRemark || '',
        }));
        loadedOrder.current = orderId;
        setFormData(loadedForm);
        setMachineItems(loadedItems);
        setBaseline(JSON.stringify({ formData: loadedForm, machineItems: loadedItems }));
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error('加载采购单详情失败:', error);
        setToast({ show: true, type: 'error', message: '加载采购单失败，请返回重试' });
      }
    };
    loadOrder();
    return () => controller.abort();
  }, [orderId]);

  // 加载供应商列表
  useEffect(() => {
    let cancelled = false;
    const loadSuppliers = async () => {
      try {
        const response = await fetch('/api/suppliers?pageSize=100&status=active');
        const result = await response.json();
        if (result.success && !cancelled) setSuppliers((result.data.items || []) as SupplierOption[]);
      } catch (error) {
        console.error('加载供应商失败:', error);
      }
    };
    void loadSuppliers();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadWarehouses = async () => {
      try {
        const response = await fetch('/api/warehouses');
        const result = await response.json();
        if (cancelled) return;
        setWarehousesLoaded(true);
        if (!response.ok || !result.success) return;
        setWarehouses((result.data || []).filter((warehouse: WarehouseOption) => warehouse.status === 'active') as WarehouseOption[]);
      } catch (error) {
        if (!cancelled) setWarehousesLoaded(true);
        console.error('加载入库仓库失败:', error);
      }
    };
    void loadWarehouses();
    return () => { cancelled = true; };
  }, []);

  // 处理 SKU 选择完成 - 单台录入（现在包含 SN 和价格）
  const handleSKUSelectorComplete = (config: SelectedConfig, mode: 'close' | 'continue') => {
    const isManualSKU = config.sku.catalogSource === 'manual';
    const newItem: MachineItem = {
      id: 'temp_' + Date.now(),
      skuId: isManualSKU ? undefined : config.sku.id,
      manualSkuId: isManualSKU ? config.sku.id : undefined,
      productType: config.sku.productType,
      brand: config.sku.brand,
      model: config.sku.model,
      year: (config.sku as SelectedConfig['sku'] & { year?: number | null }).year ?? undefined,
      cpu: config.cpu,
      ram: config.ram,
      gpu: config.gpu,
      storage: config.storage,
      screen: config.screen,
      color: config.color,
      touchScreen: config.touchScreen,
      sn: config.sn || '',
      itemNumber: config.itemNumber || '',
      purchasePrice: config.purchasePrice || 0,
      remark: config.machineRemark || '',
      skuRemark: config.skuRemark // SKU 补充信息
    };
    
    setMachineItems((currentItems) => [...currentItems, newItem]);
    if (mode === 'close') {
      if (isManualSKU) setShowManualSKUSelector(false);
      else setShowSKUSelector(false);
    }
  };

  // 处理 SKU 选择完成 - 批量录入
  const handleSKUBatchSelect = (config: SelectedConfig) => {
    const isManualSKU = config.sku.catalogSource === 'manual';
    // 关闭 SKU 选择器，保存配置，打开批量输入
    setShowSKUSelector(false);
    setShowManualSKUSelector(false);
    setBatchPresetConfig({
      skuId: isManualSKU ? undefined : config.sku.id,
      manualSkuId: isManualSKU ? config.sku.id : undefined,
      productType: config.sku.productType,
      brand: config.sku.brand,
      model: config.sku.model,
      year: (config.sku as SelectedConfig['sku'] & { year?: number | null }).year ?? undefined,
      cpu: config.cpu,
      ram: config.ram,
      gpu: config.gpu,
      storage: config.storage,
      screen: config.screen,
      color: config.color,
      touchScreen: config.touchScreen,
      skuRemark: config.skuRemark
    });
    setShowBatchInput(true);
  };

  // 处理批量录入完成
  const handleBatchInputComplete = (machines: MachinePayload[], mode: 'close' | 'continue') => {
    const newItems: MachineItem[] = machines.map(machine => ({
      id: 'temp_' + Date.now() + '_' + Math.random(),
      ...machine
    }));
    
    setMachineItems((current) => [...current, ...newItems]);
    if (mode === 'close') {
      setShowBatchInput(false);
      setBatchPresetConfig(null);
    }
  };

  // 删除机器
  const handleRemoveMachine = (id: string) => {
    const remainingItems = machineItems.filter(item => item.id !== id);
    setMachineItems(remainingItems);
    reconcileSnConflictsAfterRemove(remainingItems, id);
    if (editingMachineId === id) {
      setEditingMachineId(null);
      setEditingMachineDraft(null);
    }
  };

  const handleEditMachine = (item: MachineItem) => {
    if (editingMachineId && editingMachineId !== item.id) return;
    setEditingMachineId(item.id);
    setEditingMachineDraft({ ...item });
  };

  const handleCancelMachineEdit = () => {
    setEditingMachineId(null);
    setEditingMachineDraft(null);
  };

  const updateEditingMachineDraft = <K extends keyof MachineItem>(field: K, value: MachineItem[K]) => {
    setEditingMachineDraft((draft) => draft ? { ...draft, [field]: value } : draft);
  };

  const setReconciledSnConflicts = (conflicts: PurchaseSnConflict[]) => {
    setSnConflicts(conflicts);
    if (conflicts.length === 0) setSnConflictReviewOpen(false);
  };

  const reconcileSnConflictsAfterSnChange = (items: MachineItem[], changedItemId: string) => {
    const conflictsById = new Map<string, PurchaseSnConflict>();
    snConflicts.forEach(conflict => {
      const itemIndex = items.findIndex(item => item.id === conflict.machineItemId);
      if (itemIndex < 0) return;
      const reasons = conflict.machineItemId === changedItemId
        ? []
        : conflict.reasons.filter(reason => reason.source !== 'batch_duplicate');
      if (reasons.length > 0) {
        conflictsById.set(conflict.machineItemId, {
          ...conflict,
          itemIndex,
          sn: items[itemIndex].sn,
          reasons,
        });
      }
    });

    const addBatchDuplicate = (itemIndex: number, conflictingItemIndex: number) => {
      const item = items[itemIndex];
      const conflictingItem = items[conflictingItemIndex];
      const conflict = conflictsById.get(item.id) || {
        itemIndex,
        machineItemId: item.id,
        sn: item.sn,
        reasons: [],
      };
      conflict.reasons.push({
        source: 'batch_duplicate',
        message: `与第 ${conflictingItemIndex + 1} 条明细重复`,
        conflictingItemIndex,
        conflictingItemId: conflictingItem.id,
      });
      conflictsById.set(item.id, conflict);
    };

    const firstIndexBySn = new Map<string, number>();
    items.forEach((item, itemIndex) => {
      const normalizedSn = item.sn.trim().toLowerCase();
      if (!normalizedSn) return;
      const firstIndex = firstIndexBySn.get(normalizedSn);
      if (firstIndex === undefined) {
        firstIndexBySn.set(normalizedSn, itemIndex);
        return;
      }
      addBatchDuplicate(firstIndex, itemIndex);
      addBatchDuplicate(itemIndex, firstIndex);
    });

    setReconciledSnConflicts([...conflictsById.values()].sort((a, b) => a.itemIndex - b.itemIndex));
  };

  const reconcileSnConflictsAfterRemove = (items: MachineItem[], removedItemId: string) => {
    // Rebuild batch duplicates after deletion while retaining database conflicts on surviving rows.
    reconcileSnConflictsAfterSnChange(items, removedItemId);
  };

  const locateSnConflict = (conflict: PurchaseSnConflict) => {
    setSnConflictReviewOpen(false);
    window.setTimeout(() => {
      const isEditingConflict = editingMachineId === conflict.machineItemId;
      const inputId = isEditingConflict
        ? `purchase-edit-sn-${conflict.machineItemId}`
        : `purchase-sn-${conflict.machineItemId}`;
      const row = document.getElementById(`purchase-item-${conflict.machineItemId}`);
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const input = document.getElementById(inputId) as HTMLInputElement | null;
      if (input) {
        input.focus();
        input.select();
        return;
      }
      setToast({ show: true, type: 'warning', message: '请先保存或取消当前明细编辑，再修改这台机器的 SN' });
    }, 80);
  };

  const generateMachineSN = (id: string, editing = false) => {
    const currentSN = editing ? editingMachineDraft?.sn : machineItems.find(item => item.id === id)?.sn;
    if (currentSN?.trim()) return;
    try {
      const sn = generateInternalSN(machineItems.map(item => item.sn));
      if (editing) setEditingMachineDraft(draft => draft && draft.id === id && !draft.sn.trim() ? { ...draft, sn } : draft);
      else setMachineItems(items => items.map(item => item.id === id && !item.sn.trim() ? { ...item, sn } : item));
    } catch (error) {
      setToast({ show: true, type: 'error', message: error instanceof Error ? error.message : '生成内部 SN 失败，请重试' });
    }
  };

  const handleSaveMachineEdit = () => {
    if (!editingMachineDraft) return;
    const computerSpecsRequired = requiresComputerSpecs(editingMachineDraft.productType);
    const isGraphicsCard = editingMachineDraft.productType === '显卡';
    const isPhone = editingMachineDraft.productType === '手机';
    const storageRequired = isPhone || (computerSpecsRequired && !editingMachineDraft.skuId && !editingMachineDraft.manualSkuId);
    if (
      !editingMachineDraft.productType.trim() ||
      !editingMachineDraft.brand.trim() ||
      !editingMachineDraft.model.trim() ||
      (computerSpecsRequired && (!editingMachineDraft.cpu.trim() || !editingMachineDraft.ram.trim())) ||
      (storageRequired && !editingMachineDraft.storage.trim()) ||
      (isPhone && !editingMachineDraft.color.trim()) ||
      (isGraphicsCard && !editingMachineDraft.gpu.trim())
    ) {
      setToast({ show: true, type: 'warning', message: storageRequired ? '请填写产品类型、品牌、型号、CPU、内存和硬盘' : computerSpecsRequired ? '请填写产品类型、品牌、型号、CPU 和内存' : isGraphicsCard ? '请填写产品类型、品牌、型号和显卡型号' : '请填写产品类型、品牌和型号' });
      return;
    }
    if (!Number.isFinite(editingMachineDraft.purchasePrice) || editingMachineDraft.purchasePrice < 0) {
      setToast({ show: true, type: 'warning', message: '采购价格格式不正确' });
      return;
    }

    const previousSn = machineItems.find(item => item.id === editingMachineDraft.id)?.sn || '';
    const snChanged = previousSn.trim() !== editingMachineDraft.sn.trim();
    const updatedItems = machineItems.map((item) => (
      item.id === editingMachineDraft.id ? {
        ...editingMachineDraft,
        ...(isGraphicsCard ? { cpu: '', ram: '', storage: '', screen: '', touchScreen: undefined } : {}),
        skuId: item.productType === editingMachineDraft.productType &&
          item.brand === editingMachineDraft.brand &&
          item.model === editingMachineDraft.model &&
          item.year === editingMachineDraft.year ? item.skuId : undefined,
      } : item
    ));
    setMachineItems(updatedItems);
    if (snChanged) reconcileSnConflictsAfterSnChange(updatedItems, editingMachineDraft.id);
    handleCancelMachineEdit();
  };

  const validateBeforeSubmit = (inbound: boolean) => {
    if (!formData.supplierId) return '请选择供应商';
    if (!warehousesLoaded) return '仓库信息正在加载，请稍后重试';
    if (warehouses.length === 0) return '当前没有启用的仓库，无法保存采购单';
    if (!warehouses.some((warehouse) => warehouse.id === formData.warehouseId)) return '请选择有效的入库仓库';
    if (!formData.purchaseDate) return '请选择采购时间';
    if (!formData.purchasedBy.trim()) return '请填写采购人';
    if (machineItems.length === 0) return '请至少添加一台机器';
    if (machineItems.some((item) => item.productType === '手机' && (!item.storage.trim() || !item.color.trim()))) return '请填写所有手机的容量和颜色';
    if (inbound) {
      if (machineItems.some((item) => !item.sn.trim())) return '请填写所有机器的 SN 序列号';
      if (machineItems.some((item) => !Number.isFinite(item.purchasePrice) || item.purchasePrice < 0 || (item.productType !== '显卡' && item.purchasePrice === 0))) return '请填写非显卡商品的采购价格；显卡可留空或填 0';
    }
    return null;
  };

  const submitOrder = async (action: 'draft' | 'inbound') => {
    if (submitLock.current) return;
    const validationError = validateBeforeSubmit(action === 'inbound');
    if (validationError) {
      setToast({ show: true, type: 'warning', message: validationError });
      return;
    }
    try {
      submitLock.current = true;
      setSaving(true);
      const response = await fetch('/api/purchase-orders', {
        method: orderId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: orderId || undefined,
          supplierId: formData.supplierId,
          warehouseId: formData.warehouseId,
          supplierOrderNo: formData.supplierOrderNo,
          purchaseDate: formData.purchaseDate,
          purchasedBy: formData.purchasedBy,
          remark: formData.remark,
          items: machineItems,
          status: action === 'inbound' ? 'completed' : 'draft',
          action,
        }),
      });
      const result = await response.json();
      if (!result.success) {
        const conflictDetails = result.error?.details;
        if (conflictDetails?.kind === 'sn_conflicts' && Array.isArray(conflictDetails.conflicts)) {
          const conflicts = conflictDetails.conflicts
            .filter((conflict: any) => Number.isInteger(conflict.itemIndex) && conflict.itemIndex >= 0 && conflict.itemIndex < machineItems.length)
            .map((conflict: any) => ({
              itemIndex: conflict.itemIndex as number,
              machineItemId: machineItems[conflict.itemIndex].id,
              sn: String(conflict.sn || machineItems[conflict.itemIndex].sn || ''),
              reasons: Array.isArray(conflict.reasons) ? conflict.reasons.map((reason: PurchaseSnConflictReason) => ({
                ...reason,
                conflictingItemId: reason.source === 'batch_duplicate' && reason.conflictingItemIndex !== undefined
                  ? machineItems[reason.conflictingItemIndex]?.id
                  : undefined,
              })) : [],
            }));
          if (conflicts.length > 0) {
            setSnConflicts(conflicts);
            setSnConflictReviewOpen(true);
            return;
          }
        }
        setToast({ show: true, type: 'error', message: result.error?.message || '保存失败' });
        return;
      }
      setSnConflicts([]);
      setSnConflictReviewOpen(false);
      setToast({ show: true, type: 'success', message: action === 'inbound' ? '入库成功' : '草稿保存成功' });
      const inventoryIds = Array.isArray(result.data?.inventoryIds)
        ? result.data.inventoryIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
      setBaseline(JSON.stringify({ formData, machineItems }));
      onSuccess({ inventoryIds });
    } catch (error) {
      console.error('保存采购单失败:', error);
      setToast({ show: true, type: 'error', message: '保存失败，请重试' });
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  const handleSaveDraft = () => submitOrder('draft');
  const handleConfirmInbound = () => {
    const validationError = validateBeforeSubmit(true);
    if (validationError) {
      setToast({ show: true, type: 'warning', message: validationError });
      return;
    }
    setShowInboundConfirm(true);
  };

  return (
    <>
      {/* 页面标题栏 */}
      <header className="mb-6">
        <div className="flex items-center gap-3">
          <button
            onClick={onCancel}
            className="p-2 hover:bg-paper rounded-lg transition-all ripple-hover"
          >
            <ArrowLeft className="w-5 h-5 text-ink" />
          </button>
          <div className="flex-1">
            <h1 className="text-xl font-bold tracking-wide text-ink-deep mb-1">
              {orderId ? '继续编辑采购单' : '新增采购单'}
            </h1>
            <p className="text-[13px] text-ink-soft">
              填写采购信息并添加机器明细
            </p>
          </div>
        </div>
      </header>

      {/* 表单内容 */}
      <div className="space-y-5">
        {/* 基础信息卡片 */}
        <div className="glass p-5 rounded-xl">
          <div className="flex items-center gap-2 mb-4">
            <FileText className="w-4 h-4 text-primary" />
            <h3 className="text-[15px] font-semibold text-ink-deep">基础信息</h3>
          </div>
          
          <div className="grid grid-cols-2 gap-4">
            {/* 供应商 */}
            <div>
              <label className="block text-[13px] font-medium text-ink-deep mb-2">
                供应商 <span className="text-danger">*</span>
              </label>
              <CustomSelect
                value={formData.supplierId}
                onChange={(value) => setFormData({ ...formData, supplierId: value })}
                options={suppliers.map(s => ({ value: s.id, label: s.supplierName }))}
                placeholder="请选择供应商"
                searchable
                required
              />
            </div>

            {/* 供应商采购单号 */}
            <div>
              <label className="block text-[13px] font-medium text-ink-deep mb-2">
                供应商采购单号 <span className="text-ink-soft font-normal">（选填）</span>
              </label>
              <input
                type="text"
                value={formData.supplierOrderNo}
                onChange={(e) => setFormData({ ...formData, supplierOrderNo: e.target.value })}
                placeholder="有供应商单号时填写"
                className="w-full px-4 py-2.5 bg-white/60 border border-line rounded-lg text-[13px]
                         placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 
                         focus:ring-primary/20 focus:border-primary transition-all"
              />
            </div>

            <div>
              <label className="mb-2 block text-[13px] font-medium text-ink-deep">
                入库仓库 <span className="text-danger">*</span>
              </label>
              <CustomSelect
                value={formData.warehouseId}
                onChange={(value) => setFormData({ ...formData, warehouseId: value })}
                options={warehouses.map((warehouse) => ({ value: warehouse.id, label: `${warehouse.name}${warehouse.isDefault ? '（默认总仓）' : ''}` }))}
                placeholder={warehousesLoaded ? '请选择入库仓库' : '正在加载仓库'}
                searchable
                disabled={!warehousesLoaded || warehouses.length === 0}
                required
              />
            </div>

            {/* 采购时间 */}
            <div>
              <label className="block text-[13px] font-medium text-ink-deep mb-2">
                采购时间 <span className="text-danger">*</span>
              </label>
              <input
                type="date"
                value={formData.purchaseDate}
                onChange={(e) => setFormData({ ...formData, purchaseDate: e.target.value })}
                className="w-full px-4 py-2.5 bg-white/60 border border-line rounded-lg text-[13px]
                         focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary 
                         transition-all"
                required
              />
            </div>

            {/* 采购人 */}
            <div>
              <label className="block text-[13px] font-medium text-ink-deep mb-2">
                采购人 <span className="text-danger">*</span>
              </label>
              <input
                type="text"
                value={formData.purchasedBy}
                onChange={(e) => setFormData({ ...formData, purchasedBy: e.target.value })}
                className="w-full px-4 py-2.5 bg-white/60 border border-line rounded-lg text-[13px]
                         focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary 
                         transition-all"
                required
              />
            </div>

            {/* 备注 */}
            <div className="col-span-2">
              <label className="block text-[13px] font-medium text-ink-deep mb-2">
                备注
              </label>
              <textarea
                value={formData.remark}
                onChange={(e) => setFormData({ ...formData, remark: e.target.value })}
                placeholder="请输入备注信息"
                rows={3}
                className="w-full px-4 py-2.5 bg-white/60 border border-line rounded-lg text-[13px]
                         placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 
                         focus:ring-primary/20 focus:border-primary transition-all resize-none"
              />
            </div>
          </div>
        </div>

        {/* PLACEHOLDER_FOR_MACHINE_LIST */}

        {/* 机器明细卡片 */}
        <div className="glass p-5 rounded-xl">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Package className="w-4 h-4 text-primary" />
              <h3 className="text-[15px] font-semibold text-ink-deep">机器明细</h3>
              <span className="text-[13px] text-ink-soft">
                ({machineItems.length} 台)
              </span>
            </div>
            
            {/* 添加机器按钮 */}
            <div className="flex gap-2">
              <button
                onClick={() => setShowSKUSelector(true)}
                className="flex items-center gap-2 px-3 py-1.5 bg-primary text-white rounded-lg 
                         text-[13px] font-medium hover:bg-primary-hover transition-all ripple-hover
                         shadow-sm"
              >
                <Plus className="w-4 h-4" />
                从 SKU 选择
              </button>
              <button
                onClick={() => { setManualSKUStartInCustomMode(false); setShowManualSKUSelector(true); }}
                className="flex items-center gap-2 px-3 py-1.5 border border-line rounded-lg 
                         text-[13px] font-medium hover:bg-white/60 transition-all ripple-hover"
              >
                从手工 SKU 库选择
              </button>
              <button
                onClick={() => { setManualSKUStartInCustomMode(true); setShowManualSKUSelector(true); }}
                className="flex items-center gap-2 px-3 py-1.5 border border-primary/25 rounded-lg
                         text-[13px] font-medium text-primary hover:bg-primary/5 transition-all ripple-hover"
              >
                手工自定义录入
              </button>
            </div>
          </div>

          {/* 机器列表 */}
          {machineItems.length === 0 ? (
            <div className="py-12 text-center">
              <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-primary-alpha-08 mb-3">
                <Package className="w-6 h-6 text-primary" />
              </div>
              <p className="text-[13px] text-ink-soft mb-2">
                暂未添加机器明细
              </p>
              <p className="text-[12px] text-ink-soft/60">
                点击上方按钮添加机器
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {machineItems.map((item, index) => (
                <div id={`purchase-item-${item.id}`} key={item.id} className={`bg-white/60 p-4 rounded-lg border ${snConflicts.some(conflict => conflict.machineItemId === item.id) ? 'border-danger/50 ring-1 ring-danger/20' : 'border-line'}`}>
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-primary text-white text-[11px] font-bold">
                          {index + 1}
                        </span>
                        <span className="text-[14px] font-semibold text-ink-deep">
                          {formatProductName(item)}
                          {item.skuRemark && (
                            <span className="text-ink-soft font-normal ml-2">({item.skuRemark})</span>
                          )}
                        </span>
                      </div>
                      <div className="text-[12px] text-ink-soft space-y-1">
                        {item.remark && <div className="line-clamp-2"><span className="font-medium text-ink-deep">机器备注：</span>{item.remark}</div>}
                        {item.productType === '显卡' ? (
                          <>
                            <div>显卡型号: {formatGPUDisplay(item.gpu) || '待填写'}</div>
                            {item.itemNumber && <div>编号：{item.itemNumber}</div>}
                          </>
                        ) : item.productType === '手机' ? (
                          <div>{[item.storage, item.color].filter(Boolean).join(' / ') || '容量和颜色待填写'}</div>
                        ) : <>
                          <div>{[formatCPUDisplay(item.cpu), item.ram, item.storage].filter(Boolean).join(' / ') || '配置未补充'}</div>
                          <div className="flex flex-wrap gap-2">
                            {item.screen && <span>屏幕: {formatScreenDisplay(item.screen)}</span>}
                            {item.gpu && <span>显卡: {formatGPUDisplay(item.gpu)}</span>}
                            {item.touchScreen !== undefined && (
                              <span>触屏: {item.touchScreen ? '是' : '否'}</span>
                            )}
                          </div>
                        </>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {editingMachineId === item.id ? (
                        <>
                          <button
                            type="button"
                            onClick={handleSaveMachineEdit}
                            className="p-1.5 text-success hover:bg-success/10 rounded-lg transition-all"
                            title="保存机器配置"
                          >
                            <Check className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={handleCancelMachineEdit}
                            className="p-1.5 text-ink-soft hover:bg-paper rounded-lg transition-all"
                            title="取消编辑"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleEditMachine(item)}
                          disabled={editingMachineId !== null}
                          className="p-1.5 text-primary hover:bg-primary/10 rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                          title="编辑机器配置"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveMachine(item.id)}
                        className="p-1.5 hover:bg-danger/10 rounded-lg transition-all text-danger"
                        title="删除"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {editingMachineId === item.id && editingMachineDraft ? (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                        {([
                          ['productType', '产品类型', '如：笔记本电脑'],
                          ['brand', '品牌', '如：ThinkPad'],
                          ['model', '型号', '如：T14 Gen3'],
                          ['cpu', 'CPU 处理器', '如：i5-1240P'],
                          ['ram', '内存', '选择或输入，如：16GB'],
                          ['gpu', '显卡', '选填'],
                          ['storage', '硬盘', '选填，选择或输入'],
                          ['screen', '屏幕分辨率', '选填'],
                          ['color', '颜色', '选择或输入颜色'],
                        ] as const).filter(([field]) => {
                          if (editingMachineDraft.productType === '手机') return ['productType', 'brand', 'model', 'storage', 'color'].includes(field);
                          if (field === 'color') return false;
                          return editingMachineDraft.productType !== '显卡' || !['cpu', 'ram', 'storage', 'screen', 'color'].some(hidden => hidden === field);
                        }).map(([field, label, placeholder]) => (
                          <label key={field} className="block">
                            <span className="block text-[12px] font-medium text-ink-deep mb-1.5">
                              {editingMachineDraft.productType === '显卡' && field === 'gpu' ? '显卡型号' : editingMachineDraft.productType === '手机' && field === 'storage' ? '存储容量' : label}{(field === 'productType' || field === 'brand' || field === 'model' || (editingMachineDraft.productType === '显卡' && field === 'gpu') || (requiresComputerSpecs(editingMachineDraft.productType) && ['cpu', 'ram'].includes(field)) || (field === 'storage' && editingMachineStorageRequired) || (editingMachineDraft.productType === '手机' && field === 'color')) && <span className="text-danger"> *</span>}
                            </span>
                            {field === 'productType' ? (
                              <CustomSelect
                                value={String(editingMachineDraft[field])}
                                onChange={(value) => updateEditingMachineDraft('productType', value)}
                                options={SKU_PRODUCT_TYPES.map((value) => ({ value, label: value }))}
                                aria-label="产品类型"
                              />
                            ) : <input
                              type="text"
                              list={editingMachineDraft.manualSkuId && field === 'ram' ? 'purchase-manual-sku-ram-options' : editingMachineDraft.manualSkuId && field === 'storage' ? 'purchase-manual-sku-storage-options' : undefined}
                              value={editingMachineDraft[field] as string}
                              onChange={(event) => updateEditingMachineDraft(field, event.target.value)}
                              placeholder={editingMachineDraft.productType === '显卡' && field === 'gpu' ? '如：RTX 4060' : placeholder}
                              readOnly={Boolean(editingMachineDraft.manualSkuId && ['productType', 'brand', 'model'].includes(field))}
                              required={field === 'brand' || field === 'model' || (editingMachineDraft.productType === '显卡' && field === 'gpu') || (requiresComputerSpecs(editingMachineDraft.productType) && ['cpu', 'ram'].includes(field)) || (field === 'storage' && editingMachineStorageRequired) || (editingMachineDraft.productType === '手机' && field === 'color')}
                              className="w-full px-3 py-2 bg-white border border-line rounded-lg text-[13px] placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                            />}
                            {editingMachineDraft.manualSkuId && field === 'ram' && <datalist id="purchase-manual-sku-ram-options">{COMMON_RAM_OPTIONS.map(option => <option key={option} value={option} />)}</datalist>}
                            {editingMachineDraft.manualSkuId && field === 'storage' && <datalist id="purchase-manual-sku-storage-options">{COMMON_STORAGE_OPTIONS.map(option => <option key={option} value={option} />)}</datalist>}
                          </label>
                        ))}
                        <label className="block">
                          <span className="block text-[12px] font-medium text-ink-deep mb-1.5">型号年份</span>
                          <input
                            type="number"
                            min="1980"
                            max="2100"
                            value={editingMachineDraft.year || ''}
                            onChange={(event) => updateEditingMachineDraft('year', event.target.value ? Number(event.target.value) : undefined)}
                            readOnly={Boolean(editingMachineDraft.manualSkuId)}
                            placeholder="如：2020（可选）"
                            className="w-full px-3 py-2 bg-white border border-line rounded-lg text-[13px] placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                          />
                        </label>
                      </div>
                      {editingMachineDraft.manualSkuId && <p className="text-[11px] text-ink-soft">品牌、型号与年份由独立手工 SKU 库管理；如需修改，请到手工 SKU 库更新档案。</p>}

                      {requiresComputerSpecs(editingMachineDraft.productType) && <div>
                        <span className="block text-[12px] font-medium text-ink-deep mb-1.5">触屏</span>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => updateEditingMachineDraft('touchScreen', editingMachineDraft.touchScreen === false ? undefined : false)}
                            className={`px-3 py-2 rounded-lg text-[12px] font-medium transition-all ${editingMachineDraft.touchScreen === false ? 'bg-primary text-white' : 'glass hover:bg-white/60'}`}
                          >
                            {editingMachineDraft.touchScreen === false && <Check className="w-3.5 h-3.5 inline mr-1" />}
                            非触屏
                          </button>
                          <button
                            type="button"
                            onClick={() => updateEditingMachineDraft('touchScreen', editingMachineDraft.touchScreen === true ? undefined : true)}
                            className={`px-3 py-2 rounded-lg text-[12px] font-medium transition-all ${editingMachineDraft.touchScreen === true ? 'bg-primary text-white' : 'glass hover:bg-white/60'}`}
                          >
                            {editingMachineDraft.touchScreen === true && <Check className="w-3.5 h-3.5 inline mr-1" />}
                            触屏
                          </button>
                          <span className="self-center text-[11px] text-ink-soft">可不选</span>
                        </div>
                      </div>}

                      <div className="grid grid-cols-2 gap-3">
                        <div className="block">
                          <div className="mb-1.5 flex items-center justify-between gap-2"><label htmlFor={`purchase-edit-sn-${item.id}`} className="text-[12px] font-medium text-ink-deep">SN 序列号</label><button type="button" onClick={() => generateMachineSN(item.id, true)} disabled={Boolean(editingMachineDraft.sn.trim())} className="inline-flex items-center gap-1 text-[11px] text-primary transition-transform hover:scale-[1.03] disabled:cursor-not-allowed disabled:opacity-40" title={editingMachineDraft.sn.trim() ? '清空已填写的 SN 后再生成' : '生成内部 SN'}><Shuffle className="h-3.5 w-3.5" />生成内部 SN</button></div>
                          <input
                            id={`purchase-edit-sn-${item.id}`}
                            type="text"
                            value={editingMachineDraft.sn}
                            onChange={(event) => updateEditingMachineDraft('sn', event.target.value)}
                            placeholder="请输入 SN"
                            aria-invalid={snConflicts.some(conflict => conflict.machineItemId === item.id) || undefined}
                            className={`w-full px-3 py-2 bg-white border rounded-lg text-[13px] placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all ${snConflicts.some(conflict => conflict.machineItemId === item.id) ? 'border-danger' : 'border-line'}`}
                          />
                        </div>
                        {editingMachineDraft.productType === '显卡' && <label className="block">
                          <span className="block text-[12px] font-medium text-ink-deep mb-1.5">编号 <span className="text-ink-soft">（选填）</span></span>
                          <input type="text" maxLength={120} value={editingMachineDraft.itemNumber || ''} onChange={event => updateEditingMachineDraft('itemNumber', event.target.value)} placeholder="选填，编号全库唯一" className="w-full rounded-lg border border-line bg-white px-3 py-2 text-[13px] placeholder:text-ink-soft/50 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20" />
                        </label>}
                        <label className={editingMachineDraft.productType === '显卡' ? 'col-span-2 block' : 'block'}>
                          <span className="block text-[12px] font-medium text-ink-deep mb-1.5">采购价格 {editingMachineDraft.productType === '显卡' && <span className="text-ink-soft">（选填，留空按 0 元）</span>}</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editingMachineDraft.purchasePrice || ''}
                            onChange={(event) => updateEditingMachineDraft('purchasePrice', Number(event.target.value) || 0)}
                            placeholder="请输入价格"
                            className="w-full px-3 py-2 bg-white border border-line rounded-lg text-[13px] placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <label className="block">
                          <span className="block text-[12px] font-medium text-ink-deep mb-1.5">SKU 补充信息</span>
                          <input
                            type="text"
                            value={editingMachineDraft.skuRemark || ''}
                            onChange={(event) => updateEditingMachineDraft('skuRemark', event.target.value)}
                            placeholder="选填"
                            className="w-full px-3 py-2 bg-white border border-line rounded-lg text-[13px] placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                          />
                        </label>
                        <label className="block">
                          <span className="block text-[12px] font-medium text-ink-deep mb-1.5">机器备注</span>
                          <input
                            type="text"
                            value={editingMachineDraft.remark}
                            onChange={(event) => updateEditingMachineDraft('remark', event.target.value)}
                            placeholder="选填"
                            className="w-full px-3 py-2 bg-white border border-line rounded-lg text-[13px] placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                          />
                        </label>
                      </div>
                    </div>
                  ) : (
                    /* SN 和价格输入 */
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <label htmlFor={`purchase-sn-${item.id}`} className="text-[12px] font-medium text-ink-deep">SN 序列号 <span className="text-danger">*</span></label>
                          <button type="button" onClick={() => generateMachineSN(item.id)} disabled={Boolean(item.sn.trim())} className="inline-flex items-center gap-1 text-[11px] font-medium text-primary transition-transform hover:scale-[1.03] disabled:cursor-not-allowed disabled:opacity-40" title={item.sn.trim() ? '清空已填写的 SN 后再生成' : '生成内部 SN'}><Shuffle className="h-3.5 w-3.5" />生成内部 SN</button>
                        </div>
                        <input
                          id={`purchase-sn-${item.id}`}
                          type="text"
                          value={item.sn}
                          onChange={(e) => {
                            const updated = [...machineItems];
                            updated[index].sn = e.target.value;
                            setMachineItems(updated);
                            reconcileSnConflictsAfterSnChange(updated, item.id);
                          }}
                          placeholder="请输入 SN"
                          aria-invalid={snConflicts.some(conflict => conflict.machineItemId === item.id) || undefined}
                          className={`w-full px-3 py-2 bg-white border rounded-lg text-[13px]
                                   placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all ${snConflicts.some(conflict => conflict.machineItemId === item.id) ? 'border-danger' : 'border-line'}`}
                        />
                      </div>
                      {item.productType === '显卡' && <label className="block">
                        <span className="mb-1.5 block text-[12px] font-medium text-ink-deep">编号 <span className="text-ink-soft">（选填）</span></span>
                        <input type="text" maxLength={120} value={item.itemNumber || ''} onChange={event => { const updated = [...machineItems]; updated[index].itemNumber = event.target.value; setMachineItems(updated); }} placeholder="选填，编号全库唯一" className="w-full rounded-lg border border-line bg-white px-3 py-2 text-[13px] placeholder:text-ink-soft/50 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20" />
                      </label>}
                      <div className={item.productType === '显卡' ? 'col-span-2' : ''}>
                        <label className="block text-[12px] font-medium text-ink-deep mb-1.5">
                          采购价格 {item.productType === '显卡' ? <span className="text-ink-soft">（选填，留空按 0 元）</span> : <span className="text-danger">*</span>}
                        </label>
                        <input
                          type="number"
                          value={item.purchasePrice || ''}
                          onChange={(e) => {
                            const updated = [...machineItems];
                            updated[index].purchasePrice = parseFloat(e.target.value) || 0;
                            setMachineItems(updated);
                          }}
                          placeholder="请输入价格"
                          className="w-full px-3 py-2 bg-white border border-line rounded-lg text-[13px]
                                   placeholder:text-ink-soft/50 focus:outline-none focus:ring-2 
                                   focus:ring-primary/20 focus:border-primary transition-all"
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="glass p-4 flex items-center justify-between sticky bottom-0">
          <div className="text-[13px] text-ink-soft">
            已添加 <span className="font-semibold text-ink">{machineItems.length}</span> 台机器
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={onCancel}
              disabled={saving}
              className="px-4 py-2 text-[13px] font-medium text-ink hover:bg-white 
                       rounded-lg transition-all ripple-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              取消
            </button>
            <button
              onClick={handleSaveDraft}
              disabled={saving}
              className="px-4 py-2 border border-line text-[13px] font-medium rounded-lg
                       hover:bg-white transition-all ripple-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? '保存中...' : '保存草稿'}
            </button>
            <button
              onClick={handleConfirmInbound}
              disabled={machineItems.length === 0 || saving}
              className="px-4 py-2 bg-primary text-white text-[13px] font-medium rounded-lg
                       hover:bg-primary-hover transition-all ripple-hover shadow-sm hover:shadow-md
                       disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? '处理中...' : '确认入库并打印'}
            </button>
          </div>
        </div>
      </div>

      {/* SKU 选择器 */}
      {showSKUSelector && (
        <SKUSelector
          onSelect={handleSKUSelectorComplete}
          onBatchSelect={handleSKUBatchSelect}
          onCancel={() => setShowSKUSelector(false)}
          selectedMachineCount={machineItems.length}
          existingSNs={machineItems.map(item => item.sn)}
      existingItemNumbers={machineItems.map(item => item.itemNumber || '')}
        />
      )}

      {/* 手工 SKU 使用相同选择流程，并保留独立目录关联 */}
      {showManualSKUSelector && (
        <SKUSelector
          catalogSource="manual"
          startInCustomMode={manualSKUStartInCustomMode}
          onSelect={handleSKUSelectorComplete}
          onBatchSelect={handleSKUBatchSelect}
          onCancel={() => setShowManualSKUSelector(false)}
          selectedMachineCount={machineItems.length}
          existingSNs={machineItems.map(item => item.sn)}
      existingItemNumbers={machineItems.map(item => item.itemNumber || '')}
        />
      )}

      {/* 批量录入 */}
      {showBatchInput && (
        <BatchInput
          presetConfig={batchPresetConfig || undefined}
          existingSNs={machineItems.map(item => item.sn)}
          existingItemNumbers={machineItems.map(item => item.itemNumber || '')}
          onConfirm={handleBatchInputComplete}
          onCancel={() => {
            setShowBatchInput(false);
            setBatchPresetConfig(null);
          }}
        />
      )}

      {snConflictReviewOpen && snConflicts.length > 0 && (
        <BusinessDialog
          title={`发现 ${snConflicts.length} 条 SN 冲突`}
          description="本次采购单尚未入库，所有机器都没有写入库存。逐条修改或移除冲突明细后，再重新确认入库。"
          onClose={() => setSnConflictReviewOpen(false)}
          footer={<button type="button" onClick={() => setSnConflictReviewOpen(false)} className="btn-primary">返回修改</button>}
        >
          <div className="mb-3 flex items-start gap-2 rounded-lg border border-warning/25 bg-warning/5 px-3 py-2.5 text-xs leading-5 text-ink-soft">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <p>系统不会跳过冲突机器单独入库。解决以下冲突后，整张采购单会一起重新校验。</p>
          </div>
          <div className="space-y-2">
            {snConflicts.map((conflict) => {
              const currentIndex = machineItems.findIndex(item => item.id === conflict.machineItemId);
              if (currentIndex < 0) return null;
              return <article key={conflict.machineItemId} className="rounded-lg border border-line bg-white/70 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-ink-deep">第 {currentIndex + 1} 台 · <span className="font-mono">{conflict.sn || '未填写 SN'}</span></p>
                    <ul className="mt-2 space-y-1 text-xs leading-5 text-danger">
                      {conflict.reasons.map((reason, index) => <li key={`${reason.source}:${reason.recordId || reason.conflictingItemIndex || index}`}>
                        {reason.source === 'batch_duplicate' && reason.conflictingItemIndex !== undefined
                          ? `与第 ${reason.conflictingItemIndex + 1} 台的 SN 重复`
                          : reason.message}
                        {reason.status && <span className="ml-1 text-ink-soft">状态：{reason.status}</span>}
                        {reason.purchaseNo && <span className="ml-1 text-ink-soft">采购单：{reason.purchaseNo}</span>}
                      </li>)}
                    </ul>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" onClick={() => locateSnConflict(conflict)} className="btn-secondary px-2.5 py-1.5 text-xs">定位并修改</button>
                    <button type="button" onClick={() => handleRemoveMachine(conflict.machineItemId)} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-danger transition hover:bg-danger/5" title="从本采购单移除此条明细">
                      <Trash2 className="h-3.5 w-3.5" />移除明细
                    </button>
                  </div>
                </div>
              </article>;
            })}
          </div>
        </BusinessDialog>
      )}

      {/* Toast 提示 */}
      <ConfirmDialog
        isOpen={showInboundConfirm}
        title="确认入库"
        message={`确认将本采购单的 ${machineItems.length} 台机器入库吗？入库后将生成库存记录。`}
        confirmText="确认入库"
        cancelText="返回检查"
        onConfirm={() => { setShowInboundConfirm(false); void submitOrder('inbound'); }}
        onCancel={() => setShowInboundConfirm(false)}
      />
      <Toast
        isOpen={toast.show}
        type={toast.type}
        message={toast.message}
        onClose={() => setToast({ show: false, type: 'success', message: '' })}
      />
    </>
  );
}

