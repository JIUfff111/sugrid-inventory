import { NextRequest, NextResponse } from 'next/server';
import { authErrorResponse, requireSystemAccount } from '@/lib/auth';
import { buildImportReport } from '@/lib/data-management-import-preview';
import { errorResponse, successResponse } from '@/lib/api-helpers';

export async function POST(request: NextRequest) {
  try {
    const actor = await requireSystemAccount();
    const body = await request.json() as { resource?: string; content?: unknown; mode?: 'insert' | 'upsert' };
    if (body.content === undefined) return NextResponse.json(errorResponse('VALIDATION_ERROR', '导入内容不能为空'), { status: 400 });
    const reports = await buildImportReport(body.resource?.trim() || null, body.content, body.mode === 'upsert' ? 'upsert' : 'insert', actor.id);
    return NextResponse.json(successResponse({ reports, canApply: reports.every((report) => report.errors.length === 0) && reports.some((report) => report.valid > 0) }));
  } catch (error) {
    const failure = authErrorResponse(error);
    if (failure) return failure;
    return NextResponse.json(errorResponse('DATABASE_ERROR', error instanceof Error ? error.message : '导入预览失败'), { status: 500 });
  }
}
