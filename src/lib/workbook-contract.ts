import type { ICellData, IWorkbookData } from '@univerjs/core';
import type { WorkbookCategory, WorkbookPermission } from './workbook-access';

export type WorkbookSnapshot = IWorkbookData;

export type WorkbookLock = {
  editorName: string;
  expiresAt: string;
  owner: 'same-session' | 'same-account' | 'other';
};

export type WorkbookLockStatus = {
  version: number;
  lock: WorkbookLock | null;
};

export type WorkbookCellValue = string | number | boolean | null;
export type WorkbookCellState = {
  baseVersion: number;
  cell: ICellData | null;
  editorName: string;
};
export type WorkbookCellConflict = WorkbookCellState;
export type WorkbookCellSaveResult = { change: WorkbookCellChange; previousCell?: ICellData | null };
export type WorkbookCellClaim = {
  lockToken: string;
  expiresAt: string;
  baseVersion: number;
  cell: ICellData | null;
};
export type WorkbookCellLock = {
  sheetId: string;
  row: number;
  col: number;
  editorName: string;
  colorKey: string;
  expiresAt: string;
  owner: 'self' | 'same-account' | 'other';
};
export type WorkbookPresenceSelection = {
  sheetId: string;
  row: number;
  col: number;
  endRow: number;
  endCol: number;
};
export type WorkbookCollaboratorPresence = {
  presenceKey: string;
  colorKey: string;
  editorName: string;
  editing: boolean;
  expiresAt: string;
  owner: 'same-account' | 'other';
} & (WorkbookPresenceSelection | { sheetId: null; row: null; col: null; endRow: null; endCol: null });
export type WorkbookCellChange = {
  sheetId: string;
  row: number;
  col: number;
  version: number;
  cell: ICellData | null;
  contentOnly?: boolean;
  origin: 'same-page' | 'same-account' | 'other-account';
};
export type WorkbookToolMutation = { id: string; params: Record<string, unknown> };
export type WorkbookToolOperation = {
  version: number;
  origin: WorkbookCellChange['origin'];
  mutations: WorkbookToolMutation[];
};
export type WorkbookToolSaveResult = { version: number };
export type WorkbookCollaborationState = {
  version: number;
  throughVersion: number;
  structuralVersion: number;
  locks: WorkbookCellLock[];
  presence: WorkbookCollaboratorPresence[];
  changes: WorkbookCellChange[];
  toolOperations: WorkbookToolOperation[];
  requiresReload: boolean;
  reloadReason?: 'history-unavailable' | 'future-version' | 'snapshot-change';
  reloadOrigin?: 'same-account' | 'other-account';
  exclusiveLock: WorkbookLock | null;
};
export type WorkbookSummary = {
  id: string;
  name: string;
  category: WorkbookCategory;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdByName: string;
  updatedByName: string;
  deletedAt: string | null;
  originalFileName: string | null;
  lock: WorkbookLock | null;
};

export type WorkbookDetail = WorkbookSummary & {
  snapshot: WorkbookSnapshot;
  permissions: WorkbookPermission;
};

export type WorkbookVersion = {
  version: number;
  createdAt: string;
  createdByName: string;
  reason: 'create' | 'import' | 'save' | 'restore';
  restoredFromVersion: number | null;
};

export type WorkbookLease = Pick<WorkbookLock, 'editorName' | 'expiresAt'> & { token: string };
