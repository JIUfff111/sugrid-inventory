import { createHash, randomBytes, randomUUID } from 'node:crypto';
import db from '@/lib/db';
import { getWorkbookPermission, WORKBOOK_CATEGORIES, type WorkbookCategory } from '@/lib/workbook-access';
import { getUserById, type AuthUser } from '@/lib/auth';
import type { WorkbookCellChange, WorkbookCellClaim, WorkbookCellLock, WorkbookCellState, WorkbookCellValue, WorkbookCollaborationState, WorkbookCollaboratorPresence, WorkbookDetail, WorkbookLease, WorkbookLock, WorkbookLockStatus, WorkbookPresenceSelection, WorkbookSnapshot, WorkbookSummary, WorkbookToolMutation, WorkbookToolOperation, WorkbookToolSaveResult, WorkbookVersion } from '@/lib/workbook-contract';
import { ICommandService, IResourceManagerService, LocaleType, Univer, UniverInstanceType, type ICellData, type Workbook } from '@univerjs/core';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFilterPlugin } from '@univerjs/sheets-filter';
import { UniverSheetsConditionalFormattingPlugin } from '@univerjs/sheets-conditional-formatting';
import { applyWorkbookToolMutations, parseWorkbookToolMutations, rebaseWorkbookToolMutations, workbookToolAxisChanges } from '@/lib/workbook-tool-operations';

export const MAX_WORKBOOK_BYTES = 12 * 1024 * 1024;
export const WORKBOOK_LEASE_MS = 60_000;
export const WORKBOOK_CELL_LEASE_MS = 30_000;
const WORKBOOK_COLLABORATION_MAX_CHANGES = 500;
const WORKBOOK_COLLABORATION_PAGE_BYTES = 1024 * 1024;
const WORKBOOK_SNAPSHOT_INTERVAL = 32;
const WORKBOOK_PRESENCE_MS = 15_000;
const WORKBOOK_PRESENCE_REVISION_MS = 60_000;
const MAX_WORKBOOK_PRESENCE_ENTRIES = 4096;
const MAX_PRESENCE_SHEET_CACHE = 128;
const protectionResourceNames = new Set(['SHEET_RANGE_PROTECTION_PLUGIN', 'SHEET_WORKSHEET_PROTECTION_PLUGIN', 'SHEET_WORKSHEET_PROTECTION_POINT_PLUGIN']);
type Actor = Pick<AuthUser, 'id' | 'role' | 'username' | 'realName' | 'workbookPermissions'>;
type Row = {
  id: string; category: WorkbookCategory; name: string; version: number;
  createdAt: string; updatedAt: string; deletedAt: string | null;
  createdByName: string; updatedByName: string; originalFileName: string | null;
  editorName: string | null; leaseExpiresAt: string | null;
  leaseUserId: string | null; leaseSessionId: string | null;
};
type LeaseRow = { userId: string; sessionId: string; tokenHash: string; expiresAt: string };
type CellLeaseRow = {
  userId: string; sessionId: string; pageId: string; tokenHash: string; baseVersion: number; expiresAt: string;
};
type ChangeRow = {
  workbookId: string; version: number; sheetId: string; rowIndex: number; columnIndex: number;
  cell: string; baseVersion: number; operationId: string; operationHash: string; pageId: string;
  sessionId: string; createdBy: string; createdAt: string;
};
type ToolOperationRow = Pick<ChangeRow, 'version' | 'operationHash' | 'pageId' | 'sessionId' | 'createdBy'> & { mutations: string };
type CollaborationRow = { structuralVersion: number; historyFloor: number; snapshotVersion: number };
type CellCoordinate = { sheetId: string; row: number; col: number };
type StoredCellData = Record<string, Record<string, ICellData>>;
type CellLeaseIdentity = CellCoordinate & { pageId: string };
type WorkbookPresenceEntry = {
  userId: string;
  sessionId: string;
  pageId: string;
  selection: WorkbookPresenceSelection | null;
  editing: boolean;
  revision: number;
  expiresAt: number;
  structuralVersion: number;
  left: boolean;
};
const presenceByWorkbook = new Map<string, Map<string, WorkbookPresenceEntry>>();
const presenceSheets = new Map<string, { version: number; sheets: Map<string, { rows: number; cols: number }> }>();
let presenceEntryCount = 0;
let lastPresencePrune = 0;

export class WorkbookError extends Error {
  constructor(public code: string, message: string, public status = 400, public details?: unknown) {
    super(message);
    this.name = 'WorkbookError';
  }
}
const fail = (code: string, message: string, status = 400, details?: unknown): never => {
  throw new WorkbookError(code, message, status, details);
};
const now = () => new Date().toISOString();
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const selectSummary = `
  SELECT w.id,w.category,w.name,w.version,w.createdAt,w.updatedAt,w.deletedAt,w.originalFileName,
    COALESCE(c.realName,c.username,'已删除用户') AS createdByName,
    COALESCE(u.realName,u.username,'已删除用户') AS updatedByName,
    COALESCE(e.realName,e.username) AS editorName, l.expiresAt AS leaseExpiresAt,
    l.userId AS leaseUserId, l.sessionId AS leaseSessionId
  FROM workbooks w
  LEFT JOIN users c ON c.id=w.createdBy LEFT JOIN users u ON u.id=w.updatedBy
  LEFT JOIN workbook_edit_leases l ON l.workbookId=w.id AND l.expiresAt > ?
    AND EXISTS (SELECT 1 FROM sessions s JOIN users a ON a.id=s.userId
      WHERE s.id=l.sessionId AND a.id=l.userId AND s.revokedAt IS NULL AND s.expiresAt > ? AND a.status='active'
        AND (a.role='admin' OR EXISTS (SELECT 1 FROM user_workbook_permissions p WHERE p.userId=a.id AND p.category=w.category AND p.access='edit')))
  LEFT JOIN users e ON e.id=l.userId`;

function summarizeLock(row: Row, actor: Actor, sessionId?: string): WorkbookLock | null {
  if (!row.leaseUserId || !row.editorName || !row.leaseExpiresAt) return null;
  const owner = row.leaseUserId !== actor.id ? 'other' : row.leaseSessionId === sessionId ? 'same-session' : 'same-account';
  return { editorName: row.editorName, expiresAt: row.leaseExpiresAt, owner };
}

