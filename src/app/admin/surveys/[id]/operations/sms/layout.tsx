import { notFound } from 'next/navigation';

import { isGuestViewer } from '@/lib/auth/guest-viewer';
import { getSmsConnectionNotice } from '@/server/sms/services/gateway';

interface LayoutProps {
  children: React.ReactNode;
}

/**
 * `/admin/surveys/[id]/operations/sms/*` 공통 가드 — 문자 발송은 게스트에게 열지 않는다.
 * 미들웨어(guestPathRedirect 의 `sms`)가 먼저 돌려보내고 여기서 한 번 더 막는다. 하위 화면은
 * 서비스를 직접 부르므로(RSC) procedure 의 권한 확인을 거치지 않는다 — 이 레이아웃이 그 자리다.
 *
 * 문자 발송 서비스가 연결되기 전에는 탭 머리에 안내를 붙인다 — 문자 화면 전부가 이 폴더 아래라
 * 한 곳에서 붙는다.
 */
export default async function SmsLayout({ children }: LayoutProps) {
  if (await isGuestViewer()) notFound();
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
