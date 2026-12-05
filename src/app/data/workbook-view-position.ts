import type { FUniver } from '@univerjs/core/facade';
import type { FWorkbook } from '@univerjs/sheets/facade';
import type { IScrollCommandParams } from '@univerjs/sheets-ui';
import { mapWorkbookToolIndex, type WorkbookToolAxisChange } from '../../lib/workbook-tool-coordinates';

export { mapWorkbookToolIndex };

export function mapWorkbookCell<T extends { sheetId: string; row: number; col: number }>(
  location: T, changes: readonly WorkbookToolAxisChange[],
): T | null {
  for (const change of changes) {
    if (change.sheetId !== location.sheetId) continue;
    const index = mapWorkbookToolIndex(location[change.axis], change);
    if (index === null) return null;
    if (index !== location[change.axis]) location = { ...location, [change.axis]: index };
  }
  return location;
}

export function mapWorkbookAxisRange(first: number, last: number, change: WorkbookToolAxisChange): [number, number] {
  if (last < change.start) return [first, last];
  if (change.insert) return [first >= change.start ? first + change.count : first, last + change.count];
  const after = change.start + change.count;
  const nextFirst = first < change.start ? first : Math.max(first, after) - change.count;
  const nextLast = last >= after ? last - change.count : Math.max(nextFirst, change.start - 1);
  return [nextFirst, nextLast];
}

export interface WorkbookViewPosition {
  sheetId: string;
  selection: { row: number; col: number } | null;
  scroll: { sheetViewStartRow: number; sheetViewStartColumn: number; offsetX: number; offsetY: number } | null;
}

interface WorkbookView {
  workbookId: string;
  position: WorkbookViewPosition | null;
}

function storageKey(userId: string, standaloneId: string | null) {
  return `workbook-view:v1:${JSON.stringify([userId, standaloneId])}`;
}

function isCellIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parsePosition(value: unknown): WorkbookViewPosition | null {
  if (!value || typeof value !== 'object') return null;
  const { sheetId, selection, scroll } = value as Partial<WorkbookViewPosition>;
  if (typeof sheetId !== 'string' || !sheetId) return null;
  return {
    sheetId,
    selection: selection && isCellIndex(selection.row) && isCellIndex(selection.col) ? { row: selection.row, col: selection.col } : null,
    scroll: scroll && isCellIndex(scroll.sheetViewStartRow) && isCellIndex(scroll.sheetViewStartColumn) && Number.isFinite(scroll.offsetX) && Number.isFinite(scroll.offsetY)
      ? { sheetViewStartRow: scroll.sheetViewStartRow, sheetViewStartColumn: scroll.sheetViewStartColumn, offsetX: scroll.offsetX, offsetY: scroll.offsetY }
      : null,
  };
}

// Each browser tab owns its own view, including when two tabs show the same workbook URL.
export function readWorkbookView(userId: string, standaloneId: string | null): WorkbookView | null {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(storageKey(userId, standaloneId)) ?? 'null') as Partial<WorkbookView> | null;
    const workbookId = stored?.workbookId;
    if (typeof workbookId !== 'string' || !workbookId || (standaloneId !== null && standaloneId !== workbookId)) return null;
    return { workbookId, position: parsePosition(stored?.position) };
  } catch {
    return null;
  }
}

function storeWorkbookView(userId: string, standaloneId: string | null, view: WorkbookView) {
  try { window.sessionStorage.setItem(storageKey(userId, standaloneId), JSON.stringify(view)); }
  catch { /* The workbook remains usable with browser storage disabled. */ }
}

export function rememberWorkbookDocument(userId: string, standaloneId: string | null, workbookId: string) {
  if (!workbookId || (standaloneId !== null && standaloneId !== workbookId)) return;
  if (readWorkbookView(userId, standaloneId)?.workbookId !== workbookId) {
    storeWorkbookView(userId, standaloneId, { workbookId, position: null });
  }
}

export function writeWorkbookViewPosition(userId: string, standaloneId: string | null, workbookId: string, position: WorkbookViewPosition) {
  // An editor can still dispatch an event while its document is being closed or replaced.
  if (readWorkbookView(userId, standaloneId)?.workbookId !== workbookId) return;
  const next = parsePosition(position);
  if (next) storeWorkbookView(userId, standaloneId, { workbookId, position: next });
}

