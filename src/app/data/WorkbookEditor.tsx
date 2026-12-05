'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { CommandType, LocaleType, createUniver, defaultTheme, mergeLocales, type IWorkbookData } from '@univerjs/presets';
import { CanceledError, CellValueType, Direction, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, ICommandService, IPermissionService, type ICellData, type IDisposable } from '@univerjs/core';
import { IRenderManagerService } from '@univerjs/engine-render';
import { SheetInterceptorService, SetRangeValuesMutation } from '@univerjs/sheets';
import { IMarkSelectionService, MoveSelectionCommand, ScrollCommand, SetCellEditVisibleOperation, SheetSkeletonManagerService, getViewportByCell } from '@univerjs/sheets-ui';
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
import { inlineWorkbookCellValue, newWorkbookOperationId, workbookCellAddress, workbookCellKey, type WorkbookCellValue, type WorkbookCollaborativeLockMarker, type WorkbookCellChange, type WorkbookCellCoordinate, type WorkbookCellInput, type WorkbookCellMove } from './workbook-cell-client';
import { applyCommittedCells, committedCellOption } from './workbook-editor-collaboration';
import { attachWorkbookViewPosition, type WorkbookViewPosition } from './workbook-view-position';

export type { WorkbookPersonalFilter, WorkbookPersonalFilterContext } from './workbook-personal-filter';
export type { WorkbookCellChange, WorkbookCellInput, WorkbookCollaborativeLockMarker } from './workbook-cell-client';

export interface WorkbookEditorHandle {
  snapshot(): IWorkbookData;
  finishCellEdit(): Promise<boolean>;
  getPersonalFilterContext(): WorkbookPersonalFilterContext | null;
  setPersonalFilter(filter: WorkbookPersonalFilter | null): boolean;
  applyCollaborativeChanges(changes: readonly WorkbookCellChange[]): boolean;
  loseCellLease(token: string): void;
}

export interface WorkbookEditorCollaboration {
  canEdit?: boolean;
  onDraftChange?(dirty: boolean): void;
  onSelection(location: WorkbookCellCoordinate | null): void;
  onBlocked?(message: string): void;
  beginEdit(location: WorkbookCellInput, reclaim?: boolean): Promise<{ token: string; baseVersion: number; cell: ICellData | null } | null>;
  commitEdit(input: { location: WorkbookCellInput; lockToken: string; baseVersion: number; operationId: string; value: WorkbookCellValue }): Promise<WorkbookCellChange>;
  cancelEdit(location: WorkbookCellInput, lockToken: string): Promise<void>;
  afterCommit(): void;
  locks: readonly WorkbookCollaborativeLockMarker[];
}

type CollaborativeDraft = {
  location: WorkbookCellInput;
  original: string;
  text: string;
  preferText: boolean;
  token?: string;
  baseVersion?: number;
  operationId: string;
  retryValue?: WorkbookCellValue;
  phase: 'claiming' | 'editing' | 'saving' | 'lost';
  finish?: { move?: WorkbookCellMove };
  compare?: boolean;
  error?: string;
};

interface Props {
  initial: IWorkbookData;
  readonly: boolean;
  toolsVisible: boolean;
  onChange(): void;
  onReady(editor: WorkbookEditorHandle | null): void;
  collaboration?: WorkbookEditorCollaboration;
  initialViewPosition?: WorkbookViewPosition | null;
  onViewPosition?(position: WorkbookViewPosition): void;
}

const zh = mergeLocales(coreZh, filterZh, sortZh, conditionalFormattingZh, {
  'sheets-filter-ui': { toolbar: { 'smart-toggle-filter-tooltip': '共享筛选' } },
});
const localPermissionResource = 'SHEET_AuthzIoMockService_PLUGIN';
const collaborativeWriteMessage = '批量粘贴、填充及结构调整请使用「整表操作」。';
const gridSelector = '[data-range-selector], canvas[data-u-comp="render-canvas"]';
const hiddenCellEditorId = '__editor_' + DOCS_NORMAL_EDITOR_UNIT_ID_KEY;
const cellDirections = { up: Direction.UP, down: Direction.DOWN, left: Direction.LEFT, right: Direction.RIGHT };

