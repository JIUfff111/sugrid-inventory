'use client';

import { useEffect, useRef } from 'react';
import { ArrowLeft, Check, Clock3, Download, Ellipsis, ExternalLink, Funnel, History, LoaderCircle, LockKeyhole, Maximize2, Minimize2, PanelTopClose, PanelTopOpen, Save, Sheet } from 'lucide-react';
import { formatDisplayDateTime } from '@/lib/display-date-time';
import type { WorkbookLock, WorkbookSummary } from '@/lib/workbook-contract';

export type WorkbookSaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
type WorkbookCollaborator = { key: string; editorName: string; color: string; editing: boolean; sheetName?: string; address?: string };

const statusText: Record<WorkbookSaveStatus, string> = {
  saved: '已保存',
  dirty: '未保存',
  saving: '正在保存',
  error: '保存失败',
};
const iconButton = 'inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-ink hover:bg-primary/8 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-45';
const menuButton = 'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-ink-deep hover:bg-primary/8 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-45';

export function workbookLockText(lock: WorkbookLock): string {
  if (lock.owner === 'same-session') return '你在另一个标签页持有编辑权';
  if (lock.owner === 'same-account') return '你的账号在其他窗口或设备持有编辑权';
  return lock.editorName + ' 持有编辑权';
}

function CollaboratorAvatar({ cell }: { cell: WorkbookCollaborator }) {
  return <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
    style={{ backgroundColor: cell.color }}>{Array.from(cell.editorName.trim())[0] ?? '•'}</span>;
}

