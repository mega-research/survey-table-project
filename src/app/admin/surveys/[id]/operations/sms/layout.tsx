import { notFound } from 'next/navigation';

import { isGuestViewer } from '@/lib/auth/guest-viewer';

interface LayoutProps {
  children: React.ReactNode;
}

/**
 * `/admin/surveys/[id]/operations/sms/*` 공통 가드 — 문자 발송은 게스트에게 열지 않는다.
 * 미들웨어(guestPathRedirect 의 `sms`)가 먼저 돌려보내고 여기서 한 번 더 막는다. 하위 화면은
 * 서비스를 직접 부르므로(RSC) procedure 의 권한 확인을 거치지 않는다 — 이 레이아웃이 그 자리다.
 */
export default async function SmsLayout({ children }: LayoutProps) {
  if (await isGuestViewer()) notFound();
  return children;
}
