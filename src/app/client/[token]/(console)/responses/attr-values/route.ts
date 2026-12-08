import { type NextRequest, NextResponse } from 'next/server';

import { type RouteLogContext, withRouteLogging } from '@/lib/logger';
import { EXTERNAL_VIEWER_DATA_SCOPE } from '@/server/data-scope';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import {
  ForbiddenAttrColumnError,
  listContactAttrValues,
} from '@/server/contacts/services/contact-attr-values';
import { checkClientLinkAccess } from '@/server/page-client-link-access';

export const dynamic = 'force-dynamic';

/** 키 길이 상한 — 명단 열 이름이다. 이보다 길면 스킴에 있을 수 없다. */
const MAX_KEY_LENGTH = 200;

/**
 * 클라이언트 링크 응답 내역의 헤더 깔때기 — 명단 열(attrs) 값 목록 (ADR-0047).
 *
 * 내부 콘솔·외주 링크는 같은 값을 scoped RPC(`contacts.attrValues.list`)로 받는다. 클라이언트 링크의 쿠키는
 * `/client/<token>` 경로에만 실려 `/api/rpc` 로 가지 않는다(ADR-0029 의 칸막이) — 그 문을 여는 대신 이
 * 경로 아래 GET 하나로 같은 서비스를 부른다. 판정은 화면과 같은 `checkClientLinkAccess` + 「응답 내역」 칩.
 *
 * 화면이 부르는 데이터라 입구 redirect 대신 상태 코드로 답한다 — 접속 전·닫힘 401, 칩 꺼짐·없는 토큰 404,
 * 스킴에 없는 열 403(RPC 의 FORBIDDEN_COLUMN 과 같은 거부). 파티션은 실데이터, 담당 범위는 설문 전체.
 * 명단 값이 실리므로 캐시에 남기지 않고, 로그에는 링크 id·열 이름·값 개수만 싣는다.
 */
async function handleAttrValues(
  request: NextRequest,
  ctx: RouteLogContext,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const check = await checkClientLinkAccess(token, request.headers, 'responses');
  if (check.kind === 'entrance') return new NextResponse(null, { status: 401 });
  if (check.kind === 'denied') return new NextResponse(null, { status: 404 });

  const { surveyId, linkId } = check.viewer;
  const attrsKey = request.nextUrl.searchParams.get('key') ?? '';
  ctx.bind({ surveyId, linkId, role: 'client_link', attrsKey });
  if (attrsKey === '' || attrsKey.length > MAX_KEY_LENGTH) {
    return new NextResponse(null, { status: 400 });
  }

  let result;
  try {
    result = await listContactAttrValues({
      surveyId,
      attrsKey,
      scope: EXTERNAL_VIEWER_DATA_SCOPE,
      share: FIELDWORK_SHARE_ALL,
    });
  } catch (error) {
    if (error instanceof ForbiddenAttrColumnError) return new NextResponse(null, { status: 403 });
    throw error;
  }
  ctx.bind({ valueCount: result.values.length, truncated: result.truncated });
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}

export const GET = withRouteLogging('/client/[token]/responses/attr-values', handleAttrValues, {
  errorMessage: '값 목록을 불러오지 못했습니다.',
});
