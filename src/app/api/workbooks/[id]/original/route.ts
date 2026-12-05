import { NextRequest } from 'next/server';
import { workbookActor, workbookAttachment, workbookFailure } from '@/lib/workbook-http';
import { originalWorkbook } from '@/lib/workbooks';

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { actor, sessionId } = await workbookActor(), original = originalWorkbook(actor, (await context.params).id, sessionId);
    return workbookAttachment(original.bytes, original.name);
  } catch (error) { return workbookFailure(error); }
}