function initialCellText(cell: ICellData | null) {
  if (cell?.v == null) return '';
  if (cell.t === CellValueType.BOOLEAN || typeof cell.v === 'boolean') return cell.v === true || cell.v === 1 ? 'TRUE' : 'FALSE';
  return String(cell.v);
}

function letClicksReachGrid(label: HTMLSpanElement | null) {
  const popup = label?.closest<HTMLElement>('[data-u-comp="rect-popup"]');
  if (popup) popup.style.pointerEvents = 'none';
}

function CellLockLabel({ popup }: { popup: { extraProps?: { editorName?: string; address?: string; color?: string } } }) {
  const { editorName, address, color } = popup.extraProps ?? {};
  return <span ref={letClicksReachGrid} aria-hidden="true" title={`${address} · ${editorName} 已占位`}
    className="pointer-events-none flex max-w-44 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold leading-4 whitespace-nowrap text-white shadow-sm"
    style={{ backgroundColor: color }}>
    <span className="truncate">{editorName}</span>
    <span className="shrink-0 border-l border-white/50 pl-1">已占位</span>
  </span>;
}

/** Univer's local role map belongs to this editor session, not the saved document. */
export function durableWorkbookSnapshot(snapshot: IWorkbookData): IWorkbookData {
  if (!snapshot.resources?.some(resource => resource.name === localPermissionResource)) return snapshot;
  return { ...snapshot, resources: snapshot.resources.filter(resource => resource.name !== localPermissionResource) };
}