function summary(row: Row, actor: Actor, sessionId?: string): WorkbookSummary {
  return {
    id: row.id, category: row.category, name: row.name, version: row.version,
    createdAt: row.createdAt, updatedAt: row.updatedAt, deletedAt: row.deletedAt,
    createdByName: row.createdByName, updatedByName: row.updatedByName, originalFileName: row.originalFileName,
    lock: summarizeLock(row, actor, sessionId),
  };
}
export function workbookCategory(value: unknown): WorkbookCategory {
  if (!(WORKBOOK_CATEGORIES as readonly unknown[]).includes(value)) fail('VALIDATION_ERROR', '请选择有效的工单分类');
  return value as WorkbookCategory;
}
export function workbookName(value: unknown): string {
  if (typeof value !== 'string') return fail('VALIDATION_ERROR', '请输入工作簿名称');
  const result = value.trim();
  if (!result || result.length > 120 || /[\u0000-\u001f\u007f]/u.test(result)) fail('VALIDATION_ERROR', '名称须为 1–120 个字符，不能含控制字符');
  return result;
}
export function validateWorkbookSnapshot(value: unknown): WorkbookSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('VALIDATION_ERROR', '工作簿内容格式不正确');
  let text: string;
  try { text = JSON.stringify(value); } catch { return fail('VALIDATION_ERROR', '工作簿内容无法保存'); }
  if (Buffer.byteLength(text) > MAX_WORKBOOK_BYTES) fail('WORKBOOK_TOO_LARGE', '工作簿内容超过 12 MB，请拆分工作簿', 413);
  const input = value as Record<string, unknown>;
  if (typeof input.id !== 'string' || !input.id || input.id.length > 200 ||
      !Array.isArray(input.sheetOrder) || input.sheetOrder.length < 1 || input.sheetOrder.length > 50 ||
      !input.sheets || typeof input.sheets !== 'object' || Array.isArray(input.sheets)) {
    fail('VALIDATION_ERROR', '工作簿须包含 1–50 张工作表');
  }
  const sheets = input.sheets as Record<string, unknown>;
  const order = input.sheetOrder as unknown[];
  if (new Set(order).size !== order.length || Object.keys(sheets).length !== order.length) fail('VALIDATION_ERROR', '工作表顺序无效');
  let cells = 0;
  const names = new Set<string>();
  for (const key of order) {
    if (typeof key !== 'string' || !Object.hasOwn(sheets, key)) fail('VALIDATION_ERROR', '工作表索引无效');
    const sheet = sheets[key as string] as Record<string, unknown>;
    if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet) || sheet.id !== key ||
        typeof sheet.name !== 'string' || !sheet.name.trim() || sheet.name.length > 100 ||
        !Number.isSafeInteger(sheet.rowCount) || Number(sheet.rowCount) < 1 || Number(sheet.rowCount) > 50_000 ||
        !Number.isSafeInteger(sheet.columnCount) || Number(sheet.columnCount) < 1 || Number(sheet.columnCount) > 512) {
      fail('VALIDATION_ERROR', '工作表名称或行列数量无效（最多 50000 行、512 列）');
    }
    const sheetName = String(sheet.name).toLocaleLowerCase();
    if (names.has(sheetName)) fail('VALIDATION_ERROR', '同一工作簿内的工作表名称不能重复');
    names.add(sheetName);
    if (sheet.mergeData !== undefined) {
      if (!Array.isArray(sheet.mergeData) || sheet.mergeData.length > 1000) fail('VALIDATION_ERROR', '合并单元格数量过多');
      let mergedCells = 0;
      for (const raw of sheet.mergeData as unknown[]) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('VALIDATION_ERROR', '合并区域格式无效');
        const range = raw as Record<string, unknown>;
        if (![range.startRow, range.endRow, range.startColumn, range.endColumn].every(Number.isSafeInteger) ||
            Number(range.startRow) < 0 || Number(range.endRow) < Number(range.startRow) || Number(range.endRow) >= Number(sheet.rowCount) ||
            Number(range.startColumn) < 0 || Number(range.endColumn) < Number(range.startColumn) || Number(range.endColumn) >= Number(sheet.columnCount)) {
          fail('VALIDATION_ERROR', '合并区域超出工作表范围');
        }
        mergedCells += (Number(range.endRow) - Number(range.startRow) + 1) * (Number(range.endColumn) - Number(range.startColumn) + 1);
        if (mergedCells > 150_000) fail('WORKBOOK_TOO_LARGE', '合并区域覆盖单元格过多，请缩小范围', 413);
      }
    }
    if (sheet.cellData !== undefined) {
      if (!sheet.cellData || typeof sheet.cellData !== 'object' || Array.isArray(sheet.cellData)) fail('VALIDATION_ERROR', '单元格格式无效');
      for (const [rowKey, row] of Object.entries(sheet.cellData as Record<string, unknown>)) {
        if (!/^\d+$/.test(rowKey) || Number(rowKey) >= Number(sheet.rowCount) || !row || typeof row !== 'object' || Array.isArray(row)) fail('VALIDATION_ERROR', '单元格行索引无效');
        for (const columnKey of Object.keys(row as object)) {
          if (!/^\d+$/.test(columnKey) || Number(columnKey) >= Number(sheet.columnCount)) fail('VALIDATION_ERROR', '单元格列索引无效');
          if (++cells > 150_000) fail('WORKBOOK_TOO_LARGE', '最多保存 150000 个已使用单元格，请拆分工作簿', 413);
        }
      }
    }
  }
  return value as WorkbookSnapshot;
}
export function blankWorkbook(name: string): WorkbookSnapshot {
  const id = randomUUID(), sheet = randomUUID();
  return {
    id, name, appVersion: '1.6.2', locale: 'zhCN', styles: {}, sheetOrder: [sheet],
    sheets: { [sheet]: { id: sheet, name: '工作表1', rowCount: 1000, columnCount: 26, cellData: {}, defaultRowHeight: 24, defaultColumnWidth: 100 } },
  } as WorkbookSnapshot;
}
function assertCategory(actor: Actor, category: WorkbookCategory, edit = false) {
  const permission = getWorkbookPermission(actor, category);
  if (permission.access === 'none') fail('NOT_FOUND', '工作簿不存在或没有查看权限', 404);
  if (edit && permission.access !== 'edit') fail('FORBIDDEN', '没有编辑此分类工作簿的权限', 403);
  return permission;
}
function assertAdmin(actor: Actor) {
  if (actor.role !== 'admin') fail('FORBIDDEN', '仅管理员可以执行此操作', 403);
}
function getRow(actor: Actor, id: string, includeDeleted = false): Row {
  const time = now();
  const row = db.prepare(`${selectSummary} WHERE w.id=?`).get(time, time, id) as Row | undefined;
  if (!row || (row.deletedAt && !includeDeleted)) return fail('NOT_FOUND', '工作簿不存在或已移入回收站', 404);
  assertCategory(actor, row.category);
  if (row.deletedAt) assertAdmin(actor);
  return row;
}
const collaborationState = db.prepare('SELECT structuralVersion,historyFloor,snapshotVersion FROM workbook_collaboration_state WHERE workbookId=?');
function getCollaborationRow(id: string): CollaborationRow {
  const row = collaborationState.get(id) as CollaborationRow | undefined;
  if (row) return row;
  const book = db.prepare('SELECT version FROM workbooks WHERE id=?').get(id) as { version: number } | undefined;
  if (!book) return fail('NOT_FOUND', '工作簿不存在或已移入回收站', 404);
  db.prepare('INSERT OR IGNORE INTO workbook_collaboration_state (workbookId,structuralVersion,historyFloor,snapshotVersion) VALUES (?,?,?,?)').run(id, book.version, book.version, book.version);
  return { structuralVersion: book.version, historyFloor: book.version, snapshotVersion: book.version };
}
function removeExpiredCellLeases(workbookId: string) {
  const time = now();
  db.prepare(`DELETE FROM workbook_cell_leases
    WHERE workbookId=? AND (expiresAt<=? OR NOT EXISTS (
      SELECT 1 FROM sessions s JOIN users u ON u.id=workbook_cell_leases.userId
      JOIN workbooks w ON w.id=workbook_cell_leases.workbookId
      WHERE s.id=workbook_cell_leases.sessionId AND s.userId=workbook_cell_leases.userId
        AND s.revokedAt IS NULL AND s.expiresAt>? AND u.status='active' AND (u.role='admin' OR EXISTS (
          SELECT 1 FROM user_workbook_permissions p WHERE p.userId=u.id AND p.category=w.category AND p.access='edit'))))`).run(workbookId, time, time);
}
function dataCell(snapshot: WorkbookSnapshot, sheetId: string, row: number, col: number): ICellData | null {
  const sheet = snapshot.sheets[sheetId] as { cellData?: StoredCellData } | undefined;
  if (!sheet) return fail('VALIDATION_ERROR', '工作表已不存在，请刷新文档');
  return sheet.cellData?.[String(row)]?.[String(col)] ?? null;
}
function sheetForCollaboration(snapshot: WorkbookSnapshot, sheetId: string, row: number, col: number) {
  const sheet = snapshot.sheets[sheetId] as { rowCount: number; columnCount: number; mergeData?: Record<string, unknown>[] } | undefined;
  if (!Object.hasOwn(snapshot.sheets, sheetId) || !sheet || !Number.isSafeInteger(sheet.rowCount) || !Number.isSafeInteger(sheet.columnCount) ||
      row >= sheet.rowCount || col >= sheet.columnCount) {
    return fail('VALIDATION_ERROR', '单元格位置无效');
  }
  if (sheet.mergeData?.some(range => row >= Number(range.startRow) && row <= Number(range.endRow) && col >= Number(range.startColumn) && col <= Number(range.endColumn))) {
    return fail('WORKBOOK_CELL_UNSUPPORTED', '首期不支持编辑合并单元格', 422);
  }
  if (hasWorkbookCellProtection(snapshot, sheetId, row, col)) return fail('WORKBOOK_CELL_UNSUPPORTED', '受保护的单元格暂不能协作编辑', 422);
  if (hasSpecialCellProgram(snapshot, sheetId, row, col)) return fail('WORKBOOK_CELL_UNSUPPORTED', '公式覆盖区域和数据验证的单元格暂不能协作编辑',422);
  return sheet;
}
function protectionResourceHasRules(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value === null || value === undefined) return false;
  if (typeof value !== 'object') return true;
  return Object.values(value).some(protectionResourceHasRules);
}
function readProtectionResource(data: string): unknown {
  // Univer writes an empty resource string when no range protection is configured.
  return data.trim() ? JSON.parse(data) : null;
}
function hasWorkbookCellProtection(snapshot: WorkbookSnapshot, sheetId: string, row: number, col: number): boolean {
  if (!Array.isArray(snapshot.resources)) return false;
  for (const resource of snapshot.resources) {
    if (!protectionResourceNames.has(resource.name)) continue;
    let value: unknown;
    try { value = readProtectionResource(resource.data); } catch { return true; }
    if (!protectionResourceHasRules(value)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    const data = value as Record<string, unknown>;
    if (resource.name !== 'SHEET_RANGE_PROTECTION_PLUGIN') {
      // Univer serializes worksheet rules and permission points as unit ID -> rule array.
      const workbookRules = data[snapshot.id];
      if (Array.isArray(workbookRules)) {
        if (workbookRules.some(rule => !rule || typeof rule.subUnitId !== 'string' || rule.subUnitId === sheetId)) return true;
      } else if (protectionResourceHasRules(workbookRules)) return true;
      if (protectionResourceHasRules(data[sheetId])) return true;
      continue;
    }
    // Range resources contain only the current unit's sheet ID -> rule array.
    const wrapped = data[snapshot.id];
    const rules = (Object.hasOwn(data,sheetId) ? data[sheetId] : wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped) ?
      (wrapped as Record<string,unknown>)[sheetId] : undefined);
    if (!Array.isArray(rules)) {
      if (protectionResourceHasRules(rules)) return true;
      continue;
    }
    for (const rule of rules as { ranges?: { startRow: number; endRow: number; startColumn: number; endColumn: number }[] }[]) {
      if (!Array.isArray(rule?.ranges)) return true;
      if (rule.ranges.some(range => !range || ![range.startRow,range.endRow,range.startColumn,range.endColumn].every(Number.isSafeInteger) ||
        row >= range.startRow && row <= range.endRow && col >= range.startColumn && col <= range.endColumn)) return true;
    }
  }
  return false;
}
function versionSnapshot(workbookId: string, targetVersion: number): WorkbookSnapshot {
  const base = db.prepare('SELECT version,snapshot FROM workbook_versions WHERE workbookId=? AND version<=? ORDER BY version DESC LIMIT 1').get(workbookId, targetVersion) as { version: number; snapshot: string } | undefined;
  if (!base) return fail('WORKBOOK_HISTORY_UNAVAILABLE', '工作簿版本快照暂不可用', 409);
  const snapshot = JSON.parse(base.snapshot) as WorkbookSnapshot;
  const patches = db.prepare(`SELECT sheetId,rowIndex,columnIndex,cell FROM workbook_cell_changes
    WHERE workbookId=? AND version>? AND version<=? ORDER BY version`).all(workbookId, base.version, targetVersion) as Pick<ChangeRow, 'sheetId' | 'rowIndex' | 'columnIndex' | 'cell'>[];
  for (const patch of patches) {
    applyStoredCell(snapshot,{sheetId:patch.sheetId,row:patch.rowIndex,col:patch.columnIndex},JSON.parse(patch.cell) as ICellData|null);
  }
  if (patches.length) invalidateFormulaCaches(snapshot);
  return snapshot;
}
function applyStoredCell(snapshot: WorkbookSnapshot, key: CellCoordinate, cell: ICellData|null) {
  const sheet = snapshot.sheets[key.sheetId] as {cellData?:StoredCellData} | undefined;
  if (!sheet) return fail('WORKBOOK_HISTORY_UNAVAILABLE', '此版本之后工作表结构已变化', 409);
  if (cell) {
    sheet.cellData ??= {};
    (sheet.cellData[key.row] ??= {})[key.col] = cell;
  } else if (sheet.cellData?.[key.row]) {
    delete sheet.cellData[key.row][key.col];
    if (!Object.keys(sheet.cellData[key.row]).length) delete sheet.cellData[key.row];
  }
}
function invalidateFormulaCaches(snapshot: WorkbookSnapshot) {
  for (const sheet of Object.values(snapshot.sheets)) {
    const cells = sheet.cellData as StoredCellData | undefined;
    for (const row of Object.values(cells ?? {})) {
      for (const cell of Object.values(row ?? {})) {
        if (cell?.f || cell?.si) { delete cell.v; delete cell.t; }
      }
    }
  }
}
function hasSpecialCellProgram(snapshot:WorkbookSnapshot,sheetId:string,row:number,col:number) {
  for (const resource of snapshot.resources ?? []) {
    if (resource.name !== 'SHEET_DATA_VALIDATION_PLUGIN' || !resource.data) continue;
    try {
      const rules:unknown = JSON.parse(resource.data);
      if (rules && typeof rules === 'object' && Object.keys(rules).length) return true;
    } catch { return true; }
  }
  const grid = snapshot.sheets[sheetId]?.cellData as StoredCellData | undefined;
  for (const cells of Object.values(grid ?? {})) {
    for (const cell of Object.values(cells ?? {})) {
      if (typeof cell?.ref !== 'string') continue;
      const parts = /^\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/iu.exec(cell.ref);
      if (!parts) continue;
      const column = (value:string) => [...value.toUpperCase()].reduce((sum,c) => sum*26+c.charCodeAt(0)-64,0)-1;
      if (row>=Number(parts[2])-1 && row<=Number(parts[4])-1 && col>=column(parts[1]) && col<=column(parts[3])) return true;
    }
  }
  return false;
}
function latestCellVersion(workbookId: string, sheetId: string, row: number, col: number, structuralVersion: number): number {
  const result = db.prepare(`SELECT MAX(version) AS version FROM workbook_cell_changes
    WHERE workbookId=? AND sheetId=? AND rowIndex=? AND columnIndex=? AND version>?`).get(workbookId, sheetId, row, col, structuralVersion) as { version: number | null };
  return result.version ?? structuralVersion;
}
function validateCellValue(value: unknown): WorkbookCellValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
    if (typeof value === 'string' && value.length > 32_767) return fail('WORKBOOK_CELL_UNSUPPORTED', '单元格文字不能超过 32767 个字符', 422);
    return value as WorkbookCellValue;
  }
  return fail('WORKBOOK_CELL_UNSUPPORTED', '首期协作只支持单格文字、数值、布尔值与清空', 422);
}
function cellWithValue(current: ICellData | null, value: WorkbookCellValue): ICellData | null {
  if (value === null) return current?.s ? {s:current.s} : null;
  const next: ICellData = current ? { ...current } : {};
  next.v = value;
  next.t = typeof value === 'string' ? 4 : typeof value === 'number' ? 2 : 3;
  return next;
}
function assertPlainCollaborationCell(cell: ICellData|null) {
  if (cell && Object.entries(cell).some(([key,value]) => !['v','t','s'].includes(key) && value != null)) {
    fail('WORKBOOK_CELL_UNSUPPORTED', '含公式、富文本或其他高级属性的单元格暂不能通过并行编辑修改',422);
  }
}
function collaboratorColor(workbookId: string, userId: string): string {
  return hash(JSON.stringify(['workbook-collaborator-color', workbookId, userId])).slice(0, 12);
}
function collaborationCellLock(workbookId: string, row: CellLeaseRow & { sheetId: string; rowIndex: number; columnIndex: number; editorName: string }, actor: Actor, sessionId: string, pageId: string): WorkbookCellLock {
  const owner = row.userId !== actor.id ? 'other' : row.sessionId !== sessionId ? 'same-account' : 'self';
  return {
    sheetId: row.sheetId,
    row: row.rowIndex,
    col: row.columnIndex,
    editorName: row.editorName,
    colorKey: collaboratorColor(workbookId, row.userId),
    expiresAt: row.expiresAt,
    owner: owner === 'self' && row.pageId === pageId ? 'self' : owner === 'self' ? 'same-account' : owner,
  };
}
export function getWorkbookCollaborationState(requestActor: Actor, id: string, sessionId: string, sinceValue: unknown, pageIdValue: unknown): WorkbookCollaborationState {
  if (!Number.isSafeInteger(sinceValue) || Number(sinceValue) < 0) return fail('VALIDATION_ERROR', '同步版本号无效');
  const pageId = validatePageId(pageIdValue);
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    const summaryRow = getRow(actor,id), state = getCollaborationRow(id), since = Number(sinceValue);
    let reloadReason: WorkbookCollaborationState['reloadReason'];
    if (since < state.historyFloor) reloadReason = 'history-unavailable';
    else if (since > summaryRow.version) reloadReason = 'future-version';
    else if (since < state.snapshotVersion) reloadReason = 'snapshot-change';
    const time = now();
    const leases = db.prepare(`SELECT l.*,COALESCE(u.realName,u.username,'已删除用户') AS editorName FROM workbook_cell_leases l
    JOIN sessions s ON s.id=l.sessionId JOIN users u ON u.id=l.userId
    WHERE l.workbookId=? AND l.expiresAt>? AND s.revokedAt IS NULL AND s.expiresAt>? AND u.status='active'
      AND (u.role='admin' OR EXISTS (SELECT 1 FROM user_workbook_permissions p WHERE p.userId=u.id AND p.category=? AND p.access='edit'))`)
      .all(id,time,time,summaryRow.category) as (CellLeaseRow & {sheetId:string;rowIndex:number;columnIndex:number;editorName:string})[];
    const exclusiveLock = summarizeLock(summaryRow,actor,sessionId);
    const locks = leases.filter(lease => lease.userId !== actor.id || lease.sessionId !== sessionId || lease.pageId !== pageId)
      .map(lease => collaborationCellLock(id,lease,actor,sessionId,pageId));
    const throughVersion = reloadReason ? since : workbookReplayBoundary(id, since, summaryRow.version);
    if (throughVersion === null) reloadReason = 'history-unavailable';
    const changes = reloadReason ? [] : readCellChanges(id, since, throughVersion!, actor.id, sessionId, pageId);
    const toolOperations = reloadReason ? [] : readToolOperations(id, since, throughVersion!, actor.id, sessionId, pageId);
    const presence = readWorkbookPresence(actor, summaryRow, sessionId, pageId, state.structuralVersion);
    const reloadOrigin = reloadReason ? workbookReloadOrigin(id, since, summaryRow.version, state.historyFloor, actor.id) : undefined;
    return { version: summaryRow.version, throughVersion: throughVersion ?? since, structuralVersion: state.structuralVersion,
      locks, presence, changes, toolOperations, requiresReload: !!reloadReason, reloadReason, reloadOrigin, exclusiveLock };
  })();
}

