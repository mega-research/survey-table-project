import { QueryProvider } from '@/components/providers/query-provider';
import { ProfilesScreen, type ProfilesSearchParams } from '@/app/_operations/profiles-screen';
import { AttrValuesEndpointProvider } from '@/features/operations/filters/attr-values-source';
import {
  CLIENT_RESPONSES_ATTR_VALUES_SEGMENT,
  CLIENT_RESPONSES_EXPORT_SEGMENT,
  CLIENT_RESPONSES_SEGMENT,
  guestConsoleHref,
} from '@/features/guest-console/guest-vocabulary';
import { clientLinkPath } from '@/lib/survey-url';
import { EXTERNAL_VIEWER_DATA_SCOPE } from '@/server/data-scope';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { assertClientLinkPageAccess } from '@/server/page-client-link-access';
import { isClientLinkTabOpen } from '@/shared/contracts/workspace';

interface Props {
  params: Promise<{ token: string }>;
  searchParams: Promise<ProfilesSearchParams>;
}

export const dynamic = 'force-dynamic';

export const metadata = { title: '응답 내역' };

/**
 * 응답 내역 — 클라이언트 링크 입구 (ADR-0047). 관문이 「응답 내역」 칩을 묻는다.
 *
 * **직원 응답 내역과 같은 본문**(`ProfilesScreen`)이다 — 열은 직원 컬럼 설정 그대로(개인정보 열 포함), 검색·조건·
 * 상태·헤더 필터·정렬도 같다. 딸린 칩 둘이 붙는다 — 「응답 조회」면 행 끝 「조회」(`./<조회 키>`, 응답 id 가 아니다),
 * 「엑셀 다운로드」면 머리 오른쪽 버튼(`./export` + 지금 조건). 수정·삭제 주소는 없다.
 *
 * 파티션은 실데이터 상수, 담당 범위는 설문 전체다(클라이언트 링크에는 그 축이 없다 — ADR-0029·0035).
 *
 * 이 화면만 QueryProvider 를 연다 — 헤더 깔때기가 명단 열 값 목록을 캐시한다. 값 목록은 RPC 가 아니라 이 경로
 * 아래의 Route Handler(`./attr-values`)에서 받는다(쿠키가 `/api/rpc` 에 실리지 않는다).
 */
export default async function ClientLinkResponsesPage({ params, searchParams }: Props) {
  const { token } = await params;
  const { surveyId, linkId, tabs } = await assertClientLinkPageAccess(token, 'responses');
  const basePath = guestConsoleHref(clientLinkPath(token), CLIENT_RESPONSES_SEGMENT);

  return (
    <QueryProvider>
      <AttrValuesEndpointProvider endpoint={`${basePath}/${CLIENT_RESPONSES_ATTR_VALUES_SEGMENT}`}>
        <ProfilesScreen
          surveyId={surveyId}
          basePath={basePath}
          viewer={{
            kind: 'clientLink',
            linkId,
            responseView: isClientLinkTabOpen(tabs, 'responseView'),
            ...(isClientLinkTabOpen(tabs, 'responsesExport')
              ? { exportHref: `${basePath}/${CLIENT_RESPONSES_EXPORT_SEGMENT}` }
              : {}),
          }}
          scope={EXTERNAL_VIEWER_DATA_SCOPE}
          share={FIELDWORK_SHARE_ALL}
          searchParams={await searchParams}
        />
      </AttrValuesEndpointProvider>
    </QueryProvider>
  );
}
