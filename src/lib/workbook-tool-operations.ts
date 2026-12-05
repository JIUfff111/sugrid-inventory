import type { ICellData, ICommandService, IRange, Workbook } from '@univerjs/core';
import type { ISetRangeValuesMutationParams } from '@univerjs/sheets';
import type { WorkbookToolMutation } from './workbook-contract';
import { mapWorkbookToolIndex, workbookToolAxisChanges, type WorkbookToolAxisChange } from './workbook-tool-coordinates';

export { workbookToolAxisChanges, type WorkbookToolAxisChange } from './workbook-tool-coordinates';

export const workbookToolStyleId = 'workbook.tool.style';
const rangeValuesId = 'sheet.mutation.set-range-values';
const rowLimit = 50_000;
const columnLimit = 512;
const cellLimit = 150_000;
const mutationLimit = 512;
const styleKeys = new Set([
  'ff', 'eastAsiaFontFamily', 'fs', 'it', 'bl', 'ul', 'bbl', 'st', 'ol', 'bg', 'bd', 'cl',
  'va', 'n', 'stf', 'tr', 'td', 'ht', 'vt', 'tb', 'pd',
]);
const cellKeys = new Set(['s', 'v', 't', 'p', 'f', 'ft', 'fd', 'ref', 'xf', 'si', 'custom']);
const invalidKeys = new Set(['__proto__', 'prototype', 'constructor']);
const dimensions = {
  'sheet.mutation.set-worksheet-row-height': { key: 'rowHeight', axis: 'row' },
  'sheet.mutation.set-worksheet-row-is-auto-height': { key: 'autoHeightInfo', axis: 'row' },
  'sheet.mutation.set-worksheet-col-width': { key: 'colWidth', axis: 'col' },
} as const;
const rangeMutations = new Set([
  'sheet.mutation.add-worksheet-merge', 'sheet.mutation.remove-worksheet-merge',
  'sheet.mutation.set-row-visible', 'sheet.mutation.set-row-hidden',
  'sheet.mutation.set-col-visible', 'sheet.mutation.set-col-hidden', 'sheet.mutation.remove.numfmt',
]);
const derivedMutations = new Set([
  'sheet.mutation.empty', 'sheet.mutation.re-calc-filter', 'sheet.mutation.mark-dirty-filter-change',
  'sheet.mutation.copy-worksheet-end',
]);
const structuralIds = new Set([
  'sheet.mutation.insert-row', 'sheet.mutation.insert-col', 'sheet.mutation.remove-rows', 'sheet.mutation.remove-col',
]);
const conditionalRuleMutations = new Set(['sheet.mutation.add-conditional-rule', 'sheet.mutation.set-conditional-rule']);
const filterRangeId = 'sheet.mutation.set-filter-range';
const filterCriteriaId = 'sheet.mutation.set-filter-criteria';
const numfmtId = 'sheet.mutation.set.numfmt';
const rowAutoHeightId = 'sheet.mutation.set-worksheet-row-auto-height';
const rowDataId = 'sheet.mutation.set-row-data';
const columnDataId = 'sheet.mutation.set-col-data';
const columnCountId = 'sheet.mutation.set-worksheet-column-count';
const rowCountId = 'sheet.mutation.set-worksheet-row-count';
const reorderId = 'sheet.mutation.reorder-range';
const dataMutations = new Set([rangeValuesId, reorderId]);
const frozenId = 'sheet.mutation.set-frozen';

type RecordValue = Record<string, unknown>;
type Axis = WorkbookToolAxisChange['axis'];
type Style = RecordValue | string | null;
type StyleRect = { range: IRange; style: Style };
type CellMatrix = Record<number, Record<number, ICellData | null>>;
type ApplyStyleRange = (params: ISetRangeValuesMutationParams, range: IRange) => boolean;

export function workbookToolContentSheets(mutations: readonly WorkbookToolMutation[]): string[] {
  return [...new Set(mutations.filter(mutation => dataMutations.has(mutation.id))
    .map(mutation => mutation.params.subUnitId as string))];
}

function record(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function coordinate(value: unknown, limit: number): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) < limit;
}

function numericKey(key: string, limit: number) {
  return /^(0|[1-9][0-9]*)$/u.test(key) && coordinate(Number(key), limit);
}

function text(value: unknown, max = 200): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !invalidKeys.has(value);
}

