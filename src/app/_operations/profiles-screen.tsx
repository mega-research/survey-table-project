import Link from 'next/link';

import { asc, eq } from 'drizzle-orm';

import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { db } from '@/db';
import { questions as questionsTable } from '@/db/schema';
import { EmptyState } from '@/features/operations/empty-state';
import { operationsPaths } from '@/utils/operations-paths';
import { ProfilesFilterBar } from '@/features/operations/profiles/profiles-filter-bar';
import { ProfilesTable } from '@/features/operations/profiles/profiles-table';
import { decryptPiiForTargets } from '@/lib/crypto/contact-pii-repo';
import { answerKeyOf } from '@/lib/operations/profile-columns-format';
import {
  PROFILES_PAGE_SIZE,
  buildStepLocationMap,
  hasActiveFilters,
} from '@/lib/operations/profiles-format';
import type { OperationsDataScope } from '@/server/data-scope';
import type { FieldworkShare } from '@/server/fieldwork-share-scope';
import { loadProfileAnswerValues } from '@/server/operations/services/profile-answer-values';
import { listResponsesForProfiles } from '@/server/operations/services/profiles';
import { getQuestionGroupsBySurvey } from '@/server/read-models/survey-structure';
import type { SurveyCapability } from '@/shared/contracts/workspace';

import { type ProfilesSearchParams, resolveProfilesQuery } from './profiles-query';

export type { ProfilesSearchParams } from './profiles-query';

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
 * 관문(`responses.view`)은 라우트가 먼저 지난다 — 이 화면은 그 결과를 받기만 한다.
 */
interface Props {
  surveyId: string;
  /** 이 콘솔의 주소 접두. */
  basePath: string;
  capabilities: ReadonlySet<SurveyCapability>;
  scope: OperationsDataScope;
  share: FieldworkShare;
  searchParams: ProfilesSearchParams;
}

export async function ProfilesScreen({
  surveyId,
  basePath,
  capabilities,
  scope,
  share,
  searchParams: sp,
}: Props) {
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
              rows={rows}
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
              rowAction={{ kind: 'menu', canManage: canManageResponses }}
              columnScheme={displayColumns}
              piiByTarget={piiByTarget}
              answerValues={answerValues}
              filterableAnswerKeys={[...query.filterableAnswerKeys]}
            />
          )}
        </CardContent>
      </Card>
    </main>
  );
}
