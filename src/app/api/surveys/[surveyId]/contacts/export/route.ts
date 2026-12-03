import { NextRequest, NextResponse } from 'next/server';

import { requireAuth } from '@/lib/auth';
import { checkScopedSurveyCapabilityRest } from '@/server/rest-survey-access';
import { withRouteLogging, type RouteLogContext } from '@/lib/logger';
import { INTERNAL_DOWNLOAD_OPTIONS } from '@/lib/operations/contacts-export-format';
import { buildContactsExportFile } from '@/server/operations/services/contacts-export';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { loadOperationsDataScope } from '@/server/data-scope';

// 대형 명단 + PII 복호화 대비 (기본 10초 → 30초)
export const maxDuration = 30;

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * 조사 대상 명단 엑셀 다운로드 — 내부 계정 주소.
 * PII 를 평문으로 내보내므로 requireAuth + 설문 관문(checkScopedSurveyCapabilityRest,
 * contacts.export)을 적용한다. 외주 실사 링크의 짝은 `/fw/<token>/operations/contacts/export` 이고
 * 본문(`buildContactsExportFile`)을 함께 쓴다.
 */
async function handleContactsExport(
  request: NextRequest,
  ctx: RouteLogContext,
  { params }: { params: Promise<{ surveyId: string }> },
) {
  try {
    const user = await requireAuth();
    const { surveyId } = await params;
    // 다운로드 발생 사실 자체를 access 로그에 남긴다 — 법정 감사기록(접속기록)과는
    // 별개의 운영 기록. PII 평문 export 경유 지점이므로 로그에는 건수(컬럼·행) 외
    // 어떤 값·id 매핑도 싣지 않는다 (contacts-export.server.ts 의 기존 원칙과 동일).
    ctx.bind({
      userId: user.id,
      role: 'admin',
      surveyId,
    });
    // 설문 관문 — requireAuth 가 비내부 계정을 들이지 않고, 관문이 capability 로 판정한다
    // (contacts.export). PII 평문 export 라 타 팀 설문은 존재부터 은닉한다(404).
    const denied = await checkScopedSurveyCapabilityRest(user, surveyId, 'contacts.export');
    if (denied) return denied;

    const scope = await loadOperationsDataScope(surveyId);
    const result = await buildContactsExportFile({
      surveyId,
      scope,
      // 계정만 지나는 주소 — 담당 범위 축이 없다.
      share: FIELDWORK_SHARE_ALL,
      requestedColumns: request.nextUrl.searchParams.getAll('cols'),
      candidateOptions: INTERNAL_DOWNLOAD_OPTIONS,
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
  } catch (error) {
    if (error instanceof Error && error.message === '인증이 필요합니다.') {
      return NextResponse.json({ error: '권한 없음' }, { status: 401 });
    }
    if (error instanceof Error && error.message === '설문을 찾을 수 없습니다.') {
      return NextResponse.json({ error: '설문을 찾을 수 없습니다.' }, { status: 404 });
    }
    // 그 외 예기치 못한 에러는 로깅 래퍼가 err 기록 + 500 응답으로 처리한다.
    throw error;
  }
}

export const GET = withRouteLogging(
  '/api/surveys/[surveyId]/contacts/export',
  handleContactsExport,
  { errorMessage: '명단 다운로드 중 오류가 발생했습니다.' },
);
