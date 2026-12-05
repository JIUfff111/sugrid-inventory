import type { Injector, IRange, Workbook } from '@univerjs/core';
import { SHEET_VIEWPORT_KEY, type IRender, type IRenderManagerService, type SpreadsheetSkeleton } from '@univerjs/engine-render';
import { SetRangeValuesMutation, type ISetRangeValuesMutationParams } from '@univerjs/sheets';
import { SheetSkeletonManagerService } from '@univerjs/sheets-ui';

const cellViewports = new Set<string>([
  SHEET_VIEWPORT_KEY.VIEW_MAIN, SHEET_VIEWPORT_KEY.VIEW_MAIN_LEFT,
  SHEET_VIEWPORT_KEY.VIEW_MAIN_TOP, SHEET_VIEWPORT_KEY.VIEW_MAIN_LEFT_TOP,
]);

function invalidateStyleRange(render: IRender, skeleton: SpreadsheetSkeleton, range: IRange, active: boolean) {
  const target = skeleton.expandRangeByMerge(range);
  skeleton.resetRangeCache([target]);
  if (!active) return;

  const { rowHeightAccumulation, columnWidthAccumulation, rowHeaderWidth, columnHeaderHeight } = skeleton;
  const left = target.startColumn === 0 ? 0 : columnWidthAccumulation[target.startColumn - 1] + rowHeaderWidth;
  const right = columnWidthAccumulation[target.endColumn] + rowHeaderWidth;
  const top = target.startRow === 0 ? 0 : rowHeightAccumulation[target.startRow - 1] + columnHeaderHeight;
  const bottom = rowHeightAccumulation[target.endRow] + columnHeaderHeight;

  let needsRender = false;
  for (const viewport of render.scene.getViewports()) {
    if (!viewport.isActive || !cellViewports.has(viewport.viewportKey)) continue;
    const cached = viewport.cacheBound;
    if (cached && (cached.right < left || cached.left > right || cached.bottom < top || cached.top > bottom)) continue;
    viewport.markDirty();
    needsRender = true;
  }
  // Spreadsheet.makeDirty marks all four cell viewports. Each targeted viewport
  // already carries its own dirty flag and the scene can reuse the others.
  if (needsRender) render.scene.makeDirty();
}

export function createWorkbookStyleReplayer(injector: Injector, renders: IRenderManagerService, workbook: Workbook) {
  return (params: ISetRangeValuesMutationParams, range: IRange): boolean => {
    // Style patches contain only s. Invoke the model mutation directly so value,
    // formula, and filter listeners do not handle an unchanged cell value.
    if (injector.invoke(SetRangeValuesMutation.handler, params) !== true) return false;
    let render: IRender | undefined;
    let skeleton: SpreadsheetSkeleton | undefined;
    const active = workbook.getActiveSheet()?.getSheetId() === params.subUnitId;
    try {
      render = renders.getRenderUnitById(params.unitId) ?? undefined;
      skeleton = render?.with(SheetSkeletonManagerService).getSkeleton(params.subUnitId) ?? undefined;
      if (render && skeleton) invalidateStyleRange(render, skeleton, range, active);
    } catch {
      // The model already changed. Retrying a batch could apply earlier geometry twice.
      try {
        skeleton?.resetCache();
        if (active) {
          render?.mainComponent?.makeDirty();
          render?.scene.makeDirty();
        }
      } catch { /* A disposed render unit will build a new cache when available. */ }
    }
    return true;
  };
}
