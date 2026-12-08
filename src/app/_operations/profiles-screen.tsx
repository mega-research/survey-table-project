import Link from 'next/link';

import { asc, eq } from 'drizzle-orm';

import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { db } from '@/db';
import { questions as questionsTable } from '@/db/schema';
import { EmptyState } from '@/features/operations/empty-state';
import { operationsPaths } from '@/utils/operations-paths';
import { ProfilesFilterBar } from '@/features/operations/profiles/profiles-filter-bar';
import {
  type ProfilesRowAction,
  ProfilesTable,
} from '@/features/operations/profiles/profiles-table';
import { decryptPiiForTargets } from '@/lib/crypto/contact-pii-repo';
import { answerKeyOf } from '@/lib/operations/profile-columns-format';
import {
  PROFILES_PAGE_SIZE,
  buildStepLocationMap,
  hasActiveFilters,
} from '@/lib/operations/profiles-format';
import type { OperationsDataScope } from '@/server/data-scope';
import type { FieldworkShare } from '@/server/fieldwork-share-scope';
import { projectProfilesForClientLink } from '@/server/operations/services/client-responses';
import { loadProfileAnswerValues } from '@/server/operations/services/profile-answer-values';
import { listResponsesForProfiles } from '@/server/operations/services/profiles';
import { getQuestionGroupsBySurvey } from '@/server/read-models/survey-structure';
import type { SurveyCapability } from '@/shared/contracts/workspace';

import {
  type ProfilesSearchParams,
  profilesConditionQuery,
  resolveProfilesQuery,
} from './profiles-query';

export type { ProfilesSearchParams } from './profiles-query';

const NO_CAPABILITIES: ReadonlySet<SurveyCapability> = new Set();

function withQuery(href: string, query: string): string {
  return query === '' ? href : `${href}?${query}`;
}

/**
 * 응답 내역 화면의 본문 — 내부 콘솔(`app/(internal)`)과 외주 실사 링크 트리가 함께 쓰는 **한 벌**
 * (ADR-0026, ADR-0027).
 *
 * 형제 `overview-screen` 의 주석에 이 폴더의 규칙이 있다: **가로질러 읽는 화면만 여기 온다.**
 * 이 조립은 operations 집계·컨택 read-model·설문 구조를 함께 읽는다.
 *
 * 서버 페이지네이션 + URL state 동기화. 0건 케이스 분기:
 *  - 필터 활성 → ProfilesTable 의 "검색 결과가 없습니다" EmptyState
 *  - 필터 없는데도 0건 → 이 화면의 "아직 응답이 없습니다"
 *
 * ## 트리마다 다른 것
 *
 *  - `basePath` — 행의 「수정」과 「컬럼 설정」이 만드는 주소.
 *  - `capabilities` — 삭제·초기화·복원과 휴지통 보기는 `responses.manage`, 컬럼 설정은 그 쓰기의
 *    관문인 `survey.edit` 로 갈린다. 예전에는 `isExternalViewer()`(계정 유형)로 물었는데 그
 *    문은 계정을 요구해 링크 세션에서 던진다 — 판정 결과로 물으면 주체 종류가 늘어도 그대로다.
 *  - `scope` — 링크는 언제나 real 파티션이다.
 *  - `share` — 담당 범위(ADR-0035). 내부는 설문 전체, `/fw` 는 페이지가 링크 주체로 해석해 넘긴다 —
 *    나눈 링크에서는 자기 범위 대상의 응답만 보이고 공개 링크 응답은 빠진다.
 *
 * 관문(`responses.view`, 클라이언트 링크는 「응답 내역」 칩)은 라우트가 먼저 지난다 — 이 화면은 그 결과를
 * 받기만 한다.
 *
 * ## 클라이언트 링크 (ADR-0047)
 *
 * `/client/<token>/responses` 도 이 본문이다. 열·검색·필터·정렬·개인정보 열이 직원과 같고, 다른 것은 —
 * 관리 칸이 없다(삭제·복원·초기화·휴지통·컬럼 설정 없음) · 행 끝은 「응답 조회」 칩이면 「조회」, 아니면 없음 ·
 * 머리 오른쪽은 「엑셀 다운로드」 칩이면 지금 조건을 실은 내려받기 · **행의 응답 id·조사 대상 id 는 불투명한
 * 값으로 바뀌어 나간다**(`projectProfilesForClientLink`).
 */