function workbookReplayBoundary(id: string, since: number, version: number): number | null {
  const limit = Math.min(version, since + WORKBOOK_COLLABORATION_MAX_CHANGES);
  const entries = db.prepare(`SELECT version,length(CAST(cell AS BLOB)) AS bytes FROM workbook_cell_changes
    WHERE workbookId=? AND version>? AND version<=?
    UNION ALL SELECT version,length(CAST(mutations AS BLOB)) AS bytes FROM workbook_tool_operations
    WHERE workbookId=? AND version>? AND version<=? ORDER BY version`).all(id, since, limit, id, since, limit) as { version: number; bytes: number }[];
  if (entries.length !== limit - since) return null;
  let bytes = 0;
  let through = since;
  for (const entry of entries) {
    if (entry.version !== through + 1) return null;
    if (through > since && bytes + entry.bytes > WORKBOOK_COLLABORATION_PAGE_BYTES) break;
    bytes += entry.bytes;
    through = entry.version;
  }
  return through;
}

function workbookReloadOrigin(id: string, since: number, version: number, floor: number, actorId: string): NonNullable<WorkbookCollaborationState['reloadOrigin']> {
  if (since < floor || since >= version) return 'other-account';
  const otherAuthor = db.prepare(`SELECT 1 FROM workbook_versions WHERE workbookId=? AND version>? AND version<=? AND createdBy IS NOT ?
    UNION ALL SELECT 1 FROM workbook_cell_changes WHERE workbookId=? AND version>? AND version<=? AND createdBy IS NOT ? LIMIT 1`)
    .get(id, since, version, actorId, id, since, version, actorId);
  return otherAuthor ? 'other-account' : 'same-account';
}
function workbookOperationOrigin(row: Pick<ToolOperationRow, 'createdBy' | 'sessionId' | 'pageId'>, actorId: string, sessionId: string, pageId: string): WorkbookCellChange['origin'] {
  return row.createdBy !== actorId ? 'other-account' : row.sessionId === sessionId && row.pageId === pageId ? 'same-page' : 'same-account';
}
function readCellChanges(workbookId: string, since: number, through: number, actorId: string, sessionId: string, pageId: string): WorkbookCellChange[] {
  const rows = db.prepare(`SELECT version,sheetId,rowIndex,columnIndex,cell,pageId,sessionId,createdBy FROM workbook_cell_changes
    WHERE workbookId=? AND version>? AND version<=? ORDER BY version`).all(workbookId, since, through) as Pick<ChangeRow,'version'|'sheetId'|'rowIndex'|'columnIndex'|'cell'|'pageId'|'sessionId'|'createdBy'>[];
  return rows.map(row => ({
    sheetId:row.sheetId,
    row:row.rowIndex,
    col:row.columnIndex,
    version:row.version,
    cell:JSON.parse(row.cell) as ICellData|null,
    contentOnly: true,
    origin: workbookOperationOrigin(row, actorId, sessionId, pageId),
  }));
}
function readToolOperations(workbookId: string, since: number, through: number, actorId: string, sessionId: string, pageId: string): WorkbookToolOperation[] {
  const rows = db.prepare(`SELECT version,mutations,pageId,sessionId,createdBy FROM workbook_tool_operations
    WHERE workbookId=? AND version>? AND version<=? ORDER BY version`).all(workbookId, since, through) as ToolOperationRow[];
  return rows.map(row => ({ version: row.version, mutations: JSON.parse(row.mutations) as WorkbookToolMutation[], origin: workbookOperationOrigin(row, actorId, sessionId, pageId) }));
}
function validatePageId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/u.test(value)) return fail('VALIDATION_ERROR', '页面标识无效');
  return value;
}
function parseCellLeaseIdentity(body: Record<string, unknown>): CellLeaseIdentity {
  const pageId = validatePageId(body.pageId);
  if (typeof body.sheetId !== 'string' || !body.sheetId || body.sheetId.length > 200 ||
      !Number.isSafeInteger(body.row) || Number(body.row) < 0 || Number(body.row) >= 50_000 ||
      !Number.isSafeInteger(body.col) || Number(body.col) < 0 || Number(body.col) >= 512) {
    return fail('VALIDATION_ERROR', '单元格位置无效');
  }
  return { pageId, sheetId: body.sheetId, row: Number(body.row), col: Number(body.col) };
}
function validateStructureVersion(row: Row, structuralVersion: number, version: unknown) {
  if (version === undefined) return;
  const observed = validateVersion(version);
  if (observed < structuralVersion || observed > row.version) {
    fail('WORKBOOK_STRUCTURE_CHANGED', '工作簿结构有变化，请查看新版后再编辑', 409, { version: row.version, structuralVersion });
  }
}
function cellAcrossToolbarOperations<T extends CellCoordinate>(workbookId: string, key: T, from: number, to: number): T | null {
  if (from === to) return key;
  const forward = from < to;
  const rows = db.prepare(`SELECT mutations FROM workbook_tool_operations WHERE workbookId=? AND version>? AND version<=? ORDER BY version`)
    .all(workbookId, Math.min(from, to), Math.max(from, to)) as Pick<ToolOperationRow, 'mutations'>[];
  const axes = rows.flatMap(row => workbookToolAxisChanges(JSON.parse(row.mutations) as WorkbookToolMutation[]));
  const mapped = { ...key };
  for (const axis of forward ? axes : axes.reverse()) {
    if (axis.sheetId !== key.sheetId || mapped[axis.axis] < axis.start) continue;
    if (axis.insert === forward) mapped[axis.axis] += axis.count;
    else if (mapped[axis.axis] < axis.start + axis.count) return null;
    else mapped[axis.axis] -= axis.count;
  }
  return mapped;
}
function parsePresenceSelection(body: Record<string, unknown>, row: Row, structuralVersion: number): WorkbookPresenceSelection | null {
  if ([body.sheetId, body.row, body.col, body.endRow, body.endCol].every(value => value == null)) return null;
  const { sheetId, row: startRow, col: startCol } = parseCellLeaseIdentity(body);
  const endRow = body.endRow ?? startRow;
  const endCol = body.endCol ?? startCol;
  let bounds = presenceSheets.get(row.id);
  if (bounds?.version !== structuralVersion) {
    // Sheet dimensions change only with a whole-workbook save or restore.
    const sheets = versionSnapshot(row.id, structuralVersion).sheets;
    bounds = { version: structuralVersion, sheets: new Map(Object.entries(sheets).map(([id, sheet]) => [id, { rows: sheet.rowCount ?? 0, cols: sheet.columnCount ?? 0 }])) };
    if (presenceSheets.size >= MAX_PRESENCE_SHEET_CACHE) {
      const oldest = presenceSheets.keys().next().value;
      if (oldest !== undefined) presenceSheets.delete(oldest);
    }
    presenceSheets.set(row.id, bounds);
  }
  const sheet = bounds.sheets.get(sheetId);
  if (!sheet || typeof endRow !== 'number' || typeof endCol !== 'number' || !Number.isSafeInteger(endRow) || !Number.isSafeInteger(endCol) ||
    endRow < startRow || endCol < startCol || endRow >= sheet.rows || endCol >= sheet.cols) {
    return fail('VALIDATION_ERROR', '选区位置无效');
  }
  return { sheetId, row: startRow, col: startCol, endRow, endCol };
}
function pruneWorkbookPresence(time: number) {
  if (time - lastPresencePrune < 1_000 && presenceEntryCount < MAX_WORKBOOK_PRESENCE_ENTRIES) return;
  lastPresencePrune = time;
  for (const [workbookId, entries] of presenceByWorkbook) {
    for (const [key, entry] of entries) {
      if (entry.expiresAt + WORKBOOK_PRESENCE_REVISION_MS > time) continue;
      entries.delete(key);
      presenceEntryCount--;
    }
    if (!entries.size) presenceByWorkbook.delete(workbookId);
  }
}
function updateWorkbookPresence(actor: Actor, row: Row, sessionId: string, body: Record<string, unknown>) {
  const pageId = validatePageId(body.pageId);
  const revision = body.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    return fail('VALIDATION_ERROR', '协作状态序号无效');
  }
  const left = body.action === 'leave';
  if (!left && body.editing !== undefined && typeof body.editing !== 'boolean') return fail('VALIDATION_ERROR', '协作状态无效');
  const editing = !left && body.editing === true;
  if (editing) assertCategory(actor, row.category, true);
  const { structuralVersion } = getCollaborationRow(row.id);
  const time = Date.now();
  pruneWorkbookPresence(time);
  let entries = presenceByWorkbook.get(row.id);
  const key = JSON.stringify([sessionId, pageId]);
  const previous = entries?.get(key);
  if (previous && revision <= previous.revision) {
    return left ? { left: true } : { expiresAt: new Date(previous.expiresAt).toISOString() };
  }
  if (!left) validateStructureVersion(row, structuralVersion, body.workbookVersion);
  const selection = left ? null : parsePresenceSelection(body, row, structuralVersion);
  if (editing && !selection) return fail('VALIDATION_ERROR', '编辑状态需要单元格位置');
  if (!previous && presenceEntryCount >= MAX_WORKBOOK_PRESENCE_ENTRIES) return fail('RATE_LIMITED', '协作状态繁忙，请稍后重试', 429);
  if (!entries) {
    entries = new Map();
    presenceByWorkbook.set(row.id, entries);
  }
  if (!previous) presenceEntryCount++;
  const expiresAt = left ? time : time + WORKBOOK_PRESENCE_MS;
  entries.set(key, { userId: actor.id, sessionId, pageId, selection, editing, revision, expiresAt, structuralVersion, left });
  return left ? { left: true } : { expiresAt: new Date(expiresAt).toISOString() };
}
function readWorkbookPresence(actor: Actor, row: Row, sessionId: string, pageId: string, structuralVersion: number): WorkbookCollaboratorPresence[] {
  const time = Date.now();
  pruneWorkbookPresence(time);
  const entries = [...(presenceByWorkbook.get(row.id)?.values() ?? [])].filter(entry =>
    !entry.left && entry.expiresAt > time && (entry.sessionId !== sessionId || entry.pageId !== pageId));
  if (!entries.length) return [];
  const sessions = [...new Set(entries.map(entry => entry.sessionId))];
  const visible = db.prepare(`SELECT s.id AS sessionId,u.id AS userId,COALESCE(u.realName,u.username) AS editorName,
    CASE WHEN u.role='admin' THEN 'edit' ELSE p.access END AS access
    FROM json_each(?) AS candidate JOIN sessions s ON s.id=candidate.value JOIN users u ON u.id=s.userId
    LEFT JOIN user_workbook_permissions p ON p.userId=u.id AND p.category=?
    WHERE s.revokedAt IS NULL AND s.expiresAt>? AND u.status='active' AND (u.role='admin' OR p.access IN ('read','edit'))`)
    .all(JSON.stringify(sessions), row.category, new Date(time).toISOString()) as { sessionId: string; userId: string; editorName: string; access: 'read' | 'edit' }[];
  const bySession = new Map(visible.map(session => [session.sessionId, session]));
  return entries.flatMap(entry => {
    const current = bySession.get(entry.sessionId);
    if (!current || current.userId !== entry.userId) return [];
    const selection = entry.structuralVersion === structuralVersion ? entry.selection : null;
    return [{
      ...(selection ?? { sheetId: null, row: null, col: null, endRow: null, endCol: null }),
      presenceKey: hash(JSON.stringify(['workbook-collaborator-presence', row.id, entry.sessionId, entry.pageId])).slice(0, 24),
      colorKey: collaboratorColor(row.id, current.userId),
      editorName: current.editorName,
      editing: Boolean(selection && entry.editing && current.access === 'edit'),
      expiresAt: new Date(entry.expiresAt).toISOString(),
      owner: current.userId === actor.id ? 'same-account' as const : 'other' as const,
    }];
  });
}
function getCellLease(id: string, key: CellCoordinate) {
  return db.prepare(`SELECT l.*,COALESCE(u.realName,u.username) AS editorName
    FROM workbook_cell_leases l JOIN users u ON u.id=l.userId
    WHERE l.workbookId=? AND l.sheetId=? AND l.rowIndex=? AND l.columnIndex=?`)
    .get(id,key.sheetId,key.row,key.col) as (CellLeaseRow & { sheetId:string; rowIndex:number; columnIndex:number; editorName:string }) | undefined;
}
function removeCellLease(id: string, key: CellLeaseIdentity, actor: Actor, sessionId: string, token: string) {
  db.prepare(`DELETE FROM workbook_cell_leases WHERE workbookId=? AND sheetId=? AND rowIndex=? AND columnIndex=?
    AND userId=? AND sessionId=? AND pageId=? AND tokenHash=?`).run(id,key.sheetId,key.row,key.col,actor.id,sessionId,key.pageId,hash(token));
}
function releasePreviousCellLease(id: string, key: CellLeaseIdentity, actor: Actor, sessionId: string, token: string) {
  db.prepare(`DELETE FROM workbook_cell_leases WHERE workbookId=? AND userId=? AND sessionId=? AND pageId=? AND tokenHash=?
    AND (sheetId<>? OR rowIndex<>? OR columnIndex<>?)`).run(id,actor.id,sessionId,key.pageId,hash(token),key.sheetId,key.row,key.col);
}
function validateOptionalCellLockToken(token: unknown): string | undefined {
  if (token === undefined) return;
  if (typeof token !== 'string' || !token.length || token.length > 200) return fail('VALIDATION_ERROR','编辑凭据无效');
  return token;
}
function currentWorkbookActor(requestActor: Actor, sessionId?: string): Actor {
  // The route may have waited for a request body after loading the account.
  // Read the current grants in the same transaction as the workbook action.
  if (sessionId !== undefined && !db.prepare(`SELECT 1 FROM sessions
    WHERE id=? AND userId=? AND revokedAt IS NULL AND expiresAt>?`).get(sessionId, requestActor.id, now())) {
    return fail('UNAUTHORIZED', '登录状态已失效', 401);
  }
  const actor = getUserById(requestActor.id);
  if (!actor || actor.status !== 'active') return fail('UNAUTHORIZED', '登录状态已失效', 401);
  return actor;
}
function activeCellCount(id: string) {
  removeExpiredCellLeases(id);
  return (db.prepare('SELECT COUNT(*) AS count FROM workbook_cell_leases WHERE workbookId=?').get(id) as {count:number}).count;
}
function assertNoCellLeases(id: string) {
  if (activeCellCount(id)) fail('WORKBOOK_CELLS_LOCKED', '有单元格正在编辑，请待占位释放后再进行整表操作', 409);
}
function setStructuralVersion(id: string, version: number, snapshotReplacement = true) {
  db.prepare(`INSERT INTO workbook_collaboration_state (workbookId,structuralVersion,historyFloor,snapshotVersion) VALUES (?,?,?,?)
    ON CONFLICT(workbookId) DO UPDATE SET structuralVersion=excluded.structuralVersion,
    snapshotVersion=CASE WHEN ? THEN excluded.snapshotVersion ELSE workbook_collaboration_state.snapshotVersion END`)
    .run(id, version, version, version, snapshotReplacement ? 1 : 0);
}
function portableCell(snapshot: WorkbookSnapshot, cell: ICellData | null): ICellData | null {
  if (!cell || typeof cell.s !== 'string') return cell;
  return { ...cell, s: snapshot.styles && Object.hasOwn(snapshot.styles, cell.s) ? snapshot.styles[cell.s] ?? null : null };
}
function readCurrentCell(row: Row, key: CellCoordinate, structuralVersion: number, snapshot: WorkbookSnapshot): WorkbookCellState {
  const latest = db.prepare(`SELECT c.version,COALESCE(u.realName,u.username,'已删除用户') AS editorName
    FROM workbook_cell_changes c LEFT JOIN users u ON u.id=c.createdBy
    WHERE c.workbookId=? AND c.sheetId=? AND c.rowIndex=? AND c.columnIndex=? AND c.version>?
    ORDER BY c.version DESC LIMIT 1`).get(row.id,key.sheetId,key.row,key.col,structuralVersion) as { version: number; editorName: string } | undefined;
  const structuralAuthor = latest ? undefined : db.prepare(`SELECT COALESCE(u.realName,u.username,'已删除用户') AS editorName
    FROM workbook_versions v LEFT JOIN users u ON u.id=v.createdBy WHERE v.workbookId=? AND v.version=?`)
    .get(row.id,structuralVersion) as { editorName: string } | undefined;
  const cell = portableCell(snapshot, dataCell(snapshot, key.sheetId, key.row, key.col));
  assertPlainCollaborationCell(cell);
  return { baseVersion: latest?.version ?? structuralVersion, cell, editorName: latest?.editorName ?? structuralAuthor?.editorName ?? row.updatedByName };
}
function workbookCellValue(cell: ICellData | null): WorkbookCellValue {
  if (cell?.t === 3 && typeof cell.v === 'number') return cell.v !== 0;
  return cell?.v ?? null;
}
function recordWorkbookCellChange(row: Row, key: CellLeaseIdentity, snapshot: WorkbookSnapshot, cell: ICellData | null,
  value: WorkbookCellValue, baseVersion: number, operationId: string, operationHash: string, sessionId: string, actor: Actor) {
  cell = portableCell(snapshot, cell);
  applyStoredCell(snapshot,key,cell);
  invalidateFormulaCaches(snapshot);
  const next = row.version + 1, changedAt = now();
  validateWorkbookSnapshot(snapshot);
  db.prepare(`INSERT INTO workbook_cell_changes (workbookId,version,sheetId,rowIndex,columnIndex,cell,value,baseVersion,operationId,operationHash,pageId,sessionId,createdBy,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id,next,key.sheetId,key.row,key.col,JSON.stringify(cell),JSON.stringify(value),baseVersion,operationId,operationHash,key.pageId,sessionId,actor.id,changedAt);
  addVersion(row.id,next,snapshot,actor,'save');
  db.prepare('UPDATE workbooks SET version=?,updatedBy=?,updatedAt=? WHERE id=?').run(next,actor.id,changedAt,row.id);
  if (row.version % WORKBOOK_SNAPSHOT_INTERVAL !== 0) {
    db.prepare(`DELETE FROM workbook_versions WHERE workbookId=? AND version=?
      AND EXISTS (SELECT 1 FROM workbook_cell_changes WHERE workbookId=? AND version=?)
      AND NOT EXISTS (SELECT 1 FROM workbook_versions WHERE workbookId=? AND restoredFromVersion=?)`)
      .run(row.id,row.version,row.id,row.version,row.id,row.version);
  }
  return {change:{sheetId:key.sheetId,row:key.row,col:key.col,version:next,cell,contentOnly:true,origin:'same-page'} satisfies WorkbookCellChange};
}
export function applyWorkbookCollaborationAction(requestActor: Actor, id: string, sessionId: string, body: Record<string, unknown>) {
  const {action} = body;
  if (action === 'presence' || action === 'leave') {
    return db.transaction(() => {
      const actor = currentWorkbookActor(requestActor, sessionId);
      return updateWorkbookPresence(actor, getRow(actor,id), sessionId, body);
    })();
  }
  if (action !== 'read-cell' && action !== 'save-cell' && action !== 'select' && action !== 'claim' && action !== 'renew' && action !== 'commit' && action !== 'release') {
    return fail('VALIDATION_ERROR','协作操作无效');
  }
  const key = parseCellLeaseIdentity(body);
  const result = db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    const row = getRow(actor,id);
    assertCategory(actor,row.category,true);
    if (action === 'release') {
      if (typeof body.lockToken === 'string' && body.lockToken.length <= 200) removeCellLease(id,key,actor,sessionId,body.lockToken);
      return { released: true };
    }
    const { structuralVersion, snapshotVersion } = getCollaborationRow(id);
    const committing = action === 'commit' || action === 'save-cell';
    const version = action === 'select' || action === 'claim' || committing ? validateVersion(body.baseVersion) : null;
    const value = committing ? validateCellValue(body.value) : null;
    const operationId = committing ? validatePageId(body.operationId) : null;
    const payload = [key.sheetId,key.row,key.col,version,value];
    const operationHash = operationId ? hash(JSON.stringify(action === 'save-cell' ? [action,...payload] : payload)) : '';
    if (operationId) {
      const prior = db.prepare('SELECT * FROM workbook_cell_changes WHERE workbookId=? AND operationId=?').get(id,operationId) as ChangeRow | undefined;
      if (prior) {
        if (prior.createdBy !== actor.id || prior.sessionId !== sessionId || prior.pageId !== key.pageId || prior.operationHash !== operationHash) {
          fail('WORKBOOK_OPERATION_CONFLICT','此操作编号已用于其他提交',409);
        }
        return {change:{sheetId:prior.sheetId,row:prior.rowIndex,col:prior.columnIndex,version:prior.version,cell:JSON.parse(prior.cell) as ICellData|null,contentOnly:true,origin:'same-page'}};
      }
    }
    if (activeLease(id)) fail('WORKBOOK_LOCKED','当前有页面正在进行整表编辑',409,summarizeLock(row,actor,sessionId));
    if (action === 'read-cell' || action === 'save-cell') {
      const coordinatesVersion = action === 'save-cell' && body.workbookVersion !== undefined ? validateVersion(body.workbookVersion) : null;
      validateStructureVersion(row, coordinatesVersion === null ? structuralVersion : snapshotVersion,
        action === 'read-cell' ? body.workbookVersion : coordinatesVersion ?? version);
      if (coordinatesVersion !== null) validateStructureVersion(row, snapshotVersion, version);
      const target = coordinatesVersion !== null && coordinatesVersion < structuralVersion
        ? cellAcrossToolbarOperations(id, key, coordinatesVersion, structuralVersion)
        : key;
      if (!target) return fail('WORKBOOK_STRUCTURE_CHANGED', '正在编辑的单元格已被删除，输入仍保留在当前页面。', 409, { version: row.version, structuralVersion });
      const snapshot = versionSnapshot(id,row.version);
      sheetForCollaboration(snapshot,target.sheetId,target.row,target.col);
      const current = readCurrentCell(row, target, structuralVersion, snapshot);
      if (action === 'read-cell') return current;
      if (version !== current.baseVersion) {
        const currentValue = workbookCellValue(current.cell);
        const original = coordinatesVersion !== null && version! < structuralVersion
          ? cellAcrossToolbarOperations(id, target, structuralVersion, version!)
          : target;
        if (version! > current.baseVersion || (currentValue !== value && (!original ||
          currentValue !== workbookCellValue(dataCell(versionSnapshot(id,version!),original.sheetId,original.row,original.col))))) {
          return fail('WORKBOOK_CELL_CONFLICT','该单元格已有新内容，请核对双方内容后再保存',409,current);
        }
      }
      const saved = recordWorkbookCellChange(row,target,snapshot,cellWithValue(current.cell,value),value,version!,operationId!,operationHash,sessionId,actor);
      return { ...saved, previousCell: current.cell };
    }
    removeExpiredCellLeases(id);
    const lease = getCellLease(id,key);
    if (action === 'select' || action === 'claim') {
      const selecting = action === 'select';
      const currentToken = selecting ? validateOptionalCellLockToken(body.lockToken) : undefined;
      const previousToken = selecting ? validateOptionalCellLockToken(body.previousLockToken) : undefined;
      if (previousToken) releasePreviousCellLease(id,key,actor,sessionId,previousToken);
      try {
        const ownSelection = selecting && lease?.userId === actor.id && lease.sessionId === sessionId && lease.pageId === key.pageId;
        if (lease && !ownSelection) fail('WORKBOOK_CELL_LOCKED','该单元格正在编辑',409,collaborationCellLock(id,lease,actor,sessionId,key.pageId));
        if (selecting && db.prepare(`SELECT 1 FROM workbook_cell_leases WHERE workbookId=? AND userId=? AND sessionId=? AND pageId=?
          AND (sheetId<>? OR rowIndex<>? OR columnIndex<>?)`).get(id,actor.id,sessionId,key.pageId,key.sheetId,key.row,key.col)) {
          fail('WORKBOOK_CELL_LOCK_LOST','页面的单元格占位已更换，请重新选择',409);
        }
        if (ownSelection && currentToken && lease.tokenHash !== hash(currentToken)) {
          fail('WORKBOOK_CELL_LOCK_LOST','页面的单元格占位已更换，请重新选择',409);
        }
        if (version! < structuralVersion || version! > row.version) fail('WORKBOOK_STRUCTURE_CHANGED','工作簿结构有变化，请查看新版后再编辑',409,{version:row.version,structuralVersion});
        const cellVersion = latestCellVersion(id,key.sheetId,key.row,key.col,structuralVersion);
        // Select returns the current value. An edit claim against an older value requires explicit recovery.
        if (!selecting && version! < cellVersion && body.reclaim !== true) fail('WORKBOOK_CELL_CONFLICT','该单元格已有新内容，请查看新版后再编辑',409,{version:row.version,cellVersion});
        const snapshot = versionSnapshot(id,row.version);
        sheetForCollaboration(snapshot,key.sheetId,key.row,key.col);
        const cell = dataCell(snapshot,key.sheetId,key.row,key.col);
        assertPlainCollaborationCell(cell);
        // With no current token, the same page can reissue it after a lost selection response.
        const lockToken = ownSelection && currentToken ? currentToken : randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now()+WORKBOOK_CELL_LEASE_MS).toISOString();
        db.prepare(`INSERT INTO workbook_cell_leases (workbookId,sheetId,rowIndex,columnIndex,userId,sessionId,pageId,tokenHash,baseVersion,expiresAt)
          VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workbookId,sheetId,rowIndex,columnIndex) DO UPDATE SET
          tokenHash=excluded.tokenHash,baseVersion=excluded.baseVersion,expiresAt=excluded.expiresAt`)
          .run(id,key.sheetId,key.row,key.col,actor.id,sessionId,key.pageId,hash(lockToken),cellVersion,expiresAt);
        return {lockToken,expiresAt,baseVersion:cellVersion,cell} satisfies WorkbookCellClaim;
      } catch (error) {
        // Moving away releases the previous cell even if the newly selected cell cannot be reserved.
        if (selecting && error instanceof WorkbookError) return error;
        throw error;
      }
    }
    const lockToken = body.lockToken;
    if (typeof lockToken !== 'string' || lockToken.length > 200 || !lease || lease.userId !== actor.id || lease.sessionId !== sessionId ||
        lease.pageId !== key.pageId || lease.tokenHash !== hash(lockToken)) {
      return fail('WORKBOOK_CELL_LOCK_LOST','单元格编辑占位已失效，请重新打开此单元格',409);
    }
    if (action === 'renew') {
      const expiresAt = new Date(Date.now()+WORKBOOK_CELL_LEASE_MS).toISOString();
      db.prepare('UPDATE workbook_cell_leases SET expiresAt=? WHERE workbookId=? AND sheetId=? AND rowIndex=? AND columnIndex=?')
        .run(expiresAt,id,key.sheetId,key.row,key.col);
      return {expiresAt};
    }
    const cellVersion = latestCellVersion(id,key.sheetId,key.row,key.col,structuralVersion);
    if (version !== cellVersion || version !== lease.baseVersion) fail('WORKBOOK_CELL_CONFLICT','该单元格已有新内容，请检查当前值后重试',409,{version:row.version,cellVersion});
    const snapshot = versionSnapshot(id,row.version);
    sheetForCollaboration(snapshot,key.sheetId,key.row,key.col);
    const current = dataCell(snapshot,key.sheetId,key.row,key.col);
    assertPlainCollaborationCell(current);
    const cell = cellWithValue(current,value);
    const saved = recordWorkbookCellChange(row,key,snapshot,cell,value,version!,operationId!,operationHash,sessionId,actor);
    removeCellLease(id,key,actor,sessionId,lockToken);
    return saved;
  }).immediate();
  if (result instanceof WorkbookError) throw result;
  return result;
}
export function getWorkbookLockStatus(requestActor: Actor, id: string, sessionId: string): WorkbookLockStatus {
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    const row = getRow(actor, id);
    return { version: row.version, lock: summarizeLock(row, actor, sessionId) };
  })();
}
function readWorkbook(actor: Actor, id: string, sessionId?: string): WorkbookDetail {
  const row = getRow(actor, id);
  return { ...summary(row, actor, sessionId), snapshot: versionSnapshot(id,row.version), permissions: getWorkbookPermission(actor, row.category) };
}
export function getWorkbook(requestActor: Actor, id: string, sessionId?: string): WorkbookDetail {
  return db.transaction(() => readWorkbook(currentWorkbookActor(requestActor, sessionId), id, sessionId))();
}
export function listWorkbooks(requestActor: Actor, category: WorkbookCategory, query: string, page: number, deleted = false, sessionId?: string) {
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    assertCategory(actor, category);
    if (deleted) assertAdmin(actor);
    const time = now(), pageSize = 30;
    const where = `w.category=? AND w.deletedAt IS ${deleted ? 'NOT ' : ''}NULL AND instr(lower(w.name),lower(?)) > 0`;
    const total = (db.prepare(`SELECT COUNT(*) AS total FROM workbooks w WHERE ${where}`).get(category, query.slice(0, 120)) as { total: number }).total;
    const items = (db.prepare(`${selectSummary} WHERE ${where} ORDER BY w.updatedAt DESC,w.id LIMIT ? OFFSET ?`)
      .all(time, time, category, query.slice(0, 120), pageSize, (page - 1) * pageSize) as Row[])
      .map(row => summary(row, actor, sessionId));
    return { items, total, page, pageSize };
  })();
}
function addVersion(id: string, version: number, snapshot: WorkbookSnapshot, actor: Actor, reason: WorkbookVersion['reason'], restoredFrom: number | null = null) {
  db.prepare('INSERT INTO workbook_versions (workbookId,version,snapshot,reason,restoredFromVersion,createdBy,createdAt) VALUES (?,?,?,?,?,?,?)')
    .run(id, version, JSON.stringify(snapshot), reason, restoredFrom, actor.id, now());
}
export function createWorkbook(requestActor: Actor, category: WorkbookCategory, name: string, snapshot?: unknown, original?: { name: string; bytes: Uint8Array }, sessionId?: string) {
  const id = randomUUID(), time = now();
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    assertCategory(actor, category, true);
    const value = snapshot === undefined ? blankWorkbook(name) : validateWorkbookSnapshot(snapshot);
    db.prepare('INSERT INTO workbooks (id,category,name,createdBy,updatedBy,createdAt,updatedAt,originalFileName,originalFile) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, category, name, actor.id, actor.id, time, time, original?.name ?? null, original ? Buffer.from(original.bytes) : null);
    addVersion(id, 1, value, actor, original ? 'import' : 'create');
    setStructuralVersion(id,1);
    return readWorkbook(actor, id, sessionId);
  }).immediate();
}
function activeLease(id: string): LeaseRow | undefined {
  const time = now();
  return db.prepare(`SELECT l.* FROM workbook_edit_leases l
    JOIN sessions s ON s.id=l.sessionId AND s.userId=l.userId JOIN users u ON u.id=l.userId
    JOIN workbooks w ON w.id=l.workbookId
    WHERE l.workbookId=? AND l.expiresAt>? AND s.revokedAt IS NULL AND s.expiresAt>? AND u.status='active'
      AND (u.role='admin' OR EXISTS (SELECT 1 FROM user_workbook_permissions p WHERE p.userId=u.id AND p.category=w.category AND p.access='edit'))`)
    .get(id, time, time) as LeaseRow | undefined;
}
function verifyLease(actor: Actor, id: string, sessionId: string, token: unknown) {
  const lease = activeLease(id);
  if (typeof token !== 'string' || token.length > 200 || !lease || lease.userId !== actor.id || lease.sessionId !== sessionId || lease.tokenHash !== hash(token)) {
    fail('WORKBOOK_LOCK_LOST', '编辑权限已失效，当前内容仍保留在页面中，请重新取得编辑权后再保存', 409);
  }
}
function validateVersion(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) fail('VALIDATION_ERROR', '版本号无效');
  return Number(value);
}
export function acquireWorkbookLease(requestActor: Actor, id: string, sessionId: string, token?: unknown): WorkbookLease {
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    const row = getRow(actor, id);
    assertCategory(actor, row.category, true);
    assertNoCellLeases(id);
    const lease = activeLease(id);
    const expiresAt = new Date(Date.now() + WORKBOOK_LEASE_MS).toISOString();
    if (token !== undefined) {
      verifyLease(actor, id, sessionId, token);
      db.prepare('UPDATE workbook_edit_leases SET expiresAt=? WHERE workbookId=?').run(expiresAt, id);
      return { token: token as string, editorName: actor.realName || actor.username, expiresAt };
    }
    if (lease) fail('WORKBOOK_LOCKED', '已有页面持有编辑权，可先只读查看', 409, summarizeLock(row, actor, sessionId));
    const next = randomBytes(32).toString('base64url');
    db.prepare(`INSERT INTO workbook_edit_leases (workbookId,userId,sessionId,tokenHash,expiresAt) VALUES (?,?,?,?,?)
      ON CONFLICT(workbookId) DO UPDATE SET userId=excluded.userId,sessionId=excluded.sessionId,tokenHash=excluded.tokenHash,expiresAt=excluded.expiresAt`)
      .run(id, actor.id, sessionId, hash(next), expiresAt);
    return { token: next, editorName: actor.realName || actor.username, expiresAt };
  }).immediate();
}
export function releaseWorkbookLease(requestActor: Actor, id: string, sessionId: string, token: unknown) {
  if (typeof token !== 'string' || token.length > 200) fail('VALIDATION_ERROR', '编辑凭据无效');
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    getRow(actor, id);
    db.prepare('DELETE FROM workbook_edit_leases WHERE workbookId=? AND userId=? AND sessionId=? AND tokenHash=?').run(id, actor.id, sessionId, hash(token as string));
    return { released: true };
  }).immediate();
}
export function saveWorkbook(requestActor: Actor, id: string, sessionId: string, body: Record<string, unknown>) {
  const snapshot = validateWorkbookSnapshot(body.snapshot), version = validateVersion(body.version);
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor);
    const row = getRow(actor, id);
    assertCategory(actor, row.category, true);
    assertNoCellLeases(id);
    verifyLease(actor, id, sessionId, body.lockToken);
    if (row.version !== version) fail('WORKBOOK_VERSION_CONFLICT', '工作簿已被更新，当前内容已保留，请下载副本或重新打开', 409, { version: row.version });
    const nextVersion = version + 1;
    addVersion(id, nextVersion, snapshot, actor, 'save');
    db.prepare('UPDATE workbooks SET version=?,updatedBy=?,updatedAt=? WHERE id=? AND version=?').run(nextVersion, actor.id, now(), id, version);
    setStructuralVersion(id,nextVersion);
    return readWorkbook(actor, id, sessionId);
  }).immediate();
}

function hasWorkbookProtection(snapshot: WorkbookSnapshot): boolean {
  return snapshot.resources?.some(resource => {
    if (!protectionResourceNames.has(resource.name)) return false;
    try { return protectionResourceHasRules(readProtectionResource(resource.data)); }
    catch { return true; }
  }) ?? false;
}

function applyToolbarOperations(snapshot: WorkbookSnapshot, mutations: WorkbookToolMutation[]): WorkbookSnapshot {
  const univer = new Univer({ locale: LocaleType.ZH_CN, locales: { [LocaleType.ZH_CN]: {} } });
  try {
    univer.registerPlugin(UniverSheetsPlugin);
    univer.registerPlugin(UniverSheetsFilterPlugin);
    univer.registerPlugin(UniverSheetsConditionalFormattingPlugin);
    const workbook = univer.createUnit<WorkbookSnapshot, Workbook>(UniverInstanceType.UNIVER_SHEET, structuredClone(snapshot));
    const injector = univer.__getInjector();
    const commands = injector.get(ICommandService);
    const resources = injector.get(IResourceManagerService);
    const before = new Map(resources.getResources(snapshot.id, UniverInstanceType.UNIVER_SHEET).map(resource => [resource.name, resource.data]));
    if (!applyWorkbookToolMutations(commands, workbook, mutations)) {
      return fail('WORKBOOK_TOOL_UNSUPPORTED', '当前工具栏操作无法应用到工作簿，请检查区域后重试', 422);
    }
    const next = workbook.save();
    const savedResources = new Map((snapshot.resources ?? []).map(resource => [resource.name, resource]));
    for (const resource of resources.getResources(snapshot.id, UniverInstanceType.UNIVER_SHEET)) {
      if (resource.name !== 'SHEET_AuthzIoMockService_PLUGIN' && (savedResources.has(resource.name) || before.get(resource.name) !== resource.data)) {
        savedResources.set(resource.name, resource);
      }
    }
    if (savedResources.size) next.resources = [...savedResources.values()];
    return next;
  } finally {
    univer.dispose();
  }
}

const dataChangingToolbarMutations = new Set(['sheet.mutation.set-range-values', 'sheet.mutation.reorder-range']);

export function saveWorkbookToolOperations(requestActor: Actor, id: string, sessionId: string, body: Record<string, unknown>): WorkbookToolSaveResult {
  const baseVersion = validateVersion(body.baseVersion);
  const pageId = validatePageId(body.pageId);
  const operationId = validatePageId(body.operationId);
  const requested = parseWorkbookToolMutations(body.mutations);
  if (!requested?.length) return fail('VALIDATION_ERROR', '工具栏操作格式不正确');
  const operationHash = hash(JSON.stringify([baseVersion, requested]));
  const structural = workbookToolAxisChanges(requested).length > 0;
  const changesData = requested.some(mutation => dataChangingToolbarMutations.has(mutation.id));
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    const row = getRow(actor, id);
    assertCategory(actor, row.category, true);
    const prior = db.prepare('SELECT * FROM workbook_tool_operations WHERE workbookId=? AND operationId=?').get(id, operationId) as ToolOperationRow | undefined;
    if (prior) {
      if (prior.createdBy !== actor.id || prior.sessionId !== sessionId || prior.pageId !== pageId || prior.operationHash !== operationHash) {
        return fail('WORKBOOK_OPERATION_CONFLICT', '此操作编号已用于其他提交', 409);
      }
      return { version: prior.version };
    }
    if (activeLease(id)) fail('WORKBOOK_LOCKED', '当前有页面正在进行整表编辑', 409, summarizeLock(row, actor, sessionId));
    if (structural || changesData) assertNoCellLeases(id);
    const state = getCollaborationRow(id);
    const conflict = () => fail('WORKBOOK_VERSION_CONFLICT', '工作簿有并发修改，当前操作已保留。请查看最新内容后重试', 409, { version: row.version });
    if (baseVersion > row.version || baseVersion < Math.max(state.historyFloor, state.snapshotVersion) ||
        ((structural || changesData) && baseVersion !== row.version)) return conflict();
    const intervening = baseVersion < state.structuralVersion
      ? readToolOperations(id, baseVersion, state.structuralVersion, actor.id, sessionId, pageId).flatMap(operation => operation.mutations)
      : [];
    const mutations = intervening.length ? rebaseWorkbookToolMutations(requested, intervening) : requested;
    if (!mutations?.length) return conflict();
    const current = versionSnapshot(id, row.version);
    if (hasWorkbookProtection(current)) fail('WORKBOOK_CELL_UNSUPPORTED', '包含保护区域的工作簿请使用「整表操作」修改格式或批量内容', 422);
    const snapshot = applyToolbarOperations(current, mutations);
    if (structural || changesData) invalidateFormulaCaches(snapshot);
    validateWorkbookSnapshot(snapshot);
    const version = row.version + 1, changedAt = now();
    db.prepare(`INSERT INTO workbook_tool_operations (workbookId,version,mutations,operationId,operationHash,pageId,sessionId,createdBy,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, version, JSON.stringify(mutations), operationId, operationHash, pageId, sessionId, actor.id, changedAt);
    addVersion(id, version, snapshot, actor, 'save');
    db.prepare('UPDATE workbooks SET version=?,updatedBy=?,updatedAt=? WHERE id=?').run(version, actor.id, changedAt, id);
    if (structural || changesData) setStructuralVersion(id, version, false);
    return { version };
  }).immediate();
}

