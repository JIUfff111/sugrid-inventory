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
export type WorkbookCellChange = {
  sheetId: string;
  row: number;
  col: number;
  version: number;
  cell: ICellData | null;
  origin: 'same-page' | 'same-account' | 'other-account';
};
export type WorkbookCollaborationState = {
  version: number;
  structuralVersion: number;
  locks: WorkbookCellLock[];
  changes: WorkbookCellChange[];
  requiresReload: boolean;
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
