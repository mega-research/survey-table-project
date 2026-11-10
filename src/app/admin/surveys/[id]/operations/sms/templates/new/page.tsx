import type { Metadata } from 'next';

import { SmsTemplateEditForm } from '@/features/operations/sms-template/sms-template-edit-form';
import { getVariableCatalog } from '@/server/read-models/variable-catalog';
import { getSmsLinkPlaceholder } from '@/server/sms/services/link-base';
import { getSmsPreviewSample } from '@/server/sms/services/preview';

export const metadata: Metadata = {
  title: '현황 - 새 문자 템플릿',
};

interface Props {
  params: Promise<{ id: string }>;
}

export default async function NewSmsTemplatePage({ params }: Props) {
  const { id: surveyId } = await params;
  const [catalog, sample] = await Promise.all([
    getVariableCatalog(surveyId),
    getSmsPreviewSample(surveyId),
  ]);

  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900">새 문자 템플릿</h1>
        <p className="mt-1 text-sm text-gray-500">
          조사 대상에게 보낼 설문 안내 문자의 문구를 작성합니다.
        </p>
      </div>
      <SmsTemplateEditForm
        surveyId={surveyId}
        // 문자 본문은 일반 명단 값만 받는다 — 링크 토큰(system)은 넣을 수 없다.
        catalog={catalog.filter((v) => v.category === 'attrs')}
        sample={sample}
        linkPlaceholder={getSmsLinkPlaceholder()}
      />
    </main>
  );
}
