'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ExternalLink, FileSpreadsheet, LoaderCircle, LockKeyhole, Plus, RefreshCw, RotateCcw, Search, Trash2, Upload } from 'lucide-react';
import BusinessDialog from '@/components/BusinessDialog';
import ConfirmDialog from '@/components/ConfirmDialog';
import { useWorkspace, useWorkspaceDirty } from '@/components/WorkspaceContext';
import { formatDisplayDateTime } from '@/lib/display-date-time';
import { getWorkbookPermission, WORKBOOK_CATEGORIES, WORKBOOK_CATEGORY_LABELS, type WorkbookCategory } from '@/lib/workbook-access';
import type { WorkbookCellClaim, WorkbookCellChange, WorkbookCollaborationState, WorkbookDetail, WorkbookLease, WorkbookSnapshot, WorkbookSummary, WorkbookVersion } from '@/lib/workbook-contract';
import type { WorkbookEditorCollaboration, WorkbookEditorHandle, WorkbookPersonalFilter, WorkbookPersonalFilterContext } from './WorkbookEditor';
import WorkbookHeader, { workbookLockText, type WorkbookSaveStatus } from './WorkbookHeader';
import WorkbookPersonalFilterDialog from './WorkbookPersonalFilterDialog';
import type { WorkbookCellCoordinate } from './workbook-cell-client';
import { newWorkbookOperationId, planWorkbookCellSync, workbookCellAddress, workbookCellKey, workbookCollaboratorColor } from './workbook-cell-client';
import { clearWorkbookView, readWorkbookView, rememberWorkbookDocument, writeWorkbookViewPosition } from './workbook-view-position';

const WorkbookEditor = dynamic(() => import('./WorkbookEditor'), {
  ssr: false,
  loading: () => <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-ink-soft"><LoaderCircle className="h-4 w-4 animate-spin" />正在打开表格…</div>,
});

type ApiResult<T> = { success: boolean; data?: T; error?: { code: string; message: string; details?: unknown } };
class RequestError extends Error {
  constructor(message: string, readonly code = '') { super(message); }
}
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  const result = await response.json() as ApiResult<T>;
  if (!response.ok || !result.success || result.data === undefined) throw new RequestError(result.error?.message || '请求失败，请重试', result.error?.code);
  return result.data;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const fileName = (value: string) => value.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100) || '工作簿';
