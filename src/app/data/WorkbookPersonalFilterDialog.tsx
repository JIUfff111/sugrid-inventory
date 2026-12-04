'use client';

import { useState, type FormEvent } from 'react';
import BusinessDialog from '@/components/BusinessDialog';
import type { WorkbookPersonalFilter, WorkbookPersonalFilterContext } from './WorkbookEditor';

function columnName(column: number): string {
  let result = '';
  for (let index = column + 1; index > 0; index = Math.floor((index - 1) / 26)) {
    result = String.fromCharCode(65 + (index - 1) % 26) + result;
  }
  return result;
}

function columnIndex(input: string): number {
  const name = input.trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(name)) return -1;
  let index = 0;
  for (const letter of name) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

export default function WorkbookPersonalFilterDialog({ context, onApply, onClose }: {
  context: WorkbookPersonalFilterContext;
  onApply(filter: WorkbookPersonalFilter | null): boolean;
  onClose(): void;
}) {
  const [column, setColumn] = useState(columnName(context.column));
  const [query, setQuery] = useState(context.filter?.query ?? '');
  const [error, setError] = useState('');
  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const index = columnIndex(column);
    if (index < 0 || index >= context.columnCount) {
      setError('请输入 A 到 ' + columnName(context.columnCount - 1) + ' 之间的列名。');
      return;
    }
    if (!query.trim()) { setError('请输入用于筛选的文字。'); return; }
    if (onApply({ sheetId: context.sheetId, column: index, query: query.trim() })) onClose();
    else setError('当前工作表无法应用筛选，请重新打开筛选。');
  };
  return <BusinessDialog title="个人筛选" description="仅当前标签页可见。筛选只改变显示，不会写入工作簿。" onClose={onClose}>
    <form className="space-y-4" onSubmit={apply}>
      <p className="text-sm text-ink-deep">工作表 <strong>{context.sheetName}</strong></p>
      <div className="grid grid-cols-[minmax(5rem,1fr)_minmax(0,3fr)] gap-3">
        <label className="text-sm text-ink-deep">筛选列<input className="input mt-1 w-full uppercase" value={column} maxLength={3} autoComplete="off" onChange={event => setColumn(event.target.value)} /></label>
        <label className="text-sm text-ink-deep">单元格包含<input className="input mt-1 w-full" value={query} maxLength={200} autoComplete="off" onChange={event => setQuery(event.target.value)} /></label>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {context.filter && <button type="button" className="btn-ghost mr-auto" onClick={() => {
          if (onApply(null)) onClose();
          else setError('当前工作表无法清除筛选。');
        }}>清除个人筛选</button>}
        <button type="button" className="btn-ghost" onClick={onClose}>取消</button>
        <button type="submit" className="btn-primary">应用个人筛选</button>
      </div>
    </form>
  </BusinessDialog>;
}
