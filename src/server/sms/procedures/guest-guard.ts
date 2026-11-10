import { ORPCError } from '@orpc/server';

import { isGuestUser } from '@/lib/auth/guest-grants';

/**
 * 문자 표면은 게스트에게 열지 않는다 — 탭도 없고 RPC 도 거부한다(PRD 「서버 자리와 권한」).
 *
 * `scoped` 베이스는 게스트 grant 보유자를 통과시키므로, 문자 procedure 는 설문 접근 단언
 * (`assertSurveyAccess` · `assertSurveyWriteAccess`) 바로 다음 줄에서 이것을 부른다.
 * 화면 쪽 차단은 미들웨어(`guestPathRedirect` 의 `sms`)와 `operations/sms/layout` 이 맡는다.
 */
export function assertSmsNotGuest(userId: string): void {
  if (isGuestUser(userId)) {
    throw new ORPCError('FORBIDDEN', { message: '문자 발송은 게스트 계정에서 쓸 수 없습니다.' });
  }
}