export type ProfilesViewer =
  | {
      /** 내부 콘솔·외주 링크 — capability 로 관리 칸·컬럼 설정을 가른다. */
      kind: 'console';
      capabilities: ReadonlySet<SurveyCapability>;
    }
  | {
      kind: 'clientLink';
      /** 관문이 승인한 링크 — 조회 키를 이 링크에 묶는다. */
      linkId: string;
      /** 「응답 조회」 칩. */
      responseView: boolean;
      /** 「엑셀 다운로드」 칩이 열렸을 때의 내려받기 주소(조건 쿼리는 이 화면이 붙인다). 닫혔으면 없다. */
      exportHref?: string;
    };

interface Props {
  surveyId: string;
  /** 이 콘솔의 주소 접두 — 클라이언트 링크는 응답 내역 화면 자신의 주소(조회가 그 아래다). */
  basePath: string;
  viewer: ProfilesViewer;
  scope: OperationsDataScope;
  share: FieldworkShare;
  searchParams: ProfilesSearchParams;
}

export async function ProfilesScreen({
  surveyId,
  basePath,
  viewer,
  scope,
  share,
  searchParams: sp,
}: Props) {
  const capabilities = viewer.kind === 'console' ? viewer.capabilities : NO_CAPABILITIES;
  const canManageResponses = capabilities.has('responses.manage');
  const canConfigureColumns = capabilities.has('survey.edit');

  const query = await resolveProfilesQuery(surveyId, scope, share, sp, {
    allowDeletedView: canManageResponses,
  });
  const { displayColumns } = query;

  const [{ rows, total, page: clampedPage }, qs, groups] = await Promise.all([
    listResponsesForProfiles({
      surveyId,
      scope,
      share,
      pageSize: PROFILES_PAGE_SIZE,
      page: query.page,
      status: query.status,
      sort: query.sort,
      dir: query.dir,
      view: query.view,
      clauses: query.clauses,
      answerChoices: query.answerChoices,
      // 브라우저 ID·기기 사양은 모든 주체에게 컬럼 설정대로 보인다(ADR-0047).
      includeBrowserSignals: true,
    }),
    db
      .select({
        id: questionsTable.id,
        order: questionsTable.order,
        title: questionsTable.title,
        type: questionsTable.type,
        groupId: questionsTable.groupId,
        questionCode: questionsTable.questionCode,
        // 그룹 없이 pageBreakBefore 로만 페이지를 나누는 설문에서 이 필드가 빠지면
        // buildRenderSteps 가 전체를 한 페이지로 계산해 stepLocations 매칭이 전부 미스난다
        pageBreakBefore: questionsTable.pageBreakBefore,
      })
      .from(questionsTable)
      .where(eq(questionsTable.surveyId, surveyId))
      .orderBy(asc(questionsTable.order), asc(questionsTable.id)),
    getQuestionGroupsBySurvey(surveyId),
  ]);

  // 표시 스킴의 pii.* 컬럼만 현재 페이지 행 단위로 일괄 복호화.
  const piiKeys = displayColumns
    .filter((c) => c.key.startsWith('pii.'))
    .map((c) => c.key.slice('pii.'.length));
  const piiTargetIds = rows
    .map((r) => r.contactTargetId)
    .filter((id): id is string => id !== null);
  const piiByTarget =
    piiKeys.length > 0 && piiTargetIds.length > 0
      ? Object.fromEntries(await decryptPiiForTargets(piiTargetIds, piiKeys))
      : {};

  // 응답값 열 — 이 쪽 행의 응답에서 표시 중인 문항·칸 값만 꺼낸다.
  const answerColumnKeys = displayColumns
    .map((c) => c.key)
    .filter((k) => answerKeyOf(k) !== null);
  const answerValues =
    answerColumnKeys.length > 0
      ? await loadProfileAnswerValues(
          rows.map((r) => r.id),
          answerColumnKeys,
          query.answerChoices,
        )
      : {};

  // 클라이언트 링크 — 행 id 둘을 불투명 값으로 바꾸고 그 id 로 찾는 두 사전도 같이 바꾼다(ADR-0047).
  const shown =
    viewer.kind === 'clientLink'
      ? projectProfilesForClientLink({
          rows,
          answerValues,
          piiByTarget,
          linkId: viewer.linkId,
          viewKeys: viewer.responseView,
        })
      : { rows, answerValues, piiByTarget };
  const rowAction: ProfilesRowAction =
    viewer.kind === 'console'
      ? { kind: 'menu', canManage: canManageResponses }
      : viewer.responseView
        ? { kind: 'view' }
        : { kind: 'none' };
  // 내려받기는 지금 화면의 조건(쪽 번호 제외)을 그대로 싣는다 — 화면에서 본 목록 그대로가 파일이 된다.
  const exportHref =
    viewer.kind === 'clientLink' && viewer.exportHref !== undefined
      ? withQuery(viewer.exportHref, profilesConditionQuery(sp))
      : undefined;

  // currentStepId(페이지 step ID) → 대표 질문 order/번호 역매핑. 진행중 응답의 N/M·Qx 표기에 사용.
  const stepLocations = Object.fromEntries(buildStepLocationMap(qs, groups));
  const totalSteps = qs.length;

  const hasFilter = query.clauses.length > 0 || hasActiveFilters({ status: query.status });

  return (
    // 응답 내역은 컬럼 설정으로 열이 늘 수 있어 다른 운영 탭(max-w-7xl)보다 넓게 쓴다
    <main className="mx-auto max-w-[1440px] px-6 py-8">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-gray-900">
            {query.view === 'deleted' ? '삭제된 응답' : '응답 내역'}
          </h2>
          <p className="text-sm text-slate-500">
            {query.view === 'deleted'
              ? `삭제된 응답 — ${total.toLocaleString('ko-KR')}건. 복원하면 통계에 다시 포함됩니다.`
              : `응답자별 세션 트래킹 — ${total.toLocaleString('ko-KR')}건`}
          </p>
        </div>
        {canConfigureColumns && (
          <Link
            href={operationsPaths(basePath).profilesColumns}
            className={buttonVariants({ variant: 'outline' })}
          >
            컬럼 설정
          </Link>
        )}
        {exportHref !== undefined && (
          // 파일 응답이라 클라이언트 라우터가 가로채지 않게 일반 링크로 둔다(Next Link 가 아니다).
          <a href={exportHref} download className={buttonVariants({ variant: 'outline' })}>
            엑셀 다운로드
          </a>
        )}
      </div>

      <Card>
        <CardContent className="px-5 py-4">
          <div className="mb-4">
            <ProfilesFilterBar
              initialClauses={query.builderClauses.map((c) => ({
                op: c.op,
                source: c.condition.source,
                value: c.condition.value,
              }))}
              initialStatus={query.status}
              columnCandidates={query.columnCandidates}
              showDeleted={canManageResponses}
            />
          </div>

          {total === 0 && !hasFilter ? (
            <EmptyState
              message={query.view === 'deleted' ? '삭제된 응답이 없습니다' : '아직 응답이 없습니다'}
              description={query.view === 'deleted' ? '응답을 삭제하면 여기에 모입니다' : '응답이 들어오면 여기에 표시됩니다'}
            />
          ) : (
            <ProfilesTable
              rows={shown.rows}
              total={total}
              page={clampedPage}
              pageSize={PROFILES_PAGE_SIZE}
              sort={query.sort}
              dir={query.dir}
              stepLocations={stepLocations}
              totalSteps={totalSteps}
              surveyId={surveyId}
              view={query.view}
              hasContacts={query.hasContacts}
              basePath={basePath}
              rowAction={rowAction}
              columnScheme={displayColumns}
              piiByTarget={shown.piiByTarget}
              answerValues={shown.answerValues}
              filterableAnswerKeys={[...query.filterableAnswerKeys]}
            />
          )}
        </CardContent>
      </Card>
    </main>
  );
}
