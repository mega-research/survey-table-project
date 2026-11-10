import 'server-only';

import { renderSmsMessage, withSmsTestPrefix } from '@/lib/sms/message';
import { buildInviteUrl } from '@/lib/survey-url';

/**
 * 수신자 한 명에게 나갈 제목과 최종 본문 — 회차를 만들 때 한 번 만들어 수신자 기록에 고정한다.
 *
 * 치환 재료는 일반 명단 값(attrs)과 개인 링크뿐이다. 암호화된 명단 열 값(번호 · 이메일 …)은
 * 여기로 들어오지 않는다 — 보낸 본문에 개인정보 열 값이 남지 않는다.
 *
 * 한 통의 모양을 바꾸는 규칙(테스트 회차의 제목 머리, 치환 뒤 길이 한도)은 이 함수에 붙인다 —
 * 단체 · 단건 · 대체 발송이 같은 글자를 내야 한다.
 *
 * 테스트 회차(`isTest`)의 제목은 치환한 **뒤** 머리에 `[TEST]` 가 붙는다. 길이 한도(제목 40byte ·
 * 최종 본문 2,000byte)는 이 함수의 결과로 잰다 — 머리를 밖에서 따로 더하지 않는다. 제목 스냅샷에
 * 이미 머리가 있어도(회차 스냅샷 · 대체 회차가 물려받은 스냅샷) 겹치지 않는다.
 */
export function buildSmsRecipientMessage(input: {
  titleSnapshot: string;
  bodySnapshot: string;
  buttonLabelSnapshot: string;
  attrs: Record<string, string>;
  inviteCode: string;
  linkBaseUrl: string;
  /** 테스트 회차인가(`sms_campaigns.is_test`) — 빠뜨리면 테스트 문자가 실제 문자처럼 나간다 */
  isTest: boolean;
}): { title: string; body: string } {
  const message = renderSmsMessage({
    title: input.titleSnapshot,
    body: input.bodySnapshot,
    buttonLabel: input.buttonLabelSnapshot,
    attrs: input.attrs,
    inviteUrl: buildInviteUrl(input.inviteCode, input.linkBaseUrl),
  });
  return { title: withSmsTestPrefix(message.title, input.isTest), body: message.body };
}
