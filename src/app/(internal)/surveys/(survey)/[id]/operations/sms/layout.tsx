import { getSmsConnectionNotice } from '@/server/sms/services/gateway';

interface LayoutProps {
  children: React.ReactNode;
}

/**
 * `/surveys/[id]/operations/sms/*` 공통 머리 — 문자 발송 서비스가 연결되기 전에는 탭 머리에 안내를
 * 붙인다. 문자 화면 전부가 이 폴더 아래라 한 곳에서 붙는다.
 *
 * 권한은 여기서 보지 않는다 — 레이아웃은 소프트 내비게이션에서 다시 돌지 않아서, 페이지마다
 * `assertSurveyConsolePageAccess(surveyId, 'mail.view' | 'mail.send')` 를 둔다(문자는 메일 탭의 칸을 함께 쓴다).
 */
export default async function SmsLayout({ children }: LayoutProps) {
  const notice = getSmsConnectionNotice();
  return (
    <>
      {notice ? (
        <div role="status" className="border-b border-amber-200 bg-amber-50">
          <p className="mx-auto max-w-7xl px-6 py-2 text-sm text-amber-900">{notice}</p>
        </div>
      ) : null}
      {children}
    </>
  );
}