function size(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100_000;
}

function bit(value: unknown): boolean {
  return value === 0 || value === 1;
}

function safeJson(value: unknown, depth = 0): boolean {
  if (depth > 30) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => safeJson(item, depth + 1));
  return record(value) && Object.entries(value).every(([key, item]) => !invalidKeys.has(key) && safeJson(item, depth + 1));
}

function keysOnly(value: RecordValue, allowed: readonly string[]) {
  return Object.keys(value).every(key => key === 'subUnitId' || allowed.includes(key));
}

function range(value: unknown): value is IRange & RecordValue {
  return record(value)
    && coordinate(value.startRow, rowLimit) && coordinate(value.endRow, rowLimit) && value.startRow <= value.endRow
    && coordinate(value.startColumn, columnLimit) && coordinate(value.endColumn, columnLimit) && value.startColumn <= value.endColumn
    && (value.rangeType === undefined || coordinate(value.rangeType, 4));
}

function ranges(value: unknown): value is IRange[] {
  return Array.isArray(value) && value.length <= cellLimit && value.every(range);
}

function indexed(value: unknown, limit: number, predicate: (entry: unknown) => boolean): boolean {
  return (record(value) || Array.isArray(value))
    && Object.entries(value).every(([key, entry]) => numericKey(key, limit) && predicate(entry));
}

function style(value: unknown): value is Style {
  return value === null || text(value) || (record(value) && Object.keys(value).every(key => styleKeys.has(key)));
}

function cell(value: unknown): boolean {
  return value === null || (record(value)
    && Object.keys(value).every(key => cellKeys.has(key))
    && (value.s === undefined || style(value.s))
    && (value.v === undefined || value.v === null || ['string', 'number', 'boolean'].includes(typeof value.v))
    && (value.t === undefined || value.t === null || coordinate(value.t, 6))
    && (value.f === undefined || value.f === null || typeof value.f === 'string')
    && (value.p === undefined || value.p === null || record(value.p)));
}

function styleRects(value: unknown): value is StyleRect[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > cellLimit) return false;
  let cells = 0;
  return value.every(item => record(item) && range(item.range) && style(item.style)
    && (cells += (item.range.endRow - item.range.startRow + 1) * (item.range.endColumn - item.range.startColumn + 1)) <= cellLimit);
}

function dimensionData(value: unknown, axis: Axis): boolean {
  if (value === null) return true;
  const sizes = axis === 'row' ? ['h', 'ah'] : ['w'];
  return record(value) && Object.entries(value).every(([key, item]) => {
    if (sizes.includes(key)) return item === null || size(item);
    if (key === 'hd' || (key === 'ia' && axis === 'row')) return item === null || bit(item);
    if (key === 's') return style(item);
    return key === 'custom';
  });
}

function isCellMatrix(value: unknown): value is CellMatrix {
  let cells = 0;
  return record(value) && indexed(value, rowLimit, row => record(row) && indexed(row, columnLimit, entry => ++cells <= cellLimit && cell(entry)));
}

