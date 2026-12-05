import type { WorkbookToolMutation } from './workbook-contract';

export type WorkbookToolAxisChange = {
  sheetId: string;
  axis: 'row' | 'col';
  start: number;
  count: number;
  insert: boolean;
};

const axisMutations = new Map<string, { axis: WorkbookToolAxisChange['axis']; insert: boolean }>([
  ['sheet.mutation.insert-row', { axis: 'row', insert: true }],
  ['sheet.mutation.insert-col', { axis: 'col', insert: true }],
  ['sheet.mutation.remove-rows', { axis: 'row', insert: false }],
  ['sheet.mutation.remove-col', { axis: 'col', insert: false }],
]);

export function workbookToolAxisChanges(mutations: readonly WorkbookToolMutation[]): WorkbookToolAxisChange[] {
  const changes: WorkbookToolAxisChange[] = [];
  for (const { id, params } of mutations) {
    const kind = axisMutations.get(id);
    if (!kind || typeof params.subUnitId !== 'string' || !params.range || typeof params.range !== 'object') continue;
    const range = params.range as Record<string, unknown>;
    const start = kind.axis === 'row' ? range.startRow : range.startColumn;
    const end = kind.axis === 'row' ? range.endRow : range.endColumn;
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) continue;
    changes.push({ sheetId: params.subUnitId, ...kind, start, count: end - start + 1 });
  }
  return changes;
}

export function mapWorkbookToolIndex(index: number, change: WorkbookToolAxisChange): number | null {
  if (index < change.start) return index;
  if (change.insert) return index + change.count;
  return index < change.start + change.count ? null : index - change.count;
}
