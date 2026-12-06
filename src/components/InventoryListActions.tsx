'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Columns3, FileDown, LayoutGrid, RefreshCw, Settings2, Table2, Wrench } from 'lucide-react';

interface InventoryListActionsProps {
  isAdmin: boolean;
  isViewer: boolean;
  viewMode: 'table' | 'cards';
  onViewModeChange: (mode: 'table' | 'cards') => void;
  tablePreferencesHydrated: boolean;
  onRegisterStatus: () => void;
  onManageStatus: () => void;
  onColumnSettings: () => void;
  onExport: () => void;
  onRefresh: () => void;
  loading: boolean;
}

export type InventoryMoreAction = 'manage-status' | 'columns' | 'export';

export function inventoryMoreActions(isAdmin: boolean, isViewer: boolean): InventoryMoreAction[] {
  return [
    ...(isAdmin ? ['manage-status' as const] : []),
    'columns',
    ...(!isViewer ? ['export' as const] : []),
  ];
}

export default function InventoryListActions({
  isAdmin, isViewer, viewMode, onViewModeChange, tablePreferencesHydrated,
  onRegisterStatus, onManageStatus, onColumnSettings, onExport, onRefresh, loading,
}: InventoryListActionsProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: globalThis.PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  const runAction = (action: () => void) => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
    action();
  };
  const itemClass = 'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-ink-deep transition-colors hover:bg-primary/5 focus-visible:bg-primary/5';
  const actionDetails = {
    'manage-status': { label: '状态管理', Icon: Settings2, run: onManageStatus },
    columns: { label: '列设置', Icon: Columns3, run: onColumnSettings },
    export: { label: '导出结果', Icon: FileDown, run: onExport },
  };

  return <div role="group" aria-label="库存列表操作" className="flex flex-wrap items-center justify-end gap-2">
    <div role="group" aria-label="库存视图" className="flex items-center gap-1 rounded-lg border border-line/70 bg-white/50 p-1">
      <button type="button" onClick={() => onViewModeChange('table')} aria-label="表格视图" aria-pressed={viewMode === 'table'} className={`rounded-md p-1.5 transition-colors ${viewMode === 'table' ? 'bg-primary text-white' : 'text-ink-soft hover:bg-white'}`}><Table2 className="h-4 w-4" /></button>
      <button type="button" onClick={() => onViewModeChange('cards')} aria-label="卡片视图" aria-pressed={viewMode === 'cards'} className={`rounded-md p-1.5 transition-colors ${viewMode === 'cards' ? 'bg-primary text-white' : 'text-ink-soft hover:bg-white'}`}><LayoutGrid className="h-4 w-4" /></button>
    </div>
    {isAdmin && <button type="button" onClick={onRegisterStatus} className="btn-ghost inline-flex items-center gap-1.5"><Wrench className="h-4 w-4" />状态登记</button>}
    <div ref={menuRef} className="relative">
      <button ref={triggerRef} type="button" onClick={() => setOpen(current => !current)} aria-expanded={open} aria-controls="inventory-list-actions" className="btn-ghost inline-flex items-center gap-1.5">更多操作<ChevronDown className="h-3.5 w-3.5" /></button>
      {open && <div id="inventory-list-actions" role="group" aria-label="更多库存操作" className="absolute right-0 top-full z-40 mt-2 w-44 max-h-[min(70dvh,20rem)] overflow-y-auto rounded-xl border border-line bg-white p-1.5 shadow-xl">
        {inventoryMoreActions(isAdmin, isViewer).map(id => {
          const { label, Icon, run } = actionDetails[id];
          return <button key={id} type="button" onClick={() => runAction(run)} disabled={id === 'columns' && !tablePreferencesHydrated} className={`${itemClass} disabled:cursor-not-allowed disabled:opacity-50`}><Icon className="h-4 w-4 text-ink-soft" />{label}</button>;
        })}
      </div>}
    </div>
    <button type="button" onClick={onRefresh} disabled={loading} title="刷新库存" aria-label="刷新库存" className="rounded-lg p-2 text-ink-soft transition-colors hover:bg-white/70 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
  </div>;
}
