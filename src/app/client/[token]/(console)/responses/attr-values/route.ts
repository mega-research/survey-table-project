import { type NextRequest, NextResponse } from 'next/server';

import { resolveProfilesQuery } from '@/app/_operations/profiles-query';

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
 * 직원 RPC 보다 **좁다** — 열은 이 화면(직원 응답 내역 컬럼 설정)에 보이는 명단 열만이고(조사 대상 목록·메일
 * 표에만 보이는 열은 아니다), 값은 **살아 있는 응답이 이어진 대상**의 것만이다(`respondedOnly`). 응답 내역 칩만
 * 연 링크가 이 문으로 미응답 대상의 명단을 훑지 못하게 한다.
 *
 * 화면이 부르는 데이터라 입구 redirect 대신 상태 코드로 답한다 — 접속 전 401(없는 토큰도 입구로 접히는 판정이라
 * 401 이다), 칩 꺼짐 404, 화면에 없는 열 403. 파티션은 실데이터, 담당 범위는 설문 전체. 명단 값이 실리므로
 * 캐시에 남기지 않고, 로그에는 링크 id·(판정을 지난) 열 이름·값 개수만 싣는다.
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
  ctx.bind({ surveyId, linkId, role: 'client_link' });
  const attrsKey = request.nextUrl.searchParams.get('key') ?? '';
  if (attrsKey === '' || attrsKey.length > MAX_KEY_LENGTH) {
    return new NextResponse(null, { status: 400 });
  }
  const scope = EXTERNAL_VIEWER_DATA_SCOPE;
  // 화면과 같은 해석으로 지금 보이는 열을 본다 — 응답 내역에 없는 명단 열은 거부한다.
  const { displayColumns } = await resolveProfilesQuery(surveyId, scope, FIELDWORK_SHARE_ALL, {}, {
    allowDeletedView: false,
  });
  if (!displayColumns.some((c) => c.key === `attrs.${attrsKey}`)) {
    return new NextResponse(null, { status: 403 });
  }
  ctx.bind({ attrsKey });

  let result;
  try {
    result = await listContactAttrValues({
      surveyId,
      attrsKey,
      scope,
      share: FIELDWORK_SHARE_ALL,
      respondedOnly: true,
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
