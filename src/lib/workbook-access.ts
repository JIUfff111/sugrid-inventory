export const WORKBOOK_CATEGORIES = ['after-sales', 'daily'] as const;
export type WorkbookCategory = (typeof WORKBOOK_CATEGORIES)[number];
export type WorkbookAccess = 'none' | 'read' | 'edit';
export type WorkbookPermission = { access: WorkbookAccess; canDownload: boolean };
export type WorkbookPermissions = Record<WorkbookCategory, WorkbookPermission>;

export const WORKBOOK_CATEGORY_LABELS: Record<WorkbookCategory, string> = {
  'after-sales': '售后工单',
  daily: '每日工单',
};

type WorkbookActor = { role: string; workbookPermissions?: WorkbookPermissions };

export function getWorkbookPermission(actor: WorkbookActor, category: WorkbookCategory): WorkbookPermission {
  if (actor.role === 'admin') return { access: 'edit', canDownload: true };
  const permission = actor.workbookPermissions?.[category];
  return permission && (permission.access === 'read' || permission.access === 'edit')
    ? { access: permission.access, canDownload: permission.canDownload === true }
    : { access: 'none', canDownload: false };
}

export function canAccessWorkbooks(actor: WorkbookActor) {
  return WORKBOOK_CATEGORIES.some(category => getWorkbookPermission(actor, category).access !== 'none');
}
