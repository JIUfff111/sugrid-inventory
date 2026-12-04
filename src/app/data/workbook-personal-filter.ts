import { getDisplayValueFromCell, type Workbook, type Worksheet } from '@univerjs/core';
import { INTERCEPTOR_POINT, type SheetInterceptorService } from '@univerjs/sheets';

export type WorkbookPersonalFilter = {
  sheetId: string;
  /** Zero-based worksheet column. */
  column: number;
  query: string;
};

export type WorkbookPersonalFilterContext = {
  sheetId: string;
  sheetName: string;
  column: number;
  columnCount: number;
  filter: WorkbookPersonalFilter | null;
};

type AppliedFilter = { criteria: WorkbookPersonalFilter; hiddenRows: Set<number> };

const normalized = (value: string) => value.normalize('NFKC').toLowerCase();

function hiddenRowsFor(sheet: Worksheet, { column, query }: WorkbookPersonalFilter) {
  const hidden = new Set<number>();
  const { startRow, endRow } = sheet.getDataRealRange();
  const needle = normalized(query);
  // Keep the first populated row as the heading and leave unused rows available for entry.
  for (let row = Math.max(0, startRow) + 1; row <= Math.min(endRow, sheet.getMaxRows() - 1); row++) {
    const cell = sheet.getCell(row, column);
    if (!normalized(getDisplayValueFromCell(cell)).includes(needle)) hidden.add(row);
  }
  return hidden;
}

/** Combine with Univer's shared filter at the view layer. No sheet command, row data, or resource is written. */
export function attachPersonalWorkbookFilters(service: SheetInterceptorService, workbook: Workbook) {
  const filters = new Map<string, AppliedFilter>();
  const unitId = workbook.getUnitId();
  const subscription = service.intercept(INTERCEPTOR_POINT.ROW_FILTERED, {
    priority: 100,
    handler: (filtered, location, next) => {
      if (location.unitId === unitId && filters.get(location.subUnitId)?.hiddenRows.has(location.row)) return true;
      return next(filtered);
    },
  });

  return {
    get(sheetId: string) {
      return filters.get(sheetId)?.criteria ?? null;
    },
    set(sheetId: string, filter: WorkbookPersonalFilter | null): boolean {
      const sheet = workbook.getSheetBySheetId(sheetId);
      if (!sheet) return false;
      const query = filter?.query.trim();
      if (!filter || !query) {
        filters.delete(sheetId);
        return true;
      }
      if (filter.sheetId !== sheetId || !Number.isInteger(filter.column) || filter.column < 0 || filter.column >= sheet.getMaxColumns()) return false;
      const criteria = { ...filter, query };
      filters.set(sheetId, { criteria, hiddenRows: hiddenRowsFor(sheet, criteria) });
      return true;
    },
    recalculate(sheetId: string): boolean {
      const current = filters.get(sheetId);
      const sheet = workbook.getSheetBySheetId(sheetId);
      if (!current || !sheet) return false;
      if (current.criteria.column >= sheet.getMaxColumns()) {
        filters.delete(sheetId);
        return true;
      }
      const updated = hiddenRowsFor(sheet, current.criteria);
      if (updated.size === current.hiddenRows.size && [...updated].every(row => current.hiddenRows.has(row))) return false;
      current.hiddenRows = updated;
      return true;
    },
    dispose() {
      subscription.dispose();
      filters.clear();
    },
  };
}
