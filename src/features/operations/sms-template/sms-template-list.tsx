import Link from 'next/link';

import { MessageSquareText } from 'lucide-react';

import { Card } from '@/components/ui/card';
import { LocalDateTime } from '@/components/ui/local-date-time';
import type { SmsTemplateRow } from '@/shared/contracts/sms-io';

import { DeleteSmsTemplateButton } from './delete-sms-template-button';
import { internalOperationsPaths } from '@/utils/operations-paths';

interface Props {
  surveyId: string;
  templates: SmsTemplateRow[];
}

export function SmsTemplateList({ surveyId, templates }: Props) {
  const base = internalOperationsPaths(surveyId).smsTemplates;

  if (templates.length === 0) {
    return (
      <Card className="border-dashed">
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-gray-100">
            <MessageSquareText className="h-6 w-6 text-gray-400" aria-hidden />
          </div>
          <p className="text-sm text-gray-500">아직 등록된 문자 템플릿이 없습니다.</p>
          <Link
            href={`${base}/new`}
            className="mt-3 text-sm font-medium text-blue-500 hover:text-blue-600"
          >
            첫 템플릿 만들기 →
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
      <table className="w-full">
        <thead>
          <tr className="border-b border-gray-100 bg-gray-50/50 text-left text-xs font-medium tracking-wide text-gray-500 uppercase">
            <th className="px-6 py-3">이름</th>
            <th className="px-6 py-3">제목</th>
            <th className="px-6 py-3">본문</th>
            <th className="px-6 py-3">최근 수정</th>
            <th className="w-20 px-4 py-3">
              <span className="sr-only">삭제</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {templates.map((t) => {
            const editHref = `${base}/${t.id}/edit`;
            return (
              <tr
                key={t.id}
                className="border-b border-gray-100 text-sm last:border-b-0 hover:bg-gray-50/50"
              >
                <td className="font-medium text-gray-900">
                  <Link href={editHref} className="block px-6 py-4">
                    {t.name}
                  </Link>
                </td>
                <td className="max-w-md text-gray-600">
                  <Link href={editHref} className="block truncate px-6 py-4">
                    {t.title || '—'}
                  </Link>
                </td>
                <td className="text-gray-500">
                  {/* 본문은 평문 한 줄로 줄여 보인다 — 줄바꿈은 공백으로. 고정 표가 아니라서 칸 너비는
                      안쪽 링크의 max-w 가 묶는다(긴 본문이 표를 밀어내지 않게) */}
                  <Link href={editHref} className="block max-w-md truncate px-6 py-4" tabIndex={-1}>
                    {t.body.replace(/\s+/g, ' ') || '—'}
                  </Link>
                </td>
                <td className="text-gray-500">
                  <Link href={editHref} className="block px-6 py-4" tabIndex={-1}>
                    <LocalDateTime value={t.updatedAt} />
                  </Link>
                </td>
                <td className="px-4 py-4 text-right">
                  <DeleteSmsTemplateButton
                    surveyId={surveyId}
                    templateId={t.id}
                    templateName={t.name}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
