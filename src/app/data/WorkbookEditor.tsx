'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import BusinessDialog from '@/components/BusinessDialog';
import { CommandType, LocaleType, createUniver, defaultTheme, mergeLocales, type IWorkbookData } from '@univerjs/presets';
import { CanceledError, CellValueType, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, ICommandService, IPermissionService, type ICellData, type IDisposable } from '@univerjs/core';
import { IRenderManagerService } from '@univerjs/engine-render';
import { SheetInterceptorService, SetRangeValuesMutation } from '@univerjs/sheets';
import { SetCellEditVisibleOperation, SheetSkeletonManagerService } from '@univerjs/sheets-ui';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter';
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort';
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting';
import coreZh from '@univerjs/preset-sheets-core/locales/zh-CN';
import filterZh from '@univerjs/preset-sheets-filter/locales/zh-CN';
import sortZh from '@univerjs/preset-sheets-sort/locales/zh-CN';
import conditionalFormattingZh from '@univerjs/preset-sheets-conditional-formatting/locales/zh-CN';
import '@univerjs/preset-sheets-core/lib/index.css';
import '@univerjs/preset-sheets-filter/lib/index.css';
import '@univerjs/preset-sheets-sort/lib/index.css';
import '@univerjs/preset-sheets-conditional-formatting/lib/index.css';
import { attachPersonalWorkbookFilters, type WorkbookPersonalFilter, type WorkbookPersonalFilterContext } from './workbook-personal-filter';
import { newWorkbookOperationId, workbookCellAddress, workbookCellInputValue, type WorkbookCellValue, type WorkbookCollaborativeLockMarker, type WorkbookCellChange, type WorkbookCellInput, type WorkbookCellValueType } from './workbook-cell-client';
import { applyCommittedCells, committedCellOption } from './workbook-editor-collaboration';

export type { WorkbookPersonalFilter, WorkbookPersonalFilterContext } from './workbook-personal-filter';
export type { WorkbookCellChange, WorkbookCellInput, WorkbookCollaborativeLockMarker } from './workbook-cell-client';

export interface WorkbookEditorHandle {
  snapshot(): IWorkbookData;
  finishCellEdit(): Promise<boolean>;
  getPersonalFilterContext(): WorkbookPersonalFilterContext | null;
  setPersonalFilter(filter: WorkbookPersonalFilter | null): boolean;
  applyCollaborativeChanges(changes: readonly WorkbookCellChange[]): boolean;
}

export interface WorkbookEditorCollaboration {
  canEdit?: boolean;
  onDraftChange?(dirty: boolean): void;
  onBlocked?(message: string): void;
  beginEdit(location: WorkbookCellInput, reclaim?: boolean): Promise<{ token: string; baseVersion: number; cell: ICellData | null } | null>;
  commitEdit(input: { location: WorkbookCellInput; lockToken: string; baseVersion: number; operationId: string; value: WorkbookCellValue }): Promise<WorkbookCellChange>;
  cancelEdit(location: WorkbookCellInput, lockToken: string): Promise<void>;
  locks: readonly WorkbookCollaborativeLockMarker[];
}

type CollaborativeDraft = {
  location: WorkbookCellInput;
  sheetName: string;
  original: string;
  text: string;
  type: WorkbookCellValueType;
  token: string;
  baseVersion: number;
  operationId: string;
  retryValue?: WorkbookCellValue;
  saving: boolean;
  error?: string;
  needsClaim?: boolean;
};

interface Props {
  initial: IWorkbookData;
  readonly: boolean;
  toolsVisible: boolean;
  onChange(): void;
  onReady(editor: WorkbookEditorHandle | null): void;
  collaboration?: WorkbookEditorCollaboration;
}

