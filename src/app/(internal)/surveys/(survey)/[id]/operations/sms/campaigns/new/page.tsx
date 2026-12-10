import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { SmsCampaignWizard } from '@/features/operations/sms-campaign/sms-campaign-wizard';
import { isExternalViewer } from '@/lib/auth/external-viewer';
import {
  mailPiiMaskKeys,
  mailShowsContactOwner,
  resolveMailDisplayColumns,
  resolveMailShowsResid,
} from '@/lib/contacts/mail-display-columns';
import { HEADER_FILTER_MODES, type HeaderFilterMode, clauseSnapshotValue } from '@/lib/operations/filter-shared';
import {
  smsLatestStatusHeaderEntry,
  splitSmsLatestStatusHeader,
} from '@/lib/sms/latest-status-filter';
import { isStandingSmsSendBlock, smsSendBlockMessage } from '@/lib/sms/send-availability';
import { db } from '@/db';
import { getOperationsDataScope } from '@/server/data-scope';
import {
  contactFilterInputFromUrl,
  loadContactFilterContext,
  resolveContactFilter,
} from '@/server/read-models/contact-filter-resolution';
import { listSmsCandidates } from '@/server/sms/services/campaigns-read';
import { getSmsLinkPlaceholder } from '@/server/sms/services/link-base';
import { getSmsPreviewSample } from '@/server/sms/services/preview';
import { resolveSmsSendAvailability } from '@/server/sms/services/send-availability';
import { getSmsTemplatesBySurvey } from '@/server/sms/services/templates';
import type { SmsCampaignFilterSnapshot } from '@/shared/contracts/sms';
import { internalOperationsPaths } from '@/utils/operations-paths';
import { assertSurveyConsolePageAccess } from '@/server/page-survey-access';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';

export const metadata: Metadata = {
  title: '현황 - 단체 문자 보내기',
};

const PAGE_SIZE = 20;

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    templateId?: string;
    col?: string | string[];
    q?: string | string[];
    op?: string | string[];
    /** 머리글 조건 — 컨택원(조사 대상 필터 해석) · 「최근 문자」(`lib/sms/latest-status-filter`) */
    hcol?: string | string[];
    hm?: string | string[];
    hv?: string | string[];
    unresponded?: string;
    page?: string;
  }>;
}

function isHeaderFilterMode(mode: string): mode is HeaderFilterMode {
  return (HEADER_FILTER_MODES as readonly string[]).includes(mode);
}

function parsePage(value: string | undefined): number {
  const n = parseInt(value ?? '1', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function toQuery(sp: Record<string, string | string[] | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      params.append(key, v);
    }
  }
  return params.toString();
}

