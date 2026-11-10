import type { Metadata } from 'next';
import Link from 'next/link';

import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { SmsCampaignsList } from '@/features/operations/sms-campaign/sms-campaigns-list';
import { SmsSimulatedBanner } from '@/features/operations/sms-campaign/sms-simulated-banner';
import { getOperationsDataScope } from '@/server/data-scope';
import { listSmsCampaigns } from '@/server/sms/services/campaigns-read';

export const metadata: Metadata = {
  title: '현황 - 단체 문자',
};

interface Props {
  params: Promise<{ id: string }>;
}

export default async function SmsCampaignsListPage({ params }: Props) {
  const { id: surveyId } = await params;
  const scope = await getOperationsDataScope(surveyId);
  const campaigns = await listSmsCampaigns(surveyId, scope);
  const simulatedCount = campaigns.filter((c) => c.simulated).length;

  return (
    <main className="mx-auto max-w-7xl space-y-4 px-6 py-8">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-gray-900">단체 문자</h1>
          <p className="mt-1 text-sm text-gray-500">
            조사 대상에게 단체로 보낸 문자 회차와 결과를 봅니다. 총{' '}
            {campaigns.length.toLocaleString('ko-KR')}건.
          </p>
        </div>
        <Button asChild>
          <Link href={`/admin/surveys/${surveyId}/operations/sms/campaigns/new`}>
            <Plus className="mr-1.5 h-4 w-4" />
            단체 문자 보내기
          </Link>
        </Button>
      </div>
      {simulatedCount > 0 ? (
        <SmsSimulatedBanner
          detail={`아래 목록의 「가짜 발송」 표식이 붙은 ${simulatedCount.toLocaleString('ko-KR')}개 회차는 화면을 눌러 보기 위한 것으로, 조사 대상에게 문자가 가지 않았습니다.`}
        />
      ) : null}
      <SmsCampaignsList surveyId={surveyId} rows={campaigns} />
    </main>
  );
}
