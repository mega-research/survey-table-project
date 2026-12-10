import ExcelJS from 'exceljs';
import { type NextRequest, NextResponse } from 'next/server';

import { profilesSearchParamsFrom, resolveProfilesQuery } from '@/app/_operations/profiles-query';
import { loadResponseListTable } from '@/app/api/surveys/[surveyId]/export/response-list-load';
import { MAX_EXPORT_RESPONSES } from '@/app/api/surveys/[surveyId]/export/raw-export-load';
import { autoFitRawColumns, styleHeaderRows } from '@/lib/analytics/raw-workbook';
import { type RouteLogContext, withRouteLogging } from '@/lib/logger';
import { clientLinkPath } from '@/lib/survey-url';
import { EXTERNAL_VIEWER_DATA_SCOPE } from '@/server/data-scope';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { checkClientLinkAccess } from '@/server/page-client-link-access';
import { getClientSurveyHeader } from '@/server/read-models/guest-surveys';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * 클라이언트 링크 응답 내역 엑셀 내려받기 (ADR-0044 · ADR-0047).
 *
 * 「엑셀 다운로드」 칩(`responsesExport`, 응답 내역에 딸린 칩)이 열린 링크에서만 파일이 나온다. 관문은
 * 페이지와 같은 판정(`checkClientLinkAccess`)이다 — 세션이 없으면 입구로, 칩이 닫혔으면 404(사유 비공개).
 *
 * **화면 그대로다**(2026-12-08 사용자 결정) — 화면이 읽는 주소 조건(검색·조건·헤더 필터·상태·정렬)을 같은
 * 해석 함수(`resolveProfilesQuery`)로 풀고, 직원 응답 내역 목록 엑셀과 같은 조립(`loadResponseListTable`)으로
 * 쪽 없이 전부 읽는다. 열은 직원 컬럼 설정 그대로(개인정보 열·브라우저 ID·기기 사양 포함). 파일에는 응답 id 가
 * 실리지 않는다(열이 아니다). 내부 내보내기 라우트를 쓰지 않는 것은 그 관문이 내부 계정 전용이라서다.
 *
 * 로그에는 링크 id·행·열 수만 싣는다(값 금지). 명단 값이 열로 들어가므로 캐시에 남기지 않는다.
 */
async function handleClientResponsesExport(
  request: NextRequest,
  ctx: RouteLogContext,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const check = await checkClientLinkAccess(token, request.headers, 'responsesExport');
  if (check.kind === 'entrance') {
    return NextResponse.redirect(new URL(clientLinkPath(encodeURIComponent(token)), request.url));
  }
  if (check.kind === 'denied') return new NextResponse(null, { status: 404 });

  const { surveyId, linkId } = check.viewer;
  ctx.bind({ surveyId, linkId, role: 'client_link' });
  const scope = EXTERNAL_VIEWER_DATA_SCOPE;
  const query = await resolveProfilesQuery(
    surveyId,
    scope,
    FIELDWORK_SHARE_ALL,
    profilesSearchParamsFrom(request.nextUrl.searchParams),
    { allowDeletedView: false },
  );
  const loaded = await loadResponseListTable(surveyId, scope, {
    maskPii: false,
    forClient: false,
    query,
  });
  const header = await getClientSurveyHeader(surveyId);
  if (!header) return new NextResponse(null, { status: 404 });
  if (loaded.kind === 'too_many') {
    return NextResponse.json(
      {
        error: `응답이 ${MAX_EXPORT_RESPONSES.toLocaleString()}건을 초과하여 내려받을 수 없습니다. (현재 ${loaded.total.toLocaleString()}건) 조건으로 좁혀 다시 내려받아 주세요.`,
      },
      { status: 413 },
    );
  }
  ctx.bind({ rowCount: loaded.rows.length, columnCount: loaded.headers.length });

  const workbook = new ExcelJS.Workbook();
  const ws = workbook.addWorksheet('응답 내역');
  ws.addRow(loaded.headers);
  for (const row of loaded.rows) ws.addRow(row);
  styleHeaderRows(ws, [1], loaded.headers.length);
  autoFitRawColumns(ws, loaded.headers.length);
  const buffer = await workbook.xlsx.writeBuffer();
  const date = new Date().toISOString().slice(0, 10);
  const filename = `${encodeURIComponent(header.title)}_${encodeURIComponent('응답내역')}_${date}.xlsx`;
  return new NextResponse(buffer as ArrayBuffer, {
    headers: {
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${filename}`,
      'Content-Type': XLSX_MIME,
      'Cache-Control': 'no-store',
    },
  });
}

export const GET = withRouteLogging(
  '/client/[token]/responses/export',
  handleClientResponsesExport,
  { errorMessage: '응답 내역 내려받기 중 오류가 발생했습니다.' },
);
