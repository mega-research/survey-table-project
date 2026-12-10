import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Card } from '@/components/ui/card';
import { LocalDateTime } from '@/components/ui/local-date-time';
import { CampaignCounter, CampaignMeta } from '@/features/operations/campaign-detail-parts';
import { SmsCampaignRefreshButton } from '@/features/operations/sms-campaign/sms-campaign-refresh-button';
import { SmsCampaignResendButton } from '@/features/operations/sms-campaign/sms-campaign-resend-button';
import {
  SmsFallbackChainNotice,
  smsCampaignHeading,
} from '@/features/operations/sms-campaign/sms-fallback-chain-notice';
import { SmsRecipientsTable } from '@/features/operations/sms-campaign/sms-recipients-table';
import { SmsSimulatedBanner } from '@/features/operations/sms-campaign/sms-simulated-banner';
import {
  SMS_CAMPAIGN_STATUS_META,
  isSmsCampaignInFlight,
  smsCampaignCostText,
} from '@/features/operations/sms-campaign/sms-status';
import { isExternalViewer } from '@/lib/auth/external-viewer';
import {
  mailPiiMaskKeys,
  mailShowsContactOwner,
  resolveMailDisplayColumns,
  resolveMailShowsResid,
} from '@/lib/contacts/mail-display-columns';
import { FAKE_SMS_RESULT_GUIDE } from '@/lib/sms/fake-result';
import { smsFallbackPendingNotice } from '@/lib/sms/fallback-gate';
import { db } from '@/db';
import { getOperationsDataScope } from '@/server/data-scope';
import { getContactColumnScheme } from '@/server/read-models/contacts';
import {
  countSmsFallbackPending,
  getSmsCampaignDetail,
  listSmsCampaignRecipients,
} from '@/server/sms/services/campaigns-read';
import { resolveSmsSendAvailability } from '@/server/sms/services/send-availability';
import { internalOperationsPaths } from '@/utils/operations-paths';
import { assertSurveyConsolePageAccess } from '@/server/page-survey-access';

export const metadata: Metadata = {
  title: '현황 - 문자 회차',
};

const PAGE_SIZE = 25;

