import type { WorkbookCellChange, WorkbookCellValue, WorkbookToolOperation } from '@/lib/workbook-contract';
export type { WorkbookCellChange, WorkbookCellValue } from '@/lib/workbook-contract';

export type WorkbookCellCoordinate = {
  sheetId: string;
  row: number;
  col: number;
};

export type WorkbookCellInput = WorkbookCellCoordinate & {
  input?: string;
  clear?: boolean;
};

export type WorkbookCellSelection = WorkbookCellCoordinate & { endRow: number; endCol: number };

export type WorkbookCollaborativeLockMarker = WorkbookCellSelection & {
  key: string;
  editorName: string;
  color: string;
  editing: boolean;
};

export type WorkbookCellMove = 'down' | 'up' | 'left' | 'right';

export function workbookCollaboratorColor(colorKey?: string): string {
  const colorSeed = Number.parseInt(colorKey?.slice(0, 8) ?? '', 16);
  if (!Number.isFinite(colorSeed)) return '#215175';
  const hue = colorSeed % 360 / 30;
  const shade = Math.floor(colorSeed / 360);
  const saturation = (56 + shade % 13) / 100;
  // Keep white text legible on every collaborator color, including yellow and green.
  const lightness = (24 + Math.floor(shade / 13) % 5) / 100;
  const amplitude = saturation * lightness;
  const channels = [0, 8, 4].map(offset => {
    const phase = (offset + hue) % 12;
    const component = lightness - amplitude * Math.max(-1, Math.min(phase - 3, 9 - phase, 1));
    return Math.round(255 * component).toString(16).padStart(2, '0');
  });
  return '#' + channels.join('');
}

export function workbookCellKey({ sheetId, row, col }: WorkbookCellCoordinate): string {
  return JSON.stringify([sheetId, row, col]);
}

export function planWorkbookCellSync(
  changes: readonly WorkbookCellChange[],
  deferred: ReadonlyMap<string, WorkbookCellChange>,
  hasDraft: boolean,
) {
  const pending = new Map(deferred);
  const apply: WorkbookCellChange[] = [];
  for (const change of changes) {
    const key = workbookCellKey(change);
    if (change.origin === 'same-account' && (!hasDraft || pending.has(key))) {
      pending.set(key, change);
    } else {
      pending.delete(key);
      apply.push(change);
    }
  }
  return { pending, apply };
}

export function groupWorkbookReplay(cells: readonly WorkbookCellChange[], tools: readonly WorkbookToolOperation[]) {
  const batches: Array<{ cells: WorkbookCellChange[]; throughVersion: number } | { tool: WorkbookToolOperation; throughVersion: number }> = [];
  let nextCell = 0;
  for (const tool of tools) {
    const start = nextCell;
    while (nextCell < cells.length && cells[nextCell].version < tool.version) nextCell++;
    if (nextCell > start) batches.push({ cells: cells.slice(start, nextCell), throughVersion: cells[nextCell - 1].version });
    batches.push({ tool, throughVersion: tool.version });
  }
  if (nextCell < cells.length) batches.push({ cells: cells.slice(nextCell), throughVersion: cells[cells.length - 1].version });
  return batches;
}

export function createWorkbookToolSyncGate() {
  let pending = false;
  let failure: Error | undefined;
  const waiters = new Set<(error?: Error) => void>();

  const finish = (error?: Error) => {
    pending = false;
    failure = error;
    for (const settle of waiters) settle(error);
    waiters.clear();
  };

  return {
    start() {
      pending = true;
      failure = undefined;
    },
    finish,
    reset() {
      finish(new DOMException('Workbook changed', 'AbortError'));
      failure = undefined;
    },
    async wait(signal: AbortSignal) {
      signal.throwIfAborted();
      if (!pending) {
        if (failure) throw failure;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          waiters.delete(settle);
          reject(signal.reason);
        };
        const settle = (error?: Error) => {
          signal.removeEventListener('abort', onAbort);
          if (error) reject(error);
          else resolve();
        };
        waiters.add(settle);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      signal.throwIfAborted();
    },
  };
}

export function workbookCellAddress(row: number, col: number): string {
  let column = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    column = String.fromCharCode(65 + (n - 1) % 26) + column;
  }
  return column + (row + 1);
}

export function inlineWorkbookCellValue(text: string, preferText: boolean): WorkbookCellValue {
  if (!text) return null;
  if (text.startsWith("'")) return text.slice(1);
  if (preferText) return text;
  if (text.startsWith('=')) throw new Error('输入或修改公式请使用「整表操作」。输入英文单引号可保留原文。');
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d*)?(?:e[+-]?\d+)?$|^[+-]?\.\d+(?:e[+-]?\d+)?$/i.test(text)) {
    const digits = text.split(/e/i, 1)[0].replace(/\D/g, '').replace(/^0+/, '');
    const number = Number(text);
    if (digits.length <= 15 && Number.isFinite(number)) return number;
  }
  return text;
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
