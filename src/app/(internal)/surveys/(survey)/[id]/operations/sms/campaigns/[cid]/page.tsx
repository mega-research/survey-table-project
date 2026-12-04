import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Card } from '@/components/ui/card';
import { LocalDateTime } from '@/components/ui/local-date-time';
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
import { resolveMailDisplayColumns, resolveMailShowsResid } from '@/lib/contacts/mail-display-columns';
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

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-md border border-slate-200 bg-white px-4 py-3">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`mt-1 text-xl font-semibold tabular-nums ${tone ?? 'text-slate-900'}`}>
        {value.toLocaleString('ko-KR')}
      </dd>
    </div>
  );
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

  const [recipients, scheme, fallbackPending] = await Promise.all([
    listSmsCampaignRecipients({ campaignId: campaign.id, page: parsePage(sp.page), pageSize: PAGE_SIZE }),
    getContactColumnScheme(surveyId, scope),
    countSmsFallbackPending(campaign.id),
  ]);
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
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-gray-900">
              {smsCampaignHeading(campaign)}
            </h1>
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
          {isSmsCampaignInFlight(campaign.status) ? <SmsCampaignRefreshButton /> : null}
          {campaign.status === 'rejected' && campaign.kind === 'bulk' ? (
            <SmsCampaignResendButton
              surveyId={surveyId}
              campaignId={campaign.id}
              recipientCount={campaign.recipientCount}
            />
          ) : null}
        </div>
        <p className="mt-1 text-sm text-gray-500">
          보낸 일시 <LocalDateTime value={campaign.createdAt} />
          {campaign.completedAt ? (
            <>
              {' · '}완료 <LocalDateTime value={campaign.completedAt} />
            </>
          ) : null}
          {campaign.fallbackEnabled ? null : ' · 다음 순위로 보내기 꺼짐'}
          {cost.text === '—' ? null : (
            <>
              {' · '}비용 {cost.text}
              {cost.provisional ? ' (잠정 — 결과가 다 정해지면 과금 금액으로 확정)' : ''}
            </>
          )}
        </p>
      </div>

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
      {isSmsCampaignInFlight(campaign.status) ? (
        <p className="text-sm text-slate-600">
          결과가 오는 대로 채워집니다. 「새로 고침」으로 지금 상태를 다시 읽을 수 있습니다.
        </p>
      ) : null}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="대상" value={campaign.recipientCount} />
        <Stat label="받음" value={campaign.deliveredCount} tone="text-emerald-700" />
        <Stat label="실패" value={campaign.failedCount} tone="text-rose-700" />
        <Stat label="발송 중" value={inFlight} />
        <Stat label="건너뜀" value={campaign.skippedUnsubscribedCount} />
      </dl>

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

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          수신자 {recipients.total.toLocaleString('ko-KR')}명
        </h2>
        <SmsRecipientsTable
          basePath={`${base}/${campaign.id}`}
          rows={recipients.rows}
          total={recipients.total}
          page={recipients.page}
          pageSize={PAGE_SIZE}
          displayColumns={resolveMailDisplayColumns(scheme).filter((c) => c.kind === 'attrs')}
          showResid={resolveMailShowsResid(scheme)}
          {...(campaign.fallbackCampaign
            ? { fallbackCampaignHref: `${base}/${campaign.fallbackCampaign.id}` }
            : {})}
        />
      </section>
    </main>
  );
}