export default function WorkbookEditor({ initial, readonly, toolsVisible, onChange, onReady, collaboration, initialViewPosition, onViewPosition }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const initialData = useRef(initial);
  const workbookRef = useRef<ReturnType<ReturnType<typeof createUniver>['univerAPI']['createWorkbook']> | null>(null);
  const callbacks = useRef({ onChange, onReady, onViewPosition });
  const savedView = useRef(initialViewPosition ?? null);
  const collaborationRef = useRef(collaboration);
  const permissionService = useRef<IPermissionService | null>(null);
  const syncLockMarkers = useRef<(() => void) | null>(null);
  const cursorRef = useRef<{ sheetId: string; row: number; col: number } | null>(null);
  const openCollaborativeEdit = useRef<((input: WorkbookCellInput, cell: ICellData | null, preferText: boolean) => void) | null>(null);
  const applyChangesRef = useRef<WorkbookEditorHandle['applyCollaborativeChanges'] | null>(null);
  const draftRef = useRef<CollaborativeDraft | null>(null);
  const draftController = useRef<WorkbookEditorCollaboration | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const nextInput = useRef<{
    text: string;
    move?: WorkbookCellMove;
    location?: WorkbookCellInput;
    cell?: ICellData | null;
    preferText?: boolean;
  } | null>(null);
  const openNextCell = useRef<((text: string) => void) | null>(null);
  const draftRect = useRef<((location: WorkbookCellInput) => CSSProperties | undefined) | null>(null);
  const moveGridSelection = useRef<((location: WorkbookCellInput, move: WorkbookCellMove) => boolean) | null>(null);
  const focusGrid = useRef<(() => void) | null>(null);
  const notifySelection = useRef<(() => void) | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setToolsVisibility = useRef<((visible: boolean) => void) | null>(null);
  const modeQueue = useRef<Promise<void>>(Promise.resolve());
  const modeVersion = useRef(0);
  const alive = useRef(false);
  const durableState = useRef('');
  const [switchingMode, setSwitchingMode] = useState(true);
  const [error, setError] = useState(false);
  const [draft, setDraft] = useState<CollaborativeDraft | null>(null);
  const [cellStyle, setCellStyle] = useState<CSSProperties>();
  const [collaborationNotice, setCollaborationNotice] = useState('');
  const collaborative = Boolean(collaboration);
  const nativeReadonly = readonly || collaborative;

  useEffect(() => {
    callbacks.current = { onChange, onReady, onViewPosition };
    collaborationRef.current = collaboration;
  }, [collaboration, onChange, onReady, onViewPosition]);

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

  const closeDraft = (move?: WorkbookCellMove, returnFocus = false) => {
    composing.current = false;
    const current = draftRef.current;
    const queued = nextInput.current;
    nextInput.current = null;
    updateDraft(null);
    draftController.current = null;
    let advanced = false;
    try {
      if (returnFocus) focusGrid.current?.();
      if (move && !queued?.location && current) advanced = moveGridSelection.current?.(current.location, move) === true;
    } catch { /* The spreadsheet engine can change selection before a render listener fails. */ }
    if (queued && (advanced || !move)) {
      try {
        if (queued.location) openCollaborativeEdit.current?.(queued.location, queued.cell ?? null, queued.preferText ?? false);
        else openNextCell.current?.(queued.text);
        if (queued.move) void submitCollaborativeEdit(queued.move);
      } catch { /* Do not leave the committed cell in an error state for a queued edit. */ }
    }
    notifySelection.current?.();
  };

  const releaseDraft = (move?: WorkbookCellMove, returnFocus = false) => {
    const current = draftRef.current;
    if (!current || current.phase === 'saving') return;
    const controller = draftController.current;
    const release = current.token ? controller?.cancelEdit(current.location, current.token) : undefined;
    closeDraft(move, returnFocus);
    void release?.catch(() => {});
  };

  const claimDraft = async (pending: CollaborativeDraft, reclaim = false) => {
    const controller = collaborationRef.current;
    if (!controller || controller.canEdit === false) return;
    try {
      const result = await controller.beginEdit(pending.location, reclaim);
      if (!result) throw new Error('此单元格暂时不可编辑。');
      const current = draftRef.current;
      if (!alive.current || current?.operationId !== pending.operationId || collaborationRef.current?.canEdit === false) {
        if (alive.current && current?.operationId === pending.operationId) {
          updateDraft({ ...current, phase: 'lost', finish: undefined, error: '当前页面无法取得编辑位。输入已保留。' });
        }
        await controller.cancelEdit(pending.location, result.token).catch(() => {});
        return;
      }
      const original = initialCellText(result.cell);
      draftController.current = controller;
      updateDraft({
        ...current, original,
        text: !reclaim && !composing.current && current.text === pending.original && pending.location.input === undefined && !pending.location.clear ? original : current.text,
        token: result.token, baseVersion: result.baseVersion, phase: 'editing', finish: undefined, compare: reclaim,
      });
      if (current.finish) void submitCollaborativeEdit(current.finish.move);
    } catch (cause) {
      const current = draftRef.current;
      if (!alive.current || current?.operationId !== pending.operationId) return;
      const message = cause instanceof Error ? cause.message : '无法取得单元格编辑位。';
      if (!reclaim && current.text === current.original) {
        releaseDraft(undefined, document.activeElement === input.current);
        reportCollaborationNotice(message);
      } else updateDraft({ ...current, phase: 'lost', finish: undefined, error: message });
    }
  };

  const claimAgain = () => {
    const current = draftRef.current;
    if (!current || current.phase !== 'lost' || collaborationRef.current?.canEdit !== true) return;
    const pending: CollaborativeDraft = { ...current, phase: 'claiming', operationId: newWorkbookOperationId(), retryValue: undefined, error: undefined };
    updateDraft(pending);
    void claimDraft(pending, true);
  };

  const submitCollaborativeEdit = async (move?: WorkbookCellMove) => {
    const current = draftRef.current;
    const controller = draftController.current;
    if (!current || current.phase === 'saving' || current.phase === 'lost') return;
    if (current.phase === 'claiming' || composing.current) {
      updateDraft({ ...current, finish: { move } });
      return;
    }
    if (!controller || !current.token || current.baseVersion === undefined || collaborationRef.current?.canEdit !== true) return;
    const returnFocus = document.activeElement === input.current;
    if (current.text === current.original && current.retryValue === undefined) {
      releaseDraft(move, returnFocus);
      return;
    }
    let value: WorkbookCellValue;
    try { value = inlineWorkbookCellValue(current.text, current.preferText); }
    catch (cause) {
      updateDraft({ ...current, error: cause instanceof Error ? cause.message : '单元格内容无效。' });
      return;
    }
    const operationId = current.retryValue === undefined || current.retryValue === value ? current.operationId : newWorkbookOperationId();
    const lockToken = current.token;
    const baseVersion = current.baseVersion;
    updateDraft({ ...current, phase: 'saving', error: undefined, finish: { move }, operationId, retryValue: value });
    const commit = () => controller.commitEdit({
      location: current.location, lockToken, baseVersion, operationId, value,
    });
    let committed: WorkbookCellChange;
    try {
      try { committed = await commit(); }
      catch (cause) {
        // The server may have committed before a dropped response. Reuse the operation ID.
        if (!(cause instanceof TypeError)) throw cause;
        committed = await commit();
      }
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      const needsClaim = ['WORKBOOK_CELL_CONFLICT', 'WORKBOOK_CELL_LOCK_LOST', 'FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'].includes(code);
      if (needsClaim) void controller.cancelEdit(current.location, current.token).catch(() => {});
      if (alive.current) updateDraft({
        ...current, phase: needsClaim ? 'lost' : 'editing', finish: undefined, operationId, retryValue: value,
        token: needsClaim ? undefined : current.token,
        error: cause instanceof Error && !(cause instanceof TypeError) ? cause.message : '暂时无法保存，输入已保留。',
      });
      return;
    }
    if (!alive.current) return;
    try { applyChangesRef.current?.([committed]); }
    catch { /* The collaboration feed retries applying the saved change. */ }
    const stillFocused = returnFocus && document.activeElement === input.current;
    closeDraft(stillFocused ? move : undefined, stillFocused);
    controller.afterCommit();
  };

  useEffect(() => {
    openCollaborativeEdit.current = (location, cell, preferText) => {
      const controller = collaborationRef.current;
      const existing = draftRef.current;
      if (controller?.canEdit !== true || document.querySelector('[aria-modal="true"]')) return;
      if (existing) {
        if (['claiming', 'saving'].includes(existing.phase) &&
          (existing.location.sheetId !== location.sheetId || existing.location.row !== location.row || existing.location.col !== location.col)) {
          nextInput.current = { text: location.input ?? '', location, cell, preferText };
        }
        return;
      }
      const rect = draftRect.current?.(location);
      if (!rect) return;
      const original = initialCellText(cell);
      const pending: CollaborativeDraft = {
        location, original, preferText, text: location.clear ? '' : location.input ?? original,
        operationId: newWorkbookOperationId(), phase: 'claiming', finish: location.clear ? {} : undefined,
      };
      flushSync(() => {
        setCellStyle(rect);
        updateDraft(pending);
      });
      const field = input.current;
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
      void claimDraft(pending);
    };
    return () => {
      openCollaborativeEdit.current = null;
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, []);

  useEffect(() => {
    const target = container.current;
    if (!target) return;
    let dispose: (() => void) | undefined;
    let handleGridKey: ((event: KeyboardEvent) => void) | undefined;
    let handleGridText: ((event: InputEvent | CompositionEvent) => void) | undefined;
    // Register before Univer's global shortcut listener. Its hidden cell editor owns grid focus.
    const captureGridKey = (event: KeyboardEvent) => handleGridKey?.(event);
    const captureGridText = (event: InputEvent | CompositionEvent) => handleGridText?.(event);
    window.addEventListener('keydown', captureGridKey, true);
    target.addEventListener('beforeinput', captureGridText, true);
    target.addEventListener('compositionend', captureGridText, true);
    const removeInputListeners = () => {
      window.removeEventListener('keydown', captureGridKey, true);
      target.removeEventListener('beforeinput', captureGridText, true);
      target.removeEventListener('compositionend', captureGridText, true);
    };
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
      let editorFocus: HTMLElement | null = null;
      let selectionEngaged = false;
      let selectionFrame = 0;
      const emitSelection = () => {
        if (!selectionEngaged || selectionFrame) return;
        selectionFrame = window.requestAnimationFrame(() => {
          selectionFrame = 0;
          const sheet = workbook.getActiveSheet();
          const cell = workbook.getActiveCell();
          const range = workbook.getActiveRange()?.getRange();
          const single = range && range.startRow === range.endRow && range.startColumn === range.endColumn;
          collaborationRef.current?.onSelection(sheet && cell && single ? {
            sheetId: sheet.getSheetId(), row: cell.getRow(), col: cell.getColumn(),
          } : null);
        });
      };
      notifySelection.current = emitSelection;
      const selectionChanged = univerAPI.addEvent(univerAPI.Event.SelectionChanged, emitSelection);
      focusGrid.current = () => {
        const grid = editorFocus?.isConnected ? editorFocus : target.querySelector<HTMLElement>('#' + hiddenCellEditorId);
        grid?.focus({ preventScroll: true });
      };
      moveGridSelection.current = (location, move) => {
        const cell = workbook.getActiveCell();
        if (workbook.getActiveSheet()?.getSheetId() !== location.sheetId || cell?.getRow() !== location.row || cell.getColumn() !== location.col) return false;
        return collaborationService.syncExecuteCommand(MoveSelectionCommand.id, { direction: cellDirections[move] });
      };
      draftRect.current = ({ sheetId, row, col }) => {
        const sheet = workbook.getActiveSheet();
        const render = renders.getRenderUnitById(workbook.id);
        if (!sheet || sheet.getSheetId() !== sheetId || !render) return;
        const { scene, engine } = render;
        const viewport = getViewportByCell(row, col, scene, sheet.getSheet());
        const canvas = engine.getCanvasElement();
        if (!viewport || !canvas || !canvas.clientWidth) return;
        const cell = sheet.getRange(row, col).getCellRect();
        const frame = canvas.getBoundingClientRect();
        const containerRect = target.getBoundingClientRect();
        const scale = frame.width / canvas.clientWidth;
        const { scaleX, scaleY } = scene.getAncestorScale();
        const left = frame.left - containerRect.left + (cell.left - viewport.viewportScrollX) * scaleX * scale;
        const top = frame.top - containerRect.top + (cell.top - viewport.viewportScrollY) * scaleY * scale;
        const width = cell.width * scaleX * scale;
        const height = cell.height * scaleY * scale;
        return { left, top, width, height, lineHeight: `${Math.max(12, height - 6)}px` };
      };
      const reposition = () => {
        if (draftRef.current) setCellStyle(draftRect.current?.(draftRef.current.location));
      };
      const observer = new ResizeObserver(reposition);
      observer.observe(target);
      const editorScroll = univerAPI.addEvent(univerAPI.Event.Scroll, reposition);
      const disposeView = attachWorkbookViewPosition({
        workbook, univerAPI, container: target, scrollCommandId: ScrollCommand.id, position: savedView.current,
        onPosition: position => callbacks.current.onViewPosition?.(position),
      });
      const markSelections = injector.get(IMarkSelectionService);
      let markerZIndex = 10_001;
      const visibleMarkers = new Map<string, { shapeId?: string; label?: IDisposable }>();
      const disposeLockMarker = (marker: { shapeId?: string; label?: IDisposable }) => {
        if (marker.shapeId) markSelections.removeShape(marker.shapeId);
        marker.label?.dispose();
      };
      const updateLockMarkers = () => {
        const sheet = workbook.getActiveSheet();
        const required = new Map<string, WorkbookCollaborativeLockMarker>();
        if (sheet) for (const lock of collaborationRef.current?.locks ?? []) {
          if (lock.sheetId !== sheet.getSheetId() || lock.row < 0 || lock.col < 0 || lock.row >= sheet.getMaxRows() || lock.col >= sheet.getMaxColumns()) continue;
          required.set(JSON.stringify([workbookCellKey(lock), lock.editorName, lock.color]), lock);
        }
        for (const [key, marker] of visibleMarkers) {
          if (required.has(key)) continue;
          disposeLockMarker(marker);
          visibleMarkers.delete(key);
        }
        if (!sheet) return;
        let refreshShapes = false;
        for (const [key, lock] of required) {
          const marker = visibleMarkers.get(key) ?? {};
          const range = sheet.getRange(lock.row, lock.col);
          if (!marker.shapeId || !markSelections.getShapeMap().has(marker.shapeId)) {
            // Univer derives each canvas selection's object keys from its z-index.
            marker.shapeId = markSelections.addShapeWithNoFresh({ range: range.getRange(), primary: null,
              style: { stroke: lock.color, strokeWidth: 2, fill: `${lock.color}14`, widgets: {} } }, [], markerZIndex++) ?? undefined;
            if (marker.shapeId) refreshShapes = true;
          }
          marker.label ??= range.attachPopup({
            componentKey: CellLockLabel,
            direction: 'vertical-right',
            constrainToCanvas: true,
            hideOnInvisible: true,
            showOnSelectionMoving: true,
            extraProps: { editorName: lock.editorName, address: workbookCellAddress(lock.row, lock.col), color: lock.color },
          }) ?? undefined;
          visibleMarkers.set(key, marker);
        }
        if (refreshShapes) markSelections.refreshShapes();
      };
      syncLockMarkers.current = updateLockMarkers;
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
        const occupant = collaborationRef.current?.locks.find(lock => lock.sheetId === sheetId && lock.row === row && lock.col === col);
        if (occupant) {
          reportCollaborationNotice(`${workbookCellAddress(row, col)} 已由 ${occupant.editorName} 占位。`);
          return;
        }
        if (sheet.getSheet().getMergedCell(row, col)) {
          reportCollaborationNotice('修改合并单元格请使用「整表操作」。');
          return;
        }
        const cell = sheet.getRange(row, col).getCellData();
        const format = workbook.getWorkbook().getStyles().getStyleByCell(cell)?.n?.pattern;
        const focus = document.activeElement;
        editorFocus = focus instanceof HTMLElement && target.contains(focus) ? focus : null;
        openCollaborativeEdit.current?.({ sheetId, row, col, ...intent }, cell, format === '@');
      };
      const pointer = univerAPI.addEvent(univerAPI.Event.CellPointerDown, event => {
        cursorRef.current = { sheetId: event.worksheet.getSheetId(), row: event.row, col: event.column };
        selectionEngaged = true;
        emitSelection();
        window.requestAnimationFrame(() => {
          if (!draftRef.current) focusGrid.current?.();
        });
      });
      openNextCell.current = text => openSelectedCell({ input: text });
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
      const isGridInput = (focused: EventTarget | null): boolean => focused instanceof HTMLElement && target.contains(focused) && (
        focused.id === hiddenCellEditorId || (!!focused.closest(gridSelector) && !focused.closest('input, textarea, select, button, [contenteditable]'))
      );
      handleGridKey = event => {
        if (collaborationRef.current?.canEdit !== true || !isGridInput(event.target)) return;
        selectionEngaged = true;
        const key = event.key;
        if ((event.ctrlKey || event.metaKey) && ['v', 'x', 'z', 'y', 'd', 'r'].includes(key.toLowerCase())) {
          event.preventDefault();
          event.stopImmediatePropagation();
          reportCollaborationNotice(collaborativeWriteMessage);
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
        const clear = key === 'Delete' || key === 'Backspace';
        const text = Array.from(key).length === 1 ? key : undefined;
        if (!clear && text === undefined && key !== 'F2') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) openSelectedCell(clear ? { clear: true } : text === undefined ? {} : { input: text });
      };
      handleGridText = event => {
        if (collaborationRef.current?.canEdit !== true || !isGridInput(event.target) || !event.data) return;
        if (event instanceof CompositionEvent) {
          const text = event.data;
          // Univer also needs compositionend to reset its own IME state.
          queueMicrotask(() => { if (alive.current) openSelectedCell({ input: text }); });
          return;
        }
        if (event.isComposing || /Composition|Paste/.test(event.inputType)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        openSelectedCell({ input: event.data });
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
        if (event.id === SetCellEditVisibleOperation.id) queueMicrotask(() => {
          // Univer clears temporary selection shapes when its native editor opens or closes.
          if (syncLockMarkers.current === updateLockMarkers) updateLockMarkers();
        });
        if (event.type !== CommandType.MUTATION || event.options?.fromCollab || event.options?.onlyLocal || collaborationRef.current) return;
        const next = JSON.stringify(durableWorkbookSnapshot(workbook.save()));
        if (next === durableState.current) return;
        durableState.current = next;
        recalculatePersonalFilter();
        callbacks.current.onChange();
      });
      const activateSheet = univerAPI.addEvent(univerAPI.Event.ActiveSheetChanged, () => {
        cursorRef.current = null;
        if (draftRef.current) void submitCollaborativeEdit();
        recalculatePersonalFilter();
        updateLockMarkers();
        emitSelection();
      });
      const appliedVersions = new Map<string, number>();
      const applyChanges: WorkbookEditorHandle['applyCollaborativeChanges'] = changes => {
        const latest = new Map<string, WorkbookCellChange>();
        try {
          for (const change of changes) {
            const key = workbookCellKey(change);
            if (change.version <= (latest.get(key)?.version ?? appliedVersions.get(key) ?? 0)) continue;
            latest.set(key, change);
          }
          if (!applyCommittedCells(collaborationService, workbook.getWorkbook(), [...latest.values()])) return false;
        } catch {
          return false;
        }
        for (const [key, change] of latest) appliedVersions.set(key, change.version);
        for (const sheetId of new Set([...latest.values()].map(change => change.sheetId))) {
          try { personalFilters.recalculate(sheetId); } catch { /* The saved value is already applied to the sheet. */ }
          try { refreshRows(sheetId); } catch { /* The grid will redraw on its next render cycle. */ }
        }
        return true;
      };
      applyChangesRef.current = applyChanges;
      dispose = () => {
        if (filterFrame) window.cancelAnimationFrame(filterFrame);
        if (selectionFrame) window.cancelAnimationFrame(selectionFrame);
        selectionChanged.dispose();
        notifySelection.current = null;
        target.removeEventListener('dblclick', onDoubleClick, true);
        observer.disconnect();
        editorScroll.dispose();
        disposeView();
        moveGridSelection.current = null;
        openNextCell.current = null;
        focusGrid.current = null;
        draftRect.current = null;
        pointer.dispose();
        clipboard.dispose();
        guardNativeWrite.dispose();
        for (const marker of visibleMarkers.values()) disposeLockMarker(marker);
        syncLockMarkers.current = null;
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
        loseCellLease: token => {
          const current = draftRef.current;
          if (current?.token !== token || current.phase === 'saving') return;
          updateDraft({ ...current, phase: 'lost', token: undefined, error: '单元格占位已失效，输入已保留。' });
        },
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
          updateLockMarkers();
          return true;
        },
      });
    } catch (cause) {
      console.error('Workbook editor could not be initialized', cause);
      alive.current = false;
      removeInputListeners();
      dispose?.();
      setError(true);
      return;
    }
    return () => {
      alive.current = false;
      removeInputListeners();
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

  useEffect(() => { syncLockMarkers.current?.(); }, [collaboration?.locks]);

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
      {draft && <>
        <textarea
          ref={input} aria-label={'编辑 ' + workbookCellAddress(draft.location.row, draft.location.col)}
          aria-busy={draft.phase === 'claiming' || draft.phase === 'saving'} aria-invalid={Boolean(draft.error)}
          className="absolute z-10 box-border min-h-5 resize-none overflow-hidden whitespace-pre rounded-none border-2 border-primary bg-white px-1 text-sm text-ink-deep outline-none"
          style={cellStyle ?? { left: '0.5rem', bottom: '2.5rem', width: '12rem' }}
          key={JSON.stringify([draft.location.sheetId, draft.location.row, draft.location.col])}
          value={draft.text} rows={1} maxLength={32767} spellCheck={false} readOnly={draft.phase === 'saving' || Boolean(draft.finish?.move)}
          onChange={event => {
            const current = draftRef.current;
            if (current) updateDraft({ ...current, text: event.currentTarget.value });
          }}
          onBlur={() => { if (!draftRef.current?.error && !draftRef.current?.compare) void submitCollaborativeEdit(); }}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={event => {
            composing.current = false;
            const current = draftRef.current;
            if (!current) return;
            updateDraft({ ...current, text: event.currentTarget.value });
            if (current.finish && current.phase === 'editing') {
              const { move } = current.finish;
              queueMicrotask(() => { if (draftRef.current?.operationId === current.operationId) void submitCollaborativeEdit(move); });
            }
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const current = draftRef.current;
            if (current?.finish?.move && ['claiming', 'saving'].includes(current.phase)) {
              const key = event.key;
              if (!event.ctrlKey && !event.metaKey && !event.altKey && Array.from(key).length === 1) {
                event.preventDefault();
                nextInput.current = { text: (nextInput.current?.text ?? '') + key };
                return;
              }
              if ((key === 'Enter' || key === 'Tab') && nextInput.current?.text) {
                event.preventDefault();
                nextInput.current.move = key === 'Tab' ? (event.shiftKey ? 'left' : 'right') : (event.shiftKey ? 'up' : 'down');
                return;
              }
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              releaseDraft(undefined, true);
            } else if (event.key === 'Enter' && event.altKey) {
              event.preventDefault();
              const field = event.currentTarget;
              field.setRangeText('\n', field.selectionStart, field.selectionEnd, 'end');
              if (draftRef.current) updateDraft({ ...draftRef.current, text: field.value });
            } else if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault();
              event.stopPropagation();
              const move = event.key === 'Tab' ? (event.shiftKey ? 'left' : 'right') : (event.shiftKey ? 'up' : 'down');
              void submitCollaborativeEdit(move);
            }
          }}
        />
        {(draft.error || draft.compare || collaboration?.canEdit !== true) && <div className="absolute bottom-10 left-1/2 z-20 flex max-w-[90%] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-line bg-white px-3 py-2 text-xs shadow">
          {(draft.error || collaboration?.canEdit !== true) && <span role="alert" className="text-danger">{collaboration?.canEdit !== true ? '当前页面无法保存。可复制未保存的输入。' : draft.error}</span>}
          {draft.phase === 'lost' && <button type="button" className="btn-ghost py-1" disabled={collaboration?.canEdit !== true}
            onClick={claimAgain}>重新取得编辑位</button>}
          {draft.phase === 'editing' && (draft.error || draft.compare) && <>
            <span className="max-w-52 truncate" title={draft.original}>当前值 · {draft.original || '（空）'}</span>
            <button type="button" className="btn-ghost py-1" disabled={collaboration?.canEdit !== true}
              onClick={() => void submitCollaborativeEdit()}>{draft.error ? '重试保存' : '保存草稿'}</button>
          </>}
          <button type="button" className="btn-ghost py-1" disabled={draft.phase === 'saving'} onClick={() => releaseDraft(undefined, true)}>放弃输入</button>
        </div>}
      </>}
    </div>
  );
}
