import { NextResponse } from 'next/server';
import { currentSessionId, requireUser, authErrorResponse } from '@/lib/auth';
import { errorResponse } from '@/lib/api-helpers';
import { MAX_WORKBOOK_BYTES, WorkbookError } from '@/lib/workbooks';

export async function workbookActor() {
  const actor = await requireUser();
  const sessionId = await currentSessionId();
  if (!sessionId) throw new WorkbookError('UNAUTHORIZED', '请先登录', 401);
  return { actor, sessionId };
}
export async function workbookJson(request: Request) {
  const bytes = await workbookBody(request, MAX_WORKBOOK_BYTES + 4096);
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new WorkbookError('VALIDATION_ERROR', '请求内容格式不正确'); }
}
export async function workbookBody(request: Request, limit: number) {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > limit) throw new WorkbookError('WORKBOOK_TOO_LARGE', '工作簿请求过大', 413);
  if (!request.body) throw new WorkbookError('VALIDATION_ERROR', '缺少请求内容');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new WorkbookError('WORKBOOK_TOO_LARGE', '工作簿请求过大', 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
export function workbookFailure(error: unknown) {
  if (error instanceof WorkbookError) return NextResponse.json(errorResponse(error.code, error.message, error.details), { status: error.status });
  const auth = authErrorResponse(error);
  if (auth) return auth;
  // The converter exposes client-safe validation failures via its named class.
  if (error instanceof Error && error.name === 'WorkbookXlsxError') {
    return NextResponse.json(errorResponse('XLSX_INVALID', error.message), { status: 400 });
  }
  console.error('Workbook request failed', error instanceof Error ? error.name : 'UnknownError');
  return NextResponse.json(errorResponse('WORKBOOK_ERROR', '工作簿服务暂时不可用，请稍后重试'), { status: 500 });
}
export function workbookAttachment(bytes: Uint8Array, name: string, warnings: string[] = []) {
  let encodedWarnings = encodeURIComponent(JSON.stringify(warnings));
  if (encodedWarnings.length > 7000) {
    encodedWarnings = encodeURIComponent(JSON.stringify([
      ...warnings.slice(0, 5).map(warning => warning.slice(0, 100)),
      '另有兼容性提示，下载的副本可能无法保留所有高级功能；导入原件可单独下载。',
    ]));
  }
  return new NextResponse(bytes as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="workbook.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'no-store',
      'X-Workbook-Warnings': encodedWarnings,
    },
  });
}