export function renameWorkbook(requestActor: Actor, id: string, name: string, sessionId?: string) {
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    const row = getRow(actor, id);
    assertCategory(actor, row.category, true);
    assertNoCellLeases(id);
    if (activeLease(id)) fail('WORKBOOK_LOCKED', '此工作簿正在编辑，请关闭编辑页面后重命名', 409);
    db.prepare('UPDATE workbooks SET name=?,updatedBy=?,updatedAt=? WHERE id=?').run(name, actor.id, now(), id);
    return readWorkbook(actor, id, sessionId);
  }).immediate();
}
export function recycleWorkbook(requestActor: Actor, id: string, sessionId?: string) {
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    assertAdmin(actor);
    getRow(actor, id);
    assertNoCellLeases(id);
    if (activeLease(id)) fail('WORKBOOK_LOCKED', '此工作簿正在编辑，请稍后再移入回收站', 409);
    db.prepare('UPDATE workbooks SET deletedAt=?,updatedBy=?,updatedAt=? WHERE id=?').run(now(), actor.id, now(), id);
    db.prepare('DELETE FROM workbook_edit_leases WHERE workbookId=?').run(id);
    return { id };
  }).immediate();
}
export function restoreWorkbook(requestActor: Actor, id: string, sessionId?: string) {
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    assertAdmin(actor);
    const row = getRow(actor, id, true);
    if (!row.deletedAt) fail('VALIDATION_ERROR', '工作簿未在回收站');
    db.prepare('UPDATE workbooks SET deletedAt=NULL,updatedBy=?,updatedAt=? WHERE id=?').run(actor.id, now(), id);
    return readWorkbook(actor, id, sessionId);
  }).immediate();
}
export function workbookHistory(requestActor: Actor, id: string, sessionId?: string) {
  return db.transaction(() => {
    getRow(currentWorkbookActor(requestActor, sessionId), id);
    const items = db.prepare(`SELECT h.version,h.reason,h.restoredFromVersion,h.createdAt,
      COALESCE(u.realName,u.username,'已删除用户') AS createdByName FROM (
        SELECT version,reason,restoredFromVersion,createdAt,createdBy FROM workbook_versions WHERE workbookId=?
        UNION ALL SELECT version,'save',NULL,createdAt,createdBy FROM workbook_cell_changes c WHERE c.workbookId=?
          AND NOT EXISTS (SELECT 1 FROM workbook_versions v WHERE v.workbookId=c.workbookId AND v.version=c.version)
      ) h LEFT JOIN users u ON u.id=h.createdBy ORDER BY h.version DESC LIMIT 100`).all(id,id) as WorkbookVersion[];
    return { items };
  })();
}
export function restoreWorkbookVersion(requestActor: Actor, id: string, sessionId: string, body: Record<string, unknown>) {
  const target = validateVersion(body.version), expected = validateVersion(body.expectedVersion);
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor);
    assertAdmin(actor);
    const row = getRow(actor, id);
    assertNoCellLeases(id);
    verifyLease(actor, id, sessionId, body.lockToken);
    if (row.version !== expected) fail('WORKBOOK_VERSION_CONFLICT', '工作簿已更新，请重新打开版本记录', 409);
    let checkpoint = db.prepare('SELECT snapshot FROM workbook_versions WHERE workbookId=? AND version=?').get(id,target) as {snapshot:string} | undefined;
    if (!checkpoint) {
      const operation = db.prepare('SELECT createdBy,createdAt FROM workbook_cell_changes WHERE workbookId=? AND version=?').get(id,target) as {createdBy:string;createdAt:string} | undefined;
      if (!operation) return fail('NOT_FOUND','历史版本不存在',404);
      checkpoint = {snapshot:JSON.stringify(versionSnapshot(id,target))};
      db.prepare(`INSERT INTO workbook_versions (workbookId,version,snapshot,reason,restoredFromVersion,createdBy,createdAt)
        VALUES (?,?,?,'save',NULL,?,?)`).run(id,target,checkpoint.snapshot,operation.createdBy,operation.createdAt);
    }
    addVersion(id, expected + 1, JSON.parse(checkpoint.snapshot), actor, 'restore', target);
    db.prepare('UPDATE workbooks SET version=?,updatedBy=?,updatedAt=? WHERE id=?').run(expected + 1, actor.id, now(), id);
    setStructuralVersion(id,expected+1);
    return readWorkbook(actor, id, sessionId);
  }).immediate();
}
export function downloadWorkbook(requestActor: Actor, id: string, sessionId?: string) {
  const detail = getWorkbook(requestActor, id, sessionId);
  if (!detail.permissions.canDownload) fail('FORBIDDEN', '没有下载此分类工作簿的权限', 403);
  return detail;
}
export function originalWorkbook(requestActor: Actor, id: string, sessionId?: string) {
  return db.transaction(() => {
    const actor = currentWorkbookActor(requestActor, sessionId);
    const row = getRow(actor, id);
    if (!getWorkbookPermission(actor, row.category).canDownload) fail('FORBIDDEN', '没有下载此分类工作簿的权限', 403);
    const original = db.prepare('SELECT originalFileName,originalFile FROM workbooks WHERE id=?').get(id) as { originalFileName: string | null; originalFile: Buffer | null };
    if (!original.originalFile || !original.originalFileName) return fail('NOT_FOUND', '此工作簿没有导入原件', 404);
    return { bytes: original.originalFile, name: original.originalFileName };
  })();
}