export default function WorkbookHeader({
  workbook, status, dirty, editing, canEdit = false, canDownload, busy, toolsVisible, fullscreen, newTabHref, newerVersion, reloadRequired, personalFilterCount = 0, collaborativeMode = false, collaborators = [],
  onBack, onSave, onReleaseEdit, onRefreshVersion, onPersonalFilter, onEnterExclusive, onToggleTools, onToggleFullscreen, onHistory, onExport, onOriginal,
}: {
  workbook: WorkbookSummary;
  status: WorkbookSaveStatus;
  dirty: boolean;
  editing: boolean;
  canEdit?: boolean;
  canDownload: boolean;
  busy: boolean;
  toolsVisible: boolean;
  fullscreen: boolean;
  newTabHref?: string;
  newerVersion?: boolean;
  reloadRequired?: boolean;
  personalFilterCount?: number;
  collaborativeMode?: boolean;
  collaborators?: readonly WorkbookCollaborator[];
  onBack(): void;
  onSave(): void;
  onReleaseEdit?(): void;
  onRefreshVersion?(): void;
  onPersonalFilter?(): void;
  onEnterExclusive?(): void;
  onToggleTools(): void;
  onToggleFullscreen?(): void;
  onHistory(): void;
  onExport(): void;
  onOriginal(): void;
}) {
  const options = useRef<HTMLDetailsElement>(null);
  const collaboratorsMenu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      for (const details of [options.current, collaboratorsMenu.current]) {
        if (details?.open && !details.contains(event.target)) details.open = false;
      }
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, []);

  const closeOptions = (action: () => void) => {
    if (options.current) options.current.open = false;
    trigger.current?.focus();
    action();
  };
  const lockText = !editing && workbook.lock ? workbookLockText(workbook.lock) : null;
  const readOnly = !editing && !canEdit && status === 'saved';
  const stateLabel = readOnly ? '只读' : collaborativeMode && status === 'saved' ? '协作编辑' : canEdit && status === 'saved' ? '可编辑' : statusText[status];
  const stateTitle = lockText ? stateLabel + ' · ' + lockText : stateLabel;
  const StatusIcon = readOnly ? LockKeyhole : status === 'saving' ? LoaderCircle : status === 'saved' ? Check : Clock3;
  const statusColor = readOnly ? 'text-ink-soft' : status === 'error' ? 'text-danger' : status === 'saved' ? 'text-success' : 'text-warn';
  const toolsLabel = editing ? (toolsVisible ? '收起表格工具栏' : '展开表格工具栏') : (toolsVisible ? '收起公式栏' : '展开公式栏');

  return (
    <header className="relative z-20 flex min-h-10 shrink-0 items-center gap-1 rounded-md border border-line bg-white px-1 sm:gap-2 sm:px-2" aria-label="工作簿操作">
      <button type="button" onClick={onBack} className={`${iconButton} gap-1.5 sm:px-2`} title="返回文档列表" aria-label="返回文档列表">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /><span className="hidden text-xs sm:inline">列表</span>
      </button>
      <h1 className="min-w-0 flex-1 truncate border-l border-line pl-2 text-sm font-semibold text-ink-deep" title={workbook.name}>{workbook.name}</h1>
      <span role="status" aria-live="polite" title={stateTitle} className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs ${statusColor}`}>
        <StatusIcon className={`h-3.5 w-3.5 ${status === 'saving' ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span className={status === 'saved' && !readOnly ? 'sm:not-sr-only' : undefined}>{stateLabel}</span>
        {readOnly && lockText && <span className="sr-only xl:not-sr-only xl:max-w-56 xl:truncate">· {lockText}</span>}
      </span>
      {editing && <button type="button" className={`${iconButton} gap-1 px-1.5 sm:px-2`} disabled={!dirty || status === 'saving'} onClick={onSave} title="保存（Ctrl+S）" aria-label="保存">
        <Save className="h-4 w-4" aria-hidden="true" /><span className="hidden text-xs sm:inline">保存</span>
      </button>}
      {collaborators.length > 0 && <details ref={collaboratorsMenu} className="relative shrink-0" onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}>
        <summary className="flex h-8 cursor-pointer list-none items-center gap-1 rounded-md border border-line bg-primary/5 px-1.5 text-xs text-ink hover:bg-primary/8 focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden"
          aria-label={`${collaborators.length} 个在线页面`} title="查看在线协作者">
          {collaborators.slice(0, 3).map(person => <CollaboratorAvatar key={person.key} cell={person} />)}
          {collaborators.length > 3 && <span className="text-ink-soft">+{collaborators.length - 3}</span>}
        </summary>
        <ul aria-label="在线协作者" className="absolute right-0 top-full mt-1 max-h-52 w-60 max-w-[calc(100vw-1.5rem)] space-y-1 overflow-y-auto rounded-lg border border-line bg-white p-1.5 shadow-lg">
          {collaborators.map(cell => <li key={cell.key} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs">
            <CollaboratorAvatar cell={cell} />
            <span className="min-w-0 break-words">
              <strong className="block font-medium text-ink-deep">{cell.editorName}</strong>
              <span className="text-ink">{cell.address ? `${cell.editing ? '正在编辑' : '已选中'} · ${cell.sheetName} ${cell.address}` : '正在查看'}</span>
            </span>
          </li>)}
        </ul>
      </details>}
      {(newerVersion || reloadRequired) && !editing && !dirty && <button type="button" className={iconButton + ' px-1.5 text-xs text-primary sm:px-2'} disabled={busy} onClick={onRefreshVersion}>{newerVersion ? '查看新版' : '更新表格'}</button>}
      {!editing && onEnterExclusive && <button type="button" className={iconButton + ' gap-1 px-1.5 sm:px-2'} disabled={busy || !!workbook.lock}
        title="在整表操作中使用格式、批量粘贴和撤销" aria-label="格式与批量操作" onClick={onEnterExclusive}>
        <Sheet className="h-4 w-4" aria-hidden="true" /><span className="hidden text-xs lg:inline">格式与批量操作</span>
      </button>}
      {onPersonalFilter && <button type="button" className={iconButton + (personalFilterCount ? ' bg-primary/8 text-primary' : '') + ' gap-1 px-1.5 sm:px-2'} disabled={busy} aria-label="个人筛选" title={personalFilterCount ? '个人筛选已启用 · 仅自己可见' : '个人筛选 · 仅自己可见'} onClick={onPersonalFilter}>
        <Funnel className="h-4 w-4" aria-hidden="true" /><span className="hidden text-xs sm:inline">个人筛选</span>
      </button>}
      {newTabHref && <a href={newTabHref} target="_blank" rel="noopener noreferrer" className={`${iconButton} gap-1 px-1.5 no-underline sm:px-2`} title="在新标签页打开" aria-label="在新标签页打开">
        <ExternalLink className="h-4 w-4" aria-hidden="true" /><span className="hidden text-xs sm:inline">新标签页</span>
      </a>}
      {onToggleFullscreen && <button type="button" className={`${iconButton} gap-1 px-1.5 sm:px-2`} onClick={onToggleFullscreen} title={fullscreen ? '退出全屏' : '全屏'} aria-label={fullscreen ? '退出全屏' : '全屏'}>
        {fullscreen ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
        <span className="hidden text-xs sm:inline">{fullscreen ? '退出全屏' : '全屏'}</span>
      </button>}
      <button type="button" className={`${iconButton} ${!toolsVisible ? 'bg-primary/8 text-primary' : ''}`} onClick={onToggleTools} title={toolsLabel} aria-label={toolsLabel} aria-expanded={toolsVisible}>
        {toolsVisible ? <PanelTopClose className="h-4 w-4" aria-hidden="true" /> : <PanelTopOpen className="h-4 w-4" aria-hidden="true" />}
      </button>
      <details ref={options} className="relative shrink-0" onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.stopPropagation();
        event.currentTarget.open = false;
        trigger.current?.focus();
      }}>
        <summary ref={trigger} className={`${iconButton} cursor-pointer list-none [&::-webkit-details-marker]:hidden`} title="更多工作簿操作" aria-label="更多工作簿操作">
          <Ellipsis className="h-[18px] w-[18px]" aria-hidden="true" />
        </summary>
        <div className="absolute right-0 top-full mt-1 w-max max-w-[min(16rem,calc(100vw-1.5rem))] rounded-lg border border-line bg-white p-1.5 shadow-lg">
          <div className="mb-1 border-b border-line px-2.5 py-2 text-xs leading-5 text-ink-soft">
            <p>版本 {workbook.version} · {formatDisplayDateTime(workbook.updatedAt)}</p>
            <p className="break-words">{workbook.updatedByName}</p>
            {lockText && <p className="break-words">{lockText}</p>}
          </div>
          {editing && onReleaseEdit && <button type="button" className={menuButton} disabled={busy || status === 'saving'} onClick={() => closeOptions(onReleaseEdit)}><LockKeyhole className="h-4 w-4" aria-hidden="true" />{dirty ? '保存并释放编辑权' : '释放编辑权'}</button>}
          <button type="button" className={menuButton} onClick={() => closeOptions(onHistory)}><History className="h-4 w-4" aria-hidden="true" />历史版本</button>
          {canDownload && <button type="button" className={menuButton} disabled={busy} onClick={() => closeOptions(onExport)}><Download className="h-4 w-4" aria-hidden="true" />{dirty ? '下载当前内容' : '导出 Excel'}</button>}
          {canDownload && workbook.originalFileName && <button type="button" className={menuButton} disabled={busy} onClick={() => closeOptions(onOriginal)}><Download className="h-4 w-4" aria-hidden="true" />下载原文件</button>}
        </div>
      </details>
    </header>
  );
}
