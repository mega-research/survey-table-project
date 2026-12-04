import type { Metadata } from 'next';

import { UploadWizard } from '@/features/operations/contacts/upload-wizard';
import { getContactColumnScheme } from '@/server/read-models/contacts';
import { getOperationsDataScope } from '@/server/data-scope';
import { assertFieldworkLinkPageAccess } from '@/server/page-fieldwork-link-access';
import { fieldworkLinkOperationsBase } from '@/utils/operations-paths';

export const metadata: Metadata = {
  title: '엑셀 업로드',
};

interface PageProps {
  params: Promise<{ token: string }>;
}

/**
 * 외주의 엑셀 업로드 — 내부 콘솔과 같은 마법사를 **추가만** 으로 연다 (2026-12-02, `contacts.append`).
 *
 * 교체·병합은 기존 대상을 지우거나 덮는데 이전 값이 남지 않아 되돌릴 수 없어 연구원 몫이다(`contacts.manage`).
 * 마법사는 컬럼 설정에 없는 열을 「저장 안 됨」으로 보이고, 서버(`ingestContactUploadByLink`)가 같은 규칙으로
 * 다시 거른다. 교체 경고에 쓰는 숫자(기존 인원·이월 응답·컨택원·담당 범위)는 추가 모드에서 그리지 않으므로
 * 읽지 않는다 — 나눈 링크에게 설문 전체 인원이 새지 않게.
 */
export default async function FieldworkLinkContactsUploadPage({ params }: PageProps) {
  const { token } = await params;
  const { actor, surveyId } = await assertFieldworkLinkPageAccess(token, 'contacts.append');
  const scope = await getOperationsDataScope(surveyId, actor);
  const existingScheme = await getContactColumnScheme(surveyId, scope);

  return (
    <main className="mx-auto max-w-3xl px-6 py-8">
      <div className="mb-4">
        <h2 className="text-xl font-bold text-gray-900">엑셀 업로드</h2>
        <p className="text-sm text-slate-500">
          조사 대상을 엑셀 .xlsx 로 추가합니다. 기존 명단은 바뀌지 않습니다.
        </p>
      </div>
      {existingScheme ? (
        <UploadWizard
          surveyId={surveyId}
          appendOnly
          basePath={fieldworkLinkOperationsBase(token)}
          existingPriorAnswerCount={0}
          existingContactsCount={0}
          existingScheme={existingScheme}
        />
      ) : (
        <p className="rounded border bg-slate-50 px-4 py-3 text-sm text-slate-600">
          아직 올라온 명단이 없습니다. 담당 연구원이 명단을 먼저 올려야 대상을 추가할 수 있습니다.
        </p>
      )}
    </main>
  );
}
