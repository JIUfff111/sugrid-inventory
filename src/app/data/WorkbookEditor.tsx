'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import BusinessDialog from '@/components/BusinessDialog';
import type { WorkbookCellSaveResult, WorkbookCellState, WorkbookToolMutation, WorkbookToolOperation } from '@/lib/workbook-contract';
import { applyWorkbookToolMutations, captureWorkbookToolMutation, workbookToolAxisChanges, workbookToolContentSheets, workbookToolStyleId } from '@/lib/workbook-tool-operations';
import { CommandType, LocaleType, createUniver, defaultTheme, mergeLocales, type IWorkbookData } from '@univerjs/presets';
import { CanceledError, CellValueType, Direction, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, ICommandService, IUndoRedoService, RANGE_TYPE, Tools, type ICellData, type IDisposable, type Worksheet } from '@univerjs/core';
import { IRenderManagerService } from '@univerjs/engine-render';
import { SheetInterceptorService, SheetsSelectionsService, SetRangeValuesMutation, SetSelectionsOperation, getPrimaryForRange, type ISelectionWithStyle, type ISetRangeValuesMutationParams } from '@univerjs/sheets';
import { IMarkSelectionService, MoveSelectionCommand, ScrollCommand, SetCellEditVisibleOperation, SetZoomRatioOperation, SheetSkeletonManagerService, getViewportByCell } from '@univerjs/sheets-ui';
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
import { inlineWorkbookCellValue, newWorkbookOperationId, workbookCellAddress, workbookCellKey, type WorkbookCellValue, type WorkbookCollaborativeLockMarker, type WorkbookCellChange, type WorkbookCellCoordinate, type WorkbookCellInput, type WorkbookCellMove, type WorkbookCellSelection } from './workbook-cell-client';
import { applyCommittedCells, committedCellOption, replacementCell } from './workbook-editor-collaboration';
import { createWorkbookStyleReplayer } from './workbook-editor-style';
import { attachWorkbookViewPosition, mapWorkbookAxisRange, mapWorkbookCell, mapWorkbookToolIndex, type WorkbookViewPosition } from './workbook-view-position';

export type { WorkbookPersonalFilter, WorkbookPersonalFilterContext } from './workbook-personal-filter';
export type { WorkbookCellChange, WorkbookCellInput, WorkbookCollaborativeLockMarker } from './workbook-cell-client';

export interface WorkbookEditorHandle {
  snapshot(): IWorkbookData;
  finishCellEdit(): Promise<boolean>;
  getPersonalFilterContext(): WorkbookPersonalFilterContext | null;
  setPersonalFilter(filter: WorkbookPersonalFilter | null): boolean;
  applyCollaborativeChanges(changes: readonly WorkbookCellChange[]): boolean;
  applyCollaborativeToolOperations(operations: readonly WorkbookToolOperation[]): boolean;
}

export interface WorkbookEditorCollaboration {
  canEdit?: boolean;
  onDraftChange?(location: WorkbookCellCoordinate | null): void;
  onSelection(location: WorkbookCellSelection | null): void;
  onBlocked?(message: string): void;
  getToolsBlockReason?(): string | undefined;
  onToolOperations(mutations: WorkbookToolMutation[]): void;
  onUnsupportedToolOperation(): void;
  onPersonalFilterRemapped?(sheetId: string, filter: WorkbookPersonalFilter | null): void;
  beginEdit(location: WorkbookCellInput, signal: AbortSignal): Promise<WorkbookCellState | null>;
  commitEdit(input: { location: WorkbookCellInput; baseVersion: number; operationId: string; value: WorkbookCellValue }): Promise<WorkbookCellSaveResult>;
  acceptCellVersion(location: WorkbookCellCoordinate, state: WorkbookCellState): void;
  afterCommit(): void;
  presence: readonly WorkbookCollaborativeLockMarker[];
}

type CollaborativeDraft = {
  location: WorkbookCellInput;
  original: string;
  text: string;
  preferText: boolean;
  baseVersion?: number;
  operationId: string;
  retryValue?: WorkbookCellValue;
  phase: 'reading' | 'editing' | 'saving' | 'unavailable' | 'conflict' | 'deleted';
  finish?: { move?: WorkbookCellMove };
  conflict?: WorkbookCellState;
  merging?: boolean;
  review?: boolean;
  resolved?: boolean;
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
  'sheets-filter-ui': { toolbar: { 'smart-toggle-filter-tooltip': '共享筛选 · 协作者可见' } },
});
const localPermissionResource = 'SHEET_AuthzIoMockService_PLUGIN';
const gridSelector = '[data-range-selector], canvas[data-u-comp="render-canvas"]';
const hiddenCellEditorId = '__editor_' + DOCS_NORMAL_EDITOR_UNIT_ID_KEY;
const cellDirections = { up: Direction.UP, down: Direction.DOWN, left: Direction.LEFT, right: Direction.RIGHT };

