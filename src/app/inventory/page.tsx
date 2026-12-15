/**
 * 库存清单
 * 查看已入库机器，支持按状态、SN、型号和供应商筛选，并编辑库存备注。
 */
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type CSSProperties, FormEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CustomSelect from '@/components/CustomSelect';
import BusinessDialog from '@/components/BusinessDialog';
import ConfirmDialog from '@/components/ConfirmDialog';
import MachineSearchInput from '@/components/MachineSearchInput';
import InventoryStatusDialog, { type InventoryStatusDefinition, type InventoryStatusRecord } from '@/components/InventoryStatusDialog';
import { InventoryNavigationContext, WorkspaceSection, useWorkspace, useWorkspaceDirty } from '@/components/WorkspaceContext';
import InventoryMovementTimeline from '@/components/InventoryMovementTimeline';
import InventoryPurgeDialog from '@/components/InventoryPurgeDialog';
import { useInventoryLabelPrinter } from '@/components/InventoryLabelPrint';
import CopyTextButton from '@/components/CopyTextButton';
import InventoryColumnSettingsDialog from '@/components/InventoryColumnSettingsDialog';
import InventoryListActions from '@/components/InventoryListActions';
import {
  groupInventoryStatuses, inventoryAge, inventoryStatusMenuPosition, showInventoryDestination,
  InventoryConfiguration, InventoryIdentifier, InventoryRemarks, inventoryVisiblePreferences, inventoryBusinessCapabilityText,
} from './InventoryFields';
import { destinationLabels } from '@/lib/inventory-destinations';
import {
  buildInventoryQueryParams, readInventoryListQuery, openInventoryAnalysis, inventoryNavigationTarget, BUSINESS_OPTIONS, EMPTY_FILTERS,
  PRIMARY_DESTINATIONS, visibleOtherDestinations, type InventoryFilters,
} from './inventoryListQuery';
import { formatDisplayDateTime } from '@/lib/display-date-time';
import { formatProductName } from '@/lib/product-name';
import { formatCPUDisplay, formatGPUDisplay, formatScreenDisplay, SKU_PRODUCT_TYPES } from '@/lib/sku-display';
import { uniqueMachineScanTokens } from '@/lib/machine-scan';
import {
  defaultPinnedInventoryStatusIds,
  inventoryStatusPreferenceStorageKey,
  normalizePinnedInventoryStatusIds,
  readPinnedInventoryStatusIds,
} from '@/lib/inventory-status-preferences';
import {
  createDefaultInventoryTablePreferences,
  canFreezeInventoryTableColumns,
  clampInventoryTableColumnWidth,
  getInventoryTableDisplayColumns,
  getInventoryTableDisplayMinWidth,
  getInventoryTableFrozenOffsets,
  legacyInventoryTablePreferenceStorageKey,
  olderLegacyInventoryTablePreferenceStorageKey,
  INVENTORY_TABLE_COLUMN_DEFINITIONS,
  INVENTORY_TABLE_COLUMN_MAX_WIDTH,
  inventoryTablePreferenceStorageKey,
  migrateCurrentInventoryTablePreferences,
  migrateLegacyInventoryTablePreferences,
  migrateStoredInventoryTablePreferences,
  normalizeInventoryTablePreferences,
  setInventoryTableColumnWidth,
  type InventoryTableColumnKey,
  type InventoryTablePreferences,
} from '@/lib/inventory-table-preferences';
import { TransfersWorkspace, type TransferPrefill } from '@/app/transfers/TransfersWorkspace';
import {
  ArrowRightLeft,
  BarChart3,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Eye,
  FileDown,
  Filter,
  History,
  MemoryStick,
  PackageOpen,
  Pencil,
  Pin,
  Printer,
  Save,
  Search,
  SlidersHorizontal,
  Wrench,
  Trash2,
  X,
} from 'lucide-react';

type InventoryStatus = 'in_stock' | 'sold' | 'returning';

const tableHeadings: Partial<Record<InventoryTableColumnKey, string>> = {
  machine: '机型', serial: 'SN / 编号', configuration: '配置', warehouse: '归属仓',
  status: '去向与业务资格', inbound: '在仓 / 首次入库', remarks: '备注', source: '采购来源',
};

interface InventoryItem {
  [key: string]: unknown;
  warehouseId: string;
  warehouseName?: string;
  id: string;
  purchaseOrderId: string;
  purchaseItemId: string;
  purchaseNo: string | null;
  sn: string;
  itemNumber: string | null;
  productType: string;
  brand: string;
  model: string;
  year: string | null;
  cpu: string;
  ram: string;
  gpu: string | null;
  storage: string;
  screen: string;
  color: string | null;
  touchScreen: number | null;
  purchasePrice: number;
  supplierId: string;
  supplierName: string;
  status: InventoryStatus | string;
  inboundDate: string;
  inboundDays: number | null;
  destination: string;
  daysInWarehouse: number | null;
  overdue: boolean;
  dueDate: string | null;
  soldDate: string | null;
  sellingPrice: number | null;
  saleChannel: string | null;
  saleOrderNo: string | null;
  profit: number | null;
  remark: string | null;
  skuRemark: string | null;
  createdAt: string;
  updatedAt: string;
  currentStatusRecordId?: string | null;
  customStatusId?: string | null;
  customStatusName?: string | null;
  customStatusColor?: string | null;
  allowStockOperations?: number | boolean;
  allowSales?: boolean;
  allowRentals?: boolean;
  allowTransfers?: boolean;
  allowSupplierReturns?: boolean;
  locationType?: string;
  statusRecord?: InventoryStatusRecord | null;
  afterSaleId?: string | null;
  afterSaleNo?: string | null;
  exchangeReservationId?: string | null;
  exchangeReservationNo?: string | null;
  afterSaleStatus?: string | null;
  afterSaleStockStatus?: string | null;
}

type InventoryEditDraft = {
  sn: string;
  itemNumber: string;
  productType: string;
  brand: string;
  model: string;
  year: string;
  cpu: string;
  ram: string;
  gpu: string;
  storage: string;
  screen: string;
  color: string;
  touchScreen: string;
  purchasePrice: string;
};

type InventoryEditHistoryEntry = {
  id: string;
  createdAt: string;
  actorName?: string | null;
  beforeData: Record<string, unknown>;
  afterData: Record<string, unknown>;
};

const inventoryEditFields: Array<[keyof InventoryEditDraft, string, string]> = [
  ['sn', 'SN / IMEI', '请输入机器序列号'],
  ['itemNumber', '编号', '选填；填写后全库唯一'],
  ['productType', '产品类型', '如：笔记本电脑'],
  ['brand', '品牌', '请输入品牌'],
  ['model', '型号', '请输入型号'],
  ['year', '型号年份', '可选'],
  ['cpu', 'CPU', '自定义输入'],
  ['ram', '内存', '自定义输入'],
  ['gpu', '显卡', '自定义输入'],
  ['storage', '硬盘', '自定义输入'],
  ['screen', '屏幕信息', '自定义输入，例如 1k、2.5K'],
  ['color', '颜色', '如：黑色'],
  ['purchasePrice', '采购价格', '请输入单台机器采购价'],
];

function inventoryEditDraftFrom(item: InventoryItem): InventoryEditDraft {
  return {
    sn: item.sn || '',
    itemNumber: item.itemNumber || '',
    productType: item.productType || '',
    brand: item.brand || '',
    model: item.model || '',
    year: item.year == null ? '' : String(item.year),
    cpu: item.cpu || '',
    ram: item.ram || '',
    gpu: item.gpu || '',
    storage: item.storage || '',
    screen: item.screen || '',
    color: item.color || '',
    touchScreen: item.touchScreen == null ? '' : String(item.touchScreen),
    purchasePrice: String(item.purchasePrice ?? ''),
  };
}

interface InventoryStats {
  total: number;
  places: Record<string, number>;
}

interface InventoryResponse {
  items: InventoryItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  stats: InventoryStats;
  canViewAmount: boolean;
  matchedCost?: number;
}

type ExtraInventoryFilterKey = Exclude<keyof InventoryFilters, 'warehouseId' | 'brand' | 'model' | 'inboundFrom' | 'inboundTo'>;

const EXTRA_INVENTORY_FILTERS: ReadonlyArray<{ key: ExtraInventoryFilterKey; label: string; placeholder: string }> = [
  { key: 'productType', label: '产品类型', placeholder: '输入产品类型' },
  { key: 'cpu', label: 'CPU', placeholder: '输入 CPU 配置' },
  { key: 'ram', label: '内存', placeholder: '输入内存配置' },
  { key: 'storage', label: '硬盘', placeholder: '输入硬盘配置' },
  { key: 'gpu', label: '显卡', placeholder: '输入显卡配置' },
  { key: 'screen', label: '屏幕', placeholder: '输入屏幕规格' },
  { key: 'color', label: '颜色', placeholder: '输入机器颜色' },
  { key: 'snContains', label: 'SN / IMEI', placeholder: '输入完整或部分序列号' },
  { key: 'itemNumberContains', label: '编号', placeholder: '输入完整或部分编号' },
  { key: 'remarks', label: '备注', placeholder: '搜索机器备注或 SKU 备注' },
  { key: 'touchScreen', label: '触屏', placeholder: '' },
];

interface FilterOptions {
  brands: string[];
  editBrands?: string[];
  models: string[];
  statusDefinitions?: InventoryStatusDefinition[];
}

interface InventoryStatusPinPreference {
  userId: string;
  stored: string | null;
}

const EMPTY_STATS: InventoryStats = { total: 0, places: {} };

const EMPTY_FILTER_OPTIONS: FilterOptions = { brands: [], models: [] };

const STATUS_CLASS: Record<string, string> = {
  current_stock: 'status-pill ok',
  external: 'status-pill warn',
  sold: 'status-pill info',
  returning: 'status-pill warn',
  renting: 'status-pill info',
  after_sale: 'status-pill danger',
  in_transit: 'status-pill info',
  unverified: 'status-pill warn',
};

