'use client';

import { Ellipsis, RotateCcw, Trash2 } from 'lucide-react';
import type { WorkbookSummary } from '@/lib/workbook-contract';
import { closeDisclosureMenuFromTrigger, handleDisclosureMenuKeyDown } from './workbook-ui-interactions';

const actionButton = 'flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-ink-deep hover:bg-primary/8 focus-visible:outline-2 focus-visible:outline-primary';

export default function WorkbookListActions({ workbook, inRecycleBin, canRename, canChangeRecycleState, openUp = false, onRename, onChangeRecycleState }: {
  workbook: Pick<WorkbookSummary, 'id' | 'name'>;
  inRecycleBin: boolean;
  canRename: boolean;
  canChangeRecycleState: boolean;
  openUp?: boolean;
  onRename(): void;
  onChangeRecycleState(): void;
}) {
  if (inRecycleBin && !canChangeRecycleState) return null;

  return (
    <details data-workbook-list-menu className="relative shrink-0" onKeyDown={handleDisclosureMenuKeyDown}>
      <summary className="inline-flex h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-md text-ink hover:bg-primary/8 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden"
        aria-label={`${workbook.name} 更多操作`} title="更多工作簿操作">
        <Ellipsis className="h-5 w-5" aria-hidden="true" />
      </summary>
      <div className={`absolute right-0 z-30 max-h-[min(70dvh,24rem)] w-max max-w-[min(16rem,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-line bg-white p-1.5 shadow-lg ${openUp ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
        {!inRecycleBin && <a href={`/data?workbook=${encodeURIComponent(workbook.id)}`} target="_blank" rel="noopener noreferrer"
          className={`${actionButton} no-underline`} onClick={event => closeDisclosureMenuFromTrigger(event.currentTarget)}>
          在新标签页打开
        </a>}
        {!inRecycleBin && canRename && <button type="button" className={actionButton} onClick={event => {
          closeDisclosureMenuFromTrigger(event.currentTarget);
          onRename();
        }}>重命名</button>}
        {canChangeRecycleState && <button type="button" className={actionButton} onClick={event => {
          closeDisclosureMenuFromTrigger(event.currentTarget);
          onChangeRecycleState();
        }}>
          {inRecycleBin ? <RotateCcw className="h-4 w-4" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
          {inRecycleBin ? '恢复' : '回收'}
        </button>}
      </div>
    </details>
  );
}