interface Props {
  params: Promise<{ id: string; cid: string }>;
  searchParams: Promise<{ page?: string }>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parsePage(value: string | undefined): number {
  const n = parseInt(value ?? '1', 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export default async function SmsCampaignDetailPage({ params, searchParams }: Props) {
  const { id: surveyId, cid } = await params;
  // 문자는 메일 탭의 칸을 함께 쓴다(2026-12-04) — 보기 mail.view · 쓰기 mail.send. 레이아웃은 소프트 내비게이션에서
  // 다시 돌지 않으므로 페이지마다 관문을 둔다(src/server/AGENTS.md 「RSC 페이지는 자기 가드를 갖는다」).
  await assertSurveyConsolePageAccess(surveyId, 'mail.view');
  const sp = await searchParams;
  if (!UUID_PATTERN.test(cid)) notFound();

  const scope = await getOperationsDataScope(surveyId);
  const campaign = await getSmsCampaignDetail(surveyId, cid, scope);
  if (!campaign) notFound();

  // 수신자 표는 「발송 표 표시」를 켠 개인정보 열의 가린 값을 실어야 해서 스킴을 먼저 읽는다(메일 회차 상세와 같다).
  const [scheme, isExternal, fallbackPending] = await Promise.all([
    getContactColumnScheme(surveyId, scope),
    isExternalViewer(),
    countSmsFallbackPending(campaign.id),
  ]);
  // 컨택원은 내부 실사 정보라 외부 주체 화면에는 켜 두어도 싣지 않는다(메일 회차 상세와 같은 판정).
  const displayColumns = resolveMailDisplayColumns(scheme, { includeContactOwner: !isExternal });
  const recipients = await listSmsCampaignRecipients({
    campaignId: campaign.id,
    page: parsePage(sp.page),
    pageSize: PAGE_SIZE,
    piiMaskKeys: mailPiiMaskKeys(displayColumns),
    includeAssignment: mailShowsContactOwner(displayColumns),
  });
  // 다음 순위 발송을 기다리는 수신자가 있으면 지금 판정(대체 발송과 같은 함수)으로 왜 기다리는지 알린다.
  const fallbackNotice =
    fallbackPending > 0
      ? smsFallbackPendingNotice(fallbackPending, {
          parentSimulated: campaign.simulated,
          availability: await resolveSmsSendAvailability(db, {
            surveyId,
            isTest: campaign.isTest,
            recipientCount: fallbackPending,
            purpose: 'fallback',
            inheritedSimulated: campaign.simulated,
          }),
        })
      : null;
  const cost = smsCampaignCostText(campaign);

  const base = internalOperationsPaths(surveyId).smsCampaigns;
  const status = SMS_CAMPAIGN_STATUS_META[campaign.status];
  const inFlight = Math.max(
    0,
    campaign.recipientCount -
      campaign.deliveredCount -
      campaign.failedCount -
      campaign.skippedUnsubscribedCount,
  );

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-6 py-8">
      <div>
        <Link href={base} className="text-sm text-slate-500 hover:text-slate-700">
          ← 단체 문자
        </Link>
      </div>

      {/* 메타 카드 — 메일 회차 상세와 같은 칸 */}
      <Card className="space-y-4 p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${status.tone}`}
              >
                {status.label}
              </span>
              {campaign.isTest ? (
                <span className="inline-flex items-center rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">
                  테스트
                </span>
              ) : null}
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              {smsCampaignHeading(campaign)}
            </h1>
            {campaign.fallbackEnabled ? null : (
              <p className="text-sm text-slate-500">
                다음 순위로 보내기 꺼짐 — 없는 번호로 확정돼도 다음 번호로 다시 보내지 않는 회차입니다.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isSmsCampaignInFlight(campaign.status) ? <SmsCampaignRefreshButton /> : null}
            {campaign.status === 'rejected' && campaign.kind === 'bulk' ? (
              <SmsCampaignResendButton
                surveyId={surveyId}
                campaignId={campaign.id}
                recipientCount={campaign.recipientCount}
              />
            ) : null}
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-4 border-t border-slate-200 pt-4 text-sm sm:grid-cols-4">
          <CampaignMeta label="등록일시" value={<LocalDateTime value={campaign.createdAt} />} />
          <CampaignMeta label="발송 시작" value={<LocalDateTime value={campaign.startedAt} />} />
          <CampaignMeta label="발송 완료" value={<LocalDateTime value={campaign.completedAt} />} />
          <CampaignMeta
            label="비용"
            value={
              <>
                {cost.text}
                {cost.provisional ? (
                  <span
                    className="ml-1 inline-flex items-center rounded-full bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600"
                    title="결과가 다 정해지면 과금 금액으로 확정됩니다"
                  >
                    잠정
                  </span>
                ) : null}
              </>
            }
          />
        </dl>
      </Card>

      <SmsFallbackChainNotice base={base} campaign={campaign} />
      {campaign.simulated ? <SmsSimulatedBanner detail={FAKE_SMS_RESULT_GUIDE} /> : null}
      {campaign.status === 'rejected' && campaign.rejectReason ? (
        <p role="alert" className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          접수 실패 — {campaign.rejectReason}. 문자는 한 통도 나가지 않았고 다음 순위 번호로도 넘기지
          않았습니다.
        </p>
      ) : null}
      {fallbackNotice ? (
        <p
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          {fallbackNotice}
        </p>
      ) : null}

      {/* 카운터 카드 — 메일 「발송 현황」과 같은 칸. 문자 수신자 표는 상태로 거르지 않아 링크가 없다 */}
      <Card className="p-6">
        <h2 className="mb-4 text-base font-semibold text-slate-900">발송 현황</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <CampaignCounter label="대상" value={campaign.recipientCount} />
          <CampaignCounter label="받음" value={campaign.deliveredCount} tone="emerald" />
          <CampaignCounter label="실패" value={campaign.failedCount} tone="rose" />
          <CampaignCounter
            label="발송 중"
            value={inFlight}
            tone="blue"
            hint="접수됐으나 아직 결과가 오지 않은 수신자입니다."
          />
          <CampaignCounter
            label="건너뜀"
            value={campaign.skippedUnsubscribedCount}
            hint="발송 직전 재확인에서 건너뛴 수신자입니다."
          />
        </div>
        {isSmsCampaignInFlight(campaign.status) ? (
          <p className="mt-3 text-sm text-slate-600">
            결과가 오는 대로 채워집니다. 「새로 고침」으로 지금 상태를 다시 읽을 수 있습니다.
          </p>
        ) : null}
      </Card>

      <Card className="p-6">
        <h2 className="text-base font-semibold text-slate-900">보낸 문구</h2>
        <p className="mt-1 text-xs text-slate-500">
          발송 시점의 템플릿 글자입니다. 명단 값 치환 · 개인 링크 줄 · 수신거부 문구는 수신자마다
          붙어 나갔습니다.
        </p>
        <dl className="mt-4 space-y-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500">제목</dt>
            <dd className="mt-0.5 text-slate-900">{campaign.titleSnapshot || '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">본문</dt>
            <dd className="mt-0.5 break-words whitespace-pre-wrap text-slate-900">
              {campaign.bodySnapshot || '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">버튼 이름</dt>
            <dd className="mt-0.5 text-slate-900">{campaign.buttonLabelSnapshot}</dd>
          </div>
        </dl>
      </Card>

      <SmsRecipientsTable
        basePath={`${base}/${campaign.id}`}
        rows={recipients.rows}
        total={recipients.total}
        page={recipients.page}
        pageSize={PAGE_SIZE}
        displayColumns={displayColumns}
        showResid={resolveMailShowsResid(scheme)}
        {...(campaign.fallbackCampaign
          ? { fallbackCampaignHref: `${base}/${campaign.fallbackCampaign.id}` }
          : {})}
      />
    </main>
  );
}
