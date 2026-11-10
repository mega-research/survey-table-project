import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ContactDetailForm } from '@/features/operations/contacts/contact-detail-form';
import { getMailTemplatesBySurvey } from '@/server/mail/services/templates';
import { attrsKeyOf, piiKeyOf } from '@/lib/operations/contacts-format';
import { extractSystemFieldKeys } from '@/lib/operations/contacts-shared';
import {
  getContactColumnScheme,
  getContactDetailById,
  getContactResultCodes,
  getEditableResponseIdForTarget,
  getMailRecipientsForTarget,
  getResponseEditLogs,
} from '@/server/read-models/contacts';
import { getOperationsDataScope } from '@/server/data-scope';
import { listAssignmentOptions } from '@/server/read-models/contact-assignment-options';
import { getContactTargetEditLogs } from '@/server/read-models/contact-target-edit-logs';
import { isGuestViewer } from '@/lib/auth/guest-viewer';
import { listSmsHistoryForTarget } from '@/server/sms/services/recipient-history';
import { getSmsTemplatesBySurvey } from '@/server/sms/services/templates';
import { isReeditableResponseStatus } from '@/shared/contracts/survey-response';

export const metadata: Metadata = {
  title: '현황 - 조사 대상 단건 편집',
};

interface PageProps {
  params: Promise<{ id: string; contactId: string }>;
}

export default async function ContactDetailPage({ params }: PageProps) {
  const { id: surveyId, contactId } = await params;
  const scope = await getOperationsDataScope(surveyId);

  const detail = await getContactDetailById(contactId, scope);
  if (!detail || detail.contact.surveyId !== surveyId) notFound();

  // 완료·진행중·이탈 통틀어 최신 응답이 수정 대상. contactTargetId 미링크
  // 레거시 완료 건만 contact_targets.responseId 로 폴백한다 (레거시 링크는
  // 완료 시점에만 생기므로 completed 로 간주).
  const editable = await getEditableResponseIdForTarget(detail.contact.id, scope);
  const editableResponseId = editable?.id ?? detail.contact.responseId;
  // 재응답 허용 대상 상태 판정은 contracts 의 술어 하나가 소유한다 — 여기서 리터럴로
  // 다시 쓰면 서비스 가드(allowReeditResponse)와 조용히 어긋나 버튼이 안 뜨거나,
  // 떠도 no-op 이 된다. 자격미달도 대상이다.
  const editableResponseReeditable = editable
    ? isReeditableResponseStatus(editable.status)
    : detail.contact.responseId != null;

  const isGuest = await isGuestViewer();
  const [
    scheme,
    resultCodes,
    mailHistory,
    editLogs,
    targetEditLogs,
    mailTemplates,
    assignmentOptions,
    smsHistory,
    smsTemplates,
  ] = await Promise.all([
    getContactColumnScheme(surveyId, scope),
    getContactResultCodes(surveyId),
    getMailRecipientsForTarget(detail.contact.id, scope),
    getResponseEditLogs(editableResponseId, detail.contact.id),
    // 게스트면 로더가 컨택원 변경을 빼고 싣는다 — 컨택원은 내부 실사 운영 정보.
    getContactTargetEditLogs(detail.contact.id, scope, { isGuest }),
    getMailTemplatesBySurvey(surveyId),
    // 컨택원은 내부 실사 운영 정보 — 게스트에게는 읽지도 내리지도 않는다.
    isGuest ? Promise.resolve(null) : listAssignmentOptions(surveyId, scope),
    // 문자 표면은 게스트에게 닫혀 있다 — 문자 기록 · 문자 템플릿을 읽지도 내리지도 않는다.
    // 메일 기록과는 따로 읽는다(표도 읽기도 채널마다 한 벌, ADR-0037).
    isGuest ? Promise.resolve(null) : listSmsHistoryForTarget(detail.contact.id, scope),
    isGuest ? Promise.resolve(null) : getSmsTemplatesBySurvey(surveyId),
  ]);
  if (!scheme) notFound();

  const groupLabel = detail.contact.groupValue ?? '미지정';
  const companyKey = scheme.columns.find((c) => attrsKeyOf(c.source)?.includes('기업명'))?.source;
  const companyAttrsKey = companyKey ? attrsKeyOf(companyKey) : null;
  const companyName = companyAttrsKey ? detail.contact.attrs[companyAttrsKey] : null;

  const hasEmail = Object.values(detail.contact.piiDecrypted).some(
    (p) => p.fieldType === 'email' && p.plain.trim() !== '',
  );
  const mailSendDisabledReason = detail.contact.unsubscribedAt
    ? '수신거부된 대상입니다'
    : !hasEmail
      ? '이메일 정보가 없습니다'
      : null;
  const mailTemplateOptions = mailTemplates.map((t) => ({
    id: t.id,
    name: t.name,
    subject: t.subject,
    bodyHtml: t.bodyHtml,
    fromName: t.fromName,
  }));

  // 단건 문자 — 번호 선택지는 창이 열릴 때 서버가 가린 값으로 준다. 여기서는 보낼 수 있는지만 본다.
  const hasMobile = Object.values(detail.contact.piiDecrypted).some(
    (p) => p.fieldType === 'mobile' && p.plain.trim() !== '',
  );
  const smsProps =
    smsHistory && smsTemplates
      ? {
          history: smsHistory,
          columnLabels: Object.fromEntries(
            scheme.columns.flatMap((c) => {
              const key = piiKeyOf(c.source);
              return key ? [[key, c.label] as const] : [];
            }),
          ),
          templates: smsTemplates.map((t) => ({
            id: t.id,
            name: t.name,
            title: t.title,
            body: t.body,
            buttonLabel: t.buttonLabel,
          })),
          disabledReason: !hasMobile
            ? '휴대폰 번호 정보가 없습니다'
            : smsTemplates.length === 0
              ? '문자 템플릿이 없습니다'
              : null,
        }
      : null;

  return (
    <main className="mx-auto max-w-7xl px-6 py-6">
      <div className="mb-4">
        <h2 className="text-xl font-bold text-gray-900">
          조사 대상 단건 편집 — resid {detail.contact.resid}
        </h2>
        <p className="text-sm text-slate-500">
          {groupLabel}
          {companyName ? ` · ${companyName}` : ''}
        </p>
      </div>

      <ContactDetailForm
        surveyId={surveyId}
        scheme={scheme}
        resultCodes={resultCodes}
        systemFieldKeys={extractSystemFieldKeys(scheme)}
        mailHistory={mailHistory}
        editLogs={editLogs}
        targetEditLogs={targetEditLogs}
        mailSend={{ templates: mailTemplateOptions, disabledReason: mailSendDisabledReason }}
        {...(smsProps ? { sms: smsProps } : {})}
        canReset={!isGuest}
        {...(assignmentOptions
          ? {
              assignment: {
                currentId: detail.contact.assignmentId,
                options: assignmentOptions,
              },
            }
          : {})}
        initial={{
          id: detail.contact.id,
          resid: detail.contact.resid,
          attrs: detail.contact.attrs,
          piiDecrypted: detail.contact.piiDecrypted,
          memo: detail.contact.memo,
          contactMethod: detail.contact.contactMethod,
          respondedAt: detail.contact.respondedAt,
          inviteToken: detail.contact.inviteToken,
          inviteCode: detail.contact.inviteCode,
          responseId: editableResponseId,
          responseReeditable: editableResponseReeditable,
          attempts: detail.attempts,
        }}
      />
    </main>
  );
}
