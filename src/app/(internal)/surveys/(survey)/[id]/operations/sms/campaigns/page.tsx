import type { Metadata } from 'next';
import Link from 'next/link';

import { Plus } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button';
import { SmsCampaignsList } from '@/features/operations/sms-campaign/sms-campaigns-list';
import { SmsSimulatedBanner } from '@/features/operations/sms-campaign/sms-simulated-banner';
import { getOperationsDataScope } from '@/server/data-scope';
import { listSmsCampaigns } from '@/server/sms/services/campaigns-read';
import { internalOperationsPaths } from '@/utils/operations-paths';
import { assertSurveyConsolePageAccess } from '@/server/page-survey-access';

export const metadata: Metadata = {
  title: '현황 - 단체 문자',
};

interface Props {
  params: Promise<{ id: string }>;
}

export default async function SmsCampaignsListPage({ params }: Props) {
  const { id: surveyId } = await params;
  // 문자는 메일 탭의 칸을 함께 쓴다(2026-12-04) — 보기 mail.view · 쓰기 mail.send. 레이아웃은 소프트 내비게이션에서
  // 다시 돌지 않으므로 페이지마다 관문을 둔다(src/server/AGENTS.md 「RSC 페이지는 자기 가드를 갖는다」).
  await assertSurveyConsolePageAccess(surveyId, 'mail.view');
  const scope = await getOperationsDataScope(surveyId);
  const campaigns = await listSmsCampaigns(surveyId, scope);
  const simulatedCount = campaigns.filter((c) => c.simulated).length;

  return (
    <main className="mx-auto max-w-7xl space-y-10 px-6 py-8">
      <section className="space-y-3">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-gray-900">단체 문자</h1>
            <p className="mt-1 text-sm text-gray-500">
              조사 대상에게 단체로 보낸 문자 회차와 결과를 봅니다. 총{' '}
              {campaigns.length.toLocaleString('ko-KR')}건.
            </p>
          </div>
          <Link href={internalOperationsPaths(surveyId).smsCampaignNew} className={buttonVariants()}>
            <Plus className="mr-1.5 h-4 w-4" />
            단체 문자 보내기
          </Link>
        </div>
        {simulatedCount > 0 ? (
          <SmsSimulatedBanner
            detail={`아래 목록의 「가짜 발송」 표식이 붙은 ${simulatedCount.toLocaleString('ko-KR')}개 회차는 화면을 눌러 보기 위한 것으로, 조사 대상에게 문자가 가지 않았습니다.`}
          />
        ) : null}
        <SmsCampaignsList surveyId={surveyId} rows={campaigns} />
      </section>
    </main>
  );
}
