import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { SmsTemplateEditForm } from '@/features/operations/sms-template/sms-template-edit-form';
import { getVariableCatalog } from '@/server/read-models/variable-catalog';
import { getSmsLinkPlaceholder } from '@/server/sms/services/link-base';
import { getSmsPreviewSample } from '@/server/sms/services/preview';
import { getSmsTemplate } from '@/server/sms/services/templates';

export const metadata: Metadata = {
  title: '현황 - 문자 템플릿 편집',
};

interface Props {
  params: Promise<{ id: string; tid: string }>;
}

export default async function EditSmsTemplatePage({ params }: Props) {
  const { id: surveyId, tid: templateId } = await params;
  const template = await getSmsTemplate(surveyId, templateId);
  if (!template) notFound();

  const [catalog, sample] = await Promise.all([
    getVariableCatalog(surveyId),
    getSmsPreviewSample(surveyId),
  ]);

  return (
    <main className="mx-auto max-w-6xl px-6 py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900">문자 템플릿 편집</h1>
        <p className="mt-1 text-sm text-gray-500">{template.name}</p>
      </div>
      <SmsTemplateEditForm
        surveyId={surveyId}
        // 문자 본문은 일반 명단 값만 받는다 — 링크 토큰(system)은 넣을 수 없다.
        catalog={catalog.filter((v) => v.category === 'attrs')}
        sample={sample}
        linkPlaceholder={getSmsLinkPlaceholder()}
        template={template}
      />
    </main>
  );
}
