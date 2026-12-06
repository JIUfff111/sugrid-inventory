'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { ArrowLeft, FileSpreadsheet, LoaderCircle, LockKeyhole, Plus, RefreshCw, Search, Upload } from 'lucide-react';
import BusinessDialog from '@/components/BusinessDialog';
import ConfirmDialog from '@/components/ConfirmDialog';
import { useWorkspace, useWorkspaceDirty } from '@/components/WorkspaceContext';
import { formatDisplayDateTime } from '@/lib/display-date-time';
import { getWorkbookPermission, WORKBOOK_CATEGORIES, WORKBOOK_CATEGORY_LABELS, type WorkbookCategory } from '@/lib/workbook-access';
import type { WorkbookCellChange, WorkbookCellSaveResult, WorkbookCellState, WorkbookCollaborationState, WorkbookDetail, WorkbookLease, WorkbookSnapshot, WorkbookSummary, WorkbookToolMutation, WorkbookToolSaveResult, WorkbookVersion } from '@/lib/workbook-contract';
import { mapWorkbookToolIndex, workbookToolAxisChanges } from '@/lib/workbook-tool-coordinates';
import type { WorkbookEditorCollaboration, WorkbookEditorHandle, WorkbookPersonalFilter, WorkbookPersonalFilterContext } from './WorkbookEditor';
import WorkbookHeader, { workbookLockText, type WorkbookSaveStatus } from './WorkbookHeader';
import WorkbookListActions from './WorkbookListActions';
import WorkbookPersonalFilterDialog from './WorkbookPersonalFilterDialog';
import { closeDisclosureMenuOnOutsidePointer, isWorkbookSaveShortcut } from './workbook-ui-interactions';
import type { WorkbookCellCoordinate, WorkbookCellSelection } from './workbook-cell-client';
import { createWorkbookToolSyncGate, groupWorkbookReplay, newWorkbookOperationId, planWorkbookCellSync, workbookCellAddress, workbookCellKey, workbookCollaboratorColor } from './workbook-cell-client';
import { clearWorkbookView, readWorkbookView, rememberWorkbookDocument, writeWorkbookViewPosition } from './workbook-view-position';

const WorkbookEditor = dynamic(() => import('./WorkbookEditor'), {
  ssr: false,
  loading: () => <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-ink-soft"><LoaderCircle className="h-4 w-4 animate-spin" />正在打开表格…</div>,
});

type ApiResult<T> = { success: boolean; data?: T; error?: { code: string; message: string; details?: unknown } };
class RequestError extends Error {
  constructor(message: string, readonly code = '', readonly details?: unknown) { super(message); }
}
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  const result = await response.json() as ApiResult<T>;
  if (!response.ok || !result.success || result.data === undefined) throw new RequestError(result.error?.message || '请求失败，请重试', result.error?.code, result.error?.details);
  return result.data;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const fileName = (value: string) => value.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100) || '工作簿';
const workbookTabHref = (id: string) => `/data?workbook=${encodeURIComponent(id)}`;
const workbookCategoryTabId = (category: WorkbookCategory) => `workbook-category-${category}`;
const workbookCategoryPanelId = 'workbook-panel';
const workbookApi = (id: string) => '/api/workbooks/' + encodeURIComponent(id);
const cellApi = (id: string) => workbookApi(id) + '/collaboration';
const cellBody = ({ sheetId, row, col }: WorkbookCellCoordinate, pageId: string) => ({ sheetId, row, col, pageId });
type WorkbookToolsDraft = { baseVersion: number; operationId: string; pageId: string; mutations: WorkbookToolMutation[] }
  | { unsupported: true };
function releaseLease(id: string | null, token: string | null) {
  if (!id || !token) return;
  void fetch(`/api/workbooks/${encodeURIComponent(id)}/lock`, { ...json('DELETE', { lockToken: token }), keepalive: true }).catch(() => {});
}

