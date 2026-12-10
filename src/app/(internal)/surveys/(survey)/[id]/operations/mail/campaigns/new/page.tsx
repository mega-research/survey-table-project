import Link from 'next/link';
import { redirect } from 'next/navigation';

import { CampaignWizard } from '@/features/operations/mail-campaign/campaign-wizard';
import type { CampaignFilterSnapshot } from '@/shared/contracts/mail';
import { clauseSnapshotValue } from '@/lib/operations/filter-shared';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { getMailTemplatesBySurvey } from '@/server/mail/services/templates';
import {
  CAMPAIGN_SORT_KEYS,
  previewCampaignCandidates,
  type CampaignSortDir,
} from '@/server/mail/services/campaigns-read';
import type { CampaignListSortKey } from '@/shared/contracts/mail-io';
import { resolveDefaultSortKey, resolveSortWithDefault } from '@/lib/contacts/default-sort';
import {
  contactFilterInputFromUrl,
  loadContactFilterContext,
  resolveContactFilter,
} from '@/server/read-models/contact-filter-resolution';
import { getOperationsDataScope } from '@/server/data-scope';
import { isExternalViewer } from '@/lib/auth/external-viewer';
import {
  mailPiiMaskKeys,
  mailShowsContactOwner,
  resolveMailDisplayColumns,
  resolveMailShowsResid,
} from '@/lib/contacts/mail-display-columns';
import { buildTemplateRedirectQuery } from '@/features/operations/mail-campaign/campaign-wizard-url';
import {
  parseHeaderFilterEntries,
  type HeaderFilterEntry,
} from '@/features/operations/filters/header-filter-url';
import { assertSurveyConsolePageAccess } from '@/server/page-survey-access';

const PAGE_SIZE = 20;

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    templateId?: string;
    col?: string | string[];
    q?: string | string[];
    op?: string | string[];
    hcol?: string | string[];
    hm?: string | string[];
    hv?: string | string[];
    unresponded?: string;
    sort?: string;
    dir?: string;
    page?: string;
  }>;
}

function toParamList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * searchParams 의 hcol/hm/hv → 스냅샷 엔트리. 직렬화 형상과 모드 검증은
 * parseHeaderFilterEntries 한 곳에만 두기 위해 URLSearchParams 로 되돌려 통과시킨다.
 */
function buildHeaderSnapshot(
  hcol: string | string[] | undefined,
  hm: string | string[] | undefined,
  hv: string | string[] | undefined,
): HeaderFilterEntry[] {
  const params = new URLSearchParams();
  for (const v of toParamList(hcol)) params.append('hcol', v);
  for (const v of toParamList(hm)) params.append('hm', v);
  for (const v of toParamList(hv)) params.append('hv', v);
  return parseHeaderFilterEntries(params);
}