export function clearWorkbookView(userId: string, standaloneId: string | null) {
  try { window.sessionStorage.removeItem(storageKey(userId, standaloneId)); }
  catch { /* The workbook remains usable with browser storage disabled. */ }
}

interface WorkbookViewAttachment {
  workbook: FWorkbook;
  univerAPI: FUniver;
  container: HTMLElement;
  scrollCommandId: string;
  position: WorkbookViewPosition | null;
  onPosition(position: WorkbookViewPosition): void;
}

export function attachWorkbookViewPosition({ workbook, univerAPI, container, scrollCommandId, position, onPosition }: WorkbookViewAttachment) {
  const { Event, Enum } = univerAPI;
  const visible = () => container.clientWidth > 0 && container.clientHeight > 0;
  let ready = false;
  let frame: number | null = null;
  let lastPosition = '';

  const savePosition = () => {
    if (!ready || !visible()) return;
    const sheet = workbook.getActiveSheet();
    if (!sheet) return;
    const cell = workbook.getActiveCell();
    const next = parsePosition({
      sheetId: sheet.getSheetId(),
      selection: cell ? { row: cell.getRow(), col: cell.getColumn() } : null,
      scroll: sheet.getScrollState(),
    });
    if (!next) return;
    const serialized = JSON.stringify(next);
    if (lastPosition === serialized) return;
    lastPosition = serialized;
    onPosition(next);
  };

  const restorePosition = () => {
    if (!position) return;
    const { sheetId, selection, scroll } = position;
    const sheet = workbook.getSheetBySheetId(sheetId);
    if (!sheet || sheet.getHiddenState() !== Enum.WorksheetHiddenState.VISIBLE) return;
    const maxRow = sheet.getMaxRows() - 1;
    const maxCol = sheet.getMaxColumns() - 1;
    if (workbook.getActiveSheet()?.getSheetId() !== sheetId) workbook.setActiveSheet(sheet);
    if (selection && maxRow >= 0 && maxCol >= 0) {
      workbook.setActiveRange(sheet.getRange(Math.min(selection.row, maxRow), Math.min(selection.col, maxCol)));
    }
    if (scroll && maxRow >= 0 && maxCol >= 0) {
      univerAPI.syncExecuteCommand<IScrollCommandParams>(scrollCommandId, {
        ...scroll,
        unitId: workbook.id,
        sheetId,
        sheetViewStartRow: Math.min(scroll.sheetViewStartRow, maxRow),
        sheetViewStartColumn: Math.min(scroll.sheetViewStartColumn, maxCol),
      });
    }
  };

  const schedule = () => {
    if (frame !== null || !visible() || univerAPI.getCurrentLifecycleStage() < Enum.LifecycleStages.Rendered) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      if (!visible()) return;
      if (!ready) {
        try { restorePosition(); }
        finally { ready = true; }
      }
      savePosition();
    });
  };

  const resize = new ResizeObserver(schedule);
  resize.observe(container);
  const subscriptions = [
    univerAPI.addEvent(Event.LifeCycleChanged, schedule),
    univerAPI.addEvent(Event.ActiveSheetChanged, schedule),
    univerAPI.addEvent(Event.SelectionChanged, schedule),
    univerAPI.addEvent(Event.Scroll, schedule),
    // The facade's selection and scroll events start at Steady, after the rendered grid accepts input.
    univerAPI.addEvent(Event.CommandExecuted, () => {
      if (univerAPI.getCurrentLifecycleStage() < Enum.LifecycleStages.Steady) schedule();
    }),
  ];
  const onVisibilityChange = () => { if (document.visibilityState === 'hidden') savePosition(); };
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', onVisibilityChange);
  schedule();

  return () => {
    savePosition();
    if (frame !== null) window.cancelAnimationFrame(frame);
    resize.disconnect();
    for (const subscription of subscriptions) subscription.dispose();
    window.removeEventListener('pagehide', savePosition);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
