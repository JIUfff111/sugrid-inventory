import { NextRequest, NextResponse } from 'next/server';
import { successResponse } from '@/lib/api-helpers';
import { workbookActor, workbookFailure } from '@/lib/workbook-http';
import { restoreWorkbook } from '@/lib/workbooks';

export async function POST(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { actor, sessionId } = await workbookActor();
    return NextResponse.json(successResponse(restoreWorkbook(actor, (await context.params).id, sessionId)));
  } catch (error) { return workbookFailure(error); }
}
