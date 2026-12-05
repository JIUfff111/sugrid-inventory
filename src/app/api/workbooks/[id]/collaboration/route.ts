import { NextRequest, NextResponse } from 'next/server';
import { successResponse } from '@/lib/api-helpers';
import { workbookActor, workbookBody, workbookFailure, workbookJson } from '@/lib/workbook-http';
import { applyWorkbookCollaborationAction, getWorkbookCollaborationState, saveWorkbookTools, WorkbookError } from '@/lib/workbooks';

type Context = { params: Promise<{ id: string }> };
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

export async function GET(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    const id = (await context.params).id;
    const params = request.nextUrl.searchParams;
    return NextResponse.json(successResponse(getWorkbookCollaborationState(actor,id,sessionId,Number(params.get('since') ?? 0),params.get('pageId'))), noStore);
  } catch (error) { return workbookFailure(error); }
}

export async function POST(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    const id = (await context.params).id;
    const bytes = await workbookBody(request,256 * 1024);
    let body:unknown;
    try { body = JSON.parse(bytes.toString('utf8')); } catch { throw new WorkbookError('VALIDATION_ERROR','请求内容格式不正确'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new WorkbookError('VALIDATION_ERROR','请求内容格式不正确');
    return NextResponse.json(successResponse(applyWorkbookCollaborationAction(actor,id,sessionId,body as Record<string,unknown>)), noStore);
  } catch (error) { return workbookFailure(error); }
}

export async function PUT(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    const { id } = await context.params;
    return NextResponse.json(successResponse(saveWorkbookTools(actor, id, sessionId, await workbookJson(request))), noStore);
  } catch (error) { return workbookFailure(error); }
}
