import type { Metadata } from 'next';
import Link from 'next/link';

import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { SmsTemplateList } from '@/features/operations/sms-template/sms-template-list';
import { getSmsTemplatesBySurvey } from '@/server/sms/services/templates';

export const metadata: Metadata = {
  title: '현황 - 문자 템플릿',
};

interface Props {
  params: Promise<{ id: string }>;
}

export default async function SmsTemplatesListPage({ params }: Props) {
  const { id: surveyId } = await params;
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
        <Button asChild>
          <Link href={`/admin/surveys/${surveyId}/operations/sms/templates/new`}>
            <Plus className="mr-1.5 h-4 w-4" />
            새 템플릿
          </Link>
        </Button>
      </div>
      <SmsTemplateList surveyId={surveyId} templates={templates} />
    </main>
  );
}