function initialCellText(cell: ICellData | null) {
  if (cell?.v == null) return '';
  if (cell.t === CellValueType.BOOLEAN || typeof cell.v === 'boolean') return cell.v === true || cell.v === 1 ? 'TRUE' : 'FALSE';
  return String(cell.v);
}

function committedCellConflict(error: unknown): WorkbookCellState | undefined {
  if (!(error instanceof Error) || !('code' in error) || error.code !== 'WORKBOOK_CELL_CONFLICT' || !('details' in error)) return;
  const details = error.details as Partial<WorkbookCellState> | undefined;
  if (details && Number.isSafeInteger(details.baseVersion) && typeof details.editorName === 'string' &&
    (details.cell === null || (details.cell && typeof details.cell === 'object'))) return details as WorkbookCellState;
}

function mapToolSelection(selection: ISelectionWithStyle, sheet: Worksheet, changes: ReturnType<typeof workbookToolAxisChanges>[number][]): ISelectionWithStyle {
  if (!changes.length) return selection;
  const sheetId = sheet.getSheetId();
  const maxRow = sheet.getMaxRows() - 1;
  const maxCol = sheet.getMaxColumns() - 1;
  const range = { ...selection.range };
  for (const change of changes) {
    if (change.axis === 'row' && range.rangeType !== RANGE_TYPE.COLUMN && range.rangeType !== RANGE_TYPE.ALL) {
      [range.startRow, range.endRow] = mapWorkbookAxisRange(range.startRow, range.endRow, change);
    }
    if (change.axis === 'col' && range.rangeType !== RANGE_TYPE.ROW && range.rangeType !== RANGE_TYPE.ALL) {
      [range.startColumn, range.endColumn] = mapWorkbookAxisRange(range.startColumn, range.endColumn, change);
    }
  }
  range.startRow = Math.min(range.startRow, maxRow);
  range.startColumn = Math.min(range.startColumn, maxCol);
  range.endRow = range.rangeType === RANGE_TYPE.COLUMN || range.rangeType === RANGE_TYPE.ALL ? maxRow : Math.min(range.endRow, maxRow);
  range.endColumn = range.rangeType === RANGE_TYPE.ROW || range.rangeType === RANGE_TYPE.ALL ? maxCol : Math.min(range.endColumn, maxCol);
  const point = selection.primary && mapWorkbookCell({ sheetId, row: selection.primary.actualRow, col: selection.primary.actualColumn }, changes);
  const row = Math.min(point?.row ?? range.startRow, maxRow);
  const col = Math.min(point?.col ?? range.startColumn, maxCol);
  const primary = selection.primary ? getPrimaryForRange({ startRow: row, endRow: row, startColumn: col, endColumn: col }, sheet) : selection.primary;
  return { ...selection, range, primary };
}

function letClicksReachGrid(label: HTMLSpanElement | null) {
  const popup = label?.closest<HTMLElement>('[data-u-comp="rect-popup"]');
  if (popup) popup.style.pointerEvents = 'none';
}

type CellPresenceMember = Pick<WorkbookCollaborativeLockMarker, 'key' | 'editorName' | 'color' | 'editing'>;

export function CellPresenceLabel({ popup }: { popup: { extraProps?: { members: readonly CellPresenceMember[]; address: string } } }) {
  if (!popup.extraProps?.members.length) return null;
  const { address, members } = popup.extraProps;
  const [lead] = members;
  const title = `${address} · ${members.map(member => `${member.editorName} ${member.editing ? '正在编辑' : '已选中'}`).join('、')}`;
  return <span ref={letClicksReachGrid} aria-hidden="true" title={title}
    className="pointer-events-none flex max-w-52 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold leading-4 whitespace-nowrap text-white shadow-sm"
    style={{ backgroundColor: lead.color }}>
    <span className="truncate">{lead.editorName}</span>
    {members.length > 1 && <span className="flex shrink-0 items-center gap-0.5">
      {members.slice(1, 4).map(member => <span key={member.key} className="size-2 rounded-full border border-white" style={{ backgroundColor: member.color }} />)}
      +{members.length - 1}
    </span>}
    <span className="shrink-0 border-l border-white/50 pl-1">{lead.editing ? '正在编辑' : '已选中'}</span>
  </span>;
}

