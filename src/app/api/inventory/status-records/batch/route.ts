import { NextRequest, NextResponse } from 'next/server';
import { assertInventoryView, authErrorResponse, requireRole } from '@/lib/auth';
import { changeStatus, previewStatus, resolveStatusSerials, StatusConflict } from '@/lib/inventory-status-actions';
import { errorResponse, successResponse } from '@/lib/api-helpers';

export async function POST(request: NextRequest) {
  try {
    const user = await requireRole('admin');
    assertInventoryView(user);
    const body = await request.json() as Record<string, unknown>;
    const action = body.action;
    if (action === 'resolve') {
      return NextResponse.json(successResponse(resolveStatusSerials(body.serials, user, body.operation === 'apply')));
    }
    if (action === 'preview') return NextResponse.json(successResponse(previewStatus(body, user)));
    if (action !== 'register' && action !== 'transition' && action !== 'apply' && action !== 'undo') throw new Error('不支持的批量状态操作');
    const result = changeStatus(body, user, action);
    return NextResponse.json(successResponse(result), { status: action === 'register' ? 201 : 200 });
  } catch (error) {
    if (error instanceof StatusConflict) return NextResponse.json(errorResponse('CONFLICT', error.message, {
      blocked: error.blocked, definitionChanged: error.definitionChanged,
    }), { status: 409 });
    return authErrorResponse(error) || NextResponse.json(errorResponse('VALIDATION_ERROR', error instanceof Error ? error.message : '批量处理状态失败'), { status: 400 });
  }
}
