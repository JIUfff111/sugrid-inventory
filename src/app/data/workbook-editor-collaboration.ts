import { ObjectMatrix, Tools, type ICellData, type ICommandService, type Workbook } from '@univerjs/core';
import { getCellValue, SetRangeValuesMutation, type ISetRangeValuesMutationParams } from '@univerjs/sheets';
import type { WorkbookCellChange } from './workbook-cell-client';

export const committedCellOption = 'sugridCommittedWorkbookCell';

const metadataFields = ['p', 'f', 'ft', 'fd', 'ref', 'xf', 'si', 'custom'] as const;

export function replacementCell(cell: WorkbookCellChange['cell']): ICellData | null {
  if (!cell) return null;
  // The Univer mutation merges patches. Null fields explicitly remove previous
  // content (including rich text and formula metadata) on an authoritative update.
  return {
    p: null, s: null, v: null, t: null, f: null,
    ft: null, fd: null, ref: null, xf: null, si: null, custom: null,
    ...cell,
  } as ICellData;
}

function matchesCommittedCell(workbook: Workbook, actual: ICellData | null, expected: ICellData | null): boolean {
  // Univer stores boolean cell values as 0 or 1 and resolves style objects to IDs.
  const value = expected ? getCellValue(expected.t, expected) ?? null : null;
  const type = value == null ? null : expected?.t ?? undefined;
  const styles = workbook.getStyles();
  return (actual?.v ?? null) === value
    && (type === undefined || (actual?.t ?? null) === type)
    && Tools.diffValue(styles.getStyleByCell(actual) || null, styles.getStyleByCell(expected) || null)
    && metadataFields.every(field => Tools.diffValue(actual?.[field] ?? null, expected?.[field] ?? null));
}

export function applyCommittedCells(commands: ICommandService, workbook: Workbook, changes: readonly WorkbookCellChange[]): boolean {
  const batches = new Map<string, NonNullable<ISetRangeValuesMutationParams['cellValue']>>();
  // Validate the complete response first. If a structure change made a target
  // invalid, the caller can reload without applying just the first part.
  for (const change of changes) {
    const { sheetId, row, col, cell } = change;
    const sheet = workbook.getSheetBySheetId(sheetId);
    if (!sheet || !Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0
      || row >= sheet.getMaxRows() || col >= sheet.getMaxColumns()) return false;
    let batch = batches.get(sheetId);
    if (!batch) {
      batch = {};
      batches.set(sheetId, batch);
    }
    let replacement = cell;
    if (change.contentOnly) {
      const style = sheet.getCellRaw(row, col)?.s;
      if (cell || style) replacement = { ...cell, s: style ?? null };
    }
    (batch[row] ??= {})[col] = replacementCell(replacement);
  }
  for (const [subUnitId, cellValue] of batches) {
    const params: ISetRangeValuesMutationParams = { unitId: workbook.getUnitId(), subUnitId, cellValue, isOverrideStyle: true };
    try {
      if (commands.syncExecuteCommand(SetRangeValuesMutation.id, params, { [committedCellOption]: true, fromCollab: true }) === true) continue;
    } catch { /* A render listener can fail after the mutation has updated the model. */ }
    const sheet = workbook.getSheetBySheetId(subUnitId);
    if (!sheet) return false;
    let applied = true;
    new ObjectMatrix(cellValue).forValue((row, col, cell) => {
      if (!matchesCommittedCell(workbook, sheet.getCellRaw(row, col) ?? null, cell ?? null)) {
        applied = false;
        return false;
      }
    });
    if (!applied) return false;
  }
  return true;
}