export function groupWorkbookPresence(
  presence: readonly WorkbookCollaborativeLockMarker[], sheetId: string, rowCount: number, columnCount: number,
) {
  const groups = new Map<string, WorkbookCollaborativeLockMarker[]>();
  for (const member of presence) {
    const { row, col, endRow, endCol } = member;
    if (member.sheetId !== sheetId || ![row, col, endRow, endCol].every(Number.isInteger)
      || row < 0 || col < 0 || endRow < row || endCol < col || endRow >= rowCount || endCol >= columnCount) continue;
    const rangeKey = JSON.stringify([sheetId, row, col, endRow, endCol]);
    const group = groups.get(rangeKey);
    if (group) group.push(member);
    else groups.set(rangeKey, [member]);
  }
  const required = new Map<string, readonly WorkbookCollaborativeLockMarker[]>();
  for (const [rangeKey, group] of groups) {
    group.sort((a, b) => Number(b.editing) - Number(a.editing) || a.key.localeCompare(b.key));
    required.set(JSON.stringify([rangeKey, group.map(({ key, editorName, color, editing }) => [key, editorName, color, editing])]), group);
  }
  return required;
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
  const syncPresenceMarkers = useRef<(() => void) | null>(null);
  const cursorRef = useRef<{ sheetId: string; row: number; col: number } | null>(null);
  const openCollaborativeEdit = useRef<((input: WorkbookCellInput, cell: ICellData | null, preferText: boolean) => void) | null>(null);
  const applyChangesRef = useRef<WorkbookEditorHandle['applyCollaborativeChanges'] | null>(null);
  const recordCellUndo = useRef<((saved: WorkbookCellSaveResult) => void) | null>(null);
  const draftRef = useRef<CollaborativeDraft | null>(null);
  const draftRead = useRef<AbortController | null>(null);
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
  const durableState = useRef<string | undefined>(undefined);
  const [switchingMode, setSwitchingMode] = useState(true);
  const [error, setError] = useState(false);
  const [draft, setDraft] = useState<CollaborativeDraft | null>(null);
  const [cellStyle, setCellStyle] = useState<CSSProperties>();
  const [collaborationNotice, setCollaborationNotice] = useState('');
  const collaborative = Boolean(collaboration);
  const nativeReadonly = collaboration ? collaboration.canEdit !== true : readonly;

  useEffect(() => {
    callbacks.current = { onChange, onReady, onViewPosition };
    collaborationRef.current = collaboration;
  }, [collaboration, onChange, onReady, onViewPosition]);

  const updateDraft = (value: CollaborativeDraft | null) => {
    const previous = draftRef.current;
    if (previous?.operationId !== value?.operationId) draftRead.current?.abort();
    const previousLocation = previous?.phase === 'deleted' ? null : previous?.location ?? null;
    const location = value?.phase === 'deleted' ? null : value?.location ?? null;
    if (previousLocation !== location) (draftController.current ?? collaborationRef.current)?.onDraftChange?.(location);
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
    closeDraft(move, returnFocus);
  };

  const readDraftBase = async (pending: CollaborativeDraft) => {
    const controller = collaborationRef.current;
    if (!controller || controller.canEdit === false) return;
    draftRead.current?.abort();
    const read = new AbortController();
    draftRead.current = read;
    try {
      const result = await controller.beginEdit(pending.location, read.signal);
      if (read.signal.aborted) return;
      if (!result) throw new Error('此单元格暂时不可编辑。');
      const current = draftRef.current;
      if (!alive.current || current?.operationId !== pending.operationId || collaborationRef.current?.canEdit === false) {
        if (alive.current && current?.operationId === pending.operationId) {
          updateDraft({ ...current, phase: 'unavailable', finish: undefined, error: '当前页面暂时无法编辑。输入已保留。' });
        }
        return;
      }
      const original = initialCellText(result.cell);
      draftController.current = controller;
      updateDraft({
        ...current, original,
        text: !composing.current && current.text === pending.original && pending.location.input === undefined && !pending.location.clear ? original : current.text,
        baseVersion: result.baseVersion, phase: 'editing', finish: undefined,
      });
      if (current.finish) void submitCollaborativeEdit(current.finish.move);
    } catch (cause) {
      const current = draftRef.current;
      if (read.signal.aborted || !alive.current || current?.operationId !== pending.operationId) return;
      const conflict = committedCellConflict(cause);
      if (conflict) {
        updateDraft({ ...current, phase: 'conflict', conflict, review: true, finish: undefined });
        return;
      }
      const message = cause instanceof Error ? cause.message : '暂时无法读取单元格。';
      if (current.text === current.original) {
        releaseDraft(undefined, document.activeElement === input.current);
        reportCollaborationNotice(message);
      } else updateDraft({ ...current, phase: 'unavailable', finish: undefined, error: message });
    } finally {
      if (draftRead.current === read) draftRead.current = null;
    }
  };

  const retryRead = () => {
    const current = draftRef.current;
    if (!current || current.phase !== 'unavailable' || collaborationRef.current?.canEdit !== true) return;
    const pending: CollaborativeDraft = { ...current, phase: 'reading', operationId: newWorkbookOperationId(), retryValue: undefined, error: undefined };
    updateDraft(pending);
    void readDraftBase(pending);
  };

  const submitCollaborativeEdit = async (move?: WorkbookCellMove) => {
    const current = draftRef.current;
    const controller = draftController.current;
    if (!current || current.phase === 'saving' || current.phase === 'unavailable' || current.phase === 'conflict' || current.phase === 'deleted') return;
    if (current.phase === 'reading' || composing.current) {
      updateDraft({ ...current, finish: { move } });
      return;
    }
    if (!controller || current.baseVersion === undefined || collaborationRef.current?.canEdit !== true) return;
    const returnFocus = document.activeElement === input.current;
    if (!current.resolved && current.text === current.original && current.retryValue === undefined) {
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
    const baseVersion = current.baseVersion;
    updateDraft({ ...current, phase: 'saving', error: undefined, finish: { move }, operationId, retryValue: value });
    const commit = () => controller.commitEdit({
      location: current.location, baseVersion, operationId, value,
    });
    let committed: WorkbookCellSaveResult;
    try {
      try { committed = await commit(); }
      catch (cause) {
        // The server may have committed before a dropped response. Reuse the operation ID.
        if (!(cause instanceof TypeError)) throw cause;
        committed = await commit();
      }
    } catch (cause) {
      if (!alive.current) return;
      const conflict = committedCellConflict(cause);
      updateDraft({
        ...current, phase: conflict ? 'conflict' : 'editing', finish: undefined, operationId, retryValue: value,
        conflict, review: Boolean(conflict), merging: false,
        error: conflict ? undefined : cause instanceof Error && !(cause instanceof TypeError) ? cause.message : '暂时无法保存，输入已保留。',
      });
      return;
    }
    if (!alive.current) return;
    const sameLocation = workbookCellKey(current.location) === workbookCellKey(committed.change);
    if (sameLocation) {
      try {
        if (applyChangesRef.current?.([{ ...committed.change, contentOnly: true }])) recordCellUndo.current?.(committed);
      } catch { /* The collaboration feed retries applying the saved change. */ }
    }
    const stillFocused = returnFocus && document.activeElement === input.current;
    closeDraft(stillFocused && sameLocation ? move : undefined, stillFocused);
    controller.afterCommit();
  };

  const saveConflictResolution = () => {
    const current = draftRef.current;
    if (!current?.conflict) return;
    updateDraft({
      ...current, original: initialCellText(current.conflict.cell), baseVersion: current.conflict.baseVersion,
      operationId: newWorkbookOperationId(), retryValue: undefined, phase: 'editing', conflict: undefined, review: false, merging: false, resolved: true,
    });
    void submitCollaborativeEdit();
  };

  const acceptSharedCell = () => {
    const current = draftRef.current;
    if (!current?.conflict) return;
    collaborationRef.current?.acceptCellVersion(current.location, current.conflict);
    closeDraft(undefined, true);
  };

  useEffect(() => {
    openCollaborativeEdit.current = (location, cell, preferText) => {
      const controller = collaborationRef.current;
      const existing = draftRef.current;
      if (controller?.canEdit !== true || document.querySelector('[aria-modal="true"]')) return;
      if (existing) {
        if (['reading', 'saving'].includes(existing.phase) &&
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
        operationId: newWorkbookOperationId(), phase: 'reading', finish: location.clear ? {} : undefined,
      };
      draftController.current = controller;
      flushSync(() => {
        setCellStyle(rect);
        updateDraft(pending);
      });
      const field = input.current;
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
      void readDraftBase(pending);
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
      const personalFilters = attachPersonalWorkbookFilters(injector.get(SheetInterceptorService), workbook.getWorkbook());
      const collaborationService = injector.get(ICommandService);
      const selectionModel = injector.get(SheetsSelectionsService).getWorkbookSelections(workbook.id);
      const undoRedo = injector.get(IUndoRedoService);
      recordCellUndo.current = ({ change, previousCell }) => {
        if (previousCell === undefined || JSON.stringify(previousCell) === JSON.stringify(change.cell)) return;
        const { sheetId, row, col } = change;
        const mutation = (cell: ICellData | null) => {
          const content = replacementCell(cell ?? {})!;
          delete content.s;
          return { id: SetRangeValuesMutation.id, params: {
            unitId: workbook.id, subUnitId: sheetId, cellValue: { [row]: { [col]: content } },
          } satisfies ISetRangeValuesMutationParams };
        };
        undoRedo.pushUndoRedo({ unitID: workbook.id, undoMutations: [mutation(previousCell)], redoMutations: [mutation(change.cell)] });
      };
      const renders = injector.get(IRenderManagerService);
      const replayStyle = createWorkbookStyleReplayer(injector, renders, workbook.getWorkbook());
      let editorFocus: HTMLElement | null = null;
      let selectionEngaged = false;
      let selectionFrame = 0;
      const emitSelection = () => {
        if (!selectionEngaged || selectionFrame) return;
        selectionFrame = window.requestAnimationFrame(() => {
          selectionFrame = 0;
          const sheet = workbook.getActiveSheet();
          const range = workbook.getActiveRange()?.getRange();
          collaborationRef.current?.onSelection(sheet && range ? {
            sheetId: sheet.getSheetId(), row: range.startRow, col: range.startColumn,
            endRow: range.endRow, endCol: range.endColumn,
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
        const current = draftRef.current;
        if (current && current.phase !== 'deleted') setCellStyle(draftRect.current?.(current.location));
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
      const disposePresenceMarker = (marker: { shapeId?: string; label?: IDisposable }) => {
        if (marker.shapeId) markSelections.removeShape(marker.shapeId);
        marker.label?.dispose();
      };
      const updatePresenceMarkers = () => {
        const sheet = workbook.getActiveSheet();
        const required = sheet && groupWorkbookPresence(collaborationRef.current?.presence ?? [], sheet.getSheetId(), sheet.getMaxRows(), sheet.getMaxColumns());
        for (const [key, marker] of visibleMarkers) {
          if (required?.has(key)) continue;
          disposePresenceMarker(marker);
          visibleMarkers.delete(key);
        }
        if (!sheet || !required) return;
        let refreshShapes = false;
        for (const [key, members] of required) {
          const lead = members[0];
          const marker = visibleMarkers.get(key) ?? {};
          const { endRow, endCol } = lead;
          const range = sheet.getRange(lead.row, lead.col, endRow - lead.row + 1, endCol - lead.col + 1);
          if (!marker.shapeId || !markSelections.getShapeMap().has(marker.shapeId)) {
            // Univer derives each canvas selection's object keys from its z-index.
            marker.shapeId = markSelections.addShapeWithNoFresh({ range: range.getRange(), primary: null,
              style: { stroke: lead.color, strokeWidth: lead.editing ? 3 : 2, fill: `${lead.color}${lead.editing ? '1c' : '14'}`, widgets: {} } }, [], markerZIndex++) ?? undefined;
            if (marker.shapeId) refreshShapes = true;
          }
          const startAddress = workbookCellAddress(lead.row, lead.col);
          const endAddress = workbookCellAddress(endRow, endCol);
          marker.label ??= sheet.getRange(lead.row, endCol).attachPopup({
            componentKey: CellPresenceLabel,
            direction: 'vertical-right',
            constrainToCanvas: true,
            hideOnInvisible: true,
            showOnSelectionMoving: true,
            extraProps: { members, address: startAddress === endAddress ? startAddress : `${startAddress}:${endAddress}` },
          }) ?? undefined;
          visibleMarkers.set(key, marker);
        }
        if (refreshShapes) markSelections.refreshShapes();
      };
      syncPresenceMarkers.current = updatePresenceMarkers;
      const openSelectedCell = (intent: Pick<WorkbookCellInput, 'input' | 'clear'> = {}, pointer = false) => {
        const sheet = workbook.getActiveSheet();
        const active = workbook.getActiveCell();
        const cursor = cursorRef.current;
        if (!sheet || !active) return;
        const sheetId = sheet.getSheetId();
        const fromPointer = pointer && cursor?.sheetId === sheetId;
        const row = fromPointer ? cursor.row : active.getRow();
        const col = fromPointer ? cursor.col : active.getColumn();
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
      const toolsBlockReason = () => {
        const controller = collaborationRef.current;
        if (!controller) return;
        if (controller.canEdit !== true) return '当前工作簿暂时无法编辑。';
        return controller.getToolsBlockReason?.();
      };
      const guardNativeWrite = collaborationService.beforeCommandExecuted((command, options) => {
        if (!collaborationRef.current || options?.[committedCellOption]) return;
        if (command.id === SetCellEditVisibleOperation.id && (command.params as { visible?: boolean } | undefined)?.visible) throw new CanceledError();
        if (command.type !== CommandType.MUTATION || options?.fromCollab || options?.onlyLocal || !command.id.startsWith('sheet')) return;
        if (command.id === SetRangeValuesMutation.id && command.params && 'sourceFormulaData' in command.params && command.params.sourceFormulaData) return;
        const blocked = toolsBlockReason();
        if (blocked) {
          if (collaborationRef.current.canEdit === true) reportCollaborationNotice(blocked);
          throw new CanceledError();
        }
      });
      const clipboard = univerAPI.addEvent(univerAPI.Event.BeforeClipboardPaste, event => {
        const blocked = toolsBlockReason();
        if (!blocked) return;
        event.cancel = true;
        if (collaborationRef.current?.canEdit === true) reportCollaborationNotice(blocked);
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
        if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
        const clear = key === 'Delete' || key === 'Backspace';
        const range = clear && workbook.getActiveRange()?.getRange();
        if (range && (range.startRow !== range.endRow || range.startColumn !== range.endColumn)) return;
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
      const refreshPersonalFilter = (sheetId: string) => {
        if (personalFilters.recalculate(sheetId)) refreshRows(sheetId);
      };
      const mapPersonalFilters = (changes: ReturnType<typeof workbookToolAxisChanges>) => {
        for (const sheetId of new Set(changes.map(change => change.sheetId))) {
          const filter = personalFilters.get(sheetId);
          if (!filter) continue;
          let column: number | null = filter.column;
          for (const change of changes) {
            if (column === null) break;
            if (change.sheetId === sheetId && change.axis === 'col') column = mapWorkbookToolIndex(column, change);
          }
          if (column === filter.column) {
            refreshPersonalFilter(sheetId);
            continue;
          }
          const updated = column === null ? null : { ...filter, column };
          if (personalFilters.set(sheetId, updated)) {
            collaborationRef.current?.onPersonalFilterRemapped?.(sheetId, updated);
            refreshRows(sheetId);
          }
        }
      };

      let nativeChangesQueued = false;
      let nativeTools: WorkbookToolMutation[] = [];
      let unsupportedToolOperation = false;
      const subscription = univerAPI.addEvent(univerAPI.Event.CommandExecuted, event => {
        if (event.id === SetCellEditVisibleOperation.id) queueMicrotask(() => {
          // Univer clears temporary selection shapes when its native editor opens or closes.
          if (syncPresenceMarkers.current === updatePresenceMarkers) updatePresenceMarkers();
        });
        if (event.type !== CommandType.MUTATION || event.options?.fromCollab || event.options?.onlyLocal || event.options?.fromFormula) return;
        if (collaborationRef.current) {
          if (!event.id.startsWith('sheet') || event.options?.[committedCellOption]) return;
          if (event.id === SetRangeValuesMutation.id && (event.params as ISetRangeValuesMutationParams | undefined)?.sourceFormulaData) return;
          const captured = captureWorkbookToolMutation(event.id, event.params);
          if (captured === null) unsupportedToolOperation = true;
          else nativeTools.push(...captured);
        }
        if (nativeChangesQueued) return;
        nativeChangesQueued = true;
        queueMicrotask(() => {
          nativeChangesQueued = false;
          const mutations = nativeTools;
          const unsupported = unsupportedToolOperation;
          nativeTools = [];
          unsupportedToolOperation = false;
          if (!alive.current) return;
          const controller = collaborationRef.current;
          if (controller) {
            const axes = workbookToolAxisChanges(mutations);
            if (axes.length) appliedVersions.clear();
            mapPersonalFilters(axes);
            for (const sheetId of workbookToolContentSheets(mutations)) refreshPersonalFilter(sheetId);
            if (unsupported) controller.onUnsupportedToolOperation();
            else if (mutations.length) controller.onToolOperations(mutations);
            return;
          }
          const snapshot = durableWorkbookSnapshot(workbook.save());
          const next = JSON.stringify(snapshot);
          if (next === durableState.current) return;
          durableState.current = next;
          recalculatePersonalFilter();
          callbacks.current.onChange();
        });
      });
      const activateSheet = univerAPI.addEvent(univerAPI.Event.ActiveSheetChanged, () => {
        cursorRef.current = null;
        if (draftRef.current) void submitCollaborativeEdit();
        recalculatePersonalFilter();
        updatePresenceMarkers();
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
        if ([...latest.values()].some(change => change.origin !== 'same-page')) undoRedo.clearUndoRedo(workbook.id);
        if (latest.size) durableState.current = undefined;
        for (const sheetId of new Set([...latest.values()].map(change => change.sheetId))) {
          try { refreshPersonalFilter(sheetId); } catch { /* The saved value is already applied to the sheet. */ }
        }
        return true;
      };
      applyChangesRef.current = applyChanges;

      let appliedToolVersion = 0;
      const applyToolOperations: WorkbookEditorHandle['applyCollaborativeToolOperations'] = operations => {
        const entries = operations.filter(operation => operation.version > appliedToolVersion);
        if (!entries.length) return true;
        const activeSheet = workbook.getActiveSheet()?.getSheet();
        const activeId = activeSheet?.getSheetId();
        const viewport = renders.getRenderUnitById(workbook.id)?.scene.getMainViewport();
        const zoom = activeSheet?.getZoomRatio();
        const scroll = viewport && { viewportScrollX: viewport.viewportScrollX, viewportScrollY: viewport.viewportScrollY };
        const affectedSheets = new Set(entries.flatMap(entry => workbookToolAxisChanges(entry.mutations).map(change => change.sheetId)));
        if (activeId) affectedSheets.add(activeId);
        const selections = new Map([...affectedSheets].map(sheetId => [sheetId, selectionModel.getSelectionsOfWorksheet(sheetId).map(selection => ({
          ...selection, range: { ...selection.range }, primary: selection.primary && { ...selection.primary },
        }))]));
        const applied: WorkbookToolMutation[] = [];
        try {
          for (const { version, mutations } of entries) {
            if (!applyWorkbookToolMutations(collaborationService, workbook.getWorkbook(), mutations, replayStyle)) return false;
            applied.push(...mutations);
            appliedToolVersion = version;
          }
          return true;
        } finally {
          if (applied.length) {
            durableState.current = undefined;
            const axes = workbookToolAxisChanges(applied);
            if (axes.length) {
              appliedVersions.clear();
              const cursor = cursorRef.current;
              if (cursor) cursorRef.current = mapWorkbookCell(cursor, axes);
              const current = draftRef.current;
              if (current && current.phase !== 'deleted') {
                const location = mapWorkbookCell(current.location, axes);
                if (!location) {
                  nextInput.current = null;
                  setCellStyle(undefined);
                  updateDraft({ ...current, phase: 'deleted', operationId: newWorkbookOperationId(), finish: undefined,
                    conflict: undefined, error: '此单元格所在的行或列已被删除。输入已保留，可复制到其他单元格。' });
                } else if (current.phase === 'reading') {
                  const pending = { ...current, location, operationId: newWorkbookOperationId() };
                  updateDraft(pending);
                  // The parent advances the synchronization cursor after this batch returns.
                  queueMicrotask(() => { if (draftRef.current?.operationId === pending.operationId) void readDraftBase(pending); });
                } else if (location !== current.location) {
                  updateDraft({ ...current, location });
                }
              }
              const queued = nextInput.current;
              if (queued?.location) {
                const location = mapWorkbookCell(queued.location, axes);
                nextInput.current = location ? { ...queued, location } : null;
              }
            }
            mapPersonalFilters(axes);
            const contentSheets = workbookToolContentSheets(applied);
            for (const sheetId of contentSheets) refreshPersonalFilter(sheetId);
            if (axes.length || contentSheets.length) undoRedo.clearUndoRedo(workbook.id);
            for (const [sheetId, saved] of selections) {
              const sheet = workbook.getWorkbook().getSheetBySheetId(sheetId);
              if (!sheet) continue;
              const changes = axes.filter(change => change.sheetId === sheetId);
              const restored = saved.map(selection => mapToolSelection(selection, sheet, changes));
              if (!Tools.diffValue(restored, selectionModel.getSelectionsOfWorksheet(sheetId))) {
                collaborationService.syncExecuteCommand(SetSelectionsOperation.id, { unitId: workbook.id, subUnitId: sheetId, selections: restored, reveal: false, fromCurrentSelection: true });
              }
            }
            if (activeSheet && zoom !== undefined && activeSheet.getZoomRatio() !== zoom) {
              collaborationService.syncExecuteCommand(SetZoomRatioOperation.id, { unitId: workbook.id, subUnitId: activeId, zoomRatio: zoom });
            }
            if (viewport && scroll && (viewport.viewportScrollX !== scroll.viewportScrollX || viewport.viewportScrollY !== scroll.viewportScrollY)) {
              viewport.scrollToViewportPos(scroll);
            }
            if (applied.some(mutation => mutation.id !== workbookToolStyleId)) reposition();
          }
        }
      };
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
        for (const marker of visibleMarkers.values()) disposePresenceMarker(marker);
        syncPresenceMarkers.current = null;
        applyChangesRef.current = null;
        recordCellUndo.current = null;
        activateSheet.dispose();
        subscription.dispose();
        personalFilters.dispose();
        univer.dispose();
      };
      callbacks.current.onReady({
        snapshot: () => durableWorkbookSnapshot(workbook.save()),
        finishCellEdit: () => workbook.isCellEditing() ? workbook.endEditingAsync(true) : Promise.resolve(true),
        applyCollaborativeChanges: applyChanges,
        applyCollaborativeToolOperations: applyToolOperations,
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
          updatePresenceMarkers();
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
      draftRead.current?.abort();
      removeInputListeners();
      draftController.current?.onDraftChange?.(null);
      modeVersion.current += 1;
      callbacks.current.onReady(null);
      workbookRef.current = null;
      setToolsVisibility.current = null;
      dispose?.();
    };
  }, []);

  useEffect(() => { syncPresenceMarkers.current?.(); }, [collaboration?.presence]);

  useEffect(() => {
    setToolsVisibility.current?.(toolsVisible);
  }, [collaborative, toolsVisible]);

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
          ref={input} aria-label={draft.phase === 'deleted' ? '已保留的输入' : '编辑 ' + workbookCellAddress(draft.location.row, draft.location.col)}
          aria-busy={draft.phase === 'reading' || draft.phase === 'saving'} aria-invalid={Boolean(draft.error)}
          className="absolute z-10 box-border min-h-5 resize-none overflow-hidden whitespace-pre rounded-none border-2 border-primary bg-white px-1 text-sm text-ink-deep outline-none"
          style={cellStyle ?? { left: '0.5rem', bottom: '2.5rem', width: '12rem' }}
          value={draft.text} rows={1} maxLength={32767} spellCheck={false} readOnly={draft.phase === 'saving' || draft.phase === 'deleted' || Boolean(draft.finish?.move)}
          onChange={event => {
            const current = draftRef.current;
            if (current) updateDraft({ ...current, text: event.currentTarget.value });
          }}
          onBlur={() => { if (!draftRef.current?.error) void submitCollaborativeEdit(); }}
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
            if (current?.finish?.move && ['reading', 'saving'].includes(current.phase)) {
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
        {(draft.error || draft.phase === 'conflict' || collaboration?.canEdit !== true) && <div className="absolute bottom-10 left-1/2 z-20 flex max-w-[90%] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-line bg-white px-3 py-2 text-xs shadow">
          {(draft.error || collaboration?.canEdit !== true) && <span role="alert" className="text-danger">{draft.phase === 'deleted' || collaboration?.canEdit === true ? draft.error : '当前页面无法保存。可复制未保存的输入。'}</span>}
          {draft.phase === 'unavailable' && <button type="button" className="btn-ghost py-1" disabled={collaboration?.canEdit !== true}
            onClick={retryRead}>重新读取</button>}
          {draft.phase === 'conflict' && <button type="button" className="btn-ghost py-1"
            onClick={() => updateDraft({ ...draft, review: true })}>处理同格冲突</button>}
          {draft.phase === 'editing' && draft.error && <button type="button" className="btn-ghost py-1" disabled={collaboration?.canEdit !== true}
            onClick={() => void submitCollaborativeEdit()}>重试保存</button>}
          <button type="button" className="btn-ghost py-1" disabled={draft.phase === 'saving'} onClick={() => releaseDraft(undefined, true)}>放弃输入</button>
        </div>}
        {draft.conflict && draft.review && <BusinessDialog title={`${workbookCellAddress(draft.location.row, draft.location.col)} 有并发修改`}
          description="提交前请核对双方内容。保留或合并你的输入会生成一个历史版本。"
          onClose={() => updateDraft({ ...draft, review: false })}
          footer={<>
            <button type="button" className="btn-ghost" onClick={acceptSharedCell}>接受对方版本</button>
            {draft.merging ? <button type="button" className="btn-primary" disabled={!collaboration?.canEdit} onClick={saveConflictResolution}>保存合并内容</button> : <>
              <button type="button" className="btn-ghost" onClick={() => updateDraft({ ...draft, merging: true })}>手动合并</button>
              <button type="button" className="btn-primary" disabled={!collaboration?.canEdit} onClick={saveConflictResolution}>保留我的输入</button>
            </>}
          </>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 rounded-md border border-line bg-white p-3 text-sm">
              <p className="mb-1 font-semibold text-ink-deep">{draft.conflict.editorName} 已保存</p>
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{initialCellText(draft.conflict.cell) || '（空）'}</p>
            </div>
            <div className="min-w-0 rounded-md border border-line bg-white p-3 text-sm">
              <p className="mb-1 font-semibold text-ink-deep">我的输入</p>
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{draft.text || '（空）'}</p>
            </div>
          </div>
          {draft.merging && <label className="mt-4 block text-sm font-medium text-ink-deep">合并后的内容
            <textarea className="input mt-1 w-full font-normal" rows={3} maxLength={32767} value={draft.text}
              onChange={event => updateDraft({ ...draft, text: event.currentTarget.value })} />
          </label>}
        </BusinessDialog>}
      </>}
    </div>
  );
}
