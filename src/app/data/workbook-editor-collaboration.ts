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
  const batches = new Map<string, NonNullable<ISetRangeValuesMutationParams['cellValue']>>();
  // Validate the complete response first. If a structure change made a target
  // invalid, the caller can reload without applying just the first part.
  for (const { sheetId, row, col, cell } of changes) {
    const sheet = workbook.getSheetBySheetId(sheetId);
    if (!sheet || !Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0
      || row >= sheet.getMaxRows() || col >= sheet.getMaxColumns()) return false;
    let batch = batches.get(sheetId);
    if (!batch) {
      batch = {};
      batches.set(sheetId, batch);
    }
    (batch[row] ??= {})[col] = replacementCell(cell);
  }
  for (const [subUnitId, cellValue] of batches) {
    const params: ISetRangeValuesMutationParams = { unitId: workbook.getUnitId(), subUnitId, cellValue, isOverrideStyle: true };
    if (!commands.syncExecuteCommand(SetRangeValuesMutation.id, params, { [committedCellOption]: true })) return false;
  }
  return true;
}