export default function DataPage() {
  const router = useRouter();
  const { user, searchParams, active, href } = useWorkspace();
  const standaloneId = useMemo(() => new URL(href, 'http://workspace.local').searchParams.get('workbook'), [href]);
  const standalone = standaloneId !== null;
  const accountId = user?.id;
  const allowed = WORKBOOK_CATEGORIES.filter(item => user && getWorkbookPermission(user, item).access !== 'none');
  const initial = searchParams.get('category');
  const [category, setCategory] = useState<WorkbookCategory>(allowed.includes(initial as WorkbookCategory) ? initial as WorkbookCategory : allowed[0] || 'after-sales');
  const permission = user ? getWorkbookPermission(user, category) : { access: 'none' as const, canDownload: false };
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [recycle, setRecycle] = useState(false);
  const [list, setList] = useState<{ items: WorkbookSummary[]; total: number; pageSize: number }>({ items: [], total: 0, pageSize: 30 });
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [listVersion, setListVersion] = useState(0);
  const [detail, setDetail] = useState<WorkbookDetail | null>(null);
  const access = user && detail ? getWorkbookPermission(user, detail.category) : permission;
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const [lease, setLease] = useState<WorkbookLease | null>(null);
  const [collaborationStatus, setCollaborationStatus] = useState<WorkbookCollaborationState | null>(null);
  const [cellDraft, setCellDraft] = useState(false);
  const [pendingCellCount, setPendingCellCount] = useState(0);
  const [releasing, setReleasing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [toolsDirty, setToolsDirty] = useState(false);
  const [toolsConflict, setToolsConflict] = useState(false);
  const canCollaborate = access.access === 'edit' && !lease && !dirty;
  const [editTick, setEditTick] = useState(0);
  const [saveStatus, setSaveStatus] = useState<WorkbookSaveStatus>('saved');
  const [saveError, setSaveError] = useState('');
  const [editorKey, setEditorKey] = useState(0);
  const [toolsVisible, setToolsVisible] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenToolsVisible, setFullscreenToolsVisible] = useState(false);
  const [history, setHistory] = useState<WorkbookVersion[] | null>(null);
  const [dialog, setDialog] = useState<{ mode: 'create' | 'rename'; row?: WorkbookSummary } | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{ title: string; message: string; action: () => void; danger?: boolean } | null>(null);
  const [notice, setNotice] = useState<{ message: string; error?: boolean } | null>(null);
  const [compatWarnings, setCompatWarnings] = useState<string[] | null>(null);
  const [personalFilter, setPersonalFilter] = useState<WorkbookPersonalFilterContext | null>(null);
  const [personalFilterCount, setPersonalFilterCount] = useState(0);
  const [pageId] = useState(newWorkbookOperationId);
  const [toolSyncGate] = useState(createWorkbookToolSyncGate);
  const fileInput = useRef<HTMLInputElement>(null);
  const editor = useRef<WorkbookEditorHandle | null>(null);
  const personalFilters = useRef(new Map<string, WorkbookPersonalFilter>());
  const cellDraftRef = useRef<WorkbookCellCoordinate | null>(null);
  const cellRequesting = useRef(false);
  const toolsDraft = useRef<WorkbookToolsDraft | null>(null);
  const toolsSaving = useRef(false);
  const savedToolVersion = useRef(0);
  const localToolInSequence = useRef(0);
  const cellSelection = useRef<WorkbookCellSelection | null>(null);
  const presenceRevision = useRef(0);
  const broadcastPresence = useRef<(() => void) | null>(null);
  const draft = useRef<WorkbookSnapshot | null>(null);
  const leaseRef = useRef<WorkbookLease | null>(null);
  const openedId = useRef<string | null>(null);
  const versionRef = useRef(1);
  const syncCursor = useRef(1);
  const syncGeneration = useRef(0);
  const replayFailed = useRef(false);
  const pendingCellChanges = useRef(new Map<string, WorkbookCellChange>());
  const queuedCommitVersions = useRef(new Map<string, number>());
  const syncCells = useRef<(() => Promise<void>) | null>(null);
  const editSequence = useRef(0);
  const savedSequence = useRef(0);
  const saving = useRef(false);
  const releasingRef = useRef(false);
  const acquiring = useRef(false);
  const alive = useRef(false);
  const fullscreenAttempt = useRef(0);
  const nativeFullscreen = useRef(false);
  const visibleTools = fullscreen ? fullscreenToolsVisible : toolsVisible;
  const immersive = fullscreen && active && Boolean(detail) && access.access !== 'none';
  useWorkspaceDirty(dirty || cellDraft || toolsDirty);

  const resetCellSync = useCallback((version: number) => {
    syncGeneration.current += 1;
    syncCursor.current = version;
    savedToolVersion.current = 0;
    localToolInSequence.current = 0;
    toolSyncGate.reset();
    replayFailed.current = false;
    pendingCellChanges.current.clear();
    queuedCommitVersions.current.clear();
    setPendingCellCount(0);
    setCollaborationStatus(null);
  }, [setCollaborationStatus, setPendingCellCount, toolSyncGate]);

  const leavePresence = useCallback((id: string) => {
    void fetch(cellApi(id), { ...json('POST', { action: 'leave', pageId, revision: ++presenceRevision.current }), keepalive: true }).catch(() => {});
  }, [pageId]);
  const presenceId = detail?.id;
  useEffect(() => {
    if (!active || !presenceId || access.access === 'none') return;
    let scheduled = 0;
    const send = () => {
      scheduled = 0;
      if (openedId.current !== presenceId) return;
      const editing = access.access === 'edit' ? cellDraftRef.current : null;
      const selection = editing ? { ...editing, endRow: editing.row, endCol: editing.col } : cellSelection.current;
      void request(cellApi(presenceId), json('POST', {
        action: 'presence', pageId, revision: ++presenceRevision.current, workbookVersion: syncCursor.current,
        ...selection, editing: Boolean(editing),
      })).catch(() => { /* Short-lived presence recovers on the next heartbeat. */ });
    };
    const schedule = () => {
      if (!scheduled) scheduled = window.setTimeout(send, 80);
    };
    const leave = () => { window.clearTimeout(scheduled); scheduled = 0; leavePresence(presenceId); };
    broadcastPresence.current = schedule;
    send();
    const heartbeat = window.setInterval(schedule, 5000);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      broadcastPresence.current = null;
      window.clearInterval(heartbeat);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', schedule);
      document.removeEventListener('visibilitychange', schedule);
      leave();
    };
  }, [access.access, active, leavePresence, pageId, presenceId]);

  const exitFullscreen = useCallback(() => {
    fullscreenAttempt.current += 1;
    setFullscreen(false);
    if (nativeFullscreen.current && document.fullscreenElement === document.documentElement) {
      void document.exitFullscreen().catch(() => {});
    }
    nativeFullscreen.current = false;
  }, []);
  const toggleFullscreen = () => {
    if (fullscreen) { exitFullscreen(); return; }
    setFullscreenToolsVisible(false);
    setFullscreen(true);
    const attempt = ++fullscreenAttempt.current;
    if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
    void document.documentElement.requestFullscreen().then(() => {
      if (attempt !== fullscreenAttempt.current && document.fullscreenElement === document.documentElement) {
        void document.exitFullscreen().catch(() => {});
      }
    }).catch(() => { /* The in-window layout remains available if native fullscreen is denied. */ });
  };

  useEffect(() => {
    if (immersive) document.documentElement.dataset.workbookFullscreen = 'true';
    else delete document.documentElement.dataset.workbookFullscreen;
    return () => { delete document.documentElement.dataset.workbookFullscreen; };
  }, [immersive]);
  useEffect(() => {
    const onFullscreenChange = () => {
      if (document.fullscreenElement === document.documentElement) { nativeFullscreen.current = true; return; }
      if (nativeFullscreen.current) {
        nativeFullscreen.current = false;
        fullscreenAttempt.current += 1;
        setFullscreen(false);
      }
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && fullscreen && !nativeFullscreen.current && !document.querySelector('[role="dialog"][aria-modal="true"]')) exitFullscreen();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onEscape);
    };
  }, [exitFullscreen, fullscreen]);
  useEffect(() => {
    if (fullscreen && (!active || !detail || access.access === 'none')) exitFullscreen();
  }, [access.access, active, detail, exitFullscreen, fullscreen]);
  useEffect(() => () => {
    fullscreenAttempt.current += 1;
    if (nativeFullscreen.current && document.fullscreenElement === document.documentElement) void document.exitFullscreen().catch(() => {});
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!allowed.includes(category)) setCategory(allowed[0] || 'after-sales');
  }, [allowed.join('|'), category]);
  useEffect(() => {
    if (standalone || permission.access === 'none') return;
    const controller = new AbortController();
    setListLoading(true);
    setListError('');
    request<{ items: WorkbookSummary[]; total: number; pageSize: number }>(
      `/api/workbooks?category=${category}&q=${encodeURIComponent(debouncedQuery)}&page=${page}${recycle ? '&deleted=1' : ''}`,
      { signal: controller.signal },
    ).then(next => { if (!controller.signal.aborted) setList(next); }).catch(error => { if (!controller.signal.aborted) setListError(error instanceof Error ? error.message : '列表加载失败'); })
      .finally(() => { if (!controller.signal.aborted) setListLoading(false); });
    return () => controller.abort();
  }, [category, debouncedQuery, page, recycle, listVersion, permission.access, standalone]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.error ? 7000 : 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const closeListMenus = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>('[data-workbook-list-menu]').forEach(menu => {
        closeDisclosureMenuOnOutsidePointer(menu, event.target);
      });
    };
    window.addEventListener('pointerdown', closeListMenus);
    return () => window.removeEventListener('pointerdown', closeListMenus);
  }, []);

  useEffect(() => {
    alive.current = true;
    const onPageHide = () => {
      releaseLease(openedId.current, leaseRef.current?.token || null);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      alive.current = false;
      window.removeEventListener('pagehide', onPageHide);
      onPageHide();
    };
  }, []);
  useEffect(() => {
    if (access.access === 'edit' || !lease) return;
    if (dirty && editor.current) draft.current = editor.current.snapshot();
    releaseLease(openedId.current, lease.token);
    leaseRef.current = null;
    setLease(null);
    if (dirty) {
      setSaveStatus('error');
      setSaveError('编辑权限已变更，当前修改暂时无法保存。');
    }
  }, [access.access, dirty, lease]);
  useEffect(() => {
    if (!detail || !lease) return;
    const id = detail.id, token = lease.token;
    const timer = window.setInterval(() => {
      void request<WorkbookLease>(`/api/workbooks/${encodeURIComponent(id)}/lock`, json('POST', { lockToken: token }))
        .then(next => { if (openedId.current === id && leaseRef.current?.token === token) { leaseRef.current = next; setLease(next); } })
        .catch(error => {
          if (openedId.current !== id || leaseRef.current?.token !== token) return;
          if (!(error instanceof RequestError) && Date.parse(leaseRef.current.expiresAt) > Date.now() + 20_000) return;
          if (error instanceof RequestError && ['FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'].includes(error.code)) {
            window.dispatchEvent(new Event('account-updated'));
          }
          releaseLease(id, token);
          leaseRef.current = null;
          setLease(null);
          setSaveStatus('error');
          setSaveError('编辑权已失效。当前内容仍在页面中，可重新取得编辑权后重试，或下载当前内容副本。');
        });
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [detail?.id, lease?.token]);

  useEffect(() => {
    if (!active || !detail?.id || opening || access.access === 'none') return;
    const id = detail.id;
    const controller = new AbortController();
    let pending = false;
    let syncAgain = false;
    let continuation = 0;
    const sync = async () => {
      if (document.visibilityState === 'hidden') return;
      if (pending) {
        syncAgain = true;
        return;
      }
      window.clearTimeout(continuation);
      pending = true;
      const since = syncCursor.current;
      const generation = syncGeneration.current;
      try {
        const result = await request<WorkbookCollaborationState>(
          cellApi(id) + '?since=' + since + '&pageId=' + encodeURIComponent(pageId),
          { signal: controller.signal },
        );
        if (controller.signal.aborted || openedId.current !== id || syncGeneration.current !== generation || syncCursor.current !== since) return;
        setCollaborationStatus(replayFailed.current ? { ...result, requiresReload: true } : result);
        if (leaseRef.current) return;
        setDetail(current => current?.id === id ? { ...current, lock: result.exclusiveLock } : current);
        if (toolsDraft.current || toolsSaving.current) return;
        if (result.requiresReload || replayFailed.current) {
          if (savedToolVersion.current > since) {
            toolSyncGate.finish(new RequestError('需要更新工作簿后才能提交，当前输入已保留。', 'WORKBOOK_STRUCTURE_CHANGED'));
          }
          if (result.reloadOrigin === 'same-account' || cellDraftRef.current || cellRequesting.current || acquiring.current || saving.current || editSequence.current > savedSequence.current) return;
          console.info('Workbook collaboration is loading a checkpoint', { reason: result.reloadReason ?? 'operation-cannot-be-applied', since, version: result.version });
          const latest = await request<WorkbookDetail>(workbookApi(id), { signal: controller.signal });
          if (controller.signal.aborted || openedId.current !== id || syncGeneration.current !== generation || toolsDraft.current || cellDraftRef.current || cellRequesting.current || leaseRef.current || acquiring.current) return;
          draft.current = latest.snapshot;
          versionRef.current = latest.version;
          editor.current = null;
          resetCellSync(latest.version);
          setDetail(latest);
          setEditorKey(current => current + 1);
          return;
        }
        const handle = editor.current;
        if (result.throughVersion <= since || !handle) return;
        for (const batch of groupWorkbookReplay(result.changes, result.toolOperations)) {
          if ('cells' in batch) {
            const next = planWorkbookCellSync(batch.cells, pendingCellChanges.current, Boolean(cellDraftRef.current));
            if (next.apply.length && !handle.applyCollaborativeChanges(next.apply)) {
              replayFailed.current = true;
              break;
            }
            pendingCellChanges.current = next.pending;
          } else {
            const { tool } = batch;
            const axes = workbookToolAxisChanges(tool.mutations);
            if (axes.length && cellRequesting.current) break;
            const alreadyApplied = tool.origin === 'same-page' && (axes.length > 0 || tool.version === localToolInSequence.current);
            if (!alreadyApplied && !handle.applyCollaborativeToolOperations([tool])) {
              replayFailed.current = true;
              break;
            }
            for (const axis of axes) {
              const remapped = new Map<string, WorkbookCellChange>();
              for (const [key, change] of pendingCellChanges.current) {
                if (change.sheetId !== axis.sheetId) {
                  remapped.set(key, change);
                  continue;
                }
                const index = mapWorkbookToolIndex(change[axis.axis], axis);
                if (index !== null) {
                  const mapped = { ...change, [axis.axis]: index };
                  remapped.set(workbookCellKey(mapped), mapped);
                }
              }
              pendingCellChanges.current = remapped;
            }
            if (axes.length) broadcastPresence.current?.();
          }
          syncCursor.current = batch.throughVersion;
        }
        const through = syncCursor.current;
        if (savedToolVersion.current > since && through >= savedToolVersion.current) toolSyncGate.finish();
        if (replayFailed.current) {
          setCollaborationStatus({ ...result, requiresReload: true });
          continuation = window.setTimeout(sync, 0);
        }
        setPendingCellCount(pendingCellChanges.current.size);
        for (const [key, version] of queuedCommitVersions.current) {
          if (version <= through) queuedCommitVersions.current.delete(key);
        }
        if (through > since && !pendingCellChanges.current.size) {
          versionRef.current = through;
          setDetail(current => current?.id === id ? { ...current, version: through } : current);
        }
        if (through === result.throughVersion && through < result.version) continuation = window.setTimeout(sync, 0);
      } catch (error) {
        if (!controller.signal.aborted && error instanceof RequestError && ['FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'].includes(error.code)) {
          toolSyncGate.finish(error);
          window.dispatchEvent(new Event('account-updated'));
        }
      } finally {
        pending = false;
        if (syncAgain && !controller.signal.aborted) {
          syncAgain = false;
          window.clearTimeout(continuation);
          continuation = window.setTimeout(sync, 0);
        }
      }
    };
    syncCells.current = sync;
    void sync();
    const timer = window.setInterval(sync, 1000);
    window.addEventListener('online', sync);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      controller.abort();
      if (syncCells.current === sync) syncCells.current = null;
      window.clearTimeout(continuation);
      window.clearInterval(timer);
      window.removeEventListener('online', sync);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [access.access, active, detail?.id, opening, pageId, resetCellSync, setDetail, setEditorKey, toolSyncGate]);

  const closeDocument = () => {
    if (saving.current || toolsSaving.current || releasingRef.current) { setNotice({ message: '正在处理，请稍候', error: true }); return; }
    if (accountId) clearWorkbookView(accountId, standaloneId);
    exitFullscreen();
    cellSelection.current = null;
    cellDraftRef.current = null;
    setCellDraft(false);
    toolsDraft.current = null;
    setToolsDirty(false);
    setToolsConflict(false);
    resetCellSync(1);
    releaseLease(openedId.current, leaseRef.current?.token || null);
    openedId.current = null;
    leaseRef.current = null;
    editor.current = null;
    draft.current = null;
    editSequence.current = 0;
    savedSequence.current = 0;
    setLease(null);
    setDetail(null);
    setHistory(null);
    setPersonalFilter(null);
    personalFilters.current.clear();
    setPersonalFilterCount(0);
    setDirty(false);
    setSaveStatus('saved');
    setSaveError('');
    setListVersion(current => current + 1);
  };
  const guard = (action: () => void) => {
    if (saving.current || toolsSaving.current || releasingRef.current || acquiring.current || cellRequesting.current || opening || busy) { setNotice({ message: '操作正在处理，请稍候', error: true }); return; }
    if (cellDraft || toolsDraft.current || editSequence.current > savedSequence.current) {
      setConfirmAction({ title: '离开未保存的工作簿？', message: '当前修改尚未保存。可以先取消并重试保存；继续离开会放弃这些修改。', action, danger: true });
    } else action();
  };
  const returnToList = () => {
    closeDocument();
    if (standalone) router.push(`/data?category=${detail?.category || category}`);
  };
  const openDocument = useCallback(async (id: string, supplied?: WorkbookDetail, signal?: AbortSignal) => {
    setOpening(true);
    setOpenError('');
    setHistory(null);
    try {
      const url = `/api/workbooks/${encodeURIComponent(id)}`;
      const next = supplied || await request<WorkbookDetail>(url, { signal });
      if (!alive.current || signal?.aborted) return;
      if (accountId) rememberWorkbookDocument(accountId, standaloneId, next.id);
      cellSelection.current = null;
      toolsDraft.current = null;
      releaseLease(openedId.current, leaseRef.current?.token || null);
      openedId.current = next.id;
      leaseRef.current = null;
      editor.current = null;
      draft.current = next.snapshot;
      personalFilters.current.clear();
      setPersonalFilterCount(0);
      editSequence.current = 0;
      savedSequence.current = 0;
      versionRef.current = next.version;
      resetCellSync(next.version);
      setLease(null);
      setDirty(false);
      setToolsDirty(false);
      setToolsConflict(false);
      setSaveStatus('saved');
      setSaveError('');
      setToolsVisible(true);
      setEditorKey(current => current + 1);
      setDetail(next);
    } catch (error) {
      if (!alive.current || signal?.aborted) return;
      const message = error instanceof Error ? error.message : '打开失败';
      if (signal) {
        if (accountId && error instanceof RequestError && ['NOT_FOUND', 'FORBIDDEN'].includes(error.code)) clearWorkbookView(accountId, standaloneId);
        setOpenError(message);
        if (!standaloneId) setNotice({ message, error: true });
      }
      else setNotice({ message, error: true });
    } finally {
      if (alive.current && !signal?.aborted) setOpening(false);
    }
  }, [accountId, standaloneId, resetCellSync, setDetail, setDirty, setEditorKey, setHistory, setLease, setNotice, setOpenError, setOpening, setPersonalFilterCount, setSaveError, setSaveStatus, setToolsConflict, setToolsDirty, setToolsVisible]);
  useEffect(() => {
    if (!active || !accountId || standaloneId === '') return;
    const id = standaloneId ?? readWorkbookView(accountId, null)?.workbookId;
    if (!id || openedId.current === id) return;
    const controller = new AbortController();
    void openDocument(id, undefined, controller.signal);
    return () => controller.abort();
  }, [accountId, active, standaloneId, openDocument]);
  const documentName = detail?.name;
  useEffect(() => {
    if (!standalone || !documentName) return;
    const previous = document.title;
    document.title = `${documentName} · 溯格`;
    return () => { document.title = previous; };
  }, [standalone, documentName]);
  const switchCategory = (next: WorkbookCategory) => next !== category && guard(() => {
    closeDocument();
    setCategory(next);
    setPage(1);
    setQuery('');
    setRecycle(false);
  });
  const handleCategoryKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | undefined;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % allowed.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + allowed.length) % allowed.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = allowed.length - 1;
    if (nextIndex === undefined) return;

    const nextCategory = allowed[nextIndex];
    if (!nextCategory) return;
    event.preventDefault();
    const tablist = event.currentTarget.closest<HTMLElement>('[role="tablist"]');
    switchCategory(nextCategory);
    window.requestAnimationFrame(() => tablist?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus());
  };
  const onChanged = () => {
    if (!leaseRef.current || !editor.current) return;
    editSequence.current += 1;
    setDirty(true);
    setEditTick(current => current + 1);
    if (!saving.current) {
      setSaveStatus('dirty');
      setSaveError('');
    }
  };

  const getToolsBlockReason = () => {
    if (cellDraftRef.current || cellRequesting.current) return '请先提交当前单元格，再使用工具栏。';
    if (toolsConflict) return '请先处理未保存的工具栏改动。';
    if (toolsDraft.current || toolsSaving.current || savedToolVersion.current > syncCursor.current) return '正在同步工具栏改动，请稍候。';
    if (collaborationStatus?.requiresReload || pendingCellChanges.current.size) return '请先更新表格，再使用工具栏。';
    if (queuedCommitVersions.current.size) return '正在同步刚保存的单元格，请稍候。';
  };

  const queueToolsDraft = (pending: WorkbookToolsDraft) => {
    toolSyncGate.start();
    toolsDraft.current = pending;
    setToolsDirty(true);
    setEditTick(current => current + 1);
    setSaveStatus('dirty');
    setSaveError('');
  };

  const onUnsupportedToolOperation = () => {
    if (!openedId.current || leaseRef.current) return;
    toolSyncGate.finish(new RequestError('工具栏改动需要处理，当前输入已保留。'));
    toolsDraft.current = { unsupported: true };
    setToolsDirty(true);
    setToolsConflict(true);
    setSaveStatus('error');
    setSaveError('此工具栏操作需要在「整表操作」中完成。当前改动已保留在本页，可先下载副本。');
  };

  const onToolOperations = (mutations: WorkbookToolMutation[]) => {
    if (!openedId.current || leaseRef.current || !mutations.length) return;
    const pending = toolsDraft.current;
    if (pending && 'unsupported' in pending) return;
    queueToolsDraft({
      baseVersion: pending?.baseVersion ?? syncCursor.current,
      operationId: newWorkbookOperationId(),
      pageId,
      mutations: [...(pending?.mutations ?? []), ...mutations],
    });
  };

  const saveTools = useCallback(async () => {
    const id = openedId.current;
    const pending = toolsDraft.current;
    if (!id || !pending || 'unsupported' in pending || leaseRef.current || toolsSaving.current) return;
    toolSyncGate.start();
    toolsSaving.current = true;
    setSaveStatus('saving');
    try {
      const { version } = await request<WorkbookToolSaveResult>(cellApi(id), json('PUT', pending));
      if (!alive.current || openedId.current !== id || toolsDraft.current !== pending) return;
      savedToolVersion.current = version;
      if (version === pending.baseVersion + 1) localToolInSequence.current = version;
      toolsDraft.current = null;
      setToolsDirty(false);
      setToolsConflict(false);
      setSaveStatus('saved');
      setSaveError('');
    } catch (error) {
      if (!alive.current || openedId.current !== id) return;
      const code = error instanceof RequestError ? error.code : '';
      const conflict = ['WORKBOOK_VERSION_CONFLICT', 'WORKBOOK_STRUCTURE_CHANGED'].includes(code);
      toolSyncGate.finish(new RequestError('工具栏改动暂未保存，当前输入已保留。处理工具栏改动后可重试。', code));
      setToolsConflict(conflict || ['VALIDATION_ERROR', 'WORKBOOK_TOOL_UNSUPPORTED', 'WORKBOOK_CELL_UNSUPPORTED'].includes(code));
      setSaveStatus('error');
      setSaveError(conflict ? '工具栏改动与他人的修改有冲突。当前改动仍在本页，可先下载副本。' : (error instanceof Error ? error.message : '工具栏改动暂时无法保存。'));
      if (error instanceof RequestError && ['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(error.code)) window.dispatchEvent(new Event('account-updated'));
    } finally {
      toolsSaving.current = false;
      if (openedId.current === id && !toolsDraft.current) void syncCells.current?.();
    }
  }, [setSaveError, setSaveStatus, setToolsConflict, setToolsDirty, toolSyncGate]);

  useEffect(() => {
    if (!toolsDirty || saveStatus !== 'dirty') return;
    const timer = window.setTimeout(() => void saveTools(), 0);
    return () => window.clearTimeout(timer);
  }, [editTick, saveStatus, saveTools, toolsDirty]);

  const save = useCallback(async () => {
    const id = openedId.current, token = leaseRef.current?.token;
    if (!id || !token || saving.current || editSequence.current <= savedSequence.current) return;
    saving.current = true;
    const sequence = editSequence.current;
    try {
      if (editor.current) draft.current = editor.current.snapshot();
      if (!draft.current) throw new RequestError('无法读取表格内容');
      setSaveStatus('saving');
      const saved = await request<WorkbookDetail>(`/api/workbooks/${encodeURIComponent(id)}`, json('PUT', {
        snapshot: draft.current, version: versionRef.current, lockToken: token,
      }));
      if (openedId.current !== id) return;
      versionRef.current = saved.version;
      savedSequence.current = Math.max(savedSequence.current, sequence);
      const stillDirty = editSequence.current > savedSequence.current;
      setDetail(current => current?.id === id ? { ...current, version: saved.version, updatedAt: saved.updatedAt, updatedByName: saved.updatedByName } : current);
      setDirty(stillDirty);
      setSaveStatus(stillDirty ? 'dirty' : 'saved');
      setSaveError('');
    } catch (error) {
      if (openedId.current !== id) return;
      const issue = error instanceof RequestError ? error : new RequestError(error instanceof Error ? error.message : '保存失败');
      if (['WORKBOOK_LOCK_LOST', 'WORKBOOK_VERSION_CONFLICT', 'FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(issue.code)) {
        releaseLease(id, token);
        leaseRef.current = null;
        setLease(null);
      }
      if (['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(issue.code)) window.dispatchEvent(new Event('account-updated'));
      setSaveStatus('error');
      setSaveError(issue.message);
      setDirty(true);
    } finally { saving.current = false; }
  }, [setDetail, setDirty, setLease, setSaveError, setSaveStatus]);
  useEffect(() => {
    if (!dirty || !lease || saveStatus !== 'dirty') return;
    const timer = window.setTimeout(() => void save(), 2200);
    return () => window.clearTimeout(timer);
  }, [dirty, lease, saveStatus, editTick, save]);
  useEffect(() => {
    if (!active || access.access !== 'edit') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isWorkbookSaveShortcut(event)) return;
      event.preventDefault();
      if (lease) void save();
      else if (!toolsConflict) void saveTools();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, lease, access.access, save, saveTools, toolsConflict]);

  const releaseEditing = async () => {
    const id = openedId.current;
    const token = leaseRef.current?.token;
    if (!id || !token || saving.current || releasingRef.current || busy || opening) return;
    releasingRef.current = true;
    try {
      if (editor.current && !await editor.current.finishCellEdit()) {
        setNotice({ message: '请先提交当前单元格，再释放编辑权。', error: true });
        return;
      }
      setReleasing(true);
      await save();
      if (openedId.current !== id || leaseRef.current?.token !== token || editSequence.current > savedSequence.current) return;
      await request<{ released: boolean }>(workbookApi(id) + '/lock', json('DELETE', { lockToken: token }));
      if (openedId.current !== id || leaseRef.current?.token !== token) return;
      leaseRef.current = null;
      setLease(null);
      resetCellSync(versionRef.current);
      setDetail(current => current?.id === id ? { ...current, lock: null } : current);
      setListVersion(current => current + 1);
      setNotice({ message: '已释放整表编辑权，现在可继续协作填写。' });
    } catch (error) {
      setNotice({ message: error instanceof Error ? error.message : '释放编辑权失败，请重试。', error: true });
    } finally {
      releasingRef.current = false;
      setReleasing(false);
    }
  };

  const refreshVersion = async (discardTools = false) => {
    if (!detail || busy || opening || cellDraft || cellRequesting.current || leaseRef.current || toolsSaving.current || (!discardTools && toolsDraft.current) || editSequence.current > savedSequence.current) return;
    const id = detail.id;
    setBusy(true);
    try {
      const pending = [...pendingCellChanges.current.values()];
      if (!discardTools && !collaborationStatus?.requiresReload && pending.length && editor.current?.applyCollaborativeChanges(pending)) {
        pendingCellChanges.current.clear();
        setPendingCellCount(0);
        versionRef.current = syncCursor.current;
        setDetail(current => current?.id === id ? { ...current, version: versionRef.current } : current);
        return;
      }
      const updated = await request<WorkbookDetail>(workbookApi(id));
      if (!alive.current || openedId.current !== id || leaseRef.current || cellDraftRef.current || editSequence.current > savedSequence.current) return;
      if (discardTools) {
        toolsDraft.current = null;
        setToolsDirty(false);
        setToolsConflict(false);
        setSaveStatus('saved');
        setSaveError('');
      }
      if (discardTools || updated.version !== versionRef.current || pending.length || collaborationStatus?.requiresReload) {
        draft.current = updated.snapshot;
        versionRef.current = updated.version;
        setEditorKey(current => current + 1);
      }
      resetCellSync(updated.version);
      setDetail(updated);
    } catch (error) {
      setNotice({ message: error instanceof Error ? error.message : '更新工作簿失败，请重试。', error: true });
    } finally { setBusy(false); }
  };

  const regainLease = async () => {
    if (!detail || access.access !== 'edit' || acquiring.current || opening || busy || cellDraft || cellRequesting.current || toolsDraft.current) return;
    acquiring.current = true;
    setBusy(true);
    const id = detail.id;
    let acquired: WorkbookLease | undefined;
    try {
      acquired = await request<WorkbookLease>(`/api/workbooks/${encodeURIComponent(id)}/lock`, json('POST', {}));
      const latest = await request<WorkbookDetail>(`/api/workbooks/${encodeURIComponent(id)}`);
      if (!alive.current || openedId.current !== id || latest.permissions.access !== 'edit') {
        releaseLease(id, acquired.token);
        return;
      }
      const hasDraft = editSequence.current > savedSequence.current;
      if (latest.version !== versionRef.current || pendingCellChanges.current.size) {
        if (hasDraft) throw new RequestError('已有新版本。当前修改仍保留，可下载副本后返回列表重新打开。');
        draft.current = latest.snapshot;
        versionRef.current = latest.version;
        setEditorKey(current => current + 1);
      }
      setDetail(latest);
      resetCellSync(latest.version);
      leaseRef.current = acquired;
      setLease(acquired);
      setSaveStatus(hasDraft ? 'dirty' : 'saved');
      setSaveError('');
      setNotice({ message: '已进入整表操作。完成后请释放编辑权。' });
    } catch (error) {
      if (acquired) releaseLease(id, acquired.token);
      setNotice({ message: error instanceof Error ? error.message : '取得编辑权失败', error: true });
    } finally {
      acquiring.current = false;
      setBusy(false);
    }
  };

  const updateCellSelection = (location: WorkbookCellSelection | null) => {
    cellSelection.current = location;
    broadcastPresence.current?.();
  };

  const beginCellEdit: WorkbookEditorCollaboration['beginEdit'] = async (location, signal) => {
    const id = openedId.current;
    if (!id || !canCollaborate || acquiring.current || busy || leaseRef.current) return null;
    if (collaborationStatus?.requiresReload) throw new RequestError('请先更新表格，再编辑这个单元格。', 'WORKBOOK_STRUCTURE_CHANGED');
    // The editor already accepts keystrokes locally. Only the authoritative cell read
    // waits for earlier toolbar operations to establish the correct grid coordinates.
    await toolSyncGate.wait(signal);
    if (!alive.current || openedId.current !== id || acquiring.current || leaseRef.current) return null;
    const key = workbookCellKey(location);
    const visibleVersion = Math.max(syncCursor.current, queuedCommitVersions.current.get(key) ?? 0);
    const state = await request<WorkbookCellState>(cellApi(id), {
      ...json('POST', { ...cellBody(location, pageId), action: 'read-cell', workbookVersion: syncCursor.current }),
      signal,
    });
    if (!alive.current || openedId.current !== id || leaseRef.current) return null;
    if (pendingCellChanges.current.has(key) || state.baseVersion > visibleVersion) {
      void syncCells.current?.();
      throw new RequestError('此单元格已有新内容。请核对后再保存。', 'WORKBOOK_CELL_CONFLICT', state);
    }
    return state;
  };

  const acceptCellVersion: WorkbookEditorCollaboration['acceptCellVersion'] = (location, state) => {
    if (!editor.current?.applyCollaborativeChanges([{ ...location, cell: state.cell, version: state.baseVersion, origin: 'other-account' }])) return;
    const key = workbookCellKey(location);
    const deferred = pendingCellChanges.current.get(key);
    if (deferred && deferred.version <= state.baseVersion) {
      pendingCellChanges.current.delete(key);
      setPendingCellCount(pendingCellChanges.current.size);
      if (!pendingCellChanges.current.size) {
        versionRef.current = syncCursor.current;
        setDetail(current => current ? { ...current, version: syncCursor.current } : current);
      }
    }
    void syncCells.current?.();
  };

  const commitCellEdit: WorkbookEditorCollaboration['commitEdit'] = async ({ location, baseVersion, operationId, value }) => {
    const id = openedId.current;
    if (!id) throw new RequestError('工作簿已关闭。');
    cellRequesting.current = true;
    try {
      const result = await request<WorkbookCellSaveResult>(cellApi(id), json('POST', {
        ...cellBody(location, pageId), action: 'save-cell', baseVersion, operationId, value, workbookVersion: syncCursor.current,
      }));
      if (openedId.current === id) queuedCommitVersions.current.set(workbookCellKey(location), result.change.version);
      return result;
    } finally { cellRequesting.current = false; }
  };

  const openPersonalFilter = () => {
    const context = editor.current?.getPersonalFilterContext();
    if (context) setPersonalFilter(context);
    else setNotice({ message: '表格还在准备，请稍后再试。', error: true });
  };
  const applyPersonalFilter = (filter: WorkbookPersonalFilter | null) => {
    if (!personalFilter || editor.current?.setPersonalFilter(filter) !== true) return false;
    if (filter) personalFilters.current.set(filter.sheetId, filter);
    else personalFilters.current.delete(personalFilter.sheetId);
    setPersonalFilterCount(personalFilters.current.size);
    return true;
  };
  const onEditorReady = (handle: WorkbookEditorHandle | null) => {
    editor.current = handle;
    if (!handle || !personalFilters.current.size) return;
    for (const [sheetId, filter] of personalFilters.current) {
      if (!handle.setPersonalFilter(filter)) personalFilters.current.delete(sheetId);
    }
    setPersonalFilterCount(personalFilters.current.size);
  };
  const collaborators = (collaborationStatus?.presence ?? []).map(person => ({
    ...person,
    key: person.presenceKey,
    editorName: person.owner === 'same-account' ? '你的另一个页面' : person.editorName,
    color: workbookCollaboratorColor(person.colorKey),
  }));
  const cellMarkers = collaborators.flatMap(person => person.sheetId === null ? [] : [{
    key: person.key, sheetId: person.sheetId, row: person.row, col: person.col,
    endRow: person.endRow, endCol: person.endCol, editorName: person.editorName,
    color: person.color, editing: person.editing,
  }]);
  const collaborationProps: WorkbookEditorCollaboration | undefined = detail && !lease ? {
    canEdit: canCollaborate && !detail.lock && !collaborationStatus?.exclusiveLock && !collaborationStatus?.requiresReload && !busy,
    presence: cellMarkers,
    beginEdit: beginCellEdit,
    commitEdit: commitCellEdit,
    getToolsBlockReason,
    onUnsupportedToolOperation,
    onToolOperations,
    acceptCellVersion,
    onSelection: updateCellSelection,
    afterCommit: () => { void syncCells.current?.(); },
    onDraftChange: location => {
      cellDraftRef.current = location;
      setCellDraft(Boolean(location));
      broadcastPresence.current?.();
    },
    onPersonalFilterRemapped: (sheetId, filter) => {
      if (filter) personalFilters.current.set(sheetId, filter);
      else personalFilters.current.delete(sheetId);
      setPersonalFilterCount(personalFilters.current.size);
    },
    onBlocked: message => setNotice({ message, error: true }),
  } : undefined;
  const submitName = async () => {
    if (!dialog || !name.trim() || busy) return;
    setBusy(true);
    try {
      if (dialog.mode === 'create') {
        const created = await request<WorkbookDetail>('/api/workbooks', json('POST', { category, name: name.trim() }));
        setDialog(null);
        setListVersion(current => current + 1);
        await openDocument(created.id, created);
      } else if (dialog.row) {
        await request<WorkbookDetail>(`/api/workbooks/${encodeURIComponent(dialog.row.id)}`, json('PATCH', { name: name.trim() }));
        setDialog(null);
        setListVersion(current => current + 1);
        setNotice({ message: '已重命名工作簿' });
      }
    } catch (error) { setNotice({ message: error instanceof Error ? error.message : '操作失败', error: true }); }
    finally { setBusy(false); }
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name) || file.size > 15 * 1024 * 1024) {
      setNotice({ message: '请选择 15 MB 以内的 .xlsx 工作簿', error: true });
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set('category', category);
      form.set('file', file);
      const result = await request<{ workbook: WorkbookDetail; warnings: string[] }>('/api/workbooks', { method: 'POST', body: form });
      setListVersion(current => current + 1);
      setNotice({ message: '导入完成，原始文件也已保存' });
      if (result.warnings.length) setCompatWarnings(result.warnings);
      await openDocument(result.workbook.id, result.workbook);
    } catch (error) { setNotice({ message: error instanceof Error ? error.message : '导入失败', error: true }); }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const download = async (kind: 'export' | 'original' | 'draft') => {
    if (!detail) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/workbooks/${encodeURIComponent(detail.id)}/${kind === 'draft' ? 'export' : kind}`, kind === 'draft'
        ? json('POST', { snapshot: editor.current?.snapshot() || draft.current })
        : { cache: 'no-store' });
      if (!response.ok) {
        const result = await response.json() as ApiResult<unknown>;
        throw new RequestError(result.error?.message || '下载失败');
      }
      const warnings = JSON.parse(decodeURIComponent(response.headers.get('X-Workbook-Warnings') || '%5B%5D')) as string[];
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = kind === 'original' ? detail.originalFileName || `${fileName(detail.name)}.xlsx`
        : `${fileName(detail.name)}${kind === 'draft' ? '-未保存副本' : ''}.xlsx`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 20_000);
      setNotice({ message: '下载已开始' });
      if (warnings.length) setCompatWarnings(warnings);
    } catch (error) { setNotice({ message: error instanceof Error ? error.message : '下载失败', error: true }); }
    finally { setBusy(false); }
  };
  const loadHistory = async () => {
    if (!detail) return;
    try {
      const result = await request<{ items: WorkbookVersion[] }>(`/api/workbooks/${encodeURIComponent(detail.id)}/history`);
      setHistory(result.items);
    } catch (error) { setNotice({ message: error instanceof Error ? error.message : '版本记录加载失败', error: true }); }
  };
  const restoreVersion = async (version: number) => {
    if (!detail || !leaseRef.current || dirty) return;
    setBusy(true);
    try {
      const restored = await request<WorkbookDetail>(`/api/workbooks/${encodeURIComponent(detail.id)}/history`, json('POST', {
        version, expectedVersion: versionRef.current, lockToken: leaseRef.current.token,
      }));
      draft.current = restored.snapshot;
      versionRef.current = restored.version;
      editSequence.current = 0;
      savedSequence.current = 0;
      setDetail(restored);
      setEditorKey(current => current + 1);
      setHistory(null);
      setListVersion(current => current + 1);
      setNotice({ message: `已恢复版本 ${version}，并生成新版本 ${restored.version}` });
    } catch (error) { setNotice({ message: error instanceof Error ? error.message : '恢复失败', error: true }); }
    finally { setBusy(false); }
  };
  const recycleOrRestore = async (row: WorkbookSummary, restore: boolean) => {
    try {
      if (restore) await request<WorkbookDetail>(`/api/workbooks/${encodeURIComponent(row.id)}/restore`, { method: 'POST' });
      else await request<{ id: string }>(`/api/workbooks/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
      setListVersion(current => current + 1);
      setNotice({ message: restore ? '已从回收站恢复' : '已移入回收站' });
    } catch (error) { setNotice({ message: error instanceof Error ? error.message : '操作失败', error: true }); }
  };

  if (!allowed.length) return <div className="glass mx-auto max-w-xl p-8 text-center text-sm text-ink-soft">当前账号没有数据工作簿权限，请联系管理员授权。</div>;
  if (standalone && !detail) {
    if (!standaloneId || openError) return <div className="grid h-full place-content-center justify-items-center gap-3 p-5 text-sm text-ink-soft">
      <p role="alert">{openError || '链接中缺少工作簿编号。'}</p>
      <button type="button" className="btn-ghost" onClick={returnToList}>返回文档列表</button>
    </div>;
    return <div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-ink-soft"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />正在打开表格…</div>;
  }
  return <div className={detail ? `flex h-full min-h-0 flex-col${fullscreen ? ' workbook-fullscreen' : ''}` : 'mx-auto flex h-full min-h-[420px] max-w-[1800px] flex-col gap-3 px-2 py-3 sm:px-4 sm:py-4 lg:px-6 lg:py-5'}>
    {!detail && <>
      <h1 className="shrink-0 text-xl font-semibold text-ink-deep">数据</h1>
      <nav aria-label="数据分类" className="shrink-0 border-b border-line/70">
        {allowed.length > 1 ? <div role="tablist" aria-orientation="horizontal" className="flex gap-1">
          {allowed.map((item, index) => <button key={item} id={workbookCategoryTabId(item)} type="button" role="tab"
            aria-selected={category === item} aria-controls={workbookCategoryPanelId} tabIndex={category === item ? 0 : -1}
            onClick={() => switchCategory(item)} onKeyDown={event => handleCategoryKeyDown(event, index)}
            className={`border-b-2 px-4 py-3 text-sm font-medium ${category === item ? 'border-primary text-primary' : 'border-transparent text-ink-soft hover:text-ink-deep'}`}>
            {WORKBOOK_CATEGORY_LABELS[item]}
          </button>)}
        </div> : <p className="px-4 py-3 text-sm font-medium text-ink-deep">{WORKBOOK_CATEGORY_LABELS[category]}</p>}
      </nav>
    </>}
    {detail && access.access === 'none' ? <div className="glass p-5">
      <p role="alert" className="text-sm text-ink-soft">当前账号已无法访问此工作簿。</p>
      <button type="button" className="btn-ghost mt-2 inline-flex items-center gap-2" onClick={() => guard(returnToList)}><ArrowLeft className="h-4 w-4" />返回文档列表</button>
    </div> : detail ? <section className="flex min-h-0 flex-1 flex-col gap-1" aria-label={`${detail.name}工作簿`}>
      <WorkbookHeader workbook={detail} status={saveStatus} dirty={dirty || toolsDirty} editing={Boolean(lease) && access.access === 'edit'}
        canEdit={access.access === 'edit' && !detail.lock}
        canDownload={access.canDownload} busy={opening || busy || releasing} toolsVisible={visibleTools} fullscreen={fullscreen}
        collaborativeMode={canCollaborate && !detail.lock} collaborators={collaborators.map(person => ({
          key: person.key, editorName: person.editorName, color: person.color, editing: person.editing,
          sheetName: person.sheetId ? detail.snapshot.sheets[person.sheetId]?.name ?? '工作表' : undefined,
          address: person.row === null ? undefined : workbookCellAddress(person.row, person.col)
            + (person.row === person.endRow && person.col === person.endCol ? '' : ':' + workbookCellAddress(person.endRow, person.endCol)),
        }))}
        onEnterExclusive={access.access === 'edit' ? () => {
          if (cellDraft || cellRequesting.current) {
            setNotice({ message: '请按 Enter 提交或按 Esc 取消当前单元格，再打开整表操作。', error: true });
            return;
          }
          setConfirmAction({
            title: '进入整表操作？',
            message: '排序、批量粘贴、格式或行列调整期间，其他页面可继续查看。完成后请释放整表编辑权。',
            action: () => void regainLease(),
          });
        } : undefined}
        newerVersion={!cellDraft && (pendingCellCount > 0 || collaborationStatus?.reloadOrigin === 'same-account')} reloadRequired={!cellDraft && collaborationStatus?.requiresReload}
        onRefreshVersion={() => void refreshVersion()} onReleaseEdit={() => void releaseEditing()}
        personalFilterCount={personalFilterCount} onPersonalFilter={openPersonalFilter}
        newTabHref={standalone ? undefined : workbookTabHref(detail.id)} onBack={() => guard(returnToList)} onSave={() => void save()}
        onToggleTools={() => fullscreen ? setFullscreenToolsVisible(visible => !visible) : setToolsVisible(visible => !visible)} onToggleFullscreen={standalone ? undefined : toggleFullscreen} onHistory={() => void loadHistory()}
        onExport={() => void download(dirty || toolsDirty ? 'draft' : 'export')} onOriginal={() => void download('original')} />
      {saveError && <div role="alert" className="shrink-0 rounded-md border border-danger/25 bg-danger/5 px-2.5 py-1.5 text-xs text-danger">
        {saveError}
        {lease && <button type="button" className="ml-2 underline" onClick={() => void save()}>重试保存</button>}
        {toolsDirty && (toolsConflict ? <button type="button" className="ml-2 underline" disabled={busy} onClick={() => setConfirmAction({
          title: '放弃未保存的工具栏改动？', message: '继续后会加载共同保存的最新版。',
          action: () => void refreshVersion(true), danger: true,
        })}>放弃改动并更新</button> : <button type="button" className="ml-2 underline" disabled={saveStatus === 'saving'} onClick={() => void saveTools()}>重试保存</button>)}
      </div>}
      <WorkbookEditor key={`${detail.id}:${editorKey}`} initial={detail.snapshot} readonly={releasing || !lease || access.access !== 'edit'} toolsVisible={visibleTools}
        onChange={onChanged} onReady={onEditorReady} collaboration={collaborationProps}
        initialViewPosition={accountId ? readWorkbookView(accountId, standaloneId)?.position : null}
        onViewPosition={position => { if (accountId) writeWorkbookViewPosition(accountId, standaloneId, detail.id, position); }} />
      {history && <BusinessDialog title="历史版本" description="恢复会生成一个新版本，原有版本仍可查看。" onClose={() => setHistory(null)} size="default">
        <div className="space-y-2">{history.map(item => <div key={item.version} className="flex items-center justify-between gap-3 rounded-lg border border-line/70 p-3 text-xs">
          <div><p className="font-medium text-ink-deep">版本 {item.version} · {item.reason === 'restore' ? '恢复' : item.reason === 'import' ? '导入' : item.reason === 'create' ? '创建' : '保存'}</p><p className="mt-1 text-ink-soft">{formatDisplayDateTime(item.createdAt)} · {item.createdByName}</p></div>
          {user?.role === 'admin' && lease && item.version !== detail.version && <button type="button" className="btn-ghost" disabled={busy || dirty} onClick={() => setConfirmAction({ title: `恢复版本 ${item.version}？`, message: '恢复后会生成新版本。请先保存当前修改。', action: () => void restoreVersion(item.version) })}>恢复</button>}
        </div>)}{!history.length && <p className="py-5 text-center text-ink-soft">暂无历史版本</p>}{dirty && <p className="text-warn">请先保存当前修改，再恢复历史版本。</p>}</div>
      </BusinessDialog>}
    </section> : <section id={allowed.length > 1 ? workbookCategoryPanelId : undefined}
      role={allowed.length > 1 ? 'tabpanel' : undefined} aria-labelledby={allowed.length > 1 ? workbookCategoryTabId(category) : undefined}
      tabIndex={allowed.length > 1 ? 0 : undefined} className="glass flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line/70 p-4">
        <div className="relative min-w-48 flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <input value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} aria-label="搜索工作簿名称" placeholder="搜索工作簿名称" className="input w-full pl-9" /></div>
        {user?.role === 'admin' && <button type="button" className={`btn-ghost min-h-11 px-3 text-xs ${recycle ? 'text-primary' : ''}`} onClick={() => { setRecycle(current => !current); setPage(1); }}>{recycle ? '返回工作簿' : '回收站'}</button>}
        <button type="button" className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center" aria-label="刷新工作簿列表" onClick={() => setListVersion(current => current + 1)}><RefreshCw className="h-4 w-4" aria-hidden="true" /></button>
        {!recycle && permission.access === 'edit' && <><button type="button" className="btn-primary inline-flex min-h-11 items-center gap-1.5 text-xs" disabled={busy} onClick={() => { setName(''); setDialog({ mode: 'create' }); }}><Plus className="h-4 w-4" />新建文档</button>
          <button type="button" className="btn-ghost inline-flex min-h-11 items-center gap-1.5 text-xs" disabled={busy} onClick={() => fileInput.current?.click()}><Upload className="h-4 w-4" aria-hidden="true" />导入 Excel</button>
          <input ref={fileInput} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label="选择 Excel 工作簿" onChange={event => void importFile(event.target.files?.[0])} /></>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {listError && <p role="alert" className="m-4 rounded-lg bg-danger/5 p-3 text-sm text-danger">{listError}</p>}
        {listLoading && <p className="p-8 text-center text-sm text-ink-soft">正在加载工作簿…</p>}
        {!listLoading && !list.items.length && !listError && <div className="grid min-h-60 place-content-center justify-items-center gap-2 px-4 text-center text-sm text-ink-soft">
          <FileSpreadsheet className="h-8 w-8 text-primary/50" aria-hidden="true" />
          <p>{recycle ? '回收站为空' : query ? '没有找到匹配的工作簿' : permission.access === 'edit' ? '还没有工作簿' : '暂无工作簿'}</p>
          {!recycle && !query && permission.access === 'edit' && <div className="mt-2 flex flex-wrap justify-center gap-2">
            <button type="button" className="btn-primary inline-flex min-h-11 items-center gap-1.5" disabled={busy} onClick={() => { setName(''); setDialog({ mode: 'create' }); }}>
              <Plus className="h-4 w-4" aria-hidden="true" />新建文档
            </button>
            <button type="button" className="btn-ghost inline-flex min-h-11 items-center gap-1.5" disabled={busy} onClick={() => fileInput.current?.click()}>
              <Upload className="h-4 w-4" aria-hidden="true" />导入 Excel
            </button>
          </div>}
        </div>}
        {!listLoading && <div className="divide-y divide-line/60">{list.items.map((row, index) => <article key={row.id} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-white/40">
          <button type="button" className="min-w-40 flex-1 text-left" disabled={opening || recycle} onClick={() => guard(() => void openDocument(row.id))}>
            <span className="flex items-center gap-2 text-sm font-medium text-ink-deep"><FileSpreadsheet className="h-4 w-4 shrink-0 text-primary" />{row.name}</span>
            <span className="mt-1 block pl-6 text-[11px] text-ink-soft">版本 {row.version} · {row.updatedByName} · {formatDisplayDateTime(row.updatedAt)}</span>
          </button>
          {row.lock && <span className="text-xs text-warn"><LockKeyhole className="mr-1 inline h-3.5 w-3.5" />{workbookLockText(row.lock)}</span>}
          <WorkbookListActions workbook={row} inRecycleBin={recycle} canRename={permission.access === 'edit'} openUp={index === list.items.length - 1}
            canChangeRecycleState={user?.role === 'admin'} onRename={() => { setName(row.name); setDialog({ mode: 'rename', row }); }}
            onChangeRecycleState={() => setConfirmAction({
              title: recycle ? '恢复工作簿？' : '移入回收站？',
              message: recycle ? `恢复“${row.name}”后，原有内容与版本仍可使用。` : `将“${row.name}”移入回收站，管理员之后可以恢复。`,
              action: () => void recycleOrRestore(row, recycle), danger: !recycle,
            })} />
        </article>)}</div>}
        {list.total > list.pageSize && <div className="flex items-center justify-center gap-3 p-4 text-xs text-ink-soft"><button type="button" className="btn-ghost min-h-11 px-2" disabled={page <= 1} onClick={() => setPage(current => current - 1)}>上一页</button>第 {page} / {Math.ceil(list.total / list.pageSize)} 页<button type="button" className="btn-ghost min-h-11 px-2" disabled={page * list.pageSize >= list.total} onClick={() => setPage(current => current + 1)}>下一页</button></div>}
      </div>
    </section>}
    {dialog && <BusinessDialog title={dialog.mode === 'create' ? '新建工作簿' : '重命名工作簿'} onClose={() => !busy && setDialog(null)} footer={<><button type="button" className="btn-ghost" disabled={busy} onClick={() => setDialog(null)}>取消</button><button type="button" className="btn-primary" disabled={busy || !name.trim()} onClick={() => void submitName()}>{busy ? '处理中…' : '确定'}</button></>}>
      <label className="block text-xs font-medium text-ink-deep">文档名称<input autoFocus className="input mt-2 w-full" maxLength={120} value={name} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void submitName(); }} /></label>
    </BusinessDialog>}
    {personalFilter && detail && access.access !== 'none' && <WorkbookPersonalFilterDialog context={personalFilter}
      onApply={applyPersonalFilter} onClose={() => setPersonalFilter(null)} />}
    {compatWarnings && <BusinessDialog title="Excel 兼容提示" description="请核对以下内容。导入文件的原件可在工作簿中下载。" onClose={() => setCompatWarnings(null)}
      footer={<button type="button" className="btn-primary" onClick={() => setCompatWarnings(null)}>我知道了</button>}>
      <ul className="list-disc space-y-2 pl-5 text-sm text-ink-deep">{compatWarnings.map((warning, index) => <li key={`${index}:${warning}`}>{warning}</li>)}</ul>
    </BusinessDialog>}
    <ConfirmDialog isOpen={!!confirmAction} title={confirmAction?.title || ''} message={confirmAction?.message || ''} danger={confirmAction?.danger} onCancel={() => setConfirmAction(null)} onConfirm={() => { const action = confirmAction?.action; setConfirmAction(null); action?.(); }} />
    {notice && <div role={notice.error ? 'alert' : 'status'} className={`fixed bottom-5 right-5 z-[120] max-w-md rounded-xl border bg-white/95 p-4 text-xs shadow-lg ${notice.error ? 'border-danger/25 text-danger' : 'border-primary/25 text-ink-deep'}`}>{notice.message}</div>}
  </div>;
}
