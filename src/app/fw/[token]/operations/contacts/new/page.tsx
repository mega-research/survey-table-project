import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ContactDetailForm } from '@/features/operations/contacts/contact-detail-form';
import { contactDetailPermissions } from '@/features/operations/contacts/contact-detail-permissions';
import { getContactColumnScheme, getContactResultCodes } from '@/server/read-models/contacts';
import { getOperationsDataScope } from '@/server/data-scope';
import { assertFieldworkLinkPageAccess } from '@/server/page-fieldwork-link-access';
import { fieldworkLinkOperationsBase } from '@/utils/operations-paths';

export const metadata: Metadata = {
  title: '조사 대상 추가',
};

interface PageProps {
  params: Promise<{ token: string }>;
}

/**
 * 외주가 조사 대상을 한 명 추가하는 화면 — 내부 콘솔의 추가 화면과 **같은 본문**이다 (2026-12-02, `contacts.append`).
 *
 * 읽는 것은 컬럼 설정과 결과코드뿐이다 — 기존 대상을 읽지 않아 담당 범위로 거를 것이 없다. 저장은
 * `contacts.targets.add` 이고, 서버가 컬럼 설정에 있는 열만 저장하고 넣은 링크를 남기며(0178) 나눈 링크면
 * 자기 범위에 넣는다 — 저장 뒤 열리는 상세가 그래서 이 링크에게 보인다.
 */
export default async function FieldworkLinkContactNewPage({ params }: PageProps) {
  const { token } = await params;
  const { actor, surveyId, capabilities } = await assertFieldworkLinkPageAccess(
    token,
    'contacts.append',
  );
  const scope = await getOperationsDataScope(surveyId, actor);
  const [scheme, resultCodes] = await Promise.all([
    getContactColumnScheme(surveyId, scope),
    getContactResultCodes(surveyId),
  ]);
  // 명단이 아직 없으면 넣을 열이 없다 — 서버도 같은 이유로 거부한다(`linkWritableColumns`).
  if (!scheme) notFound();

  return (
    <main className="mx-auto max-w-7xl px-6 py-6">
      <div className="mb-4">
        <h2 className="text-xl font-bold text-gray-900">조사 대상 추가</h2>
        <p className="text-sm text-slate-500">새 조사 대상을 직접 추가합니다.</p>
      </div>

      <ContactDetailForm
        surveyId={surveyId}
        basePath={fieldworkLinkOperationsBase(token)}
        scheme={scheme}
        resultCodes={resultCodes}
        // 대행 진입점은 아직 대상이 없어 그릴 것이 없다.
        permissions={contactDetailPermissions(capabilities, { proxyRespond: false })}
      />
    </main>
  );
}