function validMutation(id: string, params: RecordValue): boolean {
  if (!text(params.subUnitId) || !safeJson(params)) return false;
  if (id === workbookToolStyleId) {
    return keysOnly(params, ['rects', 'override']) && styleRects(params.rects) && (params.override === undefined || params.override === true);
  }
  if (id === rangeValuesId) {
    return keysOnly(params, ['cellValue', 'isOverrideStyle']) && isCellMatrix(params.cellValue)
      && (params.isOverrideStyle === undefined || typeof params.isOverrideStyle === 'boolean');
  }
  if (structuralIds.has(id)) {
    const row = id.endsWith('-row') || id.endsWith('-rows');
    const info = row ? 'rowInfo' : 'colInfo';
    if (!keysOnly(params, id.includes('.insert-') ? ['range', info] : ['range']) || !range(params.range)) return false;
    const count = row ? params.range.endRow - params.range.startRow + 1 : params.range.endColumn - params.range.startColumn + 1;
    return params[info] === undefined || indexed(params[info], count, item => dimensionData(item, row ? 'row' : 'col'));
  }
  if (Object.hasOwn(dimensions, id)) {
    const { key, axis } = dimensions[id as keyof typeof dimensions];
    const validate = key === 'autoHeightInfo' ? bit : size;
    return keysOnly(params, ['ranges', key]) && ranges(params.ranges)
      && (validate(params[key]) || indexed(params[key], axis === 'row' ? rowLimit : columnLimit, entry => entry === null || validate(entry)));
  }
  if (rangeMutations.has(id)) return keysOnly(params, ['ranges']) && ranges(params.ranges);
  switch (id) {
    case rowAutoHeightId:
      return keysOnly(params, ['rowsAutoHeightInfo']) && Array.isArray(params.rowsAutoHeightInfo)
        && params.rowsAutoHeightInfo.length <= rowLimit && params.rowsAutoHeightInfo.every(item => record(item)
          && coordinate(item.row, rowLimit) && (item.autoHeight == null || size(item.autoHeight)));
    case rowDataId:
      return keysOnly(params, ['rowData']) && indexed(params.rowData, rowLimit, item => dimensionData(item, 'row'));
    case columnDataId:
      return keysOnly(params, ['columnData']) && indexed(params.columnData, columnLimit, item => dimensionData(item, 'col'));
    case rowCountId:
      return keysOnly(params, ['rowCount']) && coordinate(params.rowCount, rowLimit + 1) && params.rowCount > 0;
    case columnCountId:
      return keysOnly(params, ['columnCount']) && coordinate(params.columnCount, columnLimit + 1) && params.columnCount > 0;
    case reorderId:
      return keysOnly(params, ['range', 'order']) && range(params.range)
        && indexed(params.order, rowLimit, entry => coordinate(entry, rowLimit));
    case numfmtId:
      return keysOnly(params, ['values', 'refMap']) && record(params.values) && record(params.refMap)
        && Object.entries(params.values).every(([key, item]) => {
          const ref = (params.refMap as RecordValue)[key];
          return record(item) && ranges(item.ranges) && record(ref) && text(ref.pattern, 4000);
        });
    case filterRangeId:
      return keysOnly(params, ['range', 'filteredOutRows']) && range(params.range) && filteredRows(params.filteredOutRows);
    case filterCriteriaId:
      return keysOnly(params, ['col', 'criteria', 'reCalc', 'filteredOutRows']) && coordinate(params.col, columnLimit)
        && (params.criteria === null || record(params.criteria)) && (params.reCalc === undefined || typeof params.reCalc === 'boolean')
        && filteredRows(params.filteredOutRows);
    case 'sheet.mutation.remove-filter':
      return keysOnly(params, []);
    case 'sheet.mutation.delete-conditional-rule':
      return keysOnly(params, ['cfId']) && text(params.cfId);
    case 'sheet.mutation.add-conditional-rule':
    case 'sheet.mutation.set-conditional-rule':
      return keysOnly(params, ['cfId', 'rule']) && (params.cfId === undefined || text(params.cfId))
        && record(params.rule) && text(params.rule.cfId) && ranges(params.rule.ranges) && record(params.rule.rule);
    case 'sheet.mutation.move-conditional-rule':
      return keysOnly(params, ['start', 'end']) && [params.start, params.end].every(value => record(value)
        && text(value.id) && (value.type === 'before' || value.type === 'after' || value.type === 'self'));
    case frozenId:
      return keysOnly(params, ['startRow', 'startColumn', 'ySplit', 'xSplit', 'resetScroll'])
        && (params.startRow === -1 || coordinate(params.startRow, rowLimit))
        && (params.startColumn === -1 || coordinate(params.startColumn, columnLimit))
        && coordinate(params.ySplit, rowLimit) && coordinate(params.xSplit, columnLimit)
        && (params.resetScroll === undefined || typeof params.resetScroll === 'boolean');
    case 'sheet.mutation.set-worksheet-name':
      return keysOnly(params, ['name']) && text(params.name, 100);
    case 'sheet.mutation.set-tab-color':
      return keysOnly(params, ['color']) && (params.color === undefined || params.color === null || typeof params.color === 'string');
    case 'sheet.mutation.toggle-gridlines':
      return keysOnly(params, ['showGridlines']) && (bit(params.showGridlines) || typeof params.showGridlines === 'boolean');
    case 'sheet.mutation.set-gridlines-color':
      return keysOnly(params, ['color']) && (params.color === null || typeof params.color === 'string');
    default:
      return false;
  }
}

function filteredRows(value: unknown) {
  return value === undefined || Array.isArray(value) && value.length <= rowLimit && value.every(item => coordinate(item, rowLimit));
}