function parsePage(value: string | undefined): number {
  const n = parseInt(value ?? '1', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export default async function NewCampaignPage({ params, searchParams }: Props) {
  const { id: surveyId } = await params;
  // 상위 레이아웃은 소프트 내비게이션에서 다시 돌지 않는다 — 세션이 폐기된 뒤에도
  // 이 페이지가 서비스를 직접 불러 데이터를 렌더할 수 있어 여기서 다시 묻는다 (티켓 10).
  // 발송 등록 화면이라 열람(mail.view)이 아니라 mail.send 를 요구한다.
  await assertSurveyConsolePageAccess(surveyId, 'mail.send');
  const sp = await searchParams;
  const scope = await getOperationsDataScope(surveyId);

  const templates = await getMailTemplatesBySurvey(surveyId);
  if (templates.length === 0) {
    return (
      <main className="mx-auto max-w-5xl px-6 py-8">
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center">
          <h1 className="text-lg font-semibold text-slate-900">먼저 메일 템플릿을 만드세요.</h1>
          <p className="mt-2 text-sm text-slate-500">
            단체 메일을 보내려면 발송할 메일 템플릿이 1개 이상 필요합니다.
          </p>
          <Link
            href={`/surveys/${surveyId}/operations/mail/templates/new`}
            className="mt-4 inline-block text-sm font-medium text-blue-600 hover:text-blue-700"
          >
            템플릿 만들러 가기 →
          </Link>
        </div>
      </main>
    );
  }

  // templateId 미지정이면 첫 템플릿으로 redirect — URL 일관성 유지.
  // 기존 쿼리는 보존한다 (재발송 동선의 필터·자동선택 유실 방지 — 헬퍼 주석 참조).
  if (!sp.templateId) {
    redirect(
      `/surveys/${surveyId}/operations/mail/campaigns/new?${buildTemplateRedirectQuery(
        sp,
        templates[0]!.id,
      )}`,
    );
  }

  // 「현재 컨택원」 조건은 내부 실사 운영 정보라 외부 계정 위저드에는 열·후보·선택지를 싣지 않는다.
  // 미리보기 표는 고정 컬럼이라 깔때기 후보에 고정 목록이 붙는다(surface: 'mail').
  const isExternal = await isExternalViewer();
  const filterCtx = await loadContactFilterContext(surveyId, scope, {
    isExternal,
    surface: 'mail',
    // 메일 탭은 계정만 연다(외주 링크에 mail.view 가 없다) — 담당 범위 축이 없다.
    share: FIELDWORK_SHARE_ALL,
  });
  const { scheme, resultCodes, assignmentOptions, columnCandidates } = filterCtx;
  const filter = await resolveContactFilter(filterCtx, contactFilterInputFromUrl(sp), {
    mode: 'read',
  });
  const { builderClauses, headerClauses } = filter;
  // 주소의 조건 중 지금 해석되지 않는 것(지워진 컨택원 등) — 해석에서 빠져 명단이 넓어진다.
  // 「미응답자 재발송」의 자동 전체 선택이 그 넓어진 명단을 고르지 않도록 위저드에 알린다.
  const unresolvedClauseCount = filter.unresolved.length;
  const unrespondedOnly = sp.unresponded === '1';

  // 주소에 정렬이 없으면 컬럼 설정의 기본 정렬 열(없으면 시스템ID). 명단 열 정렬은 그 열 하나만 받는다.
  const sort: CampaignListSortKey = resolveSortWithDefault(sp.sort, CAMPAIGN_SORT_KEYS, scheme);
  const dir: CampaignSortDir = sp.dir === 'desc' ? 'desc' : 'asc';

  // 컨택원 열은 내부 실사 정보라 외부 계정 표에는 켜 두어도 싣지 않는다.
  const mailColumns = resolveMailDisplayColumns(scheme, { includeContactOwner: !isExternal });
  const candidates = await previewCampaignCandidates({
    surveyId,
    scope,
    filter,
    unrespondedOnly,
    sort,
    dir,
    page: parsePage(sp.page),
    pageSize: PAGE_SIZE,
    piiMaskKeys: mailPiiMaskKeys(mailColumns),
    includeAssignment: mailShowsContactOwner(mailColumns),
  });

  // 스냅샷은 빌더/깔때기를 따로 담는다 — 깔때기의 in 모드 다중값은 {source,value,op}
  // 삼중항으로 표현할 수 없어 URL 과 동형인 hcol/hm/hv 를 그대로 보존한다.
  // 유효 절만 담기도록 파싱을 통과한 source 집합으로 원본 엔트리를 거른다.
  const validHeaderSources = new Set(headerClauses.map((c) => c.condition.source));
  const headerSnapshot = buildHeaderSnapshot(sp.hcol, sp.hm, sp.hv).filter((e) =>
    validHeaderSources.has(e.source),
  );
  const currentFilter: CampaignFilterSnapshot = {
    // 여러 값 조건은 values 에만 담겨 있다 — value 를 옮기면 전체 선택 · 발송이 조건 없이 넓어진다.
    clauses: builderClauses.map((c) => ({
      source: c.condition.source,
      value: clauseSnapshotValue(c.condition),
      op: c.op,
    })),
    ...(headerSnapshot.length > 0 ? { headerClauses: headerSnapshot } : {}),
    unrespondedOnly,
  };
  const initialClauses = builderClauses.map((c) => ({
    op: c.op,
    source: c.condition.source,
    value: clauseSnapshotValue(c.condition),
  }));

  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <div className="mb-6">
        <Link
          href={`/surveys/${surveyId}/operations/mail/campaigns`}
          className="text-sm text-slate-500 hover:text-slate-700"
        >
          ← 단체 발송
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-gray-900">새 단체 메일</h1>
        <p className="mt-1 text-sm text-gray-500">
          템플릿을 고르고, 수신자를 필터링한 뒤, 명단을 확정해 발송을 시작합니다.
        </p>
      </div>

      <CampaignWizard
        surveyId={surveyId}
        templates={templates}
        candidates={{
          rows: candidates.rows,
          total: candidates.total,
          page: candidates.page,
          pageSize: PAGE_SIZE,
          exclusions: candidates.exclusions,
        }}
        currentFilter={currentFilter}
        initialTemplateId={sp.templateId}
        columnCandidates={columnCandidates}
        resultCodeOptions={resultCodes}
        assignmentOptions={assignmentOptions}
        unresolvedClauseCount={unresolvedClauseCount}
        initialClauses={initialClauses}
        sort={sort}
        defaultSortKey={resolveDefaultSortKey(scheme)}
        dir={dir}
        mailColumns={mailColumns}
        showResid={resolveMailShowsResid(scheme)}
      />
    </main>
  );
}
