'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Download, FileSpreadsheet, Pencil, Pin, Plus, Search, Settings2, X, Warehouse, Globe2 } from 'lucide-react';
import BusinessDialog from '@/components/BusinessDialog';
import ConfirmDialog from '@/components/ConfirmDialog';
import CustomSelect from '@/components/CustomSelect';
import MachineSearchInput, { type MachineSuggestion } from '@/components/MachineSearchInput';
import { useWorkspace, useWorkspaceDirty } from '@/components/WorkspaceContext';
import { formatProductName } from '@/lib/product-name';
import { parseMachineSNCsv } from '@/lib/machine-scan';

export interface InventoryStatusDefinition { id: string; name: string; color: string; allowStockOperations: number | boolean; isActive: number | boolean; machineCount?: number; updatedAt?: string; }
export interface InventoryStatusRecord {
  id: string; reason: string; location: string; responsiblePerson: string; expectedReturnDate?: string | null;
  remark?: string | null; createdAt?: string; startedAt?: string; resultNote?: string | null; locationType?: string | null;
  allowSales?: number | boolean | null; allowRentals?: number | boolean | null;
  allowTransfers?: number | boolean | null; allowSupplierReturns?: number | boolean | null;
}
export interface StatusMachine extends MachineSuggestion {
  status: string; currentStatusRecordId?: string | null; customStatusName?: string | null;
  customStatusColor?: string | null; statusRecord?: InventoryStatusRecord | null;
}
type BlockedMachine = { id: string; sn?: string; reason: string };
type ResolvedMachine = Pick<StatusMachine, 'id' | 'sn' | 'brand' | 'model' | 'year' | 'warehouseId' | 'warehouseName' | 'status' | 'customStatusName' | 'currentStatusRecordId'>;
type PreviewMachine = ResolvedMachine & { revision: string; destination: string; location?: string; responsiblePerson?: string };
type Totals = { inStock: number; saleable: number; costCents: number };
type Preview = { eligible: PreviewMachine[]; blocked: BlockedMachine[]; totals: Totals | null; selected: Totals & { totalCents: number } };
type SavedChange = { inventoryIds: string[]; movementIds: Record<string, string>; revisions: Record<string, string>; items: StatusMachine[] };
const OPERATIONS = [
  { key: 'sales', label: '销售' }, { key: 'rentals', label: '出租' },
  { key: 'transfers', label: '调拨' }, { key: 'supplierReturns', label: '退供' },
] as const;
const PAUSED = { sales: false, rentals: false, transfers: false, supplierReturns: false };
const ALL_ENABLED = { sales: true, rentals: true, transfers: true, supplierReturns: true };
const STATUS_ENDPOINT = '/api/inventory/status-records/batch';
const money = (cents: number) => '¥' + (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function previewChanges(preview: Preview, inStock: boolean, saleable: boolean) {
  const { eligible, totals, selected } = preview;
  if (!totals) return [];
  return [
    { label: '在库台数', before: totals.inStock, after: totals.inStock - selected.inStock + (inStock ? eligible.length : 0) },
    { label: '可售台数', before: totals.saleable, after: totals.saleable - selected.saleable + (saleable ? eligible.length : 0) },
    { label: '在库采购成本', before: money(totals.costCents), after: money(totals.costCents - selected.costCents + (inStock ? selected.totalCents : 0)) },
  ];
}
type CsvPreview = { machines: ResolvedMachine[]; issues: BlockedMachine[]; duplicates: string[] };
const EMPTY_DEFINITION = { name: '', color: '#3b82f6', allowStockOperations: false };

export default function InventoryStatusDialog({ mode, machine, machines, pinnedStatusIds = [], onTogglePin, onClose, onChanged }: {
  mode: 'register' | 'restore' | 'manage'; machine?: StatusMachine; machines?: StatusMachine[];
  pinnedStatusIds?: string[]; onTogglePin?: (id: string) => void;
  onClose: () => void; onChanged: (inventoryIds?: string[]) => void;
}) {
  const { user } = useWorkspace();
  const initialMachines = machines?.length ? machines : machine ? [machine] : [];
  const [definitions, setDefinitions] = useState<InventoryStatusDefinition[]>([]);
  const [statusSearch, setStatusSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [selectedMachines, setSelectedMachines] = useState<ResolvedMachine[]>(initialMachines);
  const selectedMachinesRef = useRef<ResolvedMachine[]>(initialMachines);
  const [machineQuery, setMachineQuery] = useState('');
  const [machineIssues, setMachineIssues] = useState<BlockedMachine[]>([]);
  const [csvPreview, setCsvPreview] = useState<CsvPreview | null>(null);
  const csvInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<(Preview & { key: string }) | null>(null);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [selectionTouched, setSelectionTouched] = useState(false);
  const [definitionId, setDefinitionId] = useState('');
  const [locationType, setLocationType] = useState<'' | 'warehouse' | 'external'>('');
  const [capabilities, setCapabilities] = useState(PAUSED);
  const [saved, setSaved] = useState<SavedChange | null>(null);
  const [undone, setUndone] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [conflicts, setConflicts] = useState<BlockedMachine[]>([]);
  const defaultResponsiblePerson = user?.realName || user?.username || '';
  const initialForm = { reason: '', location: '', responsiblePerson: defaultResponsiblePerson, expectedReturnDate: '', remark: '' };
  const [form, setForm] = useState(initialForm);
  const [resultNote, setResultNote] = useState('');
  const [editingId, setEditingId] = useState('');
  const [definition, setDefinition] = useState(EMPTY_DEFINITION);
  const [definitionBaseline, setDefinitionBaseline] = useState(EMPTY_DEFINITION);
  const [busy, setBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const [confirm, setConfirm] = useState<'apply' | 'undo' | 'discard' | InventoryStatusDefinition | null>(null);
  const [reload, setReload] = useState(0);
  const idsKey = JSON.stringify(selectedMachines.map(item => [item.id, item.currentStatusRecordId ?? null]));
  const dirty = mode === 'manage' ? JSON.stringify(definition) !== JSON.stringify(definitionBaseline)
    : !saved && (selectionTouched || Boolean(definitionId || locationType || resultNote.trim()) || JSON.stringify(form) !== JSON.stringify(initialForm));
  const currentPreview = preview?.key === idsKey ? preview : null;
  const currentEligible = currentPreview?.eligible ?? [];
  const currentBlocked = currentPreview?.blocked ?? [];
  const filteredDefinitions = definitions.filter(item => {
    const matchesSearch = item.name.toLocaleLowerCase().includes(statusSearch.trim().toLocaleLowerCase());
    const isActive = item.isActive === true || item.isActive === 1;
    return matchesSearch && (statusFilter === 'all' || (statusFilter === 'active' ? isActive : !isActive));
  });
  useWorkspaceDirty(dirty);

  useEffect(() => { selectedMachinesRef.current = selectedMachines; }, [selectedMachines]);
  useEffect(() => {
    if (error) errorNotice.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/inventory/status-definitions', { cache: 'no-store' }).then(async response => {
      const payload = await response.json();
      if (!response.ok || !payload.success) throw new Error(payload.error?.message || '加载库存状态失败');
      if (!cancelled) setDefinitions(payload.data?.items || []);
    }).catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : '加载库存状态失败'); });
    return () => { cancelled = true; };
  }, [reload]);

  useEffect(() => {
    if (mode === 'manage' || saved) return;
    const records = JSON.parse(idsKey) as [string, string | null][];
    const ids = records.map(([id]) => id);
    setPreview(null);
    setPreviewError('');
    if (!ids.length || ids.length > 100) {
      setPreviewing(false);
      return;
    }
    const controller = new AbortController();
    setPreviewing(true);
    fetch(STATUS_ENDPOINT, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ action: 'preview', operation: 'apply', inventoryIds: ids,
        expectedRecordIds: correcting ? undefined : Object.fromEntries(records) }),
    }).then(async response => {
      const payload = await response.json();
      if (!response.ok || !payload.success) throw new Error(payload.error?.message || '机器预检失败');
      if (!controller.signal.aborted) setPreview({ ...payload.data, key: idsKey });
    }).catch(e => { if (!controller.signal.aborted) setPreviewError(e instanceof Error ? e.message : '机器预检失败'); })
      .finally(() => { if (!controller.signal.aborted) setPreviewing(false); });
    return () => controller.abort();
  }, [idsKey, mode, previewRevision, saved, correcting]);

  function requestClose() {
    if (busy || importBusy || scanning || confirm) return;
    if (dirty) setConfirm('discard');
    else onClose();
  }

  async function request(endpoint: string, method: string, body: object) {
    const response = await fetch(endpoint, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json();
    if (!response.ok || !payload.success) {
      if (response.status === 409 && Array.isArray(payload.error?.details?.blocked)) setConflicts(payload.error.details.blocked);
      if (response.status === 409 && payload.error?.details?.definitionChanged) {
        setDefinitions([]);
        chooseDefinition('');
        setReload(value => value + 1);
      }
      throw new Error(payload.error?.message || '操作失败，请重试');
    }
    return payload.data;
  }

  function addMachines(items: ResolvedMachine[], reportDuplicates = true) {
    const next = [...selectedMachinesRef.current];
    const seen = new Set(next.map(item => item.id));
    const duplicates: string[] = [];
    for (const item of items) {
      if (seen.has(item.id)) duplicates.push(item.sn);
      else { seen.add(item.id); next.push(item); }
    }
    selectedMachinesRef.current = next;
    setSelectedMachines(next);
    setSelectionTouched(true);
    if (reportDuplicates && duplicates.length) setMachineIssues(current => [...current, ...duplicates.map(sn => ({ id: sn, sn, reason: '已在待登记清单中，重复项已忽略' }))]);
    return items.length - duplicates.length;
  }

  function removeMachine(id: string) {
    const next = selectedMachinesRef.current.filter(item => item.id !== id);
    selectedMachinesRef.current = next; setSelectedMachines(next); setSelectionTouched(true);
  }

  async function resolveSerials(serials: string[]) {
    const result = await request(STATUS_ENDPOINT, 'POST', { action: 'resolve', operation: 'apply', serials });
    return result as { eligible: ResolvedMachine[]; blocked: BlockedMachine[] };
  }

  async function addScannedSerials(serials: string[]) {
    setScanning(true);
    try {
      const result = await resolveSerials(serials);
      const known = new Set(selectedMachinesRef.current.map(item => item.id));
      const duplicates: string[] = [];
      for (const item of result.eligible) {
        if (known.has(item.id)) duplicates.push(item.sn);
        else known.add(item.id);
      }
      addMachines(result.eligible, false);
      const resolved = new Set(result.eligible.map(item => item.sn.toLocaleLowerCase()));
      setMachineIssues(current => [
        ...current.filter(item => !resolved.has((item.sn || '').toLocaleLowerCase())),
        ...duplicates.map(sn => ({ id: sn, sn, reason: '已在待登记清单中，重复项已忽略' })),
        ...result.blocked,
      ]);
    } catch (error) {
      setMachineIssues(current => [...current, ...serials.map(sn => ({ id: sn, sn, reason: error instanceof Error ? error.message : '无法识别该 SN' }))]);
    } finally { setScanning(false); }
  }

  async function previewCsv(file: File) {
    setImportBusy(true); setError(''); setCsvPreview(null);
    try {
      if (file.size > 1024 * 1024) throw new Error('CSV 文件不能超过 1 MB');
      const parsed = parseMachineSNCsv(await file.text());
      const result = await resolveSerials(parsed.serials);
      setCsvPreview({ machines: result.eligible, issues: result.blocked, duplicates: parsed.duplicates });
    } catch (e) { setError(e instanceof Error ? e.message : 'CSV 文件读取失败'); }
    finally { setImportBusy(false); if (csvInput.current) csvInput.current.value = ''; }
  }

  function downloadTemplate() {
    const blob = new Blob(['\ufeffSN\r\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = '库存机器SN登记模板.csv'; anchor.click();
    URL.revokeObjectURL(url);
  }

  async function saveDefinition() {
    setBusy(true); setError('');
    try {
      await request('/api/inventory/status-definitions', editingId ? 'PATCH' : 'POST', { ...(editingId ? { id: editingId } : {}), ...definition });
      setEditingId(''); setDefinition(EMPTY_DEFINITION); setDefinitionBaseline(EMPTY_DEFINITION); setReload(n => n + 1); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : '保存状态失败'); } finally { setBusy(false); }
  }

  async function toggleDefinition(item: InventoryStatusDefinition) {
    setBusy(true); setError(''); setConfirm(null);
    try { await request('/api/inventory/status-definitions', 'PATCH', { id: item.id, isActive: !item.isActive }); setReload(n => n + 1); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : '更新状态失败'); } finally { setBusy(false); }
  }

  const chosenDefinition = definitions.find(item => item.id === definitionId && item.isActive);
  const hasExisting = currentEligible.some(item => item.status === 'custom');
  const canRestore = hasExisting && currentEligible.every(item => item.status === 'custom');
  const restore = canRestore && definitionId === 'restore';
  const requiresNote = hasExisting || correcting;
  const external = !restore && locationType === 'external';
  const canSubmit = !busy && !importBusy && !scanning && !previewing && currentEligible.length > 0 && !conflicts.length
    && (!requiresNote || !!resultNote.trim()) && (restore || !!chosenDefinition && !!locationType
      && (!external || !!form.location.trim() && !!form.responsiblePerson.trim()));
  const impact = currentPreview && (restore || chosenDefinition && locationType)
    ? previewChanges(currentPreview, !external, restore || capabilities.sales) : [];
  const enabled = OPERATIONS.filter(item => restore || capabilities[item.key]).map(item => item.label);
  const target = restore ? '结束当前状态，恢复普通在库' : `${chosenDefinition?.name || ''} · ${external ? '外部保管' : '仓内'}`;
  const business = enabled.length ? `允许${enabled.join('、')}` : '全部业务暂停';
  const title = mode === 'manage' ? '库存状态管理' : correcting ? '按最新状态纠错' : mode === 'restore' ? '转状态 / 纠错' : '登记 / 转状态';

  function chooseDefinition(id: string) {
    setDefinitionId(id);
    const next = definitions.find(item => item.id === id);
    setCapabilities(next?.allowStockOperations ? ALL_ENABLED : PAUSED);
  }

  function chooseLocation(value: 'warehouse' | 'external') {
    setLocationType(value);
    setForm(current => ({ ...current, location: '', responsiblePerson: value === 'external' ? '' : defaultResponsiblePerson }));
  }

  function correct() {
    setDefinitions([]);
    chooseDefinition('');
    if (saved) {
      setSelectedMachines(saved.items);
      setSaved(null);
      setUndone(false);
      setSelectionTouched(false);
      setLocationType('');
      setForm(initialForm);
      setResultNote('');
      setCsvPreview(null);
      setMachineIssues([]);
    }
    setPreview(null);
    setCorrecting(true);
    setConflicts([]);
    setError('');
    setPreviewRevision(value => value + 1);
    setReload(value => value + 1);
  }

  async function submit(undo: boolean) {
    if (busy || (undo ? !saved || undone : !canSubmit)) return;
    setBusy(true);
    setError('');
    setConfirm(null);
    try {
      const result: SavedChange = await request(STATUS_ENDPOINT, 'POST', undo && saved ? {
        action: 'undo', inventoryIds: saved.inventoryIds, movementIds: saved.movementIds, revisions: saved.revisions,
      } : {
        action: 'apply', inventoryIds: currentEligible.map(item => item.id),
        revisions: Object.fromEntries(currentEligible.map(item => [item.id, item.revision])),
        expectedRecordIds: Object.fromEntries(currentEligible.map(item => [item.id, item.currentStatusRecordId ?? null])),
        expectedDefinition: chosenDefinition,
        targetType: restore ? 'warehouse' : 'custom', definitionId, locationType, businessCapabilities: capabilities,
        ...form, reason: form.reason.trim() || (correcting ? resultNote : ''), resultNote,
      });
      setSaved(result);
      setUndone(undo);
      onChanged(result.inventoryIds);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存库存状态失败');
    } finally { setBusy(false); }
  }

  const confirmMessage = [
    `${currentEligible.length} 台 · ${target} · ${business}`,
    ...(external ? [`${form.location.trim().slice(0, 30)} · ${form.responsiblePerson.trim().slice(0, 18)}`] : []),
    ...impact.map(item => `${item.label} ${item.before} → ${item.after}`),
    ...(currentBlocked.length ? [`另有 ${currentBlocked.length} 台冲突，本次仅提交可处理项。`] : []),
  ].join('\n');
  return <>
    <BusinessDialog title={title} onClose={requestClose} footer={<>
      <button type="button" className="btn-ghost" onClick={requestClose} disabled={busy || importBusy || scanning}>关闭</button>
      {mode === 'manage' ? <button type="button" className="btn-primary inline-flex items-center gap-1.5" disabled={busy || !definition.name.trim()} onClick={() => void saveDefinition()}><Check className="h-4 w-4" />{busy ? '保存中…' : editingId ? '保存修改' : '添加状态'}</button>
        : saved ? <>
          <button type="button" className="btn-secondary" disabled={busy} onClick={correct}>按最新状态纠错</button>
          {!undone && <button type="button" className="btn-primary" disabled={busy || !!conflicts.length} onClick={() => setConfirm('undo')}>{busy ? '撤销中…' : '撤销本次登记'}</button>}
        </> : <button type="button" className="btn-primary" disabled={!canSubmit} onClick={() => setConfirm('apply')}>{busy ? '保存中…' : `确认${restore ? '恢复在库' : '登记'} ${currentEligible.length} 台`}</button>}
    </>}>
      {error && <p ref={errorNotice} role="alert" className="mb-3 rounded-lg border border-danger/20 bg-danger/5 p-3 text-sm text-danger">{error}</p>}
      {conflicts.length > 0 && <section role="alert" className="mb-3 text-xs text-danger">
        <ul className="max-h-32 space-y-1 overflow-auto break-all">{conflicts.map(row => <li key={row.id}>{row.sn || row.id} · {row.reason}</li>)}</ul>
        {!saved && <button type="button" className="btn-secondary mt-2" onClick={correct}>重新核对并纠错</button>}
      </section>}
      {mode === 'manage' ? <div className="space-y-5">
        <section className="space-y-3 rounded-xl border border-line/70 bg-white/45 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-ink-soft">菜单置顶：{pinnedStatusIds.length}/4</p><span className="text-[11px] text-ink-soft">停用状态仍保留机器记录</span></div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-soft" aria-hidden="true" /><input className="field h-9 pl-8 text-xs" aria-label="搜索状态名称" placeholder="搜索状态名称" value={statusSearch} onChange={event => setStatusSearch(event.target.value)} /></div>
            <div className="flex items-center gap-1 rounded-lg border border-line/70 bg-white p-1" role="group" aria-label="按状态启用情况筛选"><button type="button" aria-pressed={statusFilter === 'all'} className={`rounded-md px-2.5 py-1.5 text-[11px] ${statusFilter === 'all' ? 'bg-primary text-white' : 'text-ink-soft hover:bg-primary/5'}`} onClick={() => setStatusFilter('all')}>全部 {definitions.length}</button><button type="button" aria-pressed={statusFilter === 'active'} className={`rounded-md px-2.5 py-1.5 text-[11px] ${statusFilter === 'active' ? 'bg-primary text-white' : 'text-ink-soft hover:bg-primary/5'}`} onClick={() => setStatusFilter('active')}>启用 {definitions.filter(item => item.isActive === true || item.isActive === 1).length}</button><button type="button" aria-pressed={statusFilter === 'inactive'} className={`rounded-md px-2.5 py-1.5 text-[11px] ${statusFilter === 'inactive' ? 'bg-primary text-white' : 'text-ink-soft hover:bg-primary/5'}`} onClick={() => setStatusFilter('inactive')}>停用 {definitions.filter(item => item.isActive !== true && item.isActive !== 1).length}</button></div>
          </div>
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">{definitions.length === 0 && <p className="rounded-xl bg-white/60 p-4 text-sm text-ink-soft">先创建一个状态，例如维修中或外部保管。</p>}{filteredDefinitions.map(item => {
            const isActive = item.isActive === true || item.isActive === 1;
            const isPinned = pinnedStatusIds.includes(item.id);
            const pinLimitReached = pinnedStatusIds.length >= 4;
            return <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line/70 bg-white/65 p-3">
              <div className="min-w-0"><p className="flex items-center gap-2 text-sm font-medium"><span className="h-2.5 w-2.5 rounded-full" style={{ background: item.color }} />{item.name}{!isActive && <span className="text-xs text-ink-soft">已停用</span>}</p><p className="mt-1 text-xs text-ink-soft">{item.allowStockOperations ? '默认允许销售、租赁、调拨和供应商退货' : '默认暂停销售、租赁、调拨和供应商退货'} · {Number(item.machineCount || 0)} 台机器</p></div>
              <div className="flex flex-wrap items-center gap-1.5"><button type="button" className="btn-ghost inline-flex items-center gap-1" aria-pressed={isPinned} aria-label={isPinned ? `取消置顶 ${item.name}` : `菜单置顶 ${item.name}`} title={!isPinned && pinLimitReached ? '菜单最多置顶 4 个自定义状态' : undefined} disabled={busy || !onTogglePin || (!isPinned && (!isActive || pinLimitReached))} onClick={() => onTogglePin?.(item.id)}><Pin className="h-3.5 w-3.5" />{isPinned ? '已置顶' : '菜单置顶'}</button><button type="button" className="btn-ghost inline-flex items-center gap-1" disabled={busy} onClick={() => { const value = { name: item.name, color: item.color, allowStockOperations: !!item.allowStockOperations }; setEditingId(item.id); setDefinition(value); setDefinitionBaseline(value); }}><Pencil className="h-3.5 w-3.5" />编辑</button><button type="button" className="btn-ghost" disabled={busy} onClick={() => setConfirm(item)}>{isActive ? '停用' : '启用'}</button></div>
            </div>;
          })}{definitions.length > 0 && filteredDefinitions.length === 0 && <p className="rounded-xl bg-white/60 p-5 text-center text-sm text-ink-soft">没有匹配的库存状态</p>}</div>
        </section>
        <section className="rounded-xl border border-line/70 p-4"><div className="mb-3 flex items-center justify-between"><h3 className="flex items-center gap-2 text-sm font-medium"><Settings2 className="h-4 w-4 text-primary" />{editingId ? '编辑状态' : '新建状态'}</h3>{editingId && <button type="button" className="btn-ghost inline-flex items-center gap-1" onClick={() => { setEditingId(''); setDefinition(EMPTY_DEFINITION); setDefinitionBaseline(EMPTY_DEFINITION); }}><Plus className="h-3.5 w-3.5" />新建</button>}</div>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto]"><label className="text-xs text-ink-soft">状态名称 *<input className="field mt-1.5" aria-label="状态名称" value={definition.name} maxLength={30} onChange={e => setDefinition(v => ({ ...v, name: e.target.value }))} placeholder="例如：维修中" /></label><label className="text-xs text-ink-soft">标识颜色<input type="color" aria-label="状态颜色" className="mt-1.5 block h-[40px] w-16 cursor-pointer rounded-lg border border-line bg-white p-1" value={definition.color} onChange={e => setDefinition(v => ({ ...v, color: e.target.value }))} /></label></div>
          <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={definition.allowStockOperations} onChange={e => setDefinition(v => ({ ...v, allowStockOperations: e.target.checked }))} /><span>此状态默认允许参与业务<span className="mt-1 block text-xs text-ink-soft">默认规则影响新登记的机器。登记或转入该状态时，可以单独设置销售、租赁、调拨和退供应商权限。</span></span></label>
        </section>
      </div> : saved ? <div role="status" className="space-y-3">
        <p className="text-sm font-medium text-success">{undone ? `已撤销 ${saved.items.length} 台的登记，原记录已恢复` : `已处理 ${saved.items.length} 台 · ${target} · ${business}`}</p>
        <ul className="max-h-40 space-y-1 overflow-auto break-all text-xs text-ink-soft">{saved.items.map(item => <li key={item.id}>{item.sn} · {item.customStatusName || '普通在库'}</li>)}</ul>
      </div> : <fieldset disabled={busy} className="min-w-0 space-y-3">
        <details open={initialMachines.length === 0} className="rounded-xl border border-line/70 bg-white/50 p-3">
          <summary className="cursor-pointer text-xs font-medium text-ink-deep">添加机器 · 搜索、扫码或导入 SN</summary>
          <div className="pt-2">
          <div className="mb-3 flex flex-wrap gap-2">
            <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={downloadTemplate}><Download className="h-4 w-4" />下载 SN 模板</button>
            <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={() => csvInput.current?.click()} disabled={importBusy}><FileSpreadsheet className="h-4 w-4" />{importBusy ? '正在核对…' : '上传 SN 表格'}</button>
            <input ref={csvInput} type="file" accept=".csv,text/csv" className="hidden" aria-label="上传 SN CSV 模板" onChange={event => { const file = event.target.files?.[0]; if (file) void previewCsv(file); }} />
          </div>
          <label className="block text-xs text-ink-soft">选择机器<div className="mt-1.5"><MachineSearchInput<StatusMachine> value={machineQuery} onChange={setMachineQuery} endpoint="/api/inventory/lookup?context=inventory" onSelect={item => { addMachines([item]); setMachineQuery(''); }} onScanTokens={addScannedSerials} scanEnabled batchEnabled placeholder="搜索 SN 或型号" ariaLabel="选择或扫描登记机器" /></div></label>
          </div>
        </details>

        {csvPreview && <section className="rounded-lg border border-primary/15 bg-primary/5 p-3" role="status">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium text-ink-deep">表格预检：可加入 {csvPreview.machines.length} 台 · 不符合 {csvPreview.issues.length} 条 · 文件重复 {csvPreview.duplicates.length} 条</p>{csvPreview.machines.length > 0 && <button type="button" className="btn-secondary" disabled={selectedMachines.length + csvPreview.machines.length > 100} onClick={() => { addMachines(csvPreview.machines); setCsvPreview(null); }}>加入待登记清单</button>}</div>
          {(csvPreview.issues.length > 0 || csvPreview.duplicates.length > 0) && <ul className="mt-2 max-h-24 space-y-1 overflow-y-auto break-all text-xs text-warning">
            {csvPreview.issues.map((item, index) => <li key={`${item.id}:${index}`}>{item.sn || item.id}：{item.reason}</li>)}
            {csvPreview.duplicates.map((sn, index) => <li key={`duplicate:${sn}:${index}`}>{sn}：文件中重复，已忽略</li>)}
          </ul>}
        </section>}

        {machineIssues.length > 0 && <section className="rounded-lg border border-warning/20 bg-warning/5 p-3">
          <div className="flex items-center justify-between gap-2"><p role="status" className="text-xs font-medium text-warning">扫描提示 {machineIssues.length} 条</p><button type="button" className="btn-ghost p-1" onClick={() => setMachineIssues([])} aria-label="清除扫描提示"><X className="h-3.5 w-3.5" /></button></div>
          <ul className="mt-1 max-h-20 space-y-1 overflow-y-auto break-all text-xs text-warning">{machineIssues.map((item, index) => <li key={`${item.id}:${index}`}>{item.sn || item.id}：{item.reason}</li>)}</ul>
        </section>}

        <section className="rounded-xl border border-line/70 bg-white/45 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><p className="text-[13px] font-medium text-ink-deep">待登记机器 {selectedMachines.length} 台</p>
            {previewing ? <p role="status" className="text-xs text-ink-soft">正在核对机器状态…</p> : currentPreview && <p role="status" className={`text-xs ${currentBlocked.length ? 'text-warning' : 'text-success'}`}>可登记 {currentEligible.length} 台 · 暂不可登记 {currentBlocked.length} 台</p>}
          </div>
          {previewError && <div role="alert" className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/20 bg-danger/5 p-2 text-xs text-danger"><span>{previewError}</span><button type="button" className="btn-ghost px-2 py-1" disabled={previewing} onClick={() => setPreviewRevision(value => value + 1)}>重新核对</button></div>}
          {selectedMachines.length > 100 && <p role="alert" className="mb-2 text-xs text-danger">最多登记 100 台，请移除多余机器。</p>}
          <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
            {selectedMachines.map(item => {
              const issue = currentBlocked.find(row => row.id === item.id);
              const latest = currentEligible.find(row => row.id === item.id);
              const place = latest?.destination === 'current_stock' ? '仓内' : latest?.destination === 'external' ? '外部保管' : '待核实';
              return <div key={item.id} className={`flex items-center gap-2 rounded-md border px-2.5 py-2 ${issue ? 'border-warning/20 bg-warning/5' : 'border-line/60 bg-white/70'}`}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-ink-deep">{formatProductName(latest || item)} · {latest?.sn || item.sn}</p>
                  {issue && <p className="mt-1 text-xs text-warning">{issue.reason}</p>}
                  {latest && <p className="mt-1 break-all text-xs text-ink-soft">{[latest.warehouseName, place, latest.customStatusName, latest.location, latest.responsiblePerson].filter(Boolean).join(' · ')}</p>}
                </div>
                <button type="button" title="从待登记清单移除" aria-label={`移除 ${item.sn}`} className="rounded p-1 text-ink-soft transition hover:bg-white hover:text-ink-deep active:scale-95" onClick={() => removeMachine(item.id)}><X className="h-3.5 w-3.5" /></button>
              </div>;
            })}
            {selectedMachines.length === 0 && <p className="py-4 text-center text-xs text-ink-soft">请搜索、扫码或上传 SN 表格添加机器</p>}
          </div>
        </section>

        {currentBlocked.length > 0 && <button type="button" className="btn-secondary" onClick={correct}>按最新状态重新核对</button>}
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 text-xs text-ink-soft">
            <p>登记后的状态 *</p>
            <CustomSelect aria-label="机器状态" searchable value={definitionId} onChange={chooseDefinition} options={[
              ...(canRestore ? [{ value: 'restore', label: '结束状态，恢复普通在库' }] : []),
              ...definitions.filter(item => item.isActive).map(item => ({ value: item.id, label: item.name })),
            ]} placeholder="搜索或选择状态" />
            {!definitions.some(item => item.isActive) && <p>请在“状态管理”中添加或启用状态。</p>}
          </div>
          {restore ? <p className="mt-5 text-xs text-ink-soft">确认已回到管理仓，恢复四项业务资格。</p> :
            <fieldset className="grid min-w-0 grid-cols-2 gap-2">
              <legend className="mb-1.5 text-xs text-ink-soft">机器实际位置 *</legend>
              {([['warehouse', '仓内', Warehouse], ['external', '外部保管', Globe2]] as const).map(([value, label, Icon]) =>
                <label key={value} className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-1 py-2.5 text-xs ${locationType === value ? 'border-primary bg-primary/5 text-primary' : 'border-line bg-white/70'}`}>
                  <input type="radio" name="status-location" className="accent-primary" checked={locationType === value} onChange={() => chooseLocation(value)} />
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />{label}
                </label>)}
            </fieldset>}
        </div>
        {!restore && <fieldset disabled={!chosenDefinition} className="min-w-0">
          <legend className="mb-1.5 text-xs text-ink-soft">允许的业务 · 可全部暂停</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {OPERATIONS.map(({ key, label }) => <label key={key} className="flex items-center gap-2 rounded-lg border border-line/70 bg-white/60 px-3 py-2 text-xs">
              <input type="checkbox" className="accent-primary" checked={capabilities[key]} onChange={event => setCapabilities(current => ({ ...current, [key]: event.target.checked }))} />{label}
            </label>)}
          </div>
        </fieldset>}
        {impact.length > 0 && <section aria-live="polite" className="rounded-lg bg-primary/5 p-3 text-xs">
          <p className="mb-2 text-ink-soft">所选管理仓合计 · {business}</p>
          <dl className="grid gap-2 sm:grid-cols-[1fr_1fr_2fr]">{impact.map(item => <div key={item.label} className="flex flex-wrap justify-between gap-1 sm:flex-col">
            <dt className="text-ink-soft">{item.label}</dt><dd className="font-medium tabular-nums">{item.before} → <span className="text-primary">{item.after}</span></dd>
          </div>)}</dl>
        </section>}
        {!restore && locationType && <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-ink-soft">{external ? '实际地点 *' : '仓内地点'}<input className="field mt-1.5" maxLength={500} value={form.location} onChange={event => setForm(current => ({ ...current, location: event.target.value }))} /></label>
          <label className="text-xs text-ink-soft">{external ? '保管方 *' : '负责人'}<input className="field mt-1.5" maxLength={500} value={form.responsiblePerson} onChange={event => setForm(current => ({ ...current, responsiblePerson: event.target.value }))} /></label>
        </div>}
        {requiresNote && <label className="block text-xs text-ink-soft">处理结果 / 纠错说明 *<input className="field mt-1.5" maxLength={500} value={resultNote} onChange={event => setResultNote(event.target.value)} placeholder="说明本次处理或更正原因" /></label>}
        {!restore && <details className="text-xs text-ink-soft">
          <summary className="cursor-pointer">登记原因、预计归还日及备注</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <label>登记原因<input className="field mt-1.5" maxLength={500} value={form.reason} onChange={event => setForm(current => ({ ...current, reason: event.target.value }))} /></label>
            <label>预计归还日<input className="field mt-1.5" type="date" value={form.expectedReturnDate} onChange={event => setForm(current => ({ ...current, expectedReturnDate: event.target.value }))} /></label>
            <label className="sm:col-span-2">备注<textarea className="field mt-1.5" rows={2} maxLength={500} value={form.remark} onChange={event => setForm(current => ({ ...current, remark: event.target.value }))} /></label>
          </div>
        </details>}
      </fieldset>}
    </BusinessDialog>
    <ConfirmDialog isOpen={!!confirm}
      title={confirm === 'apply' ? '确认本次变更' : confirm === 'undo' ? '撤销本次变更？' : confirm === 'discard' ? '放弃未保存的内容？' : `${confirm?.isActive ? '停用' : '启用'}库存状态`}
      message={confirm === 'apply' ? confirmMessage : confirm === 'undo' ? `将核对 ${saved?.items.length} 台机器的后续业务。全部符合时恢复登记前的状态和资格。` : confirm === 'discard' ? '关闭后，本次未保存的内容将被清除。' : '已有的登记和机器历史将保留。'}
      confirmText={confirm === 'apply' && currentBlocked.length ? `仅处理 ${currentEligible.length} 台` : confirm === 'discard' ? '关闭并放弃' : confirm === 'undo' ? '确认撤销' : '确认'}
      cancelText={confirm === 'discard' ? '继续编辑' : '取消'} danger={confirm === 'discard' || confirm === 'undo'} onCancel={() => setConfirm(null)}
      onConfirm={() => {
        if (confirm === 'discard') onClose();
        else if (confirm === 'apply' || confirm === 'undo') void submit(confirm === 'undo');
        else if (confirm) void toggleDefinition(confirm);
      }} />
  </>;
}