function formatMoney(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '-';
  return `¥${Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDate(value: string | null | undefined) {
  if (!value) return '-';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function statusClass(status: string) {
  return STATUS_CLASS[status] || 'status-pill';
}

function productName(item: Pick<InventoryItem, 'brand' | 'model' | 'year'>) {
  return formatProductName(item);
}

export default function InventoryPage() {
  const router = useRouter();
  const { active, searchParams, user } = useWorkspace();
  const { setQuery: setInventoryQuery } = useContext(InventoryNavigationContext);
  const isViewer = user?.role === 'viewer';
  const { printLabels, printing, printPortal } = useInventoryLabelPrinter();
  const [activeWorkspace, setActiveWorkspace] = useState<'list' | 'transfers'>('list');
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [stats, setStats] = useState<InventoryStats>(EMPTY_STATS);
  const [canViewAmount, setCanViewAmount] = useState(false);
  const [matchedCost, setMatchedCost] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [initialQuery] = useState(() => readInventoryListQuery(searchParams));
  const [restoreScrollTop, setRestoreScrollTop] = useState<number | null>(null);
  const [page, setPage] = useState(initialQuery.page);
  const [pageSize, setPageSize] = useState(initialQuery.pageSize);
  const [pageJump, setPageJump] = useState(String(initialQuery.page));
  const [totalPages, setTotalPages] = useState(1);
  const [searchInput, setSearchInput] = useState(initialQuery.search);
  const [search, setSearch] = useState(initialQuery.search);
  const [configSearchInput, setConfigSearchInput] = useState(initialQuery.configSearch);
  const [configSearch, setConfigSearch] = useState(initialQuery.configSearch);
  const serialSearchTokens = useRef(initialQuery.serials);
  const [serialSearchList, setSerialSearchList] = useState(initialQuery.serials);
  const [focusedInventoryId, setFocusedInventoryId] = useState(initialQuery.inventoryId);
  const [status, setStatus] = useState(initialQuery.status);
  const [business, setBusiness] = useState(initialQuery.business);
  const [customStatusIds, setCustomStatusIds] = useState(initialQuery.customStatusIds);
  const [filters, setFilters] = useState(initialQuery.filters);
  const [filterDraft, setFilterDraft] = useState(initialQuery.filters);
  const [filterOptions, setFilterOptions] = useState<FilterOptions>(EMPTY_FILTER_OPTIONS);
  const [statusPinPreference, setStatusPinPreference] = useState<InventoryStatusPinPreference>({ userId: '', stored: null });
  const [statusOptionsLoaded, setStatusOptionsLoaded] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [statusMenuSearch, setStatusMenuSearch] = useState('');
  const statusMenuRef = useRef<HTMLDivElement>(null);
  const statusMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const statusMenuSearchRef = useRef<HTMLInputElement>(null);
  const [filterModelsLoading, setFilterModelsLoading] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<InventoryItem | null>(null);
  const [remark, setRemark] = useState('');
  const [machineEditDraft, setMachineEditDraft] = useState<InventoryEditDraft | null>(null);
  const [machineEditOpen, setMachineEditOpen] = useState(false);
  const [savingMachineEdit, setSavingMachineEdit] = useState(false);
  const [machineEditError, setMachineEditError] = useState('');
  const [machineEditDiscardConfirm, setMachineEditDiscardConfirm] = useState(false);
  const [machineEditHistory, setMachineEditHistory] = useState<InventoryEditHistoryEntry[]>([]);
  const [machineEditHistoryError, setMachineEditHistoryError] = useState('');
  const [machineEditHistoryLoading, setMachineEditHistoryLoading] = useState(false);
  const [savingRemark, setSavingRemark] = useState(false);
  const [saved, setSaved] = useState(false);
  const [remarkError, setRemarkError] = useState('');
  const [preferredView, setPreferredView] = useState<'table' | 'cards' | null>(null);
  const [narrowScreen, setNarrowScreen] = useState(false);
  const resultsRef = useRef<HTMLElement>(null);
  const [resultsWidth, setResultsWidth] = useState(0);
  const narrowResults = resultsWidth > 0 ? resultsWidth < 768 : narrowScreen;
  const viewMode = preferredView ?? (narrowResults ? 'cards' : 'table');
  const [tablePreferences, setTablePreferences] = useState<InventoryTablePreferences>(createDefaultInventoryTablePreferences);
  const [tablePreferencesHydrated, setTablePreferencesHydrated] = useState(false);
  const [tableSettingsOpen, setTableSettingsOpen] = useState(false);
  const [columnResizePreview, setColumnResizePreview] = useState<{ key: InventoryTableColumnKey; width: number } | null>(null);
  const columnResizeSession = useRef<{ key: InventoryTableColumnKey; pointerId: number; startX: number; startWidth: number; currentWidth: number } | null>(null);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; name: string }>>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [checkedMachines, setCheckedMachines] = useState<Map<string, InventoryItem>>(() => new Map());
  const [transferPrefill, setTransferPrefill] = useState<TransferPrefill | null>(null);
  const [extraFilterKeys, setExtraFilterKeys] = useState<ExtraInventoryFilterKey[]>([]);
  const [newFilterKey, setNewFilterKey] = useState<ExtraInventoryFilterKey | ''>('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportMode, setExportMode] = useState<'filtered' | 'selected'>('filtered');
  const [exportColumns, setExportColumns] = useState<InventoryTableColumnKey[]>([]);
  const [exportPreviewCount, setExportPreviewCount] = useState<number | null>(null);
  const [exportPreviewLoading, setExportPreviewLoading] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState('');
  const [statusDialog, setStatusDialog] = useState<{ mode: 'register' | 'restore' | 'manage'; machine?: InventoryItem; machines?: InventoryItem[] } | null>(null);
  const [assetChangeMachine, setAssetChangeMachine] = useState<InventoryItem | null>(null);
  const [pendingAssetPrintId, setPendingAssetPrintId] = useState<string | null>(null);
  const [assetPrintBusy, setAssetPrintBusy] = useState(false);
  const [assetPrintError, setAssetPrintError] = useState('');
  const [purgeMachine, setPurgeMachine] = useState<InventoryItem | null>(null);
  const [movementRevision, setMovementRevision] = useState(0);
  const machineEditDirty = Boolean(selected && machineEditDraft && JSON.stringify(machineEditDraft) !== JSON.stringify(inventoryEditDraftFrom(selected)));
  const machineEditBrandOptions = [...new Set([...(filterOptions.editBrands || filterOptions.brands), machineEditDraft?.brand || ''].filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const machineEditProductTypeOptions = [...new Set([...SKU_PRODUCT_TYPES, machineEditDraft?.productType || ''].filter(Boolean))];
  const listQuery = {
    page, pageSize, search, configSearch, status, customStatusIds, business, filters,
    serials: serialSearchList, inventoryId: focusedInventoryId,
  };
  const currentListQuery = buildInventoryQueryParams(listQuery).toString();
  const currentExportQuery = buildInventoryQueryParams(listQuery, false).toString();
  const otherDestinations = visibleOtherDestinations(stats.places, status);
  const selectedOtherDestination = otherDestinations.includes(status) ? status : '';
  const currentExportIds = JSON.stringify([...checkedMachines.keys()]);
  const exportColumnsKey = exportColumns.join(',');
  const statusDefinitions = filterOptions.statusDefinitions || [];
  const statusPinRaw = statusPinPreference.userId === user?.id ? statusPinPreference.stored : null;
  const pinnedStatusIds = statusPinPreference.userId === user?.id
    ? readPinnedInventoryStatusIds(statusPinRaw, statusDefinitions)
    : defaultPinnedInventoryStatusIds(statusDefinitions);
  const statusMenuAvailable = active && activeWorkspace === 'list';
  const statusMenuOptions = groupInventoryStatuses(statusDefinitions, pinnedStatusIds, customStatusIds)
    .filter(item => item.name.toLocaleLowerCase().includes(statusMenuSearch.trim().toLocaleLowerCase()));
  useEffect(() => { setPageJump(String(page)); }, [page]);
  const applyPageJump = () => {
    const requested = Number.parseInt(pageJump, 10);
    if (!Number.isFinite(requested)) { setPageJump(String(page)); return; }
    setPage(Math.min(totalPages, Math.max(1, requested)));
  };
  const editingMachine = Boolean((selected && remark !== (selected.remark || '')) || (machineEditOpen && machineEditDirty));
  useWorkspaceDirty(editingMachine);

  useEffect(() => {
    const view = searchParams.get('view');
    if (isViewer && view === 'transfers') {
      setActiveWorkspace('list');
      router.replace('/inventory', { scroll: false });
      return;
    }
    setActiveWorkspace(view === 'transfers' ? 'transfers' : 'list');
    if (view === 'movements') router.replace('/inventory', { scroll: false });
  }, [isViewer, router, searchParams]);

  useLayoutEffect(() => {
    if (active && activeWorkspace === 'list' && !searchParams.has('view')) setInventoryQuery(currentListQuery);
  }, [active, activeWorkspace, currentListQuery, searchParams, setInventoryQuery]);

  // Read the latest local filters only on navigation, never on a local filter edit.
  const applyNavigation = useEffectEvent((params: URLSearchParams) => {
    if (params.has('view')) return;
    const next = inventoryNavigationTarget(params, currentListQuery);
    setRestoreScrollTop(next || params.has('scrollTop') ? Math.max(0, Number(params.get('scrollTop')) || 0) : null);
    if (!next) return;
    setLoading(true);
    setFocusedInventoryId(next.inventoryId);
    serialSearchTokens.current = next.serials;
    setSerialSearchList(next.serials);
    setSearchInput(next.search);
    setSearch(next.search);
    setConfigSearchInput(next.configSearch);
    setConfigSearch(next.configSearch);
    setFilters(next.filters);
    setFilterDraft(next.filters);
    setFiltersOpen(false);
    setStatus(next.status);
    setBusiness(next.business);
    setCustomStatusIds(next.customStatusIds);
    setPageSize(next.pageSize);
    setPage(next.page);
    if (!editingMachine && !savingMachineEdit && !savingRemark) setSelected(null);
  });
  useLayoutEffect(() => {
    if (active) applyNavigation(searchParams);
  }, [active, searchParams]);

  const selectWorkspace = (workspace: 'list' | 'transfers') => {
    if (isViewer && workspace === 'transfers') return;
    setActiveWorkspace(workspace);
    if (workspace !== 'list') setSelected(null);
    const params = new URLSearchParams();
    if (workspace !== 'list') params.set('view', workspace);
    router.push('/inventory' + (params.size ? `?${params.toString()}` : ''), { scroll: false });
  };

  const transferSelectedMachines = () => {
    const machines = [...checkedMachines.values()].map(item => ({
      id: item.id, sn: item.sn, brand: item.brand, model: item.model, year: item.year == null ? null : Number(item.year),
      warehouseId: item.warehouseId, warehouseName: item.warehouseName,
    }));
    if (!machines.length) return;
    setTransferPrefill({ requestKey: String(Date.now()), machines });
    selectWorkspace('transfers');
  };

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem('inventory-view-mode');
      if (stored === 'cards' || stored === 'table') setPreferredView(stored);
    } catch {}
    const media = window.matchMedia('(max-width: 767px)');
    const update = () => setNarrowScreen(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const selectView = (mode: 'table' | 'cards') => {
    setPreferredView(mode);
    try { window.localStorage.setItem('inventory-view-mode', mode); } catch {}
  };

  useEffect(() => {
    if (!user?.id) {
      setTablePreferencesHydrated(false);
      setStatusPinPreference({ userId: '', stored: null });
      return;
    }
    const key = inventoryTablePreferenceStorageKey(user.id);
    setTablePreferencesHydrated(false);
    let preferences = createDefaultInventoryTablePreferences();
    try {
      const stored = window.localStorage.getItem(key);
      if (stored) {
        preferences = migrateCurrentInventoryTablePreferences(JSON.parse(stored));
      } else {
        const legacy = window.localStorage.getItem(legacyInventoryTablePreferenceStorageKey(user.id));
        const olderLegacy = window.localStorage.getItem(olderLegacyInventoryTablePreferenceStorageKey(user.id));
        if (legacy) preferences = migrateStoredInventoryTablePreferences(JSON.parse(legacy));
        else if (olderLegacy) preferences = migrateLegacyInventoryTablePreferences(JSON.parse(olderLegacy));
      }
      try { window.localStorage.setItem(key, JSON.stringify(preferences)); } catch {}
    } catch {
      preferences = createDefaultInventoryTablePreferences();
    }
    setTablePreferences(preferences);
    setTablePreferencesHydrated(true);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || statusPinPreference.userId === user.id) return;
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(inventoryStatusPreferenceStorageKey(user.id)); } catch {}
    setStatusPinPreference({ userId: user.id, stored });
  }, [user?.id, statusPinPreference.userId]);

  useEffect(() => {
    if (!user?.id || !statusOptionsLoaded || statusPinPreference.userId !== user.id || statusPinPreference.stored === null) return;
    const normalized = normalizePinnedInventoryStatusIds(readPinnedInventoryStatusIds(statusPinPreference.stored, statusDefinitions), statusDefinitions);
    if (JSON.stringify(normalized) === statusPinPreference.stored) return;
    const stored = JSON.stringify(normalized);
    try { window.localStorage.setItem(inventoryStatusPreferenceStorageKey(user.id), stored); } catch {}
    setStatusPinPreference({ userId: user.id, stored });
  }, [user?.id, statusOptionsLoaded, statusDefinitions, statusPinPreference]);

  useLayoutEffect(() => {
    if (!statusMenuOpen) return;
    const trigger = statusMenuTriggerRef.current;
    const menu = statusMenuRef.current;
    if (!statusMenuAvailable || !menu || !trigger) {
      setStatusMenuOpen(false);
      return;
    }
    const positionMenu = () => {
      const rect = trigger.getBoundingClientRect();
      const viewport = document.documentElement;
      if (rect.bottom <= 0 || rect.top >= viewport.clientHeight) {
        setStatusMenuOpen(false);
        return;
      }
      Object.assign(menu.style, inventoryStatusMenuPosition(rect, viewport.clientWidth, viewport.clientHeight));
    };
    positionMenu();
    if (!window.matchMedia('(pointer: coarse)').matches) statusMenuSearchRef.current?.focus({ preventScroll: true });
    else menu.focus({ preventScroll: true });
    const closeOutside = (event: Event) => {
      const target = event.target as Node;
      if (!trigger.contains(target) && !menu.contains(target)) setStatusMenuOpen(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setStatusMenuOpen(false);
        setStatusMenuSearch('');
        trigger.focus({ preventScroll: true });
      }
    };
    const observer = new ResizeObserver(positionMenu);
    observer.observe(trigger);
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu, true);
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [statusMenuOpen, statusMenuAvailable]);

  useEffect(() => {
    const results = resultsRef.current;
    if (!results) return;
    const observer = new ResizeObserver(([entry]) => setResultsWidth(entry.contentRect.width));
    observer.observe(results);
    return () => observer.disconnect();
  }, [activeWorkspace]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setStatusOptionsLoaded(false);
    void fetch('/api/warehouses').then(r => r.json()).then(r => { if (!cancelled && r.success) setWarehouses(r.data || []); });
    setIsAdmin(user?.role === 'admin');
    const params = new URLSearchParams({ meta: 'filters' });
    if (filters.warehouseId) params.set('warehouseId', filters.warehouseId);
    fetch(`/api/inventory?${params}`, { cache: 'no-store' })
      .then((response) => response.json())
      .then((result) => {
        if (!cancelled && result.success) {
          setFilterOptions(current => ({ ...result.data as FilterOptions, models: current.models }));
          setStatusOptionsLoaded(true);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [active, reloadKey, user?.role, filters.warehouseId]);

  useEffect(() => {
    if (!active || !filterDraft.brand) {
      setFilterModelsLoading(false);
      setFilterOptions(current => current.models.length ? { ...current, models: [] } : current);
      return;
    }
    let cancelled = false;
    setFilterModelsLoading(true);
    setFilterOptions(current => current.models.length ? { ...current, models: [] } : current);
    const params = new URLSearchParams({ meta: 'filters', brand: filterDraft.brand });
    if (filterDraft.warehouseId) params.set('warehouseId', filterDraft.warehouseId);
    fetch(`/api/inventory?${params}`, { cache: 'no-store' })
      .then(response => response.json())
      .then(result => {
        if (cancelled || !result.success) return;
        const models = (result.data as FilterOptions).models || [];
        setFilterOptions(current => ({ ...current, models }));
        setFilterDraft(current => current.model && !models.includes(current.model) ? { ...current, model: '' } : current);
      })
      .catch(() => {
        if (!cancelled) setFilterOptions(current => ({ ...current, models: [] }));
      })
      .finally(() => { if (!cancelled) setFilterModelsLoading(false); });
    return () => { cancelled = true; };
  }, [active, filterDraft.brand, filterDraft.warehouseId, reloadKey]);

  useEffect(() => {
    if (!active || activeWorkspace !== 'list') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const response = await fetch(`/api/inventory?${currentListQuery}`, { cache: 'no-store' });
        const result = await response.json();
        if (!response.ok || !result.success) {
          throw new Error(result.error?.message || '加载库存列表失败');
        }

        if (cancelled) return;
        const data = result.data as InventoryResponse;
        if (page > Math.max(1, data.totalPages)) {
          setPage(Math.max(1, data.totalPages));
          return;
        }
        setItems(Array.isArray(data.items) ? data.items : []);
        setCanViewAmount(data.canViewAmount === true && !isViewer);
        setMatchedCost(data.matchedCost ?? null);
        setStats(data.stats || EMPTY_STATS);
        setTotal(Number(data.total || 0));
        setTotalPages(Math.max(1, Number(data.totalPages || 1)));
      } catch (fetchError) {
        if (!cancelled) {
          setError(fetchError instanceof Error ? fetchError.message : '加载库存列表失败');
          setItems([]);
          setStats(EMPTY_STATS);
          setTotal(0);
          setMatchedCost(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, search || configSearch ? 220 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, activeWorkspace, currentListQuery, page, search, configSearch, reloadKey, isViewer]);

  useLayoutEffect(() => {
    if (!active || activeWorkspace !== 'list' || loading || restoreScrollTop === null) return;
    const container = resultsRef.current?.closest<HTMLElement>('[data-workspace-id="inventory"]');
    if (container) {
      container.scrollTop = restoreScrollTop;
      setRestoreScrollTop(null);
    }
  }, [active, activeWorkspace, loading, restoreScrollTop]);

  useEffect(() => {
    if (!exportOpen) return;
    const controller = new AbortController();
    setExportPreviewLoading(true);
    setExportPreviewCount(null);
    setExportError('');
    void fetch('/api/inventory/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'preview',
        mode: exportMode,
        query: currentExportQuery,
        ...(exportMode === 'selected' ? { ids: JSON.parse(currentExportIds) as string[] } : {}),
        columns: exportColumns,
      }),
      signal: controller.signal,
    }).then(async response => {
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error?.message || '无法预览导出数量');
      setExportPreviewCount(Number(result.data?.total || 0));
    }).catch(error => {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setExportError(error instanceof Error ? error.message : '无法预览导出数量');
    }).finally(() => {
      if (!controller.signal.aborted) setExportPreviewLoading(false);
    });
    return () => controller.abort();
  }, [exportOpen, exportMode, currentExportQuery, currentExportIds, exportColumnsKey]);

  useEffect(() => {
    if (!items.length) return;
    setCheckedMachines(current => {
      let changed = false;
      const next = new Map(current);
      for (const item of items) {
        if (next.has(item.id) && next.get(item.id) !== item) {
          next.set(item.id, item);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [items]);

  const itemStatusLabel = (item: InventoryItem) => [
    destinationLabels[item.destination] || '待核实',
    item.exchangeReservationId ? '换货预留' : item.customStatusName,
    item.overdue && '逾期未还',
  ].filter(Boolean).join(' · ');
  const isSystemAccount = user?.isSystemAccount === true;
  const canEditInventory = !isViewer && (isSystemAccount || user?.canEditInventory === true);
  const statusChanged = (changedIds?: string[]) => {
    setReloadKey(n => n + 1);
    setSelected(null);
    if (!changedIds?.length) return;
    const changed = new Set(changedIds);
    setCheckedIds(current => new Set([...current].filter(id => !changed.has(id))));
    setCheckedMachines(current => new Map([...current].filter(([id]) => !changed.has(id))));
  };

  useEffect(() => {
    if (!active || !selected) {
      setMachineEditHistory([]);
      return;
    }
    const controller = new AbortController();
    setMachineEditHistoryLoading(true);
    setMachineEditHistoryError('');
    fetch(`/api/inventory/edit?inventoryId=${encodeURIComponent(selected.id)}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error?.message || '加载资料修改记录失败');
        if (!controller.signal.aborted) setMachineEditHistory(Array.isArray(result.data?.history) ? result.data.history : []);
      })
      .catch((historyError: unknown) => {
        if (!controller.signal.aborted) setMachineEditHistoryError(historyError instanceof Error ? historyError.message : '加载资料修改记录失败');
      })
      .finally(() => { if (!controller.signal.aborted) setMachineEditHistoryLoading(false); });
    return () => controller.abort();
  }, [active, selected?.id]);

  const clearInventoryFocus = () => {
    setFocusedInventoryId('');
    setPage(1);
    if (searchParams.has('inventoryId')) router.replace('/inventory', { scroll: false });
  };

  const searchMachines = (query: string) => {
    clearInventoryFocus();
    serialSearchTokens.current = [];
    setSerialSearchList([]);
    setSearchInput(query);
    setSearch(query.trim());
  };

  const submitMachineSearch = (event: FormEvent) => {
    event.preventDefault();
    searchMachines(searchInput);
  };

  const selectMachineSerials = (serials: string[]) => {
    clearInventoryFocus();
    serialSearchTokens.current = serials;
    setSerialSearchList(serials);
    const query = serials.join(', ');
    setSearchInput(query);
    setSearch(query);
    return query;
  };

  const submitConfigSearch = (event?: FormEvent) => {
    event?.preventDefault();
    if (configSearchInput.trim()) clearInventoryFocus();
    setConfigSearch(configSearchInput.trim());
    setPage(1);
  };

  const clearConfigSearch = () => {
    setConfigSearchInput('');
    setConfigSearch('');
    setPage(1);
  };

  const selectStatus = (nextStatus: string) => {
    setStatus(nextStatus);
    setStatusMenuOpen(false);
    setStatusMenuSearch('');
    setPage(1);
  };

  const toggleCustomStatus = (id: string) => {
    setCustomStatusIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
    setPage(1);
  };

  const toggleStatusMenu = () => {
    setStatusMenuSearch('');
    setStatusMenuOpen(open => !open);
  };

  const togglePinnedStatus = (id: string) => {
    const next = pinnedStatusIds.includes(id)
      ? pinnedStatusIds.filter(statusId => statusId !== id)
      : pinnedStatusIds.length < 4 ? [...pinnedStatusIds, id] : pinnedStatusIds;
    const normalized = normalizePinnedInventoryStatusIds(next, statusDefinitions);
    const stored = JSON.stringify(normalized);
    if (user?.id) {
      try { window.localStorage.setItem(inventoryStatusPreferenceStorageKey(user.id), stored); }
      catch { setError('状态栏设置未能保存到当前浏览器'); }
      setStatusPinPreference({ userId: user.id, stored });
    }
  };

  const applyFilters = () => {
    if (filterDraft.inboundFrom && filterDraft.inboundTo && filterDraft.inboundFrom > filterDraft.inboundTo) {
      setError('入库日期范围无效，请检查开始和结束日期');
      return;
    }
    setError('');
    setFilters({ ...filterDraft });
    setPage(1);
    setFiltersOpen(false);
  };

  const closeFilters = () => {
    setFilterDraft({ ...filters });
    setExtraFilterKeys(EXTRA_INVENTORY_FILTERS.filter(field => Boolean(filters[field.key])).map(field => field.key));
    setNewFilterKey('');
    setFiltersOpen(false);
  };

  const toggleFilters = () => {
    if (filtersOpen) {
      closeFilters();
      return;
    }
    setFilterDraft({ ...filters });
    setExtraFilterKeys(EXTRA_INVENTORY_FILTERS.filter(field => Boolean(filters[field.key])).map(field => field.key));
    setNewFilterKey('');
    setFiltersOpen(true);
  };

  const resetFilters = () => {
    setFilterDraft(EMPTY_FILTERS);
    setFilters(EMPTY_FILTERS);
    setExtraFilterKeys([]);
    setNewFilterKey('');
    setPage(1);
  };

  const clearListFilters = () => {
    searchMachines('');
    clearConfigSearch();
    setBusiness('');
    setCustomStatusIds([]);
    setStatusMenuOpen(false);
    setFiltersOpen(false);
    resetFilters();
    setError('');
  };

  const clearFilterDraft = () => {
    setFilterDraft({ ...EMPTY_FILTERS });
    setExtraFilterKeys([]);
    setNewFilterKey('');
  };

  const activeFilterEntries = Object.entries(filters).filter(([, value]) => Boolean(value)) as Array<[keyof InventoryFilters, string]>;
  const activeFilterCount = activeFilterEntries.length;
  const hasListFilters = Boolean(search || configSearch || business || customStatusIds.length || activeFilterCount || focusedInventoryId);
  const hasUnappliedFilters = (Object.keys(EMPTY_FILTERS) as Array<keyof InventoryFilters>)
    .some(key => filterDraft[key] !== filters[key]);
  const filterFieldLabel = (key: keyof InventoryFilters) => {
    if (key === 'warehouseId') return '仓库';
    if (key === 'brand') return '品牌';
    if (key === 'model') return '型号';
    if (key === 'inboundFrom') return '入库日期起';
    if (key === 'inboundTo') return '入库日期止';
    return EXTRA_INVENTORY_FILTERS.find(field => field.key === key)?.label || key;
  };
  const filterFieldValue = (key: keyof InventoryFilters, value: string) => {
    if (key === 'warehouseId') return warehouses.find(warehouse => warehouse.id === value)?.name || value;
    if (key === 'brand' || key === 'model') return value;
    if (key === 'touchScreen') return value === '1' ? '是' : '否';
    return value;
  };
  const removeActiveFilter = (key: keyof InventoryFilters) => {
    const clearedKeys: Array<keyof InventoryFilters> = key === 'brand' ? ['brand', 'model'] : [key];
    setFilters(current => clearedKeys.reduce((next, filterKey) => ({ ...next, [filterKey]: '' }), { ...current }));
    setFilterDraft(current => clearedKeys.reduce((next, filterKey) => ({ ...next, [filterKey]: '' }), { ...current }));
    setPage(1);
  };
  const addFilterField = () => {
    if (!newFilterKey || extraFilterKeys.includes(newFilterKey)) return;
    setExtraFilterKeys(current => [...current, newFilterKey]);
    setFilterDraft(current => ({ ...current, [newFilterKey]: '' }));
    setNewFilterKey('');
  };
  const openInventoryExport = (mode: 'filtered' | 'selected') => {
    const visibleColumns = visibleTableColumns.map(column => column.key);
    setExportColumns(visibleColumns.length ? visibleColumns : ['machine', 'serial']);
    setExportMode(mode);
    setExportError('');
    setExportOpen(true);
  };
  const toggleExportColumn = (key: InventoryTableColumnKey) => {
    setExportColumns(current => current.includes(key)
      ? current.filter(column => column !== key)
      : [...current, key]);
  };
  const downloadInventoryExport = async () => {
    if (!exportColumns.length || exportPreviewLoading || exportBusy) return;
    setExportBusy(true);
    setExportError('');
    try {
      const response = await fetch('/api/inventory/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'download',
          mode: exportMode,
          query: currentExportQuery,
          ...(exportMode === 'selected' ? { ids: JSON.parse(currentExportIds) as string[] } : {}),
          columns: exportColumns,
        }),
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error?.message || '导出库存失败');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `库存导出-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportOpen(false);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : '导出库存失败');
    } finally {
      setExportBusy(false);
    }
  };
  const checkedItems = [...checkedMachines.values()];
  const allPageChecked = items.length > 0 && items.every((item) => checkedIds.has(item.id));

  const toggleChecked = (id: string) => {
    const machine = items.find(item => item.id === id);
    setCheckedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setCheckedMachines(current => {
      const next = new Map(current);
      if (next.has(id)) next.delete(id);
      else if (machine) next.set(id, machine);
      return next;
    });
  };

  const togglePageChecked = () => {
    setCheckedIds((current) => {
      const next = new Set(current);
      if (allPageChecked) items.forEach((item) => next.delete(item.id));
      else items.forEach((item) => next.add(item.id));
      return next;
    });
    setCheckedMachines(current => {
      const next = new Map(current);
      if (allPageChecked) items.forEach(item => next.delete(item.id));
      else items.forEach(item => next.set(item.id, item));
      return next;
    });
  };

  const openPrintSelected = () => {
    if (checkedItems.length === 0) return;
    router.push(`/settings/print/preview?ids=${encodeURIComponent(checkedItems.map((item) => item.id).join(','))}`);
  };

  const openDetails = (item: InventoryItem) => {
    setSelected(item);
    setRemark(item.remark || '');
    setSaved(false);
    setRemarkError('');
    setMachineEditOpen(false);
    setMachineEditDraft(null);
    setMachineEditError('');
  };

  const closeDetails = () => {
    if (!savingRemark && !savingMachineEdit) setSelected(null);
  };

  const openMachineEditor = () => {
    if (!selected || !canEditInventory) return;
    setMachineEditDraft(inventoryEditDraftFrom(selected));
    setMachineEditError('');
    setMachineEditOpen(true);
  };

  const closeMachineEditor = () => {
    if (savingMachineEdit) return;
    if (machineEditDirty) {
      setMachineEditDiscardConfirm(true);
      return;
    }
    setMachineEditOpen(false);
    setMachineEditDraft(null);
    setMachineEditError('');
  };

  const saveMachineEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || !machineEditDraft || !canEditInventory) return;
    const fields = {
      sn: machineEditDraft.sn.trim(),
      itemNumber: machineEditDraft.itemNumber.trim(),
      productType: machineEditDraft.productType.trim(),
      brand: machineEditDraft.brand.trim(),
      model: machineEditDraft.model.trim(),
      year: String(machineEditDraft.year ?? '').trim() ? Number(String(machineEditDraft.year ?? '').trim()) : null,
      cpu: machineEditDraft.cpu.trim(),
      ram: machineEditDraft.ram.trim(),
      gpu: machineEditDraft.gpu.trim(),
      storage: machineEditDraft.storage.trim(),
      screen: machineEditDraft.screen.trim(),
      color: machineEditDraft.productType === '手机' ? machineEditDraft.color.trim() : '',
      touchScreen: machineEditDraft.touchScreen === '' ? null : Number(machineEditDraft.touchScreen),
      purchasePrice: machineEditDraft.purchasePrice.trim() === '' ? Number.NaN : Number(machineEditDraft.purchasePrice),
    };
    if (!fields.sn || !fields.productType || !fields.brand || !fields.model) {
      setMachineEditError('SN、产品类型、品牌和型号不能为空');
      return;
    }
    if (fields.productType === '手机' && (!fields.storage || !fields.color)) {
      setMachineEditError('手机容量和颜色不能为空');
      return;
    }
    if (!Number.isFinite(fields.purchasePrice) || fields.purchasePrice < 0 || fields.purchasePrice > 1_000_000_000) {
      setMachineEditError('采购价格必须是 0 至 10 亿元之间的有效金额');
      return;
    }
    if ((fields.year !== null && (!Number.isInteger(fields.year) || fields.year < 1900 || fields.year > 2100)) ||
        (fields.touchScreen !== null && ![0, 1].includes(fields.touchScreen))) {
      setMachineEditError('年份或触屏选项格式不正确');
      return;
    }

    setSavingMachineEdit(true);
    setMachineEditError('');
    try {
      const response = await fetch('/api/inventory/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inventoryId: selected.id, expectedSn: selected.sn, fields }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error?.message || '保存机器资料失败');
      const updated: InventoryItem = { ...selected, ...(result.data?.item || result.data) };
      setSelected(updated);
      setRemark(updated.remark || '');
      setItems(current => current.map(item => item.id === updated.id ? updated : item));
      setMachineEditHistory(Array.isArray(result.data?.history) ? result.data.history : machineEditHistory);
      setMachineEditOpen(false);
      setMachineEditDraft(null);
      setReloadKey(current => current + 1);
    } catch (saveError) {
      setMachineEditError(saveError instanceof Error ? saveError.message : '保存机器资料失败');
    } finally {
      setSavingMachineEdit(false);
    }
  };

  const saveRemark = async () => {
    if (!selected) return;
    setSavingRemark(true);
    setSaved(false);
    setRemarkError('');
    try {
      const response = await fetch('/api/inventory', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: selected.id, remark }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error?.message || '保存备注失败');
      }

      const updated = result.data as InventoryItem;
      setSelected(updated);
      setRemark(updated.remark || '');
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    } catch (saveError) {
      setRemarkError(saveError instanceof Error ? saveError.message : '保存备注失败');
    } finally {
      setSavingRemark(false);
    }
  };

  const assetChanged = (machine: InventoryItem, ram: string, storage: string) => {
    const update = (item: InventoryItem) => item.id === machine.id ? { ...item, ram, storage } : item;
    setItems(current => current.map(update));
    setSelected(current => current ? update(current) : null);
    setMovementRevision(current => current + 1);
    setReloadKey(current => current + 1);
    setAssetChangeMachine(null);
    setAssetPrintError('');
    setPendingAssetPrintId(machine.id);
  };

  const printUpdatedAssetLabel = async () => {
    if (!pendingAssetPrintId || printing || assetPrintBusy) return;
    const inventoryId = pendingAssetPrintId;
    setAssetPrintBusy(true);
    setAssetPrintError('');
    try {
      await printLabels([inventoryId]);
      setPendingAssetPrintId(null);
    } catch (printError) {
      setAssetPrintError(printError instanceof Error ? printError.message : '打印标签失败，请重试');
    } finally {
      setAssetPrintBusy(false);
    }
  };

  const saveTablePreferences = (preferences: InventoryTablePreferences) => {
    if (!user?.id) return false;
    const savedPrice = !canViewAmount && tablePreferences.columns.find(column => column.key === 'purchasePrice');
    const normalized = normalizeInventoryTablePreferences(savedPrice ? {
      ...preferences,
      columns: preferences.columns.map(column => column.key === 'purchasePrice' ? savedPrice : column),
    } : preferences);
    try {
      window.localStorage.setItem(inventoryTablePreferenceStorageKey(user.id), JSON.stringify(normalized));
    } catch {
      return false;
    }
    setTablePreferences(normalized);
    setTableSettingsOpen(false);
    return true;
  };

  const saveTableColumnWidth = (key: InventoryTableColumnKey, width: number) => {
    if (!user?.id || !tablePreferencesHydrated) return;
    const next = setInventoryTableColumnWidth(tablePreferences, key, width);
    if (next === tablePreferences) return;
    setTablePreferences(next);
    try {
      window.localStorage.setItem(inventoryTablePreferenceStorageKey(user.id), JSON.stringify(next));
    } catch {
      setError('列宽已调整，但浏览器未能保存设置；刷新后可能恢复原宽度');
    }
  };

  const beginColumnResize = (event: ReactPointerEvent<HTMLSpanElement>, key: InventoryTableColumnKey, width: number) => {
    if (event.button !== 0 || !tablePreferencesHydrated) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    columnResizeSession.current = { key, pointerId: event.pointerId, startX: event.clientX, startWidth: width, currentWidth: width };
    setColumnResizePreview({ key, width });
  };

  const moveColumnResize = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const session = columnResizeSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const width = clampInventoryTableColumnWidth(session.startWidth + event.clientX - session.startX, session.startWidth);
    if (width === session.currentWidth) return;
    session.currentWidth = width;
    setColumnResizePreview({ key: session.key, width });
  };

  const finishColumnResize = (event: ReactPointerEvent<HTMLSpanElement>, useLastWidth = false) => {
    const session = columnResizeSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const width = useLastWidth
      ? session.currentWidth
      : clampInventoryTableColumnWidth(session.startWidth + event.clientX - session.startX, session.startWidth);
    columnResizeSession.current = null;
    setColumnResizePreview(null);
    const nextWidth = Math.max(width, getInventoryTableDisplayMinWidth(session.key));
    if (nextWidth !== session.startWidth) saveTableColumnWidth(session.key, nextWidth);
  };

  const adjustColumnWidthWithKeyboard = (event: KeyboardEvent<HTMLSpanElement>, key: InventoryTableColumnKey, width: number) => {
    let nextWidth = width;
    if (event.key === 'ArrowLeft') nextWidth -= event.shiftKey ? 25 : 10;
    else if (event.key === 'ArrowRight') nextWidth += event.shiftKey ? 25 : 10;
    else if (event.key === 'Home') nextWidth = getInventoryTableDisplayMinWidth(key);
    else if (event.key === 'End') nextWidth = INVENTORY_TABLE_COLUMN_MAX_WIDTH;
    else return;
    event.preventDefault();
    event.stopPropagation();
    nextWidth = Math.max(nextWidth, getInventoryTableDisplayMinWidth(key));
    if (nextWidth !== width) saveTableColumnWidth(key, nextWidth);
  };

  const permittedTablePreferences = useMemo(
    () => inventoryVisiblePreferences(tablePreferences, canViewAmount), [tablePreferences, canViewAmount],
  );
  const displayedTablePreferences = columnResizePreview
    ? setInventoryTableColumnWidth(permittedTablePreferences, columnResizePreview.key, columnResizePreview.width)
    : permittedTablePreferences;
  const selectionColumnWidth = isViewer ? 0 : 44;
  const actionColumnWidth = 44;
  const availableColumnWidth = resultsWidth - selectionColumnWidth - actionColumnWidth;
  const visibleTableColumns = getInventoryTableDisplayColumns(displayedTablePreferences.columns, availableColumnWidth);
  const warehouseVisible = visibleTableColumns.some((column) => column.key === 'warehouse');
  const tableColumnFreezingEnabled = !narrowResults && canFreezeInventoryTableColumns(visibleTableColumns, availableColumnWidth);
  const frozenOffsets = getInventoryTableFrozenOffsets(visibleTableColumns, {
    selectionWidth: selectionColumnWidth,
    actionsWidth: actionColumnWidth,
  });
  const tableMinWidth = visibleTableColumns.reduce((width, column) => width + column.width, selectionColumnWidth + actionColumnWidth);
  const cellPadding = { compact: '4px 6px', normal: '8px 8px', comfortable: '14px 10px' }[displayedTablePreferences.density];
  const headerPadding = '10px 8px';
  const warehouseName = (item: InventoryItem) => item.warehouseName || warehouses.find((w) => w.id === item.warehouseId)?.name || '未分仓';
  const destination = (item: InventoryItem) => item.destination === 'current_stock' && item.status === 'in_stock' && !item.exchangeReservationId
    ? warehouseName(item) : machineDestination(item);
  const statusPill = (item: InventoryItem) => (
    <span className={`${item.overdue ? 'status-pill danger' : statusClass(item.destination)} min-w-0 max-w-full`} title={itemStatusLabel(item)}>
      <span className="status-dot shrink-0" style={{ backgroundColor: item.customStatusColor || undefined }} /><span className="truncate">{itemStatusLabel(item)}</span>
    </span>
  );
  const stickyColumnStyle = (key: InventoryTableColumnKey, header = false): CSSProperties => {
    if (!tableColumnFreezingEnabled) return {};
    const offsets = frozenOffsets[key];
    if (!offsets) return {};
    return {
      position: 'sticky',
      ...(offsets.left !== undefined ? { left: offsets.left } : {}),
      ...(offsets.right !== undefined ? { right: offsets.right } : {}),
      zIndex: header ? 30 : 10,
      backgroundColor: header ? 'white' : 'var(--inventory-row, white)',
    };
  };
  const fixedColumnStyle = (side: 'left' | 'right', header = false): CSSProperties => {
    if (!tableColumnFreezingEnabled) return {};
    return {
      position: 'sticky',
      [side]: 0,
      zIndex: header ? 40 : 20,
      backgroundColor: header ? 'white' : 'var(--inventory-row, white)',
    };
  };
  const renderTableCell = (item: InventoryItem, key: InventoryTableColumnKey) => {
    switch (key) {
      case 'machine':
        return <div className="line-clamp-2 font-semibold leading-5 text-ink-deep [overflow-wrap:anywhere]" title={productName(item)}>{productName(item)}</div>;
      case 'productType':
        return <span className="block truncate" title={item.productType || '-'}>{item.productType || '-'}</span>;
      case 'brand':
        return <span className="block truncate" title={item.brand || '-'}>{item.brand || '-'}</span>;
      case 'model':
        return <span className="block truncate" title={item.model || '-'}>{item.model || '-'}</span>;
      case 'year':
        return item.year || '-';
      case 'configuration':
        return <InventoryConfiguration item={item} />;
      case 'cpu':
        return <span className="block truncate" title={formatCPUDisplay(item.cpu) || '-'}>{formatCPUDisplay(item.cpu) || '-'}</span>;
      case 'ram':
        return item.ram || '-';
      case 'storage':
        return item.storage || '-';
      case 'gpu':
        return <span className="block truncate" title={formatGPUDisplay(item.gpu) || '-'}>{formatGPUDisplay(item.gpu) || '-'}</span>;
      case 'screen':
        return formatScreenDisplay(item.screen) || '-';
      case 'touchScreen':
        return item.touchScreen == null ? '未记录' : item.touchScreen ? '是' : '否';
      case 'remarks':
        return <InventoryRemarks remark={item.remark} skuRemark={item.skuRemark} />;
      case 'machineRemark':
        return <span className="block truncate text-ink-soft" title={item.remark || undefined}>{item.remark?.trim()}</span>;
      case 'skuRemark':
        return <span className="block truncate text-ink-soft" title={item.skuRemark || undefined}>{item.skuRemark?.trim()}</span>;
      case 'serial':
        return <><InventoryIdentifier value={item.sn} label="SN" />{item.itemNumber && <InventoryIdentifier value={item.itemNumber} label="编号" secondary />}</>;
      case 'sn':
        return <InventoryIdentifier value={item.sn} label="SN" />;
      case 'itemNumber':
        return item.itemNumber ? <InventoryIdentifier value={item.itemNumber} label="编号" /> : '-';
      case 'source':
        return <><div className="truncate text-[12px] text-ink" title={item.supplierName || '-'}>{item.supplierName || '-'}</div><div className="mt-1 truncate font-mono text-[11px] text-ink-soft" title={item.purchaseNo || '-'}>{item.purchaseNo || '-'}</div></>;
      case 'supplier':
        return <span className="block truncate" title={item.supplierName || '-'}>{item.supplierName || '-'}</span>;
      case 'purchaseNo':
        return <span className="block truncate font-mono" title={item.purchaseNo || '-'}>{item.purchaseNo || '-'}</span>;
      case 'warehouse':
        return <span className="block truncate" title={warehouseName(item)}>{warehouseName(item)}</span>;
      case 'purchasePrice': {
        const price = formatMoney(item.purchasePrice);
        return <span className="block truncate text-right font-medium tabular-nums text-ink-deep" title={price}>{price}</span>;
      }
      case 'status':
      case 'statusOnly': {
        const capabilities = inventoryBusinessCapabilityText(item);
        return <div className="min-w-0 text-xs leading-5">
          {statusPill(item)}
          <div className="text-[11px] text-ink [overflow-wrap:anywhere]" title={capabilities}>{capabilities}</div>
          {key === 'status' && showInventoryDestination(item, warehouseVisible) && <div className="truncate text-ink-soft" title={destination(item)}>{destination(item)}</div>}
        </div>;
      }
      case 'destination':
        return <span className="block truncate text-ink-soft" title={destination(item)}>{destination(item)}</span>;
      case 'inboundDate':
        return item.inboundDays === null ? '待核实' : formatDate(item.inboundDate);
      case 'inbound':
      case 'inboundDays': {
        const age = inventoryAge(item);
        return <div className="text-xs leading-5 tabular-nums"><div className={age.color}>{age.text}</div>
          {key === 'inbound' && <div className="text-ink-soft">{item.inboundDays === null ? '待核实' : formatDate(item.inboundDate)}</div>}
        </div>;
      }
    }
  };

  const selectedAge = selected && inventoryAge(selected);
  const workspaceNavigation = <div role="tablist" aria-label="库存工作区" className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl border border-line/70 bg-white/55 p-1">
    <button type="button" role="tab" aria-selected={activeWorkspace === 'list'} onClick={() => selectWorkspace('list')} className={'inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm transition ' + (activeWorkspace === 'list' ? 'bg-white text-primary shadow-sm' : 'text-ink-soft hover:bg-white/70')}><PackageOpen className="h-4 w-4" />库存清单</button>
    <button type="button" role="tab" aria-selected={activeWorkspace === 'transfers'} onClick={() => selectWorkspace('transfers')} className={'inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm transition ' + (activeWorkspace === 'transfers' ? 'bg-white text-primary shadow-sm' : 'text-ink-soft hover:bg-white/70')}><ArrowRightLeft className="h-4 w-4" />库存调拨</button>
  </div>;

  return (
    <div className="max-w-[1400px] mx-auto page-transition-enter inventory-page-shell" data-inventory-view={activeWorkspace}>
      {printPortal}
      <header className="inventory-page-overview">
        <h1 className="sr-only">库存清单</h1>
        {isViewer ? <span className="text-xl font-bold tracking-wide text-ink-deep">库存清单</span> : workspaceNavigation}
        {!isViewer && activeWorkspace === 'list' && (
          <button type="button" onClick={() => openInventoryAnalysis(router, currentListQuery)}
            className="btn-ghost inline-flex items-center gap-1.5 text-xs"><BarChart3 className="h-4 w-4" />库存分析</button>
        )}
      </header>

      <WorkspaceSection active={activeWorkspace === 'list'}>
      <section className="glass inventory-controls relative z-10 mb-3 p-3">
        <div className="inventory-status-bar mb-2 flex w-full min-w-0 flex-wrap items-center gap-1.5 border-b border-line/60 pb-2" role="group" aria-label="按去向筛选库存" title="各去向台数按所选仓库汇总">
          {PRIMARY_DESTINATIONS.map(key => (
            <button key={key} type="button" aria-pressed={status === key} onClick={() => selectStatus(key)}
              className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${status === key ? 'bg-primary text-white shadow-sm' : 'text-ink hover:bg-primary/5'}`}>
              {destinationLabels[key]} <b className="tabular-nums">{key === 'all' ? stats.total : stats.places[key] || 0}</b>
            </button>
          ))}
          {otherDestinations.length > 0 && <div className="inventory-other-destinations w-40 max-w-full shrink-0 tabular-nums" data-selected={Boolean(selectedOtherDestination)}>
            <CustomSelect compact aria-label="其他去向" placeholder="其他去向" highlighted={Boolean(selectedOtherDestination)}
              value={selectedOtherDestination} onChange={selectStatus}
              options={otherDestinations.map(key => ({ value: key, label: `${destinationLabels[key]} ${stats.places[key] || 0}` }))} />
          </div>}
        </div>
        {focusedInventoryId && (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
            <span>正在查看关联的机器档案</span>
            <button type="button" className="btn-ghost inline-flex items-center gap-1" onClick={clearInventoryFocus}><X className="h-3.5 w-3.5" />清除档案定位</button>
          </div>
        )}
        <div role="group" aria-label="库存搜索" className="inventory-search grid min-w-0 gap-2.5">
            <form onSubmit={submitMachineSearch} className="min-w-0">
              <label htmlFor="inventory-machine-search" className="mb-1.5 block text-[11px] font-medium text-ink-soft">SN / 编号</label>
              <MachineSearchInput<InventoryItem>
                inputId="inventory-machine-search"
                value={searchInput}
                onChange={setSearchInput}
                onClear={() => searchMachines('')}
                endpoint={`/api/inventory/lookup?context=inventory&searchMode=machine${filters.warehouseId ? `&warehouseId=${encodeURIComponent(filters.warehouseId)}` : ''}`}
                onSelect={item => selectMachineSerials([item.sn])}
                onSelectMany={(_items, serials) => selectMachineSerials(uniqueMachineScanTokens([...serialSearchTokens.current, ...serials]))}
                onSearch={searchMachines}
                scanEnabled
                batchEnabled
                batchButtonPlacement="inline"
                searchOnEnter
                placeholder="搜索 SN 或编号，支持扫码"
                ariaLabel="按 SN 或编号搜索库存机器"
              />
            </form>
            <form onSubmit={submitConfigSearch} className="min-w-0">
              <label htmlFor="inventory-config-search" className="mb-1.5 block text-[11px] font-medium text-ink-soft">品牌、型号与配置</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" aria-hidden="true" />
                <input id="inventory-config-search" type="text" value={configSearchInput} onChange={event => setConfigSearchInput(event.target.value)} placeholder="品牌、型号、CPU、内存、硬盘、显卡、屏幕、单号或备注" aria-label="按品牌、型号、配置、单号或备注搜索库存" className="field w-full pl-10 pr-10" />
                {configSearchInput && <button type="button" onClick={clearConfigSearch} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-soft transition hover:bg-primary/5 hover:text-ink-deep active:scale-95" aria-label="清除配置搜索"><X className="h-4 w-4" /></button>}
              </div>
            </form>
        </div>

        <div className="mt-2 flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button ref={statusMenuTriggerRef} type="button" aria-haspopup="dialog" aria-expanded={statusMenuOpen} aria-controls="inventory-other-statuses" onClick={toggleStatusMenu}
              className={`inventory-status-trigger inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-xs transition-colors ${customStatusIds.length ? 'border-primary/25 bg-primary/10 text-primary' : 'border-line/70 bg-white text-ink hover:bg-primary/5'}`}>
              自定义状态{customStatusIds.length > 0 && <b>{customStatusIds.length}</b>}<ChevronDown className="h-3.5 w-3.5" />
            </button>
            <div className="w-32 max-w-full">
              <CustomSelect compact aria-label="业务资格" value={business} options={BUSINESS_OPTIONS} highlighted={Boolean(business)}
                onChange={value => { setBusiness(value); setPage(1); }} />
            </div>
            <button type="button" onClick={toggleFilters} aria-expanded={filtersOpen} aria-controls="inventory-combined-filters" className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[12px] font-medium transition-colors ${filtersOpen || activeFilterCount > 0 ? 'border-primary/40 bg-primary/10 text-primary' : 'border-primary/25 bg-white text-primary hover:bg-primary/5'}`}><SlidersHorizontal className="h-4 w-4" />组合筛选{activeFilterCount > 0 && <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] text-white">已启用 {activeFilterCount}</span>}{hasUnappliedFilters && <span className="rounded-full bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning">未应用</span>}<ChevronDown className={`h-3.5 w-3.5 transition-transform ${filtersOpen ? 'rotate-180' : ''}`} /></button>
            {hasListFilters && <button type="button" className="min-h-9 text-xs text-primary hover:underline" onClick={clearListFilters} title="保留当前去向，清除搜索、状态、业务资格和组合筛选">清除筛选</button>}
          </div>
          <InventoryListActions
            isAdmin={isAdmin}
            isViewer={isViewer}
            viewMode={viewMode}
            onViewModeChange={selectView}
            tablePreferencesHydrated={tablePreferencesHydrated}
            onRegisterStatus={() => setStatusDialog({ mode: 'register' })}
            onManageStatus={() => setStatusDialog({ mode: 'manage' })}
            onColumnSettings={() => setTableSettingsOpen(true)}
            onExport={() => openInventoryExport('filtered')}
            onRefresh={() => setReloadKey(key => key + 1)}
            loading={loading}
          />
        </div>

        {statusMenuOpen && statusMenuAvailable && createPortal(<div ref={statusMenuRef} id="inventory-other-statuses" role="dialog" aria-label="选择自定义状态" tabIndex={-1} className="fixed z-[12000] flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-line bg-white shadow-xl">
          <div className="border-b border-line/70 p-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-soft" aria-hidden="true" />
              <input ref={statusMenuSearchRef} value={statusMenuSearch} onChange={event => setStatusMenuSearch(event.target.value)} placeholder="搜索自定义状态" aria-label="搜索自定义状态" className="field h-9 pl-8 text-xs" />
            </div>
          </div>
          <div role="group" aria-label="匹配任一选中状态" className="min-h-12 overflow-y-auto overscroll-contain p-1.5">
            {statusMenuOptions.map(item => (
              <label key={item.id} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-ink-deep hover:bg-primary/5">
                <input type="checkbox" checked={customStatusIds.includes(item.id)} onChange={() => toggleCustomStatus(item.id)} className="accent-primary" />
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.name}</span>
                {pinnedStatusIds.includes(item.id) && <Pin className="h-3 w-3 shrink-0 text-ink-soft" aria-label="已置顶" />}
                {!item.isActive && <span className="shrink-0 text-[10px] text-ink-soft">已停用</span>}
                <span className="tabular-nums text-ink-soft" title="当前仓库范围内的机器数">{Number(item.machineCount || 0)}</span>
              </label>
            ))}
            {!statusMenuOptions.length && <p className="px-2.5 py-5 text-center text-xs text-ink-soft">没有匹配的自定义状态</p>}
          </div>
          <div className="flex items-center gap-3 border-t border-line/70 p-2 text-xs">
            <span className="mr-auto text-ink-soft">匹配任一 · 已选 {customStatusIds.length}</span>
            <button type="button" className="text-primary disabled:opacity-40" disabled={!customStatusIds.length} onClick={() => { setCustomStatusIds([]); setPage(1); }}>清空</button>
            <button type="button" className="btn-ghost" onClick={() => { setStatusMenuOpen(false); statusMenuTriggerRef.current?.focus({ preventScroll: true }); }}>完成</button>
          </div>
        </div>, document.body)}
        {customStatusIds.length > 0 && <div className="mt-2 flex max-h-20 w-full flex-wrap gap-1.5 overflow-y-auto" aria-label="已选自定义状态">
          {customStatusIds.map(id => {
            const label = statusDefinitions.find(item => item.id === id)?.name || '未识别的状态';
            return <button key={id} type="button" onClick={() => toggleCustomStatus(id)} aria-label={`移除状态 ${label}`} title={label} className="inline-flex max-w-full items-center gap-1 rounded-md bg-primary/5 px-2 py-1 text-[11px] text-primary">
              <span className="max-w-44 truncate">{label}</span><X className="h-3 w-3 shrink-0" />
            </button>;
          })}
        </div>}
      </section>

      {filtersOpen && (
        <section id="inventory-combined-filters" className="glass mb-4 border border-primary/10 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2 text-[13px] font-medium text-ink-deep"><Filter className="h-4 w-4 text-primary" />组合筛选</div><span className="text-[11px] text-ink-soft">条件可组合使用；应用后回到第 1 页</span></div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block"><span className="mb-1.5 block text-[11px] text-ink-soft">仓库</span><CustomSelect value={filterDraft.warehouseId} onChange={value => { setFilterModelsLoading(Boolean(filterDraft.brand)); setFilterDraft(current => ({ ...current, warehouseId: value, model: '' })); }} options={[{ value: '', label: '全部授权仓库' }, ...warehouses.map(w => ({ value: w.id, label: w.name }))]} placeholder="全部授权仓库" /></label><FilterSelect label="品牌" value={filterDraft.brand} options={filterOptions.brands} onChange={(value) => { setFilterModelsLoading(Boolean(value)); setFilterOptions(current => ({ ...current, models: [] })); setFilterDraft((current) => ({ ...current, brand: value, model: '' })); }} />
            <FilterSelect label="型号" value={filterDraft.model} options={filterOptions.models} onChange={(value) => setFilterDraft((current) => ({ ...current, model: value }))} disabled={!filterDraft.brand || filterModelsLoading || !filterOptions.models.length} emptyLabel={!filterDraft.brand ? '请先选择品牌' : filterModelsLoading ? '正在加载型号…' : filterOptions.models.length ? '全部型号' : '该品牌暂无库存型号'} />
            <label className="block"><span className="mb-1.5 block text-[11px] text-ink-soft">入库日期起</span><input type="date" value={filterDraft.inboundFrom} onChange={(event) => setFilterDraft((current) => ({ ...current, inboundFrom: event.target.value }))} className="field" /></label>
            <label className="block"><span className="mb-1.5 block text-[11px] text-ink-soft">入库日期止</span><input type="date" value={filterDraft.inboundTo} onChange={(event) => setFilterDraft((current) => ({ ...current, inboundTo: event.target.value }))} className="field" /></label>
            {extraFilterKeys.map(key => {
              const definition = EXTRA_INVENTORY_FILTERS.find(item => item.key === key)!;
              return <label key={key} className="block min-w-0"><span className="mb-1.5 block text-[11px] text-ink-soft">{definition.label}</span>{key === 'touchScreen'
                ? <CustomSelect aria-label="按触屏筛选" value={filterDraft.touchScreen} onChange={value => setFilterDraft(current => ({ ...current, touchScreen: value }))} options={[{ value: '', label: '不限' }, { value: '1', label: '触屏' }, { value: '0', label: '非触屏' }]} />
                : <input type="text" value={filterDraft[key]} onChange={event => setFilterDraft(current => ({ ...current, [key]: event.target.value }))} maxLength={200} placeholder={definition.placeholder} className="field" />}</label>;
            })}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line/60 pt-4">
            <span className="text-[11px] text-ink-soft">添加筛选条件</span>
            <div className="min-w-[200px] flex-1 sm:max-w-xs"><CustomSelect aria-label="选择要添加的库存筛选条件" value={newFilterKey} onChange={value => setNewFilterKey(value as ExtraInventoryFilterKey)} options={EXTRA_INVENTORY_FILTERS.filter(field => !extraFilterKeys.includes(field.key)).map(field => ({ value: field.key, label: field.label }))} placeholder="选择条件" /></div>
            <button type="button" onClick={addFilterField} disabled={!newFilterKey} className="btn-ghost inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50"><Check className="h-4 w-4" />添加</button>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2"><button type="button" onClick={clearFilterDraft} className="btn-ghost">清空组合条件</button><button type="button" onClick={closeFilters} className="btn-ghost">取消</button><button type="button" onClick={applyFilters} className="btn-primary inline-flex items-center gap-1.5"><Check className="h-4 w-4" />应用筛选</button></div>
        </section>
      )}

      {activeFilterEntries.length > 0 && <div className="mb-4 flex flex-wrap items-center gap-2" aria-label="已应用的组合筛选条件"><span className="text-[11px] text-ink-soft">已应用</span>{activeFilterEntries.map(([key, value]) => <button key={key} type="button" onClick={() => removeActiveFilter(key)} title={`清除${filterFieldLabel(key)}筛选`} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-primary/15 bg-white/75 px-2.5 py-1 text-[11px] text-ink-deep transition hover:border-primary/30 hover:bg-primary/5"><span className="text-ink-soft">{filterFieldLabel(key)}</span><span className="max-w-[180px] truncate">{filterFieldValue(key, value)}</span><X className="h-3 w-3 shrink-0 text-ink-soft" /></button>)}<button type="button" onClick={resetFilters} className="text-[11px] font-medium text-primary hover:underline">清空组合筛选</button></div>}

      {error && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-danger/20 bg-danger/5 px-4 py-3 text-[13px] text-danger">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} title="关闭提示" aria-label="关闭提示" className="p-1 hover:bg-danger/10 rounded-md"><X className="w-4 h-4" /></button>
        </div>
      )}

      <section ref={resultsRef} className="glass overflow-hidden">
        <div className="flex h-12 min-w-0 items-center gap-3 overflow-x-auto whitespace-nowrap border-b border-line/60 px-3 text-xs text-ink-soft">
          <span role="status" className="flex shrink-0 flex-col gap-x-4 sm:flex-row sm:items-center">
            <span>当前匹配 <b className="tabular-nums text-ink-deep">{total}</b> 台</span>
            {canViewAmount && matchedCost !== null && <span>{status === 'current_stock' ? '在库采购成本' : '采购成本合计'} <b className="tabular-nums text-ink-deep">{formatMoney(matchedCost)}</b></span>}
          </span>
          {!isViewer && checkedItems.length > 0 && <>
            <span className="inline-flex shrink-0 items-center gap-1 text-primary"><CheckSquare className="hidden h-4 w-4 sm:block" />已选 <b>{checkedItems.length}</b> 台</span>
            <div role="group" aria-label="所选机器操作" className="inventory-batch flex h-full shrink-0 items-center">
              {isAdmin && checkedItems.length === 1 && checkedItems[0].status === 'in_stock' && <button type="button" onClick={() => setAssetChangeMachine(checkedItems[0])}><MemoryStick />资产变更</button>}
              {isAdmin && <button type="button" onClick={() => setStatusDialog({ mode: 'register', machines: checkedItems })} title="登记或变更所选机器状态"><Wrench />登记 / 转状态</button>}
              <button type="button" onClick={transferSelectedMachines}><ArrowRightLeft />调拨所选</button>
              <button type="button" onClick={openPrintSelected}><Printer />打印所选标签</button>
              <button type="button" onClick={() => openInventoryExport('selected')}><FileDown />导出所选</button>
            </div>
            <button type="button" onClick={() => { setCheckedIds(new Set()); setCheckedMachines(new Map()); }} className="shrink-0 py-2 hover:text-ink-deep">清除选择</button>
          </>}
        </div>
        {loading && items.length === 0 ? (
          <div className="p-12 text-center text-[13px] text-ink-soft">加载中...</div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary-alpha-12 mb-4"><PackageOpen className="w-8 h-8 text-primary" /></div>
            <p className="text-ink-soft text-[13px]">{destinationLabels[status]}下没有匹配的机器</p>
            {status !== 'all' && stats.total > 0 && <button type="button" className="mt-2 text-xs text-primary hover:underline" onClick={() => selectStatus('all')}>在全部档案中查找 →</button>}
          </div>
        ) : viewMode === 'table' ? (
          <div className="overflow-x-auto" role="region" aria-label="库存表格，可左右滚动" tabIndex={0}>
            <table className="data-table inventory-results text-[13px]" data-density={displayedTablePreferences.density} style={{ width: `${tableMinWidth}px`, tableLayout: 'fixed' }}>
              <colgroup>
                {!isViewer && <col style={{ width: `${selectionColumnWidth}px` }} />}
                {visibleTableColumns.map((column) => <col key={column.key} style={{ width: `${column.width}px` }} />)}
                <col style={{ width: `${actionColumnWidth}px` }} />
              </colgroup>
              <thead><tr>
                {!isViewer && <th className="inventory-fixed-column" style={{ width: selectionColumnWidth, padding: headerPadding, textAlign: 'center', ...fixedColumnStyle('left', true) }}><input type="checkbox" checked={allPageChecked} onChange={togglePageChecked} aria-label="选择当前页全部机器" /></th>}
                {visibleTableColumns.map((column) => {
                  const label = tableHeadings[column.key] ?? INVENTORY_TABLE_COLUMN_DEFINITIONS.find((definition) => definition.key === column.key)?.label ?? column.key;
                  return <th key={column.key} className={`group relative ${tableColumnFreezingEnabled && frozenOffsets[column.key] ? 'inventory-configurable-frozen' : ''}`} style={{ width: column.width, padding: headerPadding, letterSpacing: 0, ...stickyColumnStyle(column.key, true) }}>
                    <span className={`block truncate pr-2 ${column.key === 'purchasePrice' ? 'text-right' : ''}`} title={label}>{label}</span>
                    <span
                      role="separator"
                      aria-label={`调整${label}列宽`}
                      aria-orientation="vertical"
                      aria-valuemin={getInventoryTableDisplayMinWidth(column.key)}
                      aria-valuemax={INVENTORY_TABLE_COLUMN_MAX_WIDTH}
                      aria-valuenow={column.baseWidth}
                      tabIndex={tablePreferencesHydrated ? 0 : -1}
                      aria-disabled={!tablePreferencesHydrated}
                      title="拖动调整列宽；方向键微调"
                      onPointerDown={(event) => beginColumnResize(event, column.key, column.baseWidth)}
                      onPointerMove={moveColumnResize}
                      onPointerUp={(event) => finishColumnResize(event)}
                      onPointerCancel={(event) => finishColumnResize(event, true)}
                      onLostPointerCapture={(event) => finishColumnResize(event, true)}
                      onKeyDown={(event) => adjustColumnWidthWithKeyboard(event, column.key, column.baseWidth)}
                      className={`absolute inset-y-0 right-0 z-50 flex w-3 touch-none select-none items-center justify-center outline-none focus-visible:bg-primary/10 ${tablePreferencesHydrated ? 'cursor-col-resize' : 'pointer-events-none'}`}
                    ><span className="h-5 w-0.5 rounded-full bg-line-strong transition-colors group-hover:bg-primary group-focus-visible:bg-primary" /></span>
                  </th>;
                })}
                <th className="inventory-fixed-column" style={{ width: actionColumnWidth, padding: headerPadding, textAlign: 'center', letterSpacing: 0, ...fixedColumnStyle('right', true) }}>详情</th>
              </tr></thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} aria-selected={!isViewer && checkedIds.has(item.id)} onClick={() => openDetails(item)} className="cursor-pointer">
                    {!isViewer && <td className="inventory-fixed-column text-center" onClick={(event) => event.stopPropagation()} style={{ width: selectionColumnWidth, padding: 0, ...fixedColumnStyle('left') }}><label className="flex h-11 cursor-pointer items-center justify-center"><input type="checkbox" checked={checkedIds.has(item.id)} onChange={() => toggleChecked(item.id)} aria-label={`选择 ${item.sn}`} /></label></td>}
                    {visibleTableColumns.map((column) => <td key={column.key} className={tableColumnFreezingEnabled && frozenOffsets[column.key] ? 'inventory-configurable-frozen' : undefined} style={{ width: column.width, padding: cellPadding, ...stickyColumnStyle(column.key) }}>{renderTableCell(item, column.key)}</td>)}
                    <td className="inventory-fixed-column text-center" style={{ width: actionColumnWidth, padding: 0, ...fixedColumnStyle('right') }}><button type="button" onClick={(event) => { event.stopPropagation(); openDetails(item); }} title="查看机器详情" aria-label={`查看 ${item.sn} 详情`} className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-primary transition-colors hover:bg-primary/10"><Eye className="h-4 w-4" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="inventory-cards grid gap-3 p-3">
            {items.map((item) => {
              const age = inventoryAge(item);
              return <article key={item.id} className={`min-w-0 rounded-xl border p-4 transition-shadow hover:shadow-md ${!isViewer && checkedIds.has(item.id) ? 'border-primary/40 bg-primary/5' : 'border-line/70 bg-white/60'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="line-clamp-2 text-[15px] font-semibold text-ink-deep [overflow-wrap:anywhere]" title={productName(item)}>{productName(item)}</h3>
                    <p className="mt-1 text-[11px] text-ink-soft">{item.productType || '未分类'}</p>
                  </div>
                  <div className="flex max-w-[50%] shrink-0 items-center gap-2">{!isViewer && <input className="shrink-0" type="checkbox" checked={checkedIds.has(item.id)} onChange={() => toggleChecked(item.id)} aria-label={`选择 ${item.sn}`} />}{statusPill(item)}</div>
                </div>
                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-3"><span className="shrink-0 text-ink-soft">SN / IMEI</span><InventoryIdentifier value={item.sn} label="SN" /></div>
                  {item.itemNumber && <div className="flex items-center justify-between gap-3"><span className="shrink-0 text-ink-soft">编号</span><InventoryIdentifier value={item.itemNumber} label="编号" /></div>}
                  <div className="flex items-start justify-between gap-3 text-right"><span className="shrink-0 leading-5 text-ink-soft">配置</span><InventoryConfiguration item={item} /></div>
                  <div className="flex items-center justify-between gap-3"><span className="shrink-0 text-ink-soft">归属仓</span><span className="truncate text-ink-deep" title={warehouseName(item)}>{warehouseName(item)}</span></div>
                  {item.customStatusName && <div className="flex justify-between gap-3"><span className="shrink-0 text-ink-soft">自定义状态</span><span className="text-right text-ink-deep [overflow-wrap:anywhere]">{item.customStatusName}</span></div>}
                  <div className="flex justify-between gap-3"><span className="shrink-0 text-ink-soft">业务资格</span><span className="text-right text-ink-deep">{inventoryBusinessCapabilityText(item)}</span></div>
                  {showInventoryDestination(item, true) && <div className="flex justify-between gap-3"><span className="shrink-0 text-ink-soft">去向</span><span className="text-right text-ink-deep [overflow-wrap:anywhere]">{destination(item)}</span></div>}
                  <div className="flex items-center justify-between gap-3"><span className="shrink-0 text-ink-soft">供应商</span><span className="truncate text-right text-ink-deep">{item.supplierName || '-'}</span></div>
                  {canViewAmount && <div className="flex items-center justify-between gap-3"><span className="text-ink-soft">采购价</span><span className="font-mono font-semibold text-ink-deep">{formatMoney(item.purchasePrice)}</span></div>}
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-ink-soft">首次入库日期</span><span>{renderTableCell(item, 'inboundDate')}</span></div>
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-ink-soft">{age.label}</span><span className={age.color}>{age.value}</span></div>
                  {(item.remark?.trim() || item.skuRemark?.trim()) && <div className="flex items-start justify-between gap-3"><span className="shrink-0 text-ink-soft">备注</span><div className="min-w-0 text-right"><InventoryRemarks remark={item.remark} skuRemark={item.skuRemark} /></div></div>}
                </div>
                <div className="mt-4 flex items-center justify-end border-t border-line/60 pt-3"><button type="button" onClick={() => openDetails(item)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] text-primary transition-colors hover:bg-primary/10"><Eye className="h-3.5 w-3.5" />详情</button></div>
              </article>;
            })}
          </div>
        )}

        {items.length > 0 && (
          <footer className="flex items-center justify-between gap-3 border-t border-line/60 px-4 py-3 text-[12px] text-ink-soft">
            <span>共 {total} 条记录</span>
            <div className="flex flex-wrap items-center justify-end gap-2"><label className="flex items-center gap-2">每页<CustomSelect aria-label="库存每页显示条数" value={String(pageSize)} onChange={value => { setPageSize(Number(value)); setPage(1); }} options={[20, 50, 100].map(value => ({ value: String(value), label: `${value} 条` }))} /></label><button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1 || loading} title="上一页" aria-label="上一页" className="p-1.5 hover:bg-white/70 rounded-md"><ChevronLeft className="w-4 h-4" /></button><span className="text-center">第 {page} / {totalPages} 页</span><button type="button" onClick={() => setPage((current) => Math.min(totalPages, current + 1))} disabled={page >= totalPages || loading} title="下一页" aria-label="下一页" className="p-1.5 hover:bg-white/70 rounded-md"><ChevronRight className="w-4 h-4" /></button><label className="flex items-center gap-1">跳至<input type="number" min="1" max={totalPages} value={pageJump} onChange={event => setPageJump(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') applyPageJump(); }} className="field h-8 w-16 px-2 text-center" aria-label="跳转到库存页码" />页</label><button type="button" onClick={applyPageJump} disabled={loading} className="btn-ghost px-2 py-1">跳转</button></div>
          </footer>
        )}
      </section>

      {selected && selectedAge && active && (
        <div className="fixed inset-x-0 bottom-0 top-[100px] z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="库存详情">
          <button type="button" onClick={closeDetails} className="absolute inset-0 bg-ink-deep/20 backdrop-blur-[2px]" aria-label="关闭详情" />
          <aside className="drawer-panel relative z-10 flex h-full w-full max-w-[480px] flex-col bg-paper/95 backdrop-blur-xl shadow-2xl">
            <header className="flex items-start justify-between border-b border-line px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><h2 className="text-base font-semibold text-ink-deep">库存详情</h2>{statusPill(selected)}</div>
                <div className="mt-1 flex items-center gap-1"><p className="break-all font-mono text-xs text-ink-soft">{selected.sn}</p><CopyTextButton value={selected.sn} label="SN" /></div>
              </div>
              <button type="button" onClick={closeDetails} title="关闭" aria-label="关闭" className="shrink-0 rounded-lg p-2 text-ink-soft hover:bg-white/70"><X className="h-4 w-4" /></button>
            </header>

            <div className="flex-1 overflow-y-auto p-5">
              {selected.itemNumber && <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-line/70 bg-white/60 px-3 py-2 text-xs"><dl><DetailField label="编号" value={selected.itemNumber} /></dl><CopyTextButton value={selected.itemNumber} label="编号" /></div>}
              <div className="mb-5 rounded-xl border border-line/70 bg-white/45 p-4"><div className="mb-3 flex items-center gap-2 text-[13px] font-medium text-ink-deep [overflow-wrap:anywhere]"><Pencil className="h-4 w-4 shrink-0 text-primary" />{productName(selected)}</div><dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[12px]"><DetailField label="归属仓" value={warehouseName(selected)} /><DetailField label="产品类型" value={selected.productType} /><DetailField label="品牌型号" value={productName(selected)} />{canViewAmount && <DetailField label="采购价格" value={formatMoney(selected.purchasePrice)} />}{selected.productType === '手机' ? <><DetailField label="存储容量" value={selected.storage} /><DetailField label="颜色" value={selected.color} /></> : <><DetailField label="CPU" value={formatCPUDisplay(selected.cpu)} /><DetailField label="内存" value={selected.ram} /><DetailField label="显卡" value={formatGPUDisplay(selected.gpu)} /><DetailField label="硬盘" value={selected.storage} /><DetailField label="屏幕" value={formatScreenDisplay(selected.screen)} /><DetailField label="触屏" value={selected.touchScreen === null ? '未填写' : selected.touchScreen ? '是' : '否'} /></>}<DetailField label="供应商" value={selected.supplierName} /><DetailField label="采购单号" value={selected.purchaseNo} /><DetailField label="首次入库日期" value={selected.inboundDays === null ? '待核实' : formatDate(selected.inboundDate)} />
                <DetailField label="首次入库距今" value={selected.inboundDays === null ? '待核实' : `${selected.inboundDays} 天`} />
                {selected.destination === 'current_stock' && <DetailField label={selectedAge.label} value={selectedAge.value} />}
                {selected.customStatusName && <DetailField label="自定义状态" value={selected.customStatusName} />}
                {selected.saleOrderNo && <DetailField label="销售单号" value={selected.saleOrderNo} />}
                <DetailField label="业务资格" value={inventoryBusinessCapabilityText(selected)} />
                {selected.destination === 'renting' && <DetailField label={selected.overdue ? '逾期未还' : '租赁到期日'} value={selected.dueDate ? formatDate(selected.dueDate) : '待核实'} />}{selected.soldDate && <DetailField label="售出日期" value={formatDate(selected.soldDate)} />}{canViewAmount && selected.sellingPrice !== null && <DetailField label="销售价格" value={formatMoney(selected.sellingPrice)} />}</dl></div>
              <section className="mb-5 rounded-xl border border-primary/15 bg-primary/5 p-4"><p className="text-xs text-ink-soft">当前去向</p><p className="mt-2 text-sm text-ink-deep [overflow-wrap:anywhere]">{destination(selected)}</p>{selected.exchangeReservationId && isAdmin && <Link href={`/after-sales?recordId=${encodeURIComponent(selected.exchangeReservationId)}`} className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-primary">查看换货预留单 {selected.exchangeReservationNo}</Link>}{selected.afterSaleId && isAdmin && <Link href={`/after-sales?recordId=${encodeURIComponent(selected.afterSaleId)}`} className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-primary">查看关联售后单 {selected.afterSaleNo}</Link>}{isAdmin && <Link href={`/sales/records?search=${encodeURIComponent(selected.sn)}`} className="mt-3 flex text-xs font-medium text-primary">查询本机销售历史</Link>}</section>{selected.statusRecord && <section className="mb-5 rounded-xl border border-line/70 bg-white/60 p-4"><h3 className="mb-3 text-sm font-medium">当前状态登记</h3><dl className="grid grid-cols-2 gap-3 text-xs"><DetailField label="原因" value={selected.statusRecord.reason} /><DetailField label="实际位置" value={`${selected.statusRecord.locationType === 'external' ? '外部 · ' : ''}${selected.statusRecord.location || '未填写'}`} /><DetailField label="位置类别" value={selected.destination === 'unverified' ? '待核实' : selected.statusRecord.locationType === 'external' ? '外部保管' : '仓内'} /><DetailField label="负责人" value={selected.statusRecord.responsiblePerson} /><DetailField label="预计归还" value={formatDate(selected.statusRecord.expectedReturnDate)} /><DetailField label="登记时间" value={formatDisplayDateTime(selected.statusRecord.createdAt || selected.statusRecord.startedAt)} /></dl>{selected.statusRecord.remark && <p className="mt-3 whitespace-pre-wrap text-xs text-ink-soft">{selected.statusRecord.remark}</p>}</section>}
              <div className="mb-4 flex flex-wrap gap-2">{canEditInventory && <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={openMachineEditor}><Pencil className="h-4 w-4" />编辑机器资料</button>}{isAdmin && (selected.status === 'in_stock' || selected.status === 'custom') && <>{selected.status === 'in_stock' && <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={() => setAssetChangeMachine(selected)}><MemoryStick className="h-4 w-4" />资产变更</button>}<button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={() => setStatusDialog({ mode: selected.status === 'custom' ? 'restore' : 'register', machine: selected })}><Wrench className="h-4 w-4" />{selected.status === 'custom' ? '转状态 / 纠错' : '登记机器状态'}</button>{isSystemAccount && selected.status === 'in_stock' && <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-danger/20 px-3 py-2 text-xs text-danger transition hover:bg-danger/5" onClick={() => setPurgeMachine(selected)}><Trash2 className="h-4 w-4" />永久删除</button>}</>}</div>
              <label htmlFor="inventory-remark" className="mb-2 block text-[13px] font-medium text-ink-deep">备注</label><textarea id="inventory-remark" value={remark} onChange={(event) => setRemark(event.target.value)} rows={5} placeholder="添加库存备注" disabled={!canEditInventory} className="field resize-y" />
              {remarkError && <p role="alert" className="mt-2 text-[12px] text-danger">{remarkError}</p>}
              {!canEditInventory && <p className="mt-2 text-[11px] text-ink-soft">此账号仅可查看机器资料。</p>}
              {selected.skuRemark && <div className="mt-4 whitespace-pre-wrap rounded-lg bg-primary/5 px-3 py-2 text-[12px] text-ink-soft [overflow-wrap:anywhere]">SKU 补充信息：{selected.skuRemark}</div>}
              <section className="mt-5 rounded-xl border border-line/70 bg-white/45 p-4"><div className="mb-3 flex items-center gap-2 text-[13px] font-medium text-ink-deep"><History className="h-4 w-4 text-primary" />机器资料修改记录</div>{machineEditHistoryLoading ? <p className="text-xs text-ink-soft">加载中...</p> : machineEditHistoryError ? <p role="alert" className="text-xs text-danger">{machineEditHistoryError}</p> : machineEditHistory.length === 0 ? <p className="text-xs text-ink-soft">暂无资料修改记录</p> : <div className="space-y-3">{machineEditHistory.map(entry => <article key={entry.id} className="border-t border-line/60 pt-3 first:border-0 first:pt-0"><p className="text-[11px] text-ink-soft">{formatDisplayDateTime(entry.createdAt)} · {entry.actorName || '未知操作人'}</p><ul className="mt-2 space-y-1">{inventoryEditFields.filter(([field]) => (canViewAmount || field !== 'purchasePrice') && String(entry.beforeData?.[field] ?? '') !== String(entry.afterData?.[field] ?? '')).map(([field, label]) => <li key={field} className="break-words text-[11px] leading-5 text-ink-deep"><span className="text-ink-soft">{label}：</span>{String(entry.beforeData?.[field] ?? '空')}<span className="px-1 text-primary">→</span>{String(entry.afterData?.[field] ?? '空')}</li>)}</ul></article>)}</div>}</section>
              <InventoryMovementTimeline key={`${selected.id}:${movementRevision}`} inventoryId={selected.id} />
            </div>

            <footer className="flex items-center justify-end gap-3 border-t border-line px-5 py-4">{saved && <span className="mr-auto inline-flex items-center gap-1 text-[12px] text-success"><Check className="w-3.5 h-3.5" />已保存</span>}<button type="button" onClick={closeDetails} disabled={savingRemark || savingMachineEdit} className="btn-ghost">关闭</button>{!isViewer && <button type="button" onClick={saveRemark} disabled={savingRemark || !canEditInventory} className="btn-primary inline-flex items-center gap-1.5"><Save className="w-4 h-4" />{savingRemark ? '保存中...' : '保存备注'}</button>}</footer>
          </aside>
        </div>
      )}
      {selected && machineEditOpen && machineEditDraft && <BusinessDialog title="编辑机器资料" description={`仅修改当前机器档案，不改写采购单和既有业务快照。SN：${selected.sn}`} onClose={closeMachineEditor} footer={<><button type="button" className="btn-ghost" onClick={closeMachineEditor} disabled={savingMachineEdit}>取消</button><button type="submit" form="inventory-machine-edit" className="btn-primary inline-flex items-center gap-1.5" disabled={savingMachineEdit || !machineEditDirty}><Save className="h-4 w-4" />{savingMachineEdit ? '保存中...' : '保存资料'}</button></>}>
        <form id="inventory-machine-edit" onSubmit={saveMachineEdit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">{inventoryEditFields.filter(([field]) => machineEditDraft.productType === '手机' ? ['sn', 'itemNumber', 'productType', 'brand', 'model', 'year', 'storage', 'color', 'purchasePrice'].includes(field) : field !== 'color').map(([field, label, placeholder]) => <label key={field} className="block min-w-0 text-xs font-medium text-ink-deep">{machineEditDraft.productType === '手机' && field === 'storage' ? '存储容量' : label}{(['sn', 'productType', 'brand', 'model', 'purchasePrice'].includes(field) || (machineEditDraft.productType === '手机' && ['storage', 'color'].includes(field))) && <span className="ml-1 text-danger">*</span>}{field === 'productType' ? <div className="mt-1.5"><CustomSelect aria-label="机器产品类型" value={machineEditDraft.productType} onChange={value => { setMachineEditDraft(current => current ? { ...current, productType: value } : current); setMachineEditError(''); }} options={machineEditProductTypeOptions.map(value => ({ value, label: value }))} /></div> : field === 'brand' ? <div className="mt-1.5"><CustomSelect aria-label="机器品牌" value={machineEditDraft.brand} onChange={value => { setMachineEditDraft(current => current ? { ...current, brand: value } : current); setMachineEditError(''); }} options={machineEditBrandOptions.map(value => ({ value, label: value }))} searchable /></div> : <input type={field === 'year' || field === 'purchasePrice' ? 'number' : 'text'} min={field === 'year' ? 1900 : field === 'purchasePrice' ? 0 : undefined} max={field === 'year' ? 2100 : field === 'purchasePrice' ? 1_000_000_000 : undefined} step={field === 'purchasePrice' ? '0.01' : undefined} maxLength={field === 'year' || field === 'purchasePrice' ? undefined : field === 'sn' ? 120 : 160} value={machineEditDraft[field]} onChange={event => { setMachineEditDraft(current => current ? { ...current, [field]: event.target.value } : current); setMachineEditError(''); }} placeholder={placeholder} className="field mt-1.5" />}</label>)}
            {machineEditDraft.productType !== '手机' && <label className="block text-xs font-medium text-ink-deep">触屏<div className="mt-1.5"><CustomSelect aria-label="机器触屏状态" value={machineEditDraft.touchScreen} onChange={value => { setMachineEditDraft(current => current ? { ...current, touchScreen: value } : current); setMachineEditError(''); }} options={[{ value: '', label: '未记录' }, { value: '0', label: '非触屏' }, { value: '1', label: '触屏' }]} /></div></label>}
          </div>
          <p className="text-[11px] leading-5 text-ink-soft">屏幕规格保留自定义输入；修改后列表会显示新档案，既有业务记录仍按原快照追溯。</p>
          {machineEditError && <p role="alert" className="rounded-lg border border-danger/15 bg-danger/5 p-3 text-xs text-danger">{machineEditError}</p>}
        </form>
      </BusinessDialog>}
      <ConfirmDialog isOpen={machineEditDiscardConfirm} title="放弃机器资料修改？" message="关闭后，本次尚未保存的机器资料修改将被清除。" confirmText="关闭并放弃" cancelText="继续编辑" danger onCancel={() => setMachineEditDiscardConfirm(false)} onConfirm={() => { setMachineEditDiscardConfirm(false); setMachineEditOpen(false); setMachineEditDraft(null); setMachineEditError(''); }} />
      {assetChangeMachine && <InventoryAssetChangeDialog key={assetChangeMachine.id} machine={assetChangeMachine} onClose={() => setAssetChangeMachine(null)} onSaved={assetChanged} />}
      <ConfirmDialog isOpen={Boolean(pendingAssetPrintId)} title={assetPrintError ? '更新后的标签打印失败' : '资产变更完成，是否打印更新后的标签？'} message={assetPrintError ? `资产变更已保存。${assetPrintError}` : '标签将使用这台机器最新的内存和硬盘信息，并按默认标签模板打印。'} confirmText={printing || assetPrintBusy ? '准备打印…' : assetPrintError ? '重试打印' : '打印更新后的标签'} cancelText="暂不打印" onConfirm={() => { void printUpdatedAssetLabel(); }} onCancel={() => { if (!printing && !assetPrintBusy) { setPendingAssetPrintId(null); setAssetPrintError(''); } }} />
      {statusDialog && <InventoryStatusDialog key={`${statusDialog.mode}:${statusDialog.machine?.id || statusDialog.machines?.map(item => item.id).join(',') || 'new'}`} mode={statusDialog.mode} machine={statusDialog.machine} machines={statusDialog.machines} pinnedStatusIds={pinnedStatusIds} onTogglePin={togglePinnedStatus} onClose={() => setStatusDialog(null)} onChanged={statusChanged} />}
      {purgeMachine && <InventoryPurgeDialog key={purgeMachine.id} machine={purgeMachine} onClose={() => setPurgeMachine(null)} onDeleted={() => { setPurgeMachine(null); setSelected(null); setCheckedIds(current => { const next = new Set(current); next.delete(purgeMachine.id); return next; }); setCheckedMachines(current => { const next = new Map(current); next.delete(purgeMachine.id); return next; }); setReloadKey(current => current + 1); }} />}
      {exportOpen && <BusinessDialog title="导出库存" description="服务端会重新查询并检查仓库权限；导出设置不会改变日常表格列。" onClose={() => { if (!exportBusy) setExportOpen(false); }} footer={<><button type="button" className="btn-ghost" onClick={() => setExportOpen(false)} disabled={exportBusy}>取消</button><button type="button" className="btn-primary inline-flex items-center gap-1.5" onClick={() => void downloadInventoryExport()} disabled={exportBusy || exportPreviewLoading || !exportPreviewCount || !exportColumns.length}><FileDown className="h-4 w-4" />{exportBusy ? '正在生成…' : `导出 ${exportPreviewCount ?? 0} 台`}</button></>}>
        <div className="space-y-5">
          <fieldset>
            <legend className="mb-2 text-xs font-medium text-ink-deep">导出范围</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition ${exportMode === 'filtered' ? 'border-primary/40 bg-primary/5' : 'border-line/70 bg-white/60 hover:bg-white'}`}><input type="radio" name="inventory-export-mode" value="filtered" checked={exportMode === 'filtered'} onChange={() => setExportMode('filtered')} className="mt-0.5 accent-primary" /><span><span className="block text-xs font-medium text-ink-deep">当前筛选的全部机器</span><span className="mt-1 block text-[11px] text-ink-soft">忽略分页，导出所有符合条件的记录</span></span></label>
              <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition ${exportMode === 'selected' ? 'border-primary/40 bg-primary/5' : 'border-line/70 bg-white/60 hover:bg-white'}`}><input type="radio" name="inventory-export-mode" value="selected" checked={exportMode === 'selected'} onChange={() => setExportMode('selected')} className="mt-0.5 accent-primary" /><span><span className="block text-xs font-medium text-ink-deep">仅导出所选机器</span><span className="mt-1 block text-[11px] text-ink-soft">已勾选 {checkedItems.length} 台；导出前会重新核对记录</span></span></label>
            </div>
          </fieldset>
          <section>
            <div className="mb-2 flex items-center justify-between gap-3"><h3 className="text-xs font-medium text-ink-deep">导出字段</h3><span className="text-[11px] text-ink-soft">默认跟随当前可见列 · 已选 {exportColumns.length} 项</span></div>
            <div className="grid max-h-64 grid-cols-1 gap-x-4 gap-y-1 overflow-y-auto rounded-lg border border-line/70 bg-white/50 p-3 sm:grid-cols-2">
              {INVENTORY_TABLE_COLUMN_DEFINITIONS.filter(column => canViewAmount || column.key !== 'purchasePrice').map(column => <label key={column.key} className="flex min-w-0 items-center gap-2 rounded px-1.5 py-1.5 text-xs text-ink-deep hover:bg-primary/5"><input type="checkbox" checked={exportColumns.includes(column.key)} onChange={() => toggleExportColumn(column.key)} className="accent-primary" /><span className="truncate">{column.label}</span></label>)}
            </div>
          </section>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/70 bg-white/60 px-3 py-2.5 text-xs" aria-live="polite"><span className="text-ink-soft">预计导出</span><strong className="font-mono text-ink-deep">{exportPreviewLoading ? '正在统计…' : `${exportPreviewCount ?? 0} 台机器`}</strong></div>
          {exportError && <p role="alert" className="rounded-lg border border-danger/20 bg-danger/5 p-3 text-xs text-danger">{exportError}</p>}
        </div>
      </BusinessDialog>}
      {tableSettingsOpen && tablePreferencesHydrated && user?.id && <InventoryColumnSettingsDialog key={user.id} initialValue={permittedTablePreferences} canViewAmount={canViewAmount} onClose={() => setTableSettingsOpen(false)} onSave={saveTablePreferences} />}
      </WorkspaceSection>
      {!isViewer && <WorkspaceSection active={activeWorkspace === 'transfers'}><TransfersWorkspace prefill={transferPrefill} /></WorkspaceSection>}
    </div>
  );
}

function DetailField({ label, value }: { label: string; value: string | null | undefined }) {
  return <div className="min-w-0"><dt className="text-ink-soft">{label}</dt><dd className="mt-0.5 text-ink-deep [overflow-wrap:anywhere]">{value || '-'}</dd></div>;
}

function InventoryAssetChangeDialog({ machine, onClose, onSaved }: {
  machine: InventoryItem;
  onClose: () => void;
  onSaved: (machine: InventoryItem, ram: string, storage: string) => void;
}) {
  const [ram, setRam] = useState(machine.ram);
  const [storage, setStorage] = useState(machine.storage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const changed = ram.trim() !== machine.ram || storage.trim() !== machine.storage;
  useWorkspaceDirty(changed);

  const requestClose = () => {
    if (busy) return;
    if (changed) setConfirmDiscard(true);
    else onClose();
  };

  const submit = async () => {
    const nextRam = ram.trim();
    const nextStorage = storage.trim();
    if (!nextRam || !nextStorage) { setError('内存和硬盘容量不能为空'); return; }
    if (nextRam.length > 64 || nextStorage.length > 64 || /[\u0000-\u001f\u007f]/.test(nextRam + nextStorage)) {
      setError('容量最多 64 个字符，且不能包含换行或控制字符');
      return;
    }
    if (!changed) { setError('请先修改内存或硬盘容量'); return; }
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/inventory/asset-change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inventoryId: machine.id,
          expectedRam: machine.ram,
          expectedStorage: machine.storage,
          ...(nextRam !== machine.ram ? { ram: nextRam } : {}),
          ...(nextStorage !== machine.storage ? { storage: nextStorage } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error?.message || '资产变更失败，请重试');
      onSaved(machine, result.data?.ram ?? nextRam, result.data?.storage ?? nextStorage);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '资产变更失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return <>
    <BusinessDialog title="资产变更" description={`仅变更 SN ${machine.sn} 的单台机器配置`} onClose={requestClose} footer={<>
      <button type="button" onClick={requestClose} disabled={busy} className="btn-ghost">取消</button>
      <button type="button" onClick={() => void submit()} disabled={busy || !changed} className="btn-primary inline-flex items-center gap-1.5"><Save className="h-4 w-4" />{busy ? '保存中...' : '确认变更'}</button>
    </>}>
      <div className="mb-4 rounded-xl border border-primary/15 bg-primary/5 p-3 text-sm text-ink-deep">
        <p className="font-medium">{productName(machine)}</p>
        <p className="mt-1 font-mono text-xs text-ink-soft">SN {machine.sn}</p>
        <p className="mt-2 text-xs text-ink-soft">仅更新当前机器的内存与硬盘。采购成本和公共 SKU 选项保持不变，变更将写入机器生命周期。</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-xs font-medium text-ink-deep">内存大小
          <span className="mt-1 block font-normal text-ink-soft">原配置：{machine.ram || '-'}</span>
          <input type="text" value={ram} onChange={event => { setRam(event.target.value); setError(''); }} maxLength={64} autoComplete="off" placeholder="例如 16GB" className="field mt-2" />
        </label>
        <label className="block text-xs font-medium text-ink-deep">硬盘大小
          <span className="mt-1 block font-normal text-ink-soft">原配置：{machine.storage || '-'}</span>
          <input type="text" value={storage} onChange={event => { setStorage(event.target.value); setError(''); }} maxLength={64} autoComplete="off" placeholder="例如 512GB SSD" className="field mt-2" />
        </label>
      </div>
      {error && <p role="alert" className="mt-4 rounded-lg border border-danger/20 bg-danger/5 p-3 text-xs text-danger">{error}</p>}
    </BusinessDialog>
    <ConfirmDialog isOpen={confirmDiscard} title="放弃资产变更？" message="关闭后，本次未保存的内存和硬盘修改将被清除。" confirmText="关闭并放弃" cancelText="继续编辑" onCancel={() => setConfirmDiscard(false)} onConfirm={onClose} />
  </>;
}

function machineDestination(item: InventoryItem) {
  if (item.destination === 'unverified') return '待核实 · 请核对位置和关联单据';
  if (item.destination === 'in_transit') return '调拨已发运 · 待签收';
  if (item.exchangeReservationId) return '换货预留 · 仍在仓，暂停其他业务';
  if (item.destination === 'after_sale') return item.afterSaleStockStatus === 'stored' ? '售后暂存 · 待正式回库' : '售后处理中 · 待收机或处理';
  if (item.destination === 'sold') return item.saleChannel ? `已交付 · ${item.saleChannel}` : '已销售出库';
  if (item.destination === 'renting') return `${item.overdue ? '逾期未还' : '待归还'} · ${item.dueDate ? `${formatDate(item.dueDate)} 到期` : '到期日待核实'}`;
  if (item.destination === 'returning') return `供应商退货办理中 · ${item.supplierName || '原供应商'}`;
  if (item.destination === 'returned') return `已退回 · ${item.supplierName || '原供应商'}`;
  if (item.destination === 'external') return item.statusRecord?.location || '外部保管 · 地点待核实';
  return item.statusRecord?.location || item.warehouseName || '原归属仓库';
}

function FilterSelect({ label, value, options, onChange, disabled = false, emptyLabel }: { label: string; value: string; options: string[]; onChange: (value: string) => void; disabled?: boolean; emptyLabel?: string }) {
  const placeholder = emptyLabel || `全部${label}`;
  return <label className="block"><span className="mb-1.5 block text-[11px] text-ink-soft">{label}</span><CustomSelect value={value} onChange={onChange} options={[{ value: '', label: placeholder }, ...options.map((option) => ({ value: option, label: option }))]} placeholder={placeholder} searchable disabled={disabled} /></label>;
}
