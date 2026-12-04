import { createHash, randomBytes, randomUUID } from 'node:crypto';
import db from '@/lib/db';
import { getWorkbookPermission, WORKBOOK_CATEGORIES, type WorkbookCategory } from '@/lib/workbook-access';
import type { AuthUser } from '@/lib/auth';
import type { WorkbookDetail, WorkbookLease, WorkbookLock, WorkbookLockStatus, WorkbookSnapshot, WorkbookSummary, WorkbookVersion } from '@/lib/workbook-contract';

export const MAX_WORKBOOK_BYTES = 12 * 1024 * 1024;
export const WORKBOOK_LEASE_MS = 60_000;
type Actor = Pick<AuthUser, 'id' | 'role' | 'username' | 'realName' | 'workbookPermissions'>;
type Row = {
  id: string; category: WorkbookCategory; name: string; version: number;
  createdAt: string; updatedAt: string; deletedAt: string | null;
  createdByName: string; updatedByName: string; originalFileName: string | null;
  editorName: string | null; leaseExpiresAt: string | null;
  leaseUserId: string | null; leaseSessionId: string | null;
};
type LeaseRow = { userId: string; sessionId: string; tokenHash: string; expiresAt: string };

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
      WHERE s.id=l.sessionId AND s.revokedAt IS NULL AND s.expiresAt > ? AND a.status='active')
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
export function getWorkbookLockStatus(actor: Actor, id: string, sessionId: string): WorkbookLockStatus {
  const row = getRow(actor, id);
  return { version: row.version, lock: summarizeLock(row, actor, sessionId) };
}
export function getWorkbook(actor: Actor, id: string, sessionId?: string): WorkbookDetail {
  const row = getRow(actor, id);
  const version = db.prepare('SELECT snapshot FROM workbook_versions WHERE workbookId=? AND version=?').get(id, row.version) as { snapshot: string };
  return { ...summary(row, actor, sessionId), snapshot: JSON.parse(version.snapshot), permissions: getWorkbookPermission(actor, row.category) };
}
export function listWorkbooks(actor: Actor, category: WorkbookCategory, query: string, page: number, deleted = false, sessionId?: string) {
  assertCategory(actor, category);
  if (deleted) assertAdmin(actor);
  const time = now(), pageSize = 30;
  const where = `w.category=? AND w.deletedAt IS ${deleted ? 'NOT ' : ''}NULL AND instr(lower(w.name),lower(?)) > 0`;
  const total = (db.prepare(`SELECT COUNT(*) AS total FROM workbooks w WHERE ${where}`).get(category, query.slice(0, 120)) as { total: number }).total;
  const items = (db.prepare(`${selectSummary} WHERE ${where} ORDER BY w.updatedAt DESC,w.id LIMIT ? OFFSET ?`)
    .all(time, time, category, query.slice(0, 120), pageSize, (page - 1) * pageSize) as Row[])
    .map(row => summary(row, actor, sessionId));
  return { items, total, page, pageSize };
}
function addVersion(id: string, version: number, snapshot: WorkbookSnapshot, actor: Actor, reason: WorkbookVersion['reason'], restoredFrom: number | null = null) {
  db.prepare('INSERT INTO workbook_versions (workbookId,version,snapshot,reason,restoredFromVersion,createdBy,createdAt) VALUES (?,?,?,?,?,?,?)')
    .run(id, version, JSON.stringify(snapshot), reason, restoredFrom, actor.id, now());
}
export function createWorkbook(actor: Actor, category: WorkbookCategory, name: string, snapshot?: unknown, original?: { name: string; bytes: Uint8Array }) {
  assertCategory(actor, category, true);
  const value = snapshot === undefined ? blankWorkbook(name) : validateWorkbookSnapshot(snapshot);
  const id = randomUUID(), time = now();
  db.transaction(() => {
    db.prepare('INSERT INTO workbooks (id,category,name,createdBy,updatedBy,createdAt,updatedAt,originalFileName,originalFile) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, category, name, actor.id, actor.id, time, time, original?.name ?? null, original ? Buffer.from(original.bytes) : null);
    addVersion(id, 1, value, actor, original ? 'import' : 'create');
  })();
  return getWorkbook(actor, id);
}
function activeLease(id: string): LeaseRow | undefined {
  const time = now();
  return db.prepare(`SELECT l.* FROM workbook_edit_leases l
    JOIN sessions s ON s.id=l.sessionId JOIN users u ON u.id=l.userId
    WHERE l.workbookId=? AND l.expiresAt>? AND s.revokedAt IS NULL AND s.expiresAt>? AND u.status='active'`)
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
export function acquireWorkbookLease(actor: Actor, id: string, sessionId: string, token?: unknown): WorkbookLease {
  return db.transaction(() => {
    const row = getRow(actor, id);
    assertCategory(actor, row.category, true);
    if (!db.prepare('SELECT 1 FROM sessions WHERE id=? AND userId=? AND revokedAt IS NULL AND expiresAt>?').get(sessionId, actor.id, now())) fail('UNAUTHORIZED', '登录状态已失效', 401);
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
  })();
}
export function releaseWorkbookLease(actor: Actor, id: string, sessionId: string, token: unknown) {
  getRow(actor, id);
  if (typeof token !== 'string' || token.length > 200) fail('VALIDATION_ERROR', '编辑凭据无效');
  db.prepare('DELETE FROM workbook_edit_leases WHERE workbookId=? AND userId=? AND sessionId=? AND tokenHash=?').run(id, actor.id, sessionId, hash(token as string));
  return { released: true };
}
export function saveWorkbook(actor: Actor, id: string, sessionId: string, body: Record<string, unknown>) {
  const snapshot = validateWorkbookSnapshot(body.snapshot), version = validateVersion(body.version);
  db.transaction(() => {
    const row = getRow(actor, id);
    assertCategory(actor, row.category, true);
    verifyLease(actor, id, sessionId, body.lockToken);
    if (row.version !== version) fail('WORKBOOK_VERSION_CONFLICT', '工作簿已被更新，当前内容已保留，请下载副本或重新打开', 409, { version: row.version });
    const nextVersion = version + 1;
    addVersion(id, nextVersion, snapshot, actor, 'save');
    db.prepare('UPDATE workbooks SET version=?,updatedBy=?,updatedAt=? WHERE id=? AND version=?').run(nextVersion, actor.id, now(), id, version);
  })();
  return getWorkbook(actor, id, sessionId);
}
export function renameWorkbook(actor: Actor, id: string, name: string) {
  db.transaction(() => {
    const row = getRow(actor, id);
    assertCategory(actor, row.category, true);
    if (activeLease(id)) fail('WORKBOOK_LOCKED', '此工作簿正在编辑，请关闭编辑页面后重命名', 409);
    db.prepare('UPDATE workbooks SET name=?,updatedBy=?,updatedAt=? WHERE id=?').run(name, actor.id, now(), id);
  })();
  return getWorkbook(actor, id);
}
export function recycleWorkbook(actor: Actor, id: string) {
  assertAdmin(actor);
  db.transaction(() => {
    getRow(actor, id);
    if (activeLease(id)) fail('WORKBOOK_LOCKED', '此工作簿正在编辑，请稍后再移入回收站', 409);
    db.prepare('UPDATE workbooks SET deletedAt=?,updatedBy=?,updatedAt=? WHERE id=?').run(now(), actor.id, now(), id);
    db.prepare('DELETE FROM workbook_edit_leases WHERE workbookId=?').run(id);
  })();
  return { id };
}
export function restoreWorkbook(actor: Actor, id: string) {
  assertAdmin(actor);
  db.transaction(() => {
    const row = getRow(actor, id, true);
    if (!row.deletedAt) fail('VALIDATION_ERROR', '工作簿未在回收站');
    db.prepare('UPDATE workbooks SET deletedAt=NULL,updatedBy=?,updatedAt=? WHERE id=?').run(actor.id, now(), id);
  })();
  return getWorkbook(actor, id);
}
export function workbookHistory(actor: Actor, id: string) {
  getRow(actor, id);
  const items = db.prepare(`SELECT v.version,v.reason,v.restoredFromVersion,v.createdAt,
    COALESCE(u.realName,u.username,'已删除用户') AS createdByName
    FROM workbook_versions v LEFT JOIN users u ON u.id=v.createdBy WHERE workbookId=? ORDER BY version DESC LIMIT 100`)
    .all(id) as WorkbookVersion[];
  return { items };
}
export function restoreWorkbookVersion(actor: Actor, id: string, sessionId: string, body: Record<string, unknown>) {
  assertAdmin(actor);
  const target = validateVersion(body.version), expected = validateVersion(body.expectedVersion);
  db.transaction(() => {
    const row = getRow(actor, id);
    verifyLease(actor, id, sessionId, body.lockToken);
    if (row.version !== expected) fail('WORKBOOK_VERSION_CONFLICT', '工作簿已更新，请重新打开版本记录', 409);
    const version = db.prepare('SELECT snapshot FROM workbook_versions WHERE workbookId=? AND version=?').get(id, target) as { snapshot: string } | undefined;
    if (!version) fail('NOT_FOUND', '历史版本不存在', 404);
    addVersion(id, expected + 1, JSON.parse(version!.snapshot), actor, 'restore', target);
    db.prepare('UPDATE workbooks SET version=?,updatedBy=?,updatedAt=? WHERE id=?').run(expected + 1, actor.id, now(), id);
  })();
  return getWorkbook(actor, id, sessionId);
}
export function downloadWorkbook(actor: Actor, id: string) {
  const detail = getWorkbook(actor, id);
  if (!detail.permissions.canDownload) fail('FORBIDDEN', '没有下载此分类工作簿的权限', 403);
  return detail;
}
export function originalWorkbook(actor: Actor, id: string) {
  downloadWorkbook(actor, id);
  const original = db.prepare('SELECT originalFileName,originalFile FROM workbooks WHERE id=?').get(id) as { originalFileName: string | null; originalFile: Buffer | null };
  if (!original.originalFile || !original.originalFileName) fail('NOT_FOUND', '此工作簿没有导入原件', 404);
  return { bytes: original.originalFile!, name: original.originalFileName! };
}