const workbookTabHref = (id: string) => `/data?workbook=${encodeURIComponent(id)}`;
const workbookApi = (id: string) => '/api/workbooks/' + encodeURIComponent(id);
const cellApi = (id: string) => workbookApi(id) + '/collaboration';
const cellBody = ({ sheetId, row, col }: WorkbookCellCoordinate, pageId: string) => ({ sheetId, row, col, pageId });
type CellHold = { id: string; location: WorkbookCellCoordinate; claim: WorkbookCellClaim };
function cellHoldIsCurrent(hold: CellHold) {
  return Date.parse(hold.claim.expiresAt) > Date.now() + 1000;
}
function releaseCell(hold: CellHold, pageId: string) {
  return fetch(cellApi(hold.id), {
    ...json('POST', { ...cellBody(hold.location, pageId), action: 'release', lockToken: hold.claim.lockToken }),
    keepalive: true,
  }).catch(() => {});
}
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
  const [cellHold, setCellHold] = useState<CellHold | null>(null);
  const [pendingCellCount, setPendingCellCount] = useState(0);
  const [releasing, setReleasing] = useState(false);
  const [dirty, setDirty] = useState(false);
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
  const fileInput = useRef<HTMLInputElement>(null);
  const editor = useRef<WorkbookEditorHandle | null>(null);
  const personalFilters = useRef(new Map<string, WorkbookPersonalFilter>());
  const cellHoldRef = useRef<CellHold | null>(null);
  const cellDraftRef = useRef(false);
  const cellRequesting = useRef(false);
  const selectionSequence = useRef(0);
  const cellQueue = useRef<Promise<unknown>>(Promise.resolve());
  const draft = useRef<WorkbookSnapshot | null>(null);
  const leaseRef = useRef<WorkbookLease | null>(null);
  const openedId = useRef<string | null>(null);
  const versionRef = useRef(1);
  const syncCursor = useRef(1);
  const syncGeneration = useRef(0);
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
  useWorkspaceDirty(dirty || cellDraft);

  const resetCellSync = useCallback((version: number) => {
    syncGeneration.current += 1;
    syncCursor.current = version;
    pendingCellChanges.current.clear();
    queuedCommitVersions.current.clear();
    setPendingCellCount(0);
    setCollaborationStatus(null);
  }, [setCollaborationStatus, setPendingCellCount]);

  const clearCellHold = useCallback(async () => {
    const hold = cellHoldRef.current;
    cellHoldRef.current = null;
    setCellHold(null);
    if (hold) await releaseCell(hold, pageId);
  }, [pageId, setCellHold]);

  const queueCellAction = useCallback(<T,>(action: () => Promise<T>) => {
    const next = cellQueue.current.then(action);
    cellQueue.current = next.catch(() => {});
    return next;
  }, []);

  const releaseSelection = useCallback(() => {
    selectionSequence.current += 1;
    return queueCellAction(clearCellHold);
  }, [clearCellHold, queueCellAction]);

  useEffect(() => {
    const releaseIdleCell = () => {
      if ((!active || access.access !== 'edit' || document.visibilityState === 'hidden') && !cellDraftRef.current) {
        void releaseSelection();
      }
    };
    releaseIdleCell();
    document.addEventListener('visibilitychange', releaseIdleCell);
    return () => document.removeEventListener('visibilitychange', releaseIdleCell);
  }, [access.access, active, releaseSelection]);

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
    alive.current = true;
    const onPageHide = () => {
      releaseLease(openedId.current, leaseRef.current?.token || null);
      if (cellHoldRef.current) void releaseCell(cellHoldRef.current, pageId);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      alive.current = false;
      window.removeEventListener('pagehide', onPageHide);
      onPageHide();
    };
  }, [pageId]);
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
    if (!active || !detail?.id || lease || opening || access.access === 'none') return;
    const id = detail.id;
    const controller = new AbortController();
    let pending = false;
    const sync = async () => {
      if (pending || leaseRef.current || document.visibilityState === 'hidden') return;
      pending = true;
      const since = syncCursor.current;
      const generation = syncGeneration.current;
      try {
        const result = await request<WorkbookCollaborationState>(
          cellApi(id) + '?since=' + since + '&pageId=' + encodeURIComponent(pageId),
          { signal: controller.signal },
        );
        if (controller.signal.aborted || openedId.current !== id || leaseRef.current || syncGeneration.current !== generation || syncCursor.current !== since) return;
        setCollaborationStatus(result);
        setDetail(current => current?.id === id ? { ...current, lock: result.exclusiveLock } : current);
        if (result.requiresReload || result.version <= since || !editor.current) return;
        const { pending, apply } = planWorkbookCellSync(result.changes, pendingCellChanges.current, cellDraftRef.current);
        if (apply.length && !editor.current.applyCollaborativeChanges(apply)) return;
        syncCursor.current = result.version;
        pendingCellChanges.current = pending;
        setPendingCellCount(pending.size);
        for (const [key, version] of queuedCommitVersions.current) {
          if (version <= result.version) queuedCommitVersions.current.delete(key);
        }
        if (!pending.size) {
          versionRef.current = result.version;
          setDetail(current => current?.id === id ? { ...current, version: result.version } : current);
        }
      } catch (error) {
        if (!controller.signal.aborted && error instanceof RequestError && ['FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'].includes(error.code)) {
          window.dispatchEvent(new Event('account-updated'));
        }
      } finally {
        pending = false;
      }
    };
    syncCells.current = sync;
    void sync();
    const timer = window.setInterval(sync, 1000);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      controller.abort();
      if (syncCells.current === sync) syncCells.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [access.access, active, detail?.id, lease, opening, pageId]);

  const closeDocument = () => {
    if (saving.current || releasingRef.current) { setNotice({ message: '正在处理，请稍候', error: true }); return; }
    if (accountId) clearWorkbookView(accountId, standaloneId);
    exitFullscreen();
    selectionSequence.current += 1;
    void clearCellHold();
    cellDraftRef.current = false;
    setCellDraft(false);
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
    if (saving.current || releasingRef.current || acquiring.current || cellRequesting.current || opening || busy) { setNotice({ message: '操作正在处理，请稍候', error: true }); return; }
    if (cellDraft || editSequence.current > savedSequence.current) {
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
  }, [accountId, standaloneId, resetCellSync, setDetail, setDirty, setEditorKey, setHistory, setLease, setNotice, setOpenError, setOpening, setPersonalFilterCount, setSaveError, setSaveStatus, setToolsVisible]);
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
    if (!active || !lease || access.access !== 'edit') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, lease, access.access, save]);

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

  const refreshVersion = async () => {
    if (!detail || busy || opening || cellDraft || cellRequesting.current || leaseRef.current || editSequence.current > savedSequence.current) return;
    const id = detail.id;
    setBusy(true);
    try {
      const pending = [...pendingCellChanges.current.values()];
      if (!collaborationStatus?.requiresReload && pending.length && editor.current?.applyCollaborativeChanges(pending)) {
        pendingCellChanges.current.clear();
        setPendingCellCount(0);
        versionRef.current = syncCursor.current;
        setDetail(current => current?.id === id ? { ...current, version: versionRef.current } : current);
        return;
      }
      await releaseSelection();
      const updated = await request<WorkbookDetail>(workbookApi(id));
      if (!alive.current || openedId.current !== id || leaseRef.current || cellDraftRef.current || editSequence.current > savedSequence.current) return;
      if (updated.version !== versionRef.current || pending.length || collaborationStatus?.requiresReload) {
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
    if (!detail || access.access !== 'edit' || acquiring.current || opening || busy || cellDraft || cellRequesting.current) return;
    acquiring.current = true;
    setBusy(true);
    const id = detail.id;
    let acquired: WorkbookLease | undefined;
    try {
      await releaseSelection();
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

  const selectCell = async (id: string, location: WorkbookCellCoordinate) => {
    const previous = cellHoldRef.current;
    const key = workbookCellKey(location);
    const sameCell = previous?.id === id && workbookCellKey(previous.location) === key;
    if (sameCell && cellHoldIsCurrent(previous)) return previous;
    const claimCell = () => request<WorkbookCellClaim>(cellApi(id), json('POST', {
      ...cellBody(location, pageId), action: 'select', baseVersion: syncCursor.current,
      lockToken: sameCell ? previous.claim.lockToken : undefined,
      previousLockToken: !sameCell && previous?.id === id ? previous.claim.lockToken : undefined,
    }));
    let claim: WorkbookCellClaim;
    try {
      try { claim = await claimCell(); }
      catch (error) {
        if (!(error instanceof TypeError)) throw error;
        claim = await claimCell();
      }
    } catch (error) {
      if (error instanceof RequestError && cellHoldRef.current === previous) await clearCellHold();
      throw error;
    }
    const hold = { id, location, claim };
    if (!alive.current || openedId.current !== id) {
      void releaseCell(hold, pageId);
      throw new RequestError('工作簿已关闭。');
    }
    cellHoldRef.current = hold;
    setCellHold(hold);
    return hold;
  };

  const updateCellSelection = (location: WorkbookCellCoordinate | null) => {
    const sequence = ++selectionSequence.current;
    const id = openedId.current;
    if (!id || cellDraftRef.current || !active || !canCollaborate || busy || acquiring.current || detail?.lock || collaborationStatus?.requiresReload) return;
    void queueCellAction(async () => {
      if (sequence !== selectionSequence.current || openedId.current !== id || cellDraftRef.current || leaseRef.current || document.visibilityState === 'hidden') return;
      if (!location) await clearCellHold();
      else await selectCell(id, location);
    }).catch(() => { /* The lock marker or an attempted edit reports the current owner. */ });
  };

  const beginCellEdit: WorkbookEditorCollaboration['beginEdit'] = async (location, reclaim = false) => {
    const id = openedId.current;
    if (!id || !canCollaborate || acquiring.current || busy || cellRequesting.current || leaseRef.current) return null;
    if (collaborationStatus?.requiresReload) throw new RequestError('请先查看工作簿新版，再编辑这个单元格。');
    selectionSequence.current += 1;
    cellRequesting.current = true;
    try {
      const { claim } = await queueCellAction(() => selectCell(id, location));
      if (!alive.current || openedId.current !== id) return null;
      const key = workbookCellKey(location);
      if (pendingCellChanges.current.has(key)) throw new RequestError('你的另一个页面已更新此单元格。请先查看新版。', 'WORKBOOK_CELL_CONFLICT');
      if (!reclaim && claim.baseVersion > Math.max(syncCursor.current, queuedCommitVersions.current.get(key) ?? 0)) {
        void syncCells.current?.();
        throw new RequestError('此单元格刚有更新，请核对内容后再编辑。', 'WORKBOOK_CELL_CONFLICT');
      }
      return { token: claim.lockToken, baseVersion: claim.baseVersion, cell: claim.cell };
    } finally { cellRequesting.current = false; }
  };

  const cancelCellEdit: WorkbookEditorCollaboration['cancelEdit'] = async (location, lockToken) => {
    await queueCellAction(async () => {
      const hold = cellHoldRef.current;
      if (hold?.claim.lockToken === lockToken && workbookCellKey(hold.location) === workbookCellKey(location)) await clearCellHold();
    });
  };

  const commitCellEdit: WorkbookEditorCollaboration['commitEdit'] = async ({ location, lockToken, baseVersion, operationId, value }) => {
    const id = openedId.current;
    if (!id || cellHoldRef.current?.claim.lockToken !== lockToken) throw new RequestError('此单元格的占位已失效，请重新取得占位。', 'WORKBOOK_CELL_LOCK_LOST');
    cellRequesting.current = true;
    try {
      const { change } = await request<{ change: WorkbookCellChange }>(cellApi(id), json('POST', {
        ...cellBody(location, pageId), action: 'commit', lockToken, baseVersion, operationId, value,
      }));
      if (openedId.current === id && cellHoldRef.current?.claim.lockToken === lockToken) {
        cellHoldRef.current = null;
        setCellHold(null);
        queuedCommitVersions.current.set(workbookCellKey(location), change.version);
      }
      return change;
    } finally { cellRequesting.current = false; }
  };

  useEffect(() => {
    if (!cellHold || access.access !== 'edit') return;
    const timer = window.setInterval(() => {
      if (cellHoldRef.current !== cellHold || cellRequesting.current || !active || document.visibilityState === 'hidden') return;
      void request<{ expiresAt: string }>(cellApi(cellHold.id), json('POST', {
        ...cellBody(cellHold.location, pageId), action: 'renew', lockToken: cellHold.claim.lockToken,
      })).then(renewed => { cellHold.claim.expiresAt = renewed.expiresAt; }).catch(error => {
        if (cellHoldRef.current !== cellHold || cellRequesting.current || !(error instanceof RequestError)) return;
        if (['WORKBOOK_CELL_LOCK_LOST', 'FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(error.code)) {
          cellHoldRef.current = null;
          setCellHold(null);
          editor.current?.loseCellLease(cellHold.claim.lockToken);
          if (error.code !== 'WORKBOOK_CELL_LOCK_LOST') window.dispatchEvent(new Event('account-updated'));
        }
      });
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [access.access, active, cellHold, pageId]);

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
  const cellMarkers = (collaborationStatus?.locks ?? []).map(lock => ({
    sheetId: lock.sheetId,
    row: lock.row,
    col: lock.col,
    editorName: lock.owner === 'same-account' ? '你的另一个页面' : lock.editorName,
    color: workbookCollaboratorColor(lock.colorKey),
  }));
  const collaborationProps: WorkbookEditorCollaboration | undefined = detail && !lease ? {
    canEdit: canCollaborate && !detail.lock && !collaborationStatus?.exclusiveLock && !collaborationStatus?.requiresReload && !busy,
    locks: cellMarkers,
    beginEdit: beginCellEdit,
    commitEdit: commitCellEdit,
    cancelEdit: cancelCellEdit,
    onSelection: updateCellSelection,
    afterCommit: () => { void syncCells.current?.(); },
    onDraftChange: dirty => {
      cellDraftRef.current = dirty;
      setCellDraft(dirty);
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
      <nav aria-label="数据分类" className="flex shrink-0 gap-1 border-b border-line/70">
        {allowed.map(item => <button key={item} type="button" role="tab" aria-selected={category === item} onClick={() => switchCategory(item)}
          className={`border-b-2 px-4 py-2.5 text-sm font-medium ${category === item ? 'border-primary text-primary' : 'border-transparent text-ink-soft hover:text-ink-deep'}`}>{WORKBOOK_CATEGORY_LABELS[item]}</button>)}
      </nav>
    </>}
    {detail && access.access === 'none' ? <div className="glass p-5">
      <p role="alert" className="text-sm text-ink-soft">当前账号已无法访问此工作簿。</p>
      <button type="button" className="btn-ghost mt-2 inline-flex items-center gap-2" onClick={() => guard(returnToList)}><ArrowLeft className="h-4 w-4" />返回文档列表</button>
    </div> : detail ? <section className="flex min-h-0 flex-1 flex-col gap-1" aria-label={`${detail.name}工作簿`}>
      <WorkbookHeader workbook={detail} status={saveStatus} dirty={dirty} editing={Boolean(lease) && access.access === 'edit'}
        canEdit={access.access === 'edit' && !detail.lock}
        canDownload={access.canDownload} busy={opening || busy || releasing} toolsVisible={visibleTools} fullscreen={fullscreen}
        collaborativeMode={canCollaborate && !detail.lock} occupiedCells={cellMarkers.map(lock => ({
          key: workbookCellKey(lock), editorName: lock.editorName, color: lock.color,
          sheetName: detail.snapshot.sheets[lock.sheetId]?.name ?? '工作表', address: workbookCellAddress(lock.row, lock.col),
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
        newerVersion={!cellDraft && pendingCellCount > 0} reloadRequired={!cellDraft && collaborationStatus?.requiresReload}
        onRefreshVersion={() => void refreshVersion()} onReleaseEdit={() => void releaseEditing()}
        personalFilterCount={personalFilterCount} onPersonalFilter={openPersonalFilter}
        newTabHref={standalone ? undefined : workbookTabHref(detail.id)} onBack={() => guard(returnToList)} onSave={() => void save()}
        onToggleTools={() => fullscreen ? setFullscreenToolsVisible(visible => !visible) : setToolsVisible(visible => !visible)} onToggleFullscreen={standalone ? undefined : toggleFullscreen} onHistory={() => void loadHistory()}
        onExport={() => void download(dirty ? 'draft' : 'export')} onOriginal={() => void download('original')} />
      {saveError && <div role="alert" className="shrink-0 rounded-md border border-danger/25 bg-danger/5 px-2.5 py-1.5 text-xs text-danger">{saveError} {lease && <button type="button" className="ml-2 underline" onClick={() => void save()}>重试保存</button>}</div>}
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
    </section> : <section className="glass flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line/70 p-4">
        <div className="relative min-w-48 flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <input value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} aria-label="搜索工作簿名称" placeholder="搜索工作簿名称" className="input w-full pl-9" /></div>
        {user?.role === 'admin' && <button type="button" className={`btn-ghost text-xs ${recycle ? 'text-primary' : ''}`} onClick={() => { setRecycle(current => !current); setPage(1); }}>{recycle ? '返回工作簿' : '回收站'}</button>}
        <button type="button" className="btn-ghost p-2" aria-label="刷新工作簿列表" onClick={() => setListVersion(current => current + 1)}><RefreshCw className="h-4 w-4" /></button>
        {!recycle && permission.access === 'edit' && <><button type="button" className="btn-primary inline-flex items-center gap-1.5 text-xs" disabled={busy} onClick={() => { setName(''); setDialog({ mode: 'create' }); }}><Plus className="h-4 w-4" />新建文档</button>
          <button type="button" className="btn-ghost inline-flex items-center gap-1.5 text-xs" disabled={busy} onClick={() => fileInput.current?.click()}><Upload className="h-4 w-4" />导入 Excel</button>
          <input ref={fileInput} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label="选择 Excel 工作簿" onChange={event => void importFile(event.target.files?.[0])} /></>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {listError && <p role="alert" className="m-4 rounded-lg bg-danger/5 p-3 text-sm text-danger">{listError}</p>}
        {listLoading && <p className="p-8 text-center text-sm text-ink-soft">正在加载工作簿…</p>}
        {!listLoading && !list.items.length && !listError && <div className="grid min-h-60 place-content-center gap-2 text-center text-sm text-ink-soft"><FileSpreadsheet className="mx-auto h-8 w-8 text-primary/50" />{recycle ? '回收站为空' : query ? '没有找到匹配的工作簿' : permission.access === 'edit' ? '还没有工作簿，可新建或导入 Excel 文件' : '暂无工作簿'}</div>}
        {!listLoading && <div className="divide-y divide-line/60">{list.items.map(row => <article key={row.id} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-white/40">
          <button type="button" className="min-w-40 flex-1 text-left" disabled={opening || recycle} onClick={() => guard(() => void openDocument(row.id))}>
            <span className="flex items-center gap-2 text-sm font-medium text-ink-deep"><FileSpreadsheet className="h-4 w-4 shrink-0 text-primary" />{row.name}</span>
            <span className="mt-1 block pl-6 text-[11px] text-ink-soft">版本 {row.version} · {row.updatedByName} · {formatDisplayDateTime(row.updatedAt)}</span>
          </button>
          {row.lock && <span className="text-xs text-warn"><LockKeyhole className="mr-1 inline h-3.5 w-3.5" />{workbookLockText(row.lock)}</span>}
          {!recycle && <button type="button" className="btn-ghost text-xs" disabled={opening} onClick={() => guard(() => void openDocument(row.id))}>打开</button>}
          {!recycle && <a href={workbookTabHref(row.id)} target="_blank" rel="noopener noreferrer" className="btn-ghost inline-flex items-center p-2" title="在新标签页打开" aria-label={`在新标签页打开 ${row.name}`}><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></a>}
          {!recycle && permission.access === 'edit' && <button type="button" className="btn-ghost text-xs" onClick={() => { setName(row.name); setDialog({ mode: 'rename', row }); }}>重命名</button>}
          {user?.role === 'admin' && <button type="button" className="btn-ghost inline-flex items-center gap-1 text-xs" onClick={() => setConfirmAction({
            title: recycle ? '恢复工作簿？' : '移入回收站？',
            message: recycle ? `恢复“${row.name}”后，原有内容与版本仍可使用。` : `将“${row.name}”移入回收站，管理员之后可以恢复。`,
            action: () => void recycleOrRestore(row, recycle), danger: !recycle,
          })}>{recycle ? <RotateCcw className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}{recycle ? '恢复' : '回收'}</button>}
        </article>)}</div>}
        {list.total > list.pageSize && <div className="flex items-center justify-center gap-3 p-4 text-xs text-ink-soft"><button type="button" className="btn-ghost" disabled={page <= 1} onClick={() => setPage(current => current - 1)}>上一页</button>第 {page} / {Math.ceil(list.total / list.pageSize)} 页<button type="button" className="btn-ghost" disabled={page * list.pageSize >= list.total} onClick={() => setPage(current => current + 1)}>下一页</button></div>}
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
