import { NextRequest, NextResponse } from 'next/server';
import { successResponse } from '@/lib/api-helpers';
import { getWorkbookPermission } from '@/lib/workbook-access';
import { workbookActor, workbookBody, workbookFailure, workbookJson } from '@/lib/workbook-http';
import { createWorkbook, listWorkbooks, workbookCategory, workbookName, WorkbookError } from '@/lib/workbooks';
import { importXlsx, MAX_XLSX_BYTES } from '@/lib/workbook-xlsx';

export const runtime = 'nodejs';
export async function GET(request: NextRequest) {
  try {
    const { actor, sessionId } = await workbookActor();
    const query = request.nextUrl.searchParams, category = workbookCategory(query.get('category'));
    const page = Math.max(1, Math.min(100000, Number.parseInt(query.get('page') || '1', 10) || 1));
    return NextResponse.json(successResponse(listWorkbooks(actor, category, query.get('q') || '', page, query.get('deleted') === '1', sessionId)));
  } catch (error) { return workbookFailure(error); }
}
export async function POST(request: NextRequest) {
  try {
    const { actor, sessionId } = await workbookActor();
    if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
      const bytes = await workbookBody(request, MAX_XLSX_BYTES + 16 * 1024);
      const form = await new Response(bytes, { headers: { 'content-type': request.headers.get('content-type')! } }).formData();
      const category = workbookCategory(form.get('category'));
      if (getWorkbookPermission(actor, category).access !== 'edit') throw new WorkbookError('FORBIDDEN', '没有导入此分类工作簿的权限', 403);
      const file = form.get('file');
      if (!(file instanceof File) || !/\.xlsx$/i.test(file.name)) throw new WorkbookError('VALIDATION_ERROR', '请选择 .xlsx 工作簿');
      if (!file.size || file.size > MAX_XLSX_BYTES) throw new WorkbookError('WORKBOOK_TOO_LARGE', '导入文件须为 15 MB 以内的 .xlsx 工作簿', 413);
      const originalName = file.name.split(/[\\/]/).at(-1)!.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 200) || '导入工作簿.xlsx';
      const name = workbookName(form.get('name') || originalName.replace(/\.xlsx$/i, '').slice(0, 120));
      const original = new Uint8Array(await file.arrayBuffer());
      const imported = await importXlsx(original, name);
      const workbook = createWorkbook(actor, category, name, imported.workbook, { name: originalName, bytes: original }, sessionId);
      return NextResponse.json(successResponse({ workbook, warnings: imported.warnings }), { status: 201 });
    }
    const body = await workbookJson(request);
    return NextResponse.json(successResponse(createWorkbook(actor, workbookCategory(body.category), workbookName(body.name), body.snapshot, undefined, sessionId)), { status: 201 });
  } catch (error) { return workbookFailure(error); }
}
