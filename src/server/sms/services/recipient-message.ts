import 'server-only';

import { renderSmsMessage } from '@/lib/sms/message';
import { buildInviteUrl } from '@/lib/survey-url';

/**
 * 수신자 한 명에게 나갈 제목과 최종 본문 — 회차를 만들 때 한 번 만들어 수신자 기록에 고정한다.
 *
 * 치환 재료는 일반 명단 값(attrs)과 개인 링크뿐이다. 암호화된 명단 열 값(번호 · 이메일 …)은
 * 여기로 들어오지 않는다 — 보낸 본문에 개인정보 열 값이 남지 않는다.
 *
 * 한 통의 모양을 바꾸는 규칙(치환 뒤 길이 한도)은 이 함수에 붙인다 — 단체 · 단건 · 대체 발송이
 * 같은 글자를 내야 한다. 길이 한도(제목 40byte · 최종 본문 2,000byte)는 이 함수의 결과로 잰다.
 *
 * 테스트 회차도 제목을 쓴 그대로 보낸다 — 머리(`[TEST]`)를 붙이지 않는다(2026-12-07 사용자).
 */
export function buildSmsRecipientMessage(input: {
  titleSnapshot: string;
  bodySnapshot: string;
  buttonLabelSnapshot: string;
  attrs: Record<string, string>;
  inviteCode: string;
  linkBaseUrl: string;
}): { title: string; body: string } {
  const message = renderSmsMessage({
    title: input.titleSnapshot,
    body: input.bodySnapshot,
    buttonLabel: input.buttonLabelSnapshot,
    attrs: input.attrs,
    inviteUrl: buildInviteUrl(input.inviteCode, input.linkBaseUrl),
  });
  return message;
}
