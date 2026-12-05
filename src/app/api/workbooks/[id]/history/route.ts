import { NextRequest, NextResponse } from 'next/server';
import { successResponse } from '@/lib/api-helpers';
import { workbookActor, workbookFailure, workbookJson } from '@/lib/workbook-http';
import { workbookHistory, restoreWorkbookVersion } from '@/lib/workbooks';

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    return NextResponse.json(successResponse(workbookHistory(actor, (await context.params).id, sessionId)));
  } catch (error) { return workbookFailure(error); }
}
export async function POST(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    return NextResponse.json(successResponse(restoreWorkbookVersion(actor, (await context.params).id, sessionId, await workbookJson(request))));
  } catch (error) { return workbookFailure(error); }
}