export function parseWorkbookToolMutations(value: unknown): WorkbookToolMutation[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > mutationLimit) return null;
  const output: WorkbookToolMutation[] = [];
  for (const item of value) {
    if (!record(item) || !text(item.id) || !record(item.params) || !validMutation(item.id, item.params)) return null;
    output.push({ id: item.id, params: item.params });
  }
  return output;
}

function runsToRects(matrix: CellMatrix): StyleRect[] | null {
  const rects: StyleRect[] = [];
  let prior = new Map<string, StyleRect>();
  for (const [rowKey, cells] of Object.entries(matrix)) {
    const row = Number(rowKey);
    const next = new Map<string, StyleRect>();
    let run: { start: number; end: number; style: Style; value: string } | undefined;
    const append = () => {
      if (!run) return;
      const key = JSON.stringify([run.start, run.end, run.value]);
      const existing = prior.get(key);
      if (existing && existing.range.endRow + 1 === row) {
        existing.range.endRow = row;
        next.set(key, existing);
      } else {
        const rect = { range: { startRow: row, endRow: row, startColumn: run.start, endColumn: run.end }, style: run.style };
        rects.push(rect);
        next.set(key, rect);
      }
    };
    for (const [colKey, entry] of Object.entries(cells)) {
      if (!entry || !Object.hasOwn(entry, 's') || Object.keys(entry).length !== 1 || !style(entry.s)) return null;
      const col = Number(colKey);
      const value = JSON.stringify(entry.s);
      if (run?.value === value && run.end + 1 === col) {
        run.end = col;
      } else {
        append();
        run = { start: col, end: col, style: entry.s, value };
      }
    }
    append();
    prior = next;
  }
  return rects;
}

/** Convert Univer's concrete mutation to the wire format, before the editor moves the selection. */
export function captureWorkbookToolMutation(id: string, native: unknown): WorkbookToolMutation[] | null {
  if (derivedMutations.has(id)) return [];
  if (!record(native)) return null;
  if (id === rangeValuesId && native.sourceFormulaData) return [];
  const params: RecordValue = {};
  for (const [key, value] of Object.entries(native)) {
    if (key === 'unitId' || key === 'trigger' || value === undefined) continue;
    if (invalidKeys.has(key)) return null;
    params[key] = value;
  }
  if (id === frozenId) delete params.resetScroll;
  if (id === rangeValuesId && isCellMatrix(params.cellValue)) {
    const rects = runsToRects(params.cellValue);
    if (rects) {
      if (!rects.length) return [];
      return parseWorkbookToolMutations([{
        id: workbookToolStyleId,
        params: { subUnitId: params.subUnitId, rects, ...(params.isOverrideStyle ? { override: true } : {}) },
      }]);
    }
  }
  // Some dimension undos carry explicit undefined properties, which JSON cannot preserve.
  // Canonicalize native payloads once here to match transport and replay semantics.
  try {
    const canonical = JSON.parse(JSON.stringify(params)) as RecordValue;
    return parseWorkbookToolMutations([{ id, params: canonical }]);
  } catch {
    return null;
  }
}

function inGrid(value: IRange, rows: number, cols: number) {
  return value.endRow < rows && value.endColumn < cols;
}

function mutationFitsGrid(mutation: WorkbookToolMutation, rows: number, cols: number) {
  const { id, params } = mutation;
  const [change] = workbookToolAxisChanges([mutation]);
  if (change) {
    const count = change.axis === 'row' ? rows : cols;
    const limit = change.axis === 'row' ? rowLimit : columnLimit;
    return change.insert ? change.start <= count && count + change.count <= limit
      : change.start + change.count <= count && change.count < count;
  }
  if (id === workbookToolStyleId) {
    return (params.rects as StyleRect[]).every(item => inGrid(item.range, rows, cols));
  }
  if (id === rangeValuesId) {
    return Object.entries(params.cellValue as CellMatrix).every(([row, values]) => Number(row) < rows
      && Object.keys(values).every(col => Number(col) < cols));
  }
  if (id === rowAutoHeightId) return (params.rowsAutoHeightInfo as { row: number }[]).every(item => item.row < rows);
  if (id === rowDataId || id === columnDataId) {
    const row = id === rowDataId;
    return Object.keys(params[row ? 'rowData' : 'columnData'] as object).every(index => Number(index) < (row ? rows : cols));
  }
  if (conditionalRuleMutations.has(id)) {
    return ((params.rule as RecordValue).ranges as IRange[]).every(item => inGrid(item, rows, cols));
  }
  if (id === numfmtId) {
    return Object.values(params.values as Record<string, { ranges: IRange[] }>)
      .every(({ ranges: targets }) => targets.every(item => inGrid(item, rows, cols)));
  }
  if (id === filterCriteriaId) return Number(params.col) < cols;
  if (id === reorderId && !Object.values(params.order as object).every(index => Number(index) < rows)) return false;
  if (range(params.range) && !inGrid(params.range, rows, cols)) return false;
  if (ranges(params.ranges)) return params.ranges.every(item => inGrid(item, rows, cols));
  return true;
}