export default async function NewSmsCampaignPage({ params, searchParams }: Props) {
  const { id: surveyId } = await params;
  // 문자는 메일 탭의 칸을 함께 쓴다(2026-12-04) — 보기 mail.view · 쓰기 mail.send. 레이아웃은 소프트 내비게이션에서
  // 다시 돌지 않으므로 페이지마다 관문을 둔다(src/server/AGENTS.md 「RSC 페이지는 자기 가드를 갖는다」).
  await assertSurveyConsolePageAccess(surveyId, 'mail.send');
  const sp = await searchParams;
  const base = internalOperationsPaths(surveyId).sms;

  const templates = await getSmsTemplatesBySurvey(surveyId);
  if (templates.length === 0) {
    return (
      <main className="mx-auto max-w-5xl px-6 py-8">
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-12 text-center">
          <h1 className="text-lg font-semibold text-slate-900">먼저 문자 템플릿을 만드세요.</h1>
          <p className="mt-2 text-sm text-slate-500">
            단체 문자를 보내려면 보낼 문자 템플릿이 1개 이상 필요합니다.
          </p>
          <Link
            href={`${base}/templates/new`}
            className="mt-4 inline-block text-sm font-medium text-blue-600 hover:text-blue-700"
          >
            템플릿 만들러 가기 →
          </Link>
        </div>
      </main>
    );
  }

  // 템플릿을 주소에 못박는다 — 없는 · 지운 템플릿 id 면 첫 템플릿으로 맞춘다(고른 조건은 지킨다).
  const selected = templates.find((t) => t.id === sp.templateId);
  if (!selected) {
    redirect(`${base}/campaigns/new?${toQuery({ ...sp, templateId: templates[0]!.id })}`);
  }

  const scope = await getOperationsDataScope(surveyId);
  // 문자 화면은 내부 계정만 연다(mail.send) — 컨택원 조건까지 싣는다(표시 열의 외부 주체 판정은 아래에서 따로).
  const filterCtx = await loadContactFilterContext(surveyId, scope, {
    isExternal: false,
    surface: 'contacts',
    share: FIELDWORK_SHARE_ALL,
  });
  // 「최근 문자」 머리글 조건은 조사 대상 필터 해석이 아는 열이 아니다 — 먼저 떼어 따로 건다.
  // 읽지 못한 값은 버리되(읽기) 아래 「적용할 수 없는 조건」 경고 수에 센다.
  const urlInput = contactFilterInputFromUrl(sp);
  const latestSms = splitSmsLatestStatusHeader(urlInput.headerClauses);
  const filter = await resolveContactFilter(
    filterCtx,
    { ...urlInput, headerClauses: latestSms.contactHeaderClauses },
    { mode: 'read' },
  );
  const unrespondedOnly = sp.unresponded === '1';

  // 대상 표의 열은 메일 위저드와 같은 「발송 표 표시」 설정이다 — 개인정보 열은 가린 값만 싣는다(평문 0).
  // 컨택원은 내부 실사 정보라 외부 주체 화면에는 켜 두어도 싣지 않는다.
  const isExternal = await isExternalViewer();
  const displayColumns = resolveMailDisplayColumns(filterCtx.scheme, { includeContactOwner: !isExternal });

  const [candidates, previewSample] = await Promise.all([
    listSmsCandidates({
      surveyId,
      scope,
      filter,
      unrespondedOnly,
      latestSmsStatuses: latestSms.statuses,
      page: parsePage(sp.page),
      pageSize: PAGE_SIZE,
      piiMaskKeys: mailPiiMaskKeys(displayColumns),
      includeAssignment: mailShowsContactOwner(displayColumns),
    }),
    getSmsPreviewSample(surveyId),
  ]);

  // 화면이 실제로 건 조건만 스냅샷 · 「필터 결과 전체 선택」으로 다시 보낸다 — 해석을 통과한 머리글 조건(컨택원 등)과
  // 읽은 「최근 문자」 값. 둘이 다르면 전체 선택이 화면에 보인 것과 다른 대상을 고른다.
  const validHeaderSources = new Set(filter.headerClauses.map((c) => c.condition.source));
  const headerClauses = [
    ...latestSms.contactHeaderClauses.flatMap((h) =>
      validHeaderSources.has(h.source) && isHeaderFilterMode(h.mode)
        ? [{ source: h.source, mode: h.mode, hv: h.hv }]
        : [],
    ),
    ...(latestSms.statuses ? [smsLatestStatusHeaderEntry(latestSms.statuses)] : []),
  ];
  const currentFilter: SmsCampaignFilterSnapshot = {
    // 여러 값 조건은 values 에만 담겨 있다 — value 를 옮기면 전체 선택 · 발송이 조건 없이 넓어진다.
    clauses: filter.builderClauses.map((c) => ({
      source: c.condition.source,
      value: clauseSnapshotValue(c.condition),
      op: c.op,
    })),
    ...(headerClauses.length > 0 ? { headerClauses } : {}),
    unrespondedOnly,
  };
  // 화면째 막는 것은 기다려도 풀리지 않는 이유(연결 전 · 보관기한)뿐이다. 야간 · 한도 · 잔액은
  // 발송 확인 창의 사전 점검이 그때의 인원 · 숫자로 다시 판정해 알린다(인원을 모르는 지금은 보지 않는다).
  const availability = await resolveSmsSendAvailability(db, {
    surveyId,
    isTest: scope === 'test',
    recipientCount: null,
  });
  const standingBlock =
    availability.kind === 'blocked' && isStandingSmsSendBlock(availability.reason)
      ? availability
      : null;

  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <div className="mb-6">
        <Link href={`${base}/campaigns`} className="text-sm text-slate-500 hover:text-slate-700">
          ← 단체 문자
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-gray-900">단체 문자 보내기</h1>
        <p className="mt-1 text-sm text-gray-500">
          템플릿을 고르고, 조사 대상을 걸러 고른 뒤 발송을 시작합니다.
        </p>
      </div>

      <SmsCampaignWizard
        surveyId={surveyId}
        templates={templates}
        initialTemplateId={selected.id}
        candidates={{
          rows: candidates.rows,
          total: candidates.total,
          page: candidates.page,
          pageSize: PAGE_SIZE,
          excludedByContactResult: candidates.excludedByContactResult,
        }}
        currentFilter={currentFilter}
        initialClauses={filter.builderClauses.map((c) => ({
          op: c.op,
          source: c.condition.source,
          value: clauseSnapshotValue(c.condition),
        }))}
        columnCandidates={filterCtx.columnCandidates}
        resultCodeOptions={filterCtx.resultCodes}
        assignmentOptions={filterCtx.assignmentOptions}
        unresolvedClauseCount={filter.unresolved.length + (latestSms.unknownCount > 0 ? 1 : 0)}
        displayColumns={displayColumns}
        showResid={resolveMailShowsResid(filterCtx.scheme)}
        sendMode={
          standingBlock
            ? {
                kind: 'blocked',
                message: smsSendBlockMessage(standingBlock),
                // 연결 전 운영의 실 파티션만 — 테스트 모드에서는 가짜 발송으로 눌러 볼 수 있다.
                canTryInTestMode: standingBlock.reason === 'not_configured',
              }
            : { kind: availability.kind === 'simulated' ? 'simulated' : 'real' }
        }
        previewSample={previewSample}
        linkPlaceholder={getSmsLinkPlaceholder()}
      />
    </main>
  );
}
