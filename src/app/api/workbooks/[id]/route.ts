import { NextRequest, NextResponse } from 'next/server';
import { successResponse } from '@/lib/api-helpers';
import { workbookActor, workbookFailure, workbookJson } from '@/lib/workbook-http';
import { getWorkbook, recycleWorkbook, renameWorkbook, saveWorkbook, workbookName } from '@/lib/workbooks';

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    return NextResponse.json(successResponse(getWorkbook(actor, (await context.params).id, sessionId)));
  } catch (error) { return workbookFailure(error); }
}
export async function PUT(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    return NextResponse.json(successResponse(saveWorkbook(actor, (await context.params).id, sessionId, await workbookJson(request))));
  } catch (error) { return workbookFailure(error); }
}
export async function PATCH(request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor(), body = await workbookJson(request);
    return NextResponse.json(successResponse(renameWorkbook(actor, (await context.params).id, workbookName(body.name), sessionId)));
  } catch (error) { return workbookFailure(error); }
}
export async function DELETE(_request: NextRequest, context: Context) {
  try {
    const { actor, sessionId } = await workbookActor();
    return NextResponse.json(successResponse(recycleWorkbook(actor, (await context.params).id, sessionId)));
  } catch (error) { return workbookFailure(error); }
}
