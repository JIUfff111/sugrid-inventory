import type { WorkbookCellValue } from '@/lib/workbook-contract';
export type { WorkbookCellChange, WorkbookCellValue } from '@/lib/workbook-contract';

export type WorkbookCellInput = {
  sheetId: string;
  row: number;
  col: number;
  input?: string;
  clear?: boolean;
};

export type WorkbookCollaborativeLockMarker = {
  sheetId: string;
  row: number;
  col: number;
  editorName: string;
};

export type WorkbookCellValueType = 'text' | 'number' | 'boolean';

export function workbookCellAddress(row: number, col: number): string {
  let column = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    column = String.fromCharCode(65 + (n - 1) % 26) + column;
  }
  return column + (row + 1);
}

export function workbookCellInputValue(text: string, type: WorkbookCellValueType): WorkbookCellValue {
  if (text === '') return null;
  if (type === 'text') return text;
  if (type === 'boolean') {
    const trimmed = text.trim().toLowerCase();
    if (['true', '是', '1'].includes(trimmed)) return true;
    if (['false', '否', '0'].includes(trimmed)) return false;
    throw new Error('请输入 TRUE 或 FALSE。');
  }
  const trimmed = text.trim();
  const number = Number(trimmed);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed) || !Number.isFinite(number)) {
    throw new Error('请输入有效的数字。');
  }
  return number;
}

export function newWorkbookOperationId(): string {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  // randomUUID is restricted to secure contexts. Existing LAN deployments can use HTTP.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
