import type { Metadata } from 'next';

import { SmsTemplateEditForm } from '@/features/operations/sms-template/sms-template-edit-form';
import { getVariableCatalog } from '@/server/read-models/variable-catalog';
import { getSmsLinkPlaceholder } from '@/server/sms/services/link-base';
import { getSmsPreviewSample } from '@/server/sms/services/preview';
import { assertSurveyConsolePageAccess } from '@/server/page-survey-access';

export const metadata: Metadata = {
  title: '현황 - 새 문자 템플릿',
};

interface Props {
  params: Promise<{ id: string }>;
}

export default async function NewSmsTemplatePage({ params }: Props) {
  const { id: surveyId } = await params;
  // 문자는 메일 탭의 칸을 함께 쓴다(2026-12-04) — 보기 mail.view · 쓰기 mail.send. 레이아웃은 소프트 내비게이션에서
  // 다시 돌지 않으므로 페이지마다 관문을 둔다(src/server/AGENTS.md 「RSC 페이지는 자기 가드를 갖는다」).
  await assertSurveyConsolePageAccess(surveyId, 'mail.send');
  const [catalog, sample] = await Promise.all([
    getVariableCatalog(surveyId),
    getSmsPreviewSample(surveyId),
  ]);

  return (
    <main className="mx-auto max-w-5xl px-6 py-8">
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
