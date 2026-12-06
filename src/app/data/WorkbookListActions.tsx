'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Ellipsis, RotateCcw, Trash2 } from 'lucide-react';
import type { WorkbookSummary } from '@/lib/workbook-contract';
import { closeDisclosureMenuFromTrigger, handleDisclosureMenuKeyDown, planDisclosureMenuPlacement } from './workbook-ui-interactions';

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
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [placement, setPlacement] = useState<ReturnType<typeof planDisclosureMenuPlacement> | null>(null);
  const updatePlacement = useCallback(() => {
    const details = detailsRef.current;
    const menu = menuRef.current;
    const summary = details?.querySelector('summary');
    if (!details?.open || !menu || !summary) return;

    let boundaryTop = 0;
    let boundaryBottom = window.innerHeight;
    for (let ancestor = details.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (!/(auto|scroll|hidden|clip)/.test(window.getComputedStyle(ancestor).overflowY)) continue;
      const bounds = ancestor.getBoundingClientRect();
      boundaryTop = Math.max(boundaryTop, bounds.top);
      boundaryBottom = Math.min(boundaryBottom, bounds.bottom);
    }
    const trigger = summary.getBoundingClientRect();
    const next = planDisclosureMenuPlacement({
      triggerTop: trigger.top,
      triggerBottom: trigger.bottom,
      boundaryTop,
      boundaryBottom,
      menuHeight: menu.scrollHeight,
      heightLimit: Math.min(window.innerHeight * 0.7, 384),
    });
    setPlacement(current => current?.direction === next.direction && current.maxHeight === next.maxHeight ? current : next);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    return () => {
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
    };
  }, [menuOpen, updatePlacement]);

  if (inRecycleBin && !canChangeRecycleState) return null;

  const shouldOpenUp = placement ? placement.direction === 'up' : openUp;

  return (
    <details ref={detailsRef} data-workbook-list-menu className="relative shrink-0" onKeyDown={handleDisclosureMenuKeyDown}
      onToggle={event => { setMenuOpen(event.currentTarget.open); if (event.currentTarget.open) updatePlacement(); }}>
      <summary className="inline-flex h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-md text-ink hover:bg-primary/8 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden"
        aria-label={`${workbook.name} 更多操作`} title="更多工作簿操作">
        <Ellipsis className="h-5 w-5" aria-hidden="true" />
      </summary>
      <div ref={menuRef} style={placement ? { maxHeight: placement.maxHeight } : undefined}
        className={`absolute right-0 z-30 max-h-[min(70dvh,24rem)] w-max max-w-[min(16rem,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-line bg-white p-1.5 shadow-lg ${shouldOpenUp ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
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