export function applyWorkbookToolMutations(
  commands: ICommandService, workbook: Workbook, mutations: readonly WorkbookToolMutation[], applyStyleRange?: ApplyStyleRange,
): boolean {
  if (!mutations.length) return true;
  const validated = parseWorkbookToolMutations(mutations);
  if (!validated) return false;
  const grid = new Map<string, { rows: number; cols: number }>();
  // Preflight target bounds for the whole batch, including the grid after each insert/delete.
  for (const mutation of validated) {
    const sheetId = mutation.params.subUnitId as string;
    const sheet = workbook.getSheetBySheetId(sheetId);
    if (!sheet) return false;
    const bounds = grid.get(sheetId) ?? { rows: sheet.getMaxRows(), cols: sheet.getMaxColumns() };
    if (!mutationFitsGrid(mutation, bounds.rows, bounds.cols)) return false;
    const [change] = workbookToolAxisChanges([mutation]);
    if (change) {
      const key = change.axis === 'row' ? 'rows' : 'cols';
      bounds[key] += change.insert ? change.count : -change.count;
    }
    if (mutation.id === rowCountId) bounds.rows = Number(mutation.params.rowCount);
    if (mutation.id === columnCountId) bounds.cols = Number(mutation.params.columnCount);
    grid.set(sheetId, bounds);
  }
  for (const mutation of validated) {
    const { id, params } = mutation;
    const unitId = workbook.getUnitId();
    const options = { fromCollab: true, sugridCommittedWorkbookCell: true };
    try {
      if (id === workbookToolStyleId) {
        for (const { range: target, style: patch } of params.rects as StyleRect[]) {
          const cellValue: CellMatrix = {};
          for (let row = target.startRow; row <= target.endRow; row++) {
            const cells = cellValue[row] = {} as CellMatrix[number];
            for (let col = target.startColumn; col <= target.endColumn; col++) cells[col] = { s: patch as ICellData['s'] };
          }
          const native: ISetRangeValuesMutationParams = {
            subUnitId: params.subUnitId as string, unitId, cellValue, isOverrideStyle: params.override === true,
          };
          const applied = applyStyleRange ? applyStyleRange(native, target) : commands.syncExecuteCommand(rangeValuesId, native, options);
          if (applied !== true) return false;
        }
      } else if (commands.syncExecuteCommand(id, { ...structuredClone(params), unitId }, options) === false) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/** Split a rectangle at an insertion so its style stays on the originally selected cells. */
function shiftRange(target: IRange, change: WorkbookToolAxisChange): IRange[] {
  const startKey = change.axis === 'row' ? 'startRow' : 'startColumn';
  const endKey = change.axis === 'row' ? 'endRow' : 'endColumn';
  const first = target[startKey], last = target[endKey], at = change.start;
  if (last < at) return [target];
  if (change.insert && first < at) {
    return [{ ...target, [endKey]: at - 1 }, { ...target, [startKey]: at + change.count, [endKey]: last + change.count }];
  }
  const start = mapWorkbookToolIndex(first, change), end = mapWorkbookToolIndex(last, change);
  if (change.insert || first >= at + change.count) return [{ ...target, [startKey]: start, [endKey]: end }];
  if (start === null && end === null) return [];
  return [{ ...target, [startKey]: start ?? at, [endKey]: end ?? at - 1 }];
}

function shiftIndexed<T>(value: Record<string, T>, change: WorkbookToolAxisChange): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [key, item] of Object.entries(value)) {
    const target = mapWorkbookToolIndex(Number(key), change);
    if (target !== null) result[target] = item;
  }
  return result;
}

function rebaseMutation(mutation: WorkbookToolMutation, change: WorkbookToolAxisChange): WorkbookToolMutation | null {
  const { id, params } = mutation;
  if (params.subUnitId !== change.sheetId) return mutation;
  const [localAxis] = workbookToolAxisChanges([mutation]);
  if (localAxis) {
    if (localAxis.axis !== change.axis) return mutation;
    const target = params.range as IRange;
    if (localAxis.insert) {
      const start = mapWorkbookToolIndex(localAxis.start, change) ?? change.start;
      const span = change.axis === 'row' ? { startRow: start, endRow: start + localAxis.count - 1 }
        : { startColumn: start, endColumn: start + localAxis.count - 1 };
      return { id, params: { ...params, range: { ...target, ...span } } };
    }
    const targets = shiftRange(target, change);
    // A stale two-part deletion must preserve the other editor's newly inserted rows/columns.
    // Its companion reference mutations are expressed in the same original coordinate space.
    if (targets.length !== 1) return null;
    return { id, params: { ...params, range: targets[0] } };
  }
  if (id === workbookToolStyleId) {
    const rects = (params.rects as StyleRect[]).flatMap(rect => shiftRange(rect.range, change).map(target => ({ ...rect, range: target })));
    return { id, params: { ...params, rects } };
  }
  if (id === rangeValuesId) {
    const values = params.cellValue as CellMatrix;
    const cellValue = change.axis === 'row' ? shiftIndexed(values, change)
      : Object.fromEntries(Object.entries(values).map(([row, cells]) => [row, shiftIndexed(cells, change)]));
    return { id, params: { ...params, cellValue } };
  }
  if (Object.hasOwn(dimensions, id)) {
    const { key, axis } = dimensions[id as keyof typeof dimensions];
    if (axis !== change.axis) return mutation;
    const value = params[key];
    return { id, params: { ...params, ranges: (params.ranges as IRange[]).flatMap(target => shiftRange(target, change)),
      [key]: typeof value === 'number' ? value : shiftIndexed(value as Record<string, unknown>, change) } };
  }
  if (id === rowAutoHeightId) {
    if (change.axis === 'col') return mutation;
    const rowsAutoHeightInfo = (params.rowsAutoHeightInfo as { row: number }[]).flatMap(item => {
      const row = mapWorkbookToolIndex(item.row, change);
      return row === null ? [] : [{ ...item, row }];
    });
    return { id, params: { ...params, rowsAutoHeightInfo } };
  }
  if (id === rowDataId || id === columnDataId) {
    const key = id === rowDataId ? 'rowData' : 'columnData';
    if ((id === rowDataId) !== (change.axis === 'row')) return mutation;
    return { id, params: { ...params, [key]: shiftIndexed(params[key] as Record<string, unknown>, change) } };
  }
  // Rule formulas, sort permutations, merges and filter criteria depend on their original range.
  // Reject a stale write on this sheet when those dependencies cannot be transformed precisely.
  if (range(params.range) || ranges(params.ranges) || conditionalRuleMutations.has(id)
    || [filterCriteriaId, numfmtId, rowCountId, columnCountId, frozenId].includes(id)) return null;
  return mutation;
}

export function rebaseWorkbookToolMutations(
  mutations: readonly WorkbookToolMutation[], intervening: readonly WorkbookToolMutation[],
): WorkbookToolMutation[] | null {
  let result = [...mutations];
  for (const change of workbookToolAxisChanges(intervening)) {
    // Companion mutations in a structural command can contain coordinates after its own edit.
    // Rebasing them separately can move a restored row or a formula to the wrong cell.
    const local = workbookToolAxisChanges(result).filter(axis => axis.sheetId === change.sheetId);
    if (local.length && result.filter(mutation => mutation.params.subUnitId === change.sheetId).length > 1) return null;
    const rebased: WorkbookToolMutation[] = [];
    for (const mutation of result) {
      const next = rebaseMutation(mutation, change);
      if (!next) return null;
      if (next.id === workbookToolStyleId && Array.isArray(next.params.rects) && !next.params.rects.length) continue;
      rebased.push(next);
    }
    result = rebased;
  }
  return result.length ? parseWorkbookToolMutations(result) : [];
}
