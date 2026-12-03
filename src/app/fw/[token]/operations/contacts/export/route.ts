import { type NextRequest, NextResponse } from 'next/server';

import { type RouteLogContext, withRouteLogging } from '@/lib/logger';
import { buildContactsExportFile } from '@/server/operations/services/contacts-export';
import { loadOperationsDataScope } from '@/server/data-scope';
import { resolveFieldworkShare } from '@/server/fieldwork-share-scope';
import { checkFieldworkLinkAccess } from '@/server/page-fieldwork-link-access';
import { fieldworkLinkDownloadOptions } from '@/lib/operations/contacts-export-format';

export const dynamic = 'force-dynamic';
// 대형 명단 + PII 복호화 대비 (기본 10초 → 30초)
export const maxDuration = 30;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * 외주 실사 링크의 조사 대상 명단 엑셀 다운로드 (2026-12-03 사용자 지시).
 *
 * 내부 주소(`/api/surveys/[id]/contacts/export`)를 쓰지 않는 것은 그 관문이 내부 계정 전용이라서다
 * (`requireAuth`). 여기는 조사 대상 목록 화면과 **같은 판정**을 토큰으로 지나고(`contacts.export`),
 * 받는 것도 그 화면과 같다 —
 *  - **담당 범위**: 나눈 링크는 자기 대상만(`resolveFieldworkShare`).
 *  - **파티션**: 언제나 실데이터(외부 주체 — `loadOperationsDataScope` 에 주체를 넘긴다).
 *  - **열**: 메일 축(`mail.view` 없음)·숨긴 열을 뺀 후보(`fieldworkLinkDownloadOptions`) — 다이얼로그가
 *    같은 함수로 후보를 그리고, 주소의 `cols` 는 여기서 다시 거른다.
 *
 * 세션이 없거나 끊겼으면 입구로 보내고, 권한이 없으면 404(사유 비공개). 로그에는 링크 id·행·열 수만.
 */
async function handleFieldworkContactsExport(
  request: NextRequest,
  ctx: RouteLogContext,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const check = await checkFieldworkLinkAccess(token, request.headers, 'contacts.export');
  if (check.kind === 'entrance') {
    return NextResponse.redirect(new URL(`/fw/${encodeURIComponent(token)}`, request.url));
  }
  if (check.kind === 'denied') return new NextResponse(null, { status: 404 });

  const { actor, surveyId, capabilities } = check.viewer;
  ctx.bind({ surveyId, linkId: actor.linkId, role: 'fieldwork_link' });

  const scope = await loadOperationsDataScope(surveyId, actor);
  const result = await buildContactsExportFile({
    surveyId,
    scope,
    share: resolveFieldworkShare(actor, surveyId),
    requestedColumns: request.nextUrl.searchParams.getAll('cols'),
    candidateOptions: fieldworkLinkDownloadOptions(capabilities),
  });
  if (result.kind === 'rejected') {
    return NextResponse.json({ error: result.message }, { status: 400 });
  }
  ctx.bind({ columnCount: result.columnCount, rowCount: result.rowCount });
  return new NextResponse(result.buffer, {
    headers: {
      'Content-Type': XLSX_MIME,
      'Content-Disposition': `attachment; filename="${result.filename}"`,
      // PII 평문 응답 캐시 방지
      'Cache-Control': 'no-store',
    },
  });
}

export const GET = withRouteLogging(
  '/fw/[token]/operations/contacts/export',
  handleFieldworkContactsExport,
  { errorMessage: '명단 다운로드 중 오류가 발생했습니다.' },
);
