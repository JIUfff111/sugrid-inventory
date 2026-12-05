import { NextRequest } from 'next/server';
import { workbookActor, workbookAttachment, workbookFailure, workbookJson } from '@/lib/workbook-http';
import { downloadWorkbook, validateWorkbookSnapshot } from '@/lib/workbooks';
import { exportXlsx } from '@/lib/workbook-xlsx';

type Context = { params: Promise<{ id: string }> };
export const runtime = 'nodejs';
export async function GET(_request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor(), detail = downloadWorkbook(actor, (await context.params).id, sessionId);
    const result = await exportXlsx(detail.snapshot);
    return workbookAttachment(result.bytes, `${detail.name}.xlsx`, result.warnings);
  } catch (error) { return workbookFailure(error); }
}
export async function POST(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor(), body = await workbookJson(request);
    const detail = downloadWorkbook(actor, (await context.params).id, sessionId);
    const snapshot = validateWorkbookSnapshot(body.snapshot);
    const result = await exportXlsx(snapshot);
    return workbookAttachment(result.bytes, `${detail.name}-未保存副本.xlsx`, result.warnings);
  } catch (error) { return workbookFailure(error); }
}