const zh = mergeLocales(coreZh, filterZh, sortZh, conditionalFormattingZh, {
  'sheets-filter-ui': { toolbar: { 'smart-toggle-filter-tooltip': '共享筛选' } },
});
const localPermissionResource = 'SHEET_AuthzIoMockService_PLUGIN';
const collaborativeWriteMessage = '协作模式支持单格录入或清空。批量粘贴、填充及结构操作请使用完整编辑。';
const gridSelector = '[data-range-selector], canvas[data-u-comp="render-canvas"]';

function initialCellType(cell: ICellData | null): WorkbookCellValueType {
  if (cell?.t === CellValueType.BOOLEAN || typeof cell?.v === 'boolean') return 'boolean';
  if (cell?.t === CellValueType.NUMBER || typeof cell?.v === 'number') return 'number';
  return 'text';
}

function initialCellText(cell: ICellData | null) {
  if (cell?.v == null) return '';
  if (initialCellType(cell) === 'boolean') return cell?.v === true || cell?.v === 1 ? 'TRUE' : 'FALSE';
  return String(cell.v);
}

function CellLockLabel({ popup }: { popup: { extraProps?: { editorName?: string; address?: string } } }) {
  const { editorName, address } = popup.extraProps ?? {};
  return <span className="pointer-events-none block max-w-44 truncate rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-white shadow-sm"
    aria-hidden="true" title={address + ' · ' + editorName + ' 正在编辑'}>{editorName}</span>;
}

/** Univer's local role map belongs to this editor session, not the saved document. */
export function durableWorkbookSnapshot(snapshot: IWorkbookData): IWorkbookData {
  if (!snapshot.resources?.some(resource => resource.name === localPermissionResource)) return snapshot;
  return { ...snapshot, resources: snapshot.resources.filter(resource => resource.name !== localPermissionResource) };
}

