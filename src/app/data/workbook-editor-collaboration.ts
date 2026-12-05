import { type ICellData, type ICommandService, type Workbook } from '@univerjs/core';
import { SetRangeValuesMutation, type ISetRangeValuesMutationParams } from '@univerjs/sheets';
import type { WorkbookCellChange } from './workbook-cell-client';

export const committedCellOption = 'sugridCommittedWorkbookCell';

function replacementCell(cell: WorkbookCellChange['cell']): ICellData | null {
  if (!cell) return null;
  // The Univer mutation merges patches. Null fields explicitly remove previous
  // content (including rich text and formula metadata) on an authoritative update.
  return {
    p: null, s: null, v: null, t: null, f: null,
    ft: null, fd: null, ref: null, xf: null, si: null, custom: null,
    ...cell,
  } as ICellData;
}

export function applyCommittedCells(commands: ICommandService, workbook: Workbook, changes: readonly WorkbookCellChange[]): boolean {
  const batches = new Map<string, { cells: NonNullable<ISetRangeValuesMutationParams['cellValue']>; changes: WorkbookCellChange[] }>();
  // Validate the complete response first. If a structure change made a target
  // invalid, the caller can reload without applying just the first part.
  for (const change of changes) {
    const { sheetId, row, col, cell } = change;
    const sheet = workbook.getSheetBySheetId(sheetId);
    if (!sheet || !Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0
      || row >= sheet.getMaxRows() || col >= sheet.getMaxColumns()) return false;
    let batch = batches.get(sheetId);
    if (!batch) {
      batch = { cells: {}, changes: [] };
      batches.set(sheetId, batch);
    }
    (batch.cells[row] ??= {})[col] = replacementCell(cell);
    batch.changes.push(change);
  }
  for (const [subUnitId, batch] of batches) {
    const params: ISetRangeValuesMutationParams = { unitId: workbook.getUnitId(), subUnitId, cellValue: batch.cells, isOverrideStyle: true };
    try {
      if (commands.syncExecuteCommand(SetRangeValuesMutation.id, params, { [committedCellOption]: true }) === true) continue;
    } catch { /* A render listener can fail after the mutation has updated the model. */ }
    const sheet = workbook.getSheetBySheetId(subUnitId);
    if (!sheet || batch.changes.some(({ row, col, cell }) => {
      const actual = sheet.getCellRaw(row, col);
      return (actual?.v ?? null) !== (cell?.v ?? null) || actual?.f || actual?.p || actual?.si;
    })) return false;
  }
  return true;
}
