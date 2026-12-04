import type { Metadata } from 'next';
import Link from 'next/link';

import { Plus } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button';
import { SmsTemplateList } from '@/features/operations/sms-template/sms-template-list';
import { getSmsTemplatesBySurvey } from '@/server/sms/services/templates';
import { internalOperationsPaths } from '@/utils/operations-paths';
import { assertSurveyConsolePageAccess } from '@/server/page-survey-access';

export const metadata: Metadata = {
  title: '현황 - 문자 템플릿',
};

interface Props {
  params: Promise<{ id: string }>;
}

export default async function SmsTemplatesListPage({ params }: Props) {
  const { id: surveyId } = await params;
  // 문자는 메일 탭의 칸을 함께 쓴다(2026-12-04) — 보기 mail.view · 쓰기 mail.send. 레이아웃은 소프트 내비게이션에서
  // 다시 돌지 않으므로 페이지마다 관문을 둔다(src/server/AGENTS.md 「RSC 페이지는 자기 가드를 갖는다」).
  await assertSurveyConsolePageAccess(surveyId, 'mail.view');
  const templates = await getSmsTemplatesBySurvey(surveyId);

  return (
    <main className="mx-auto max-w-7xl px-6 py-8">
      <div className="mb-6 flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-gray-900">문자 템플릿</h1>
          <p className="mt-1 text-sm text-gray-500">
            조사 대상에게 보낼 설문 안내 문자의 문구를 관리합니다.
          </p>
        </div>
        <Link href={internalOperationsPaths(surveyId).smsTemplateNew} className={buttonVariants()}>
          <Plus className="mr-1.5 h-4 w-4" />
          새 템플릿
        </Link>
      </div>
      <SmsTemplateList surveyId={surveyId} templates={templates} />
    </main>
  );
}