export default function WorkbookEditor({ initial, readonly, toolsVisible, onChange, onReady, collaboration }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const initialData = useRef(initial);
  const workbookRef = useRef<ReturnType<ReturnType<typeof createUniver>['univerAPI']['createWorkbook']> | null>(null);
  const callbacks = useRef({ onChange, onReady });
  const collaborationRef = useRef(collaboration);
  const permissionService = useRef<IPermissionService | null>(null);
  const syncLockLabels = useRef<(() => void) | null>(null);
  const cursorRef = useRef<{ sheetId: string; row: number; col: number } | null>(null);
  const openCollaborativeEdit = useRef<((input: WorkbookCellInput, sheetName: string) => void) | null>(null);
  const applyChangesRef = useRef<WorkbookEditorHandle['applyCollaborativeChanges'] | null>(null);
  const draftRef = useRef<CollaborativeDraft | null>(null);
  const draftController = useRef<WorkbookEditorCollaboration | null>(null);
  const requesting = useRef(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setToolsVisibility = useRef<((visible: boolean) => void) | null>(null);
  const modeQueue = useRef<Promise<void>>(Promise.resolve());
  const modeVersion = useRef(0);
  const alive = useRef(false);
  const durableState = useRef('');
  const [switchingMode, setSwitchingMode] = useState(true);
  const [error, setError] = useState(false);
  const [draft, setDraft] = useState<CollaborativeDraft | null>(null);
  const [collaborationNotice, setCollaborationNotice] = useState('');
  const collaborative = Boolean(collaboration);
  const nativeReadonly = readonly || collaborative;

  useEffect(() => {
    callbacks.current = { onChange, onReady };
    collaborationRef.current = collaboration;
  }, [collaboration, onChange, onReady]);

  const updateDraft = (value: CollaborativeDraft | null) => {
    if (Boolean(draftRef.current) !== Boolean(value)) (draftController.current ?? collaborationRef.current)?.onDraftChange?.(Boolean(value));
    draftRef.current = value;
    setDraft(value);
  };
  const reportCollaborationNotice = (message: string) => {
    if (collaborationRef.current?.onBlocked) {
      collaborationRef.current.onBlocked(message);
      return;
    }
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setCollaborationNotice(message);
    noticeTimer.current = setTimeout(() => setCollaborationNotice(''), 5000);
  };

  useEffect(() => {
    openCollaborativeEdit.current = (location, sheetName) => {
      const controller = collaborationRef.current;
      if (!controller || controller.canEdit === false || requesting.current || draftRef.current || document.querySelector('[aria-modal="true"]')) return;
      requesting.current = true;
      void controller.beginEdit(location).then(async result => {
        if (!result) return;
        if (!alive.current || !collaborationRef.current || collaborationRef.current.canEdit === false) {
          await controller.cancelEdit(location, result.token).catch(() => {});
          return;
        }
        const original = initialCellText(result.cell);
        draftController.current = controller;
        updateDraft({
          location, sheetName, original,
          text: location.clear ? '' : location.input ?? original,
          type: location.input !== undefined ? 'text' : initialCellType(result.cell),
          token: result.token, baseVersion: result.baseVersion,
          operationId: newWorkbookOperationId(), saving: false,
        });
      }).catch(cause => {
        if (alive.current) reportCollaborationNotice(cause instanceof Error ? cause.message : '无法取得单元格编辑位。');
      }).finally(() => { requesting.current = false; });
    };
    return () => {
      openCollaborativeEdit.current = null;
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, []);

  const releaseDraft = () => {
    const current = draftRef.current;
    if (!current || current.saving) return;
    const controller = draftController.current;
    updateDraft(null);
    draftController.current = null;
    if (current.token) void controller?.cancelEdit(current.location, current.token).catch(() => {});
  };

  const claimAgain = async () => {
    const current = draftRef.current;
    const controller = collaborationRef.current;
    if (!current || !controller || controller.canEdit === false || current.saving) return;
    updateDraft({ ...current, saving: true, error: undefined });
    try {
      const result = await controller.beginEdit(current.location, true);
      if (!result) throw new Error('此单元格暂时不可编辑。');
      if (!alive.current || !collaborationRef.current || collaborationRef.current.canEdit === false) {
        await controller.cancelEdit(current.location, result.token).catch(() => {});
        return;
      }
      draftController.current = controller;
      updateDraft({
        ...current, token: result.token, baseVersion: result.baseVersion, original: initialCellText(result.cell),
        operationId: newWorkbookOperationId(), retryValue: undefined, needsClaim: false, saving: false,
      });
    } catch (cause) {
      if (alive.current) updateDraft({ ...current, saving: false, error: cause instanceof Error ? cause.message : '无法重新取得编辑位。' });
    }
  };

  const submitCollaborativeEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const current = draftRef.current;
    const controller = draftController.current;
    if (!current || !controller || current.saving || current.needsClaim || !collaborationRef.current || collaborationRef.current.canEdit === false) return;
    let value: WorkbookCellValue;
    try { value = workbookCellInputValue(current.text, current.type); }
    catch (cause) {
      updateDraft({ ...current, error: cause instanceof Error ? cause.message : '单元格内容无效。' });
      return;
    }
    const operationId = current.retryValue === undefined || current.retryValue === value ? current.operationId : newWorkbookOperationId();
    updateDraft({ ...current, saving: true, error: undefined, operationId, retryValue: value });
    try {
      const committed = await controller.commitEdit({
        location: current.location, lockToken: current.token, baseVersion: current.baseVersion, operationId, value,
      });
      if (alive.current) {
        if (!applyChangesRef.current?.([committed])) reportCollaborationNotice('已保存，请查看新版以更新当前页面。');
        updateDraft(null);
      }
      draftController.current = null;
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      const needsClaim = ['WORKBOOK_CELL_CONFLICT', 'WORKBOOK_CELL_LOCK_LOST', 'FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'].includes(code);
      if (needsClaim) void controller.cancelEdit(current.location, current.token).catch(() => {});
      if (alive.current) updateDraft({
        ...current, saving: false, operationId, retryValue: value, needsClaim,
        token: needsClaim ? '' : current.token,
        error: cause instanceof Error ? cause.message : '保存失败，已保留输入。',
      });
    }
  };

  useEffect(() => {
    const target = container.current;
    if (!target) return;
    let dispose: (() => void) | undefined;
    let handleGridKey: ((event: KeyboardEvent) => void) | undefined;
    // Register before Univer's global shortcut listener. Its hidden cell editor owns grid focus.
    const captureGridKey = (event: KeyboardEvent) => handleGridKey?.(event);
    window.addEventListener('keydown', captureGridKey, true);
    try {
      const { univer, univerAPI } = createUniver({
        locale: LocaleType.ZH_CN,
        locales: { [LocaleType.ZH_CN]: zh },
        theme: defaultTheme,
        presets: [
          UniverSheetsCorePreset({ container: target, header: true, toolbar: true, formulaBar: true, ribbonType: 'simple', disableAutoFocus: true }),
          UniverSheetsFilterPreset(),
          UniverSheetsSortPreset(),
          UniverSheetsConditionalFormattingPreset(),
        ],
      });
      dispose = () => univer.dispose();
      setToolsVisibility.current = visible => {
        const parts = univerAPI.Enum.BuiltInUIPart;
        univerAPI.setUIVisible(parts.TOOLBAR, visible).setUIVisible(parts.HEADER, visible);
      };
      const workbook = univerAPI.createWorkbook(durableWorkbookSnapshot(structuredClone(initialData.current)));
      workbookRef.current = workbook;
      alive.current = true;
      durableState.current = JSON.stringify(durableWorkbookSnapshot(workbook.save()));
      const injector = univer.__getInjector();
      permissionService.current = injector.get(IPermissionService);
      const personalFilters = attachPersonalWorkbookFilters(injector.get(SheetInterceptorService), workbook.getWorkbook());
      const collaborationService = injector.get(ICommandService);
      const renders = injector.get(IRenderManagerService);
      const visibleMarkers = new Map<string, IDisposable>();
      const updateLockLabels = () => {
        const sheet = workbook.getActiveSheet();
        if (!sheet) return;
        const sheetId = sheet.getSheetId();
        const required = new Set<string>();
        for (const lock of collaborationRef.current?.locks ?? []) {
          if (lock.sheetId !== sheetId || lock.row >= sheet.getMaxRows() || lock.col >= sheet.getMaxColumns()) continue;
          const key = JSON.stringify([sheetId, lock.row, lock.col, lock.editorName]);
          required.add(key);
          if (visibleMarkers.has(key)) continue;
          const marker = sheet.getRange(lock.row, lock.col).attachPopup({
            componentKey: CellLockLabel,
            direction: 'top-right',
            constrainToCanvas: true,
            hideOnInvisible: true,
            showOnSelectionMoving: true,
            extraProps: { editorName: lock.editorName, address: workbookCellAddress(lock.row, lock.col) },
          });
          if (marker) visibleMarkers.set(key, marker);
        }
        for (const [key, marker] of visibleMarkers) {
          if (required.has(key)) continue;
          marker.dispose();
          visibleMarkers.delete(key);
        }
      };
      syncLockLabels.current = updateLockLabels;
      const openSelectedCell = (intent: Pick<WorkbookCellInput, 'input' | 'clear'> = {}, pointer = false) => {
        const sheet = workbook.getActiveSheet();
        const active = workbook.getActiveCell();
        const range = workbook.getActiveRange()?.getRange();
        const cursor = cursorRef.current;
        if (!sheet || !active) return;
        if (intent.clear && range && (range.startRow !== range.endRow || range.startColumn !== range.endColumn)) {
          reportCollaborationNotice(collaborativeWriteMessage);
          return;
        }
        const sheetId = sheet.getSheetId();
        const fromPointer = pointer && cursor?.sheetId === sheetId;
        const row = fromPointer ? cursor.row : active.getRow();
        const col = fromPointer ? cursor.col : active.getColumn();
        if (sheet.getSheet().getMergedCell(row, col)) {
          reportCollaborationNotice('合并单元格请使用完整编辑。');
          return;
        }
        openCollaborativeEdit.current?.({ sheetId, row, col, ...intent }, sheet.getSheetName());
      };
      const pointer = univerAPI.addEvent(univerAPI.Event.CellPointerDown, event => {
        cursorRef.current = { sheetId: event.worksheet.getSheetId(), row: event.row, col: event.column };
      });
      const guardNativeWrite = collaborationService.beforeCommandExecuted((command, options) => {
        if (!collaborationRef.current || options?.[committedCellOption]) return;
        if (command.id === SetCellEditVisibleOperation.id && (command.params as { visible?: boolean } | undefined)?.visible) throw new CanceledError();
        if (command.type !== CommandType.MUTATION || !command.id.startsWith('sheet.mutation.')) return;
        if (command.id === SetRangeValuesMutation.id && command.params && 'sourceFormulaData' in command.params && command.params.sourceFormulaData) return;
        throw new CanceledError();
      });
      const clipboard = univerAPI.addEvent(univerAPI.Event.BeforeClipboardPaste, event => {
        if (!collaborationRef.current) return;
        event.cancel = true;
        if (collaborationRef.current.canEdit !== false) reportCollaborationNotice(collaborativeWriteMessage);
      });
      const onDoubleClick = (event: MouseEvent) => {
        if (!collaborationRef.current || collaborationRef.current.canEdit === false || !(event.target instanceof HTMLCanvasElement) || !event.target.closest('[data-range-selector]')) return;
        event.preventDefault();
        event.stopPropagation();
        openSelectedCell({}, true);
      };
      handleGridKey = event => {
        const focused = event.target;
        if (!collaborationRef.current || collaborationRef.current.canEdit === false || !(focused instanceof HTMLElement) || !target.contains(focused)) return;
        const cellEditor = focused.id === '__editor_' + DOCS_NORMAL_EDITOR_UNIT_ID_KEY;
        if (!cellEditor && (!focused.closest(gridSelector) || focused.closest('input, textarea, select, button, [contenteditable]'))) return;
        const key = event.key;
        if ((event.ctrlKey || event.metaKey) && ['v', 'x', 'z', 'y', 'd', 'r'].includes(key.toLowerCase())) {
          event.preventDefault();
          event.stopImmediatePropagation();
          reportCollaborationNotice(collaborativeWriteMessage);
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const clear = key === 'Delete' || key === 'Backspace';
        const input = !event.isComposing && Array.from(key).length === 1 ? key : undefined;
        if (!clear && input === undefined && key !== 'F2' && key !== 'Process') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) openSelectedCell(clear ? { clear: true } : input === undefined ? {} : { input });
      };
      target.addEventListener('dblclick', onDoubleClick, true);
      const refreshRows = (sheetId: string) => {
        const render = renders.getRenderUnitById(workbook.id);
        if (!render) return;
        const skeletons = render.with(SheetSkeletonManagerService);
        skeletons.makeDirty({ sheetId });
        const activeSheet = workbook.getActiveSheet();
        if (activeSheet.getSheetId() !== sheetId) return;
        skeletons.setCurrent({ sheetId });
        activeSheet.refreshCanvas();
      };
      let filterFrame = 0;
      const recalculatePersonalFilter = () => {
        if (filterFrame || !personalFilters.get(workbook.getActiveSheet().getSheetId())) return;
        filterFrame = window.requestAnimationFrame(() => {
          filterFrame = 0;
          const sheetId = workbook.getActiveSheet().getSheetId();
          if (personalFilters.recalculate(sheetId)) refreshRows(sheetId);
        });
      };
      const subscription = univerAPI.addEvent(univerAPI.Event.CommandExecuted, event => {
        if (event.type !== CommandType.MUTATION || event.options?.fromCollab || event.options?.onlyLocal || collaborationRef.current) return;
        const next = JSON.stringify(durableWorkbookSnapshot(workbook.save()));
        if (next === durableState.current) return;
        durableState.current = next;
        recalculatePersonalFilter();
        callbacks.current.onChange();
      });
      const activateSheet = univerAPI.addEvent(univerAPI.Event.ActiveSheetChanged, () => {
        cursorRef.current = null;
        recalculatePersonalFilter();
        updateLockLabels();
      });
      const appliedVersions = new Map<string, number>();
      const applyChanges: WorkbookEditorHandle['applyCollaborativeChanges'] = changes => {
        const latest = new Map<string, WorkbookCellChange>();
        for (const change of changes) {
          const key = JSON.stringify([change.sheetId, change.row, change.col]);
          if (change.version <= (latest.get(key)?.version ?? appliedVersions.get(key) ?? 0)) continue;
          latest.set(key, change);
        }
        if (!applyCommittedCells(collaborationService, workbook.getWorkbook(), [...latest.values()])) return false;
        for (const [key, change] of latest) appliedVersions.set(key, change.version);
        for (const sheetId of new Set([...latest.values()].map(change => change.sheetId))) {
          personalFilters.recalculate(sheetId);
          refreshRows(sheetId);
        }
        return true;
      };
      applyChangesRef.current = applyChanges;
      dispose = () => {
        if (filterFrame) window.cancelAnimationFrame(filterFrame);
        target.removeEventListener('dblclick', onDoubleClick, true);
        pointer.dispose();
        clipboard.dispose();
        guardNativeWrite.dispose();
        for (const marker of visibleMarkers.values()) marker.dispose();
        syncLockLabels.current = null;
        applyChangesRef.current = null;
        activateSheet.dispose();
        subscription.dispose();
        personalFilters.dispose();
        univer.dispose();
      };
      callbacks.current.onReady({
        snapshot: () => durableWorkbookSnapshot(workbook.save()),
        finishCellEdit: () => workbook.isCellEditing() ? workbook.endEditingAsync(true) : Promise.resolve(true),
        applyCollaborativeChanges: applyChanges,
        getPersonalFilterContext: () => {
          const sheet = workbook.getActiveSheet();
          if (!sheet) return null;
          const sheetId = sheet.getSheetId();
          const filter = personalFilters.get(sheetId);
          return {
            sheetId,
            sheetName: sheet.getSheetName(),
            column: filter?.column ?? sheet.getActiveRange()?.getColumn() ?? 0,
            columnCount: sheet.getMaxColumns(),
            filter,
          };
        },
        setPersonalFilter: filter => {
          const sheetId = filter?.sheetId ?? workbook.getActiveSheet()?.getSheetId();
          if (!sheetId || !personalFilters.set(sheetId, filter)) return false;
          refreshRows(sheetId);
          updateLockLabels();
          return true;
        },
      });
    } catch (cause) {
      console.error('Workbook editor could not be initialized', cause);
      alive.current = false;
      window.removeEventListener('keydown', captureGridKey, true);
      dispose?.();
      setError(true);
      return;
    }
    return () => {
      alive.current = false;
      window.removeEventListener('keydown', captureGridKey, true);
      const current = draftRef.current;
      if (current?.token) void draftController.current?.cancelEdit(current.location, current.token).catch(() => {});
      draftController.current?.onDraftChange?.(false);
      modeVersion.current += 1;
      callbacks.current.onReady(null);
      workbookRef.current = null;
      permissionService.current = null;
      setToolsVisibility.current = null;
      dispose?.();
    };
  }, []);

  useEffect(() => { syncLockLabels.current?.(); }, [collaboration?.locks]);

  useEffect(() => {
    // The collaboration layer reports permission errors while the native grid stays read-only.
    permissionService.current?.setShowComponents(!collaborative);
  }, [collaborative]);

  useEffect(() => {
    setToolsVisibility.current?.(toolsVisible);
  }, [toolsVisible]);

  useEffect(() => {
    const workbook = workbookRef.current;
    if (!workbook) return;
    const version = ++modeVersion.current;
    setSwitchingMode(true);
    if (nativeReadonly) workbook.setEditable(false);
    modeQueue.current = modeQueue.current.catch(() => {}).then(async () => {
      if (!alive.current || version !== modeVersion.current) return;
      const permission = workbook.getWorkbookPermission();
      if (nativeReadonly) await permission.setReadOnly();
      else await permission.setEditable();
      if (!alive.current || version !== modeVersion.current) return;
      if (!nativeReadonly) workbook.setEditable(true);
      setSwitchingMode(false);
    }).catch(cause => {
      console.error('Workbook permission change failed', cause);
      if (alive.current && version === modeVersion.current) setError(true);
    });
  }, [nativeReadonly]);

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border border-line bg-white">
      {error && <div role="alert" className="absolute inset-0 z-10 grid place-content-center bg-white p-6 text-sm text-danger">表格编辑器无法载入，请返回列表后重新打开。</div>}
      {switchingMode && !error && <div role="status" className="absolute inset-0 z-10 grid place-content-center bg-white/75 p-6 text-sm text-ink-soft">正在设置表格权限…</div>}
      <div ref={container} data-readonly={nativeReadonly} className="absolute inset-0" aria-label={collaborative ? '协作工作表' : readonly ? '只读工作表' : '工作表编辑器'} />
      {collaborationNotice && <div role="status" className="pointer-events-none absolute bottom-10 left-1/2 z-20 max-w-[90%] -translate-x-1/2 rounded-lg bg-ink-deep px-4 py-2 text-sm text-white shadow">{collaborationNotice}</div>}
      {draft && <BusinessDialog title={'编辑 ' + workbookCellAddress(draft.location.row, draft.location.col)}
        description={draft.sheetName + ' · 当前单元格编辑期间不可被其他页面修改。'} onClose={releaseDraft}>
        <form onSubmit={submitCollaborativeEdit} className="space-y-3">
          {draft.needsClaim && <p className="text-sm text-ink-soft">已保留你的输入。请重新取得编辑位并核对当前值，再决定是否保存。</p>}
          <p className="whitespace-pre-wrap break-words text-sm text-ink-soft">当前值：{draft.original || '（空）'}</p>
          <label className="block text-sm font-medium">单元格内容
            <textarea aria-label="单元格内容" value={draft.text} rows={3} maxLength={32767} disabled={draft.saving} autoFocus
              className="input mt-1 min-h-24 w-full resize-y" onChange={event => updateDraft({ ...draft, text: event.currentTarget.value })}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }} />
          </label>
          <label className="block text-sm font-medium">值类型
            <select aria-label="值类型" value={draft.type} disabled={draft.saving} className="input ml-2"
              onChange={event => updateDraft({ ...draft, type: event.currentTarget.value as WorkbookCellValueType })}>
              <option value="text">文本</option><option value="number">数字</option><option value="boolean">布尔值</option>
            </select>
          </label>
          {draft.error && <p role="alert" className="text-sm text-danger">{draft.error}</p>}
          {collaboration?.canEdit === false && <p role="alert" className="text-sm text-danger">当前页面无法保存此单元格。你可以先复制未保存的输入。</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" disabled={draft.saving} onClick={releaseDraft}>取消</button>
            {draft.needsClaim
              ? <button type="button" className="btn-primary" disabled={draft.saving || !collaboration || collaboration.canEdit === false} onClick={() => void claimAgain()}>重新取得编辑位</button>
              : <button type="submit" className="btn-primary" disabled={draft.saving || !collaboration || collaboration.canEdit === false}>{draft.saving ? '保存中…' : '保存单元格'}</button>}
          </div>
        </form>
      </BusinessDialog>}
    </div>
  );
}
