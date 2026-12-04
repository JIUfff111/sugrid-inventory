import { NextRequest, NextResponse } from 'next/server';
import { successResponse } from '@/lib/api-helpers';
import { workbookActor, workbookFailure, workbookJson } from '@/lib/workbook-http';
import { acquireWorkbookLease, getWorkbookLockStatus, releaseWorkbookLease } from '@/lib/workbooks';

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    const status = getWorkbookLockStatus(actor, (await context.params).id, sessionId);
    return NextResponse.json(successResponse(status), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return workbookFailure(error); }
}

export async function POST(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor(), body = await workbookJson(request);
    return NextResponse.json(successResponse(acquireWorkbookLease(actor, (await context.params).id, sessionId, body.lockToken)));
  } catch (error) { return workbookFailure(error); }
}
export async function DELETE(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor(), body = await workbookJson(request);
    return NextResponse.json(successResponse(releaseWorkbookLease(actor, (await context.params).id, sessionId, body.lockToken)));
  } catch (error) { return workbookFailure(error); }
}
