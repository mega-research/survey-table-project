/**
 * 가짜 발송기의 결과 규칙 — 번호 끝자리로 결과를 정한다(순수).
 *
 * 문자 발송 서비스가 연결되지 않은 동안 화면과 흐름을 눌러 볼 수 있게, 가짜 발송기는 번호만 보고
 * 늘 같은 결과를 낸다. 테스트 대상 넷의 번호 끝자리를 1 · 2 · 3 · 4 로 두면 네 결과가 한 회차에 갈려 보인다.
 *
 *   끝자리 2 → RCS 로 받음 · 3 → 없는 번호 · 4 → 시간초과 · 그 밖(0 · 1 · 5~9) → LMS 로 받음
 *
 * 기본 결과가 「LMS 로 받음」인 것은 첫 출시가 LMS 뿐이어서다 — 가짜 회차가 실제 출시와 같은 모습으로
 * 보이게 한다. 「RCS 로 받음」은 두 방식이 갈려 보이는지 확인할 때만 끝자리 2 로 만든다.
 *
 * 상태코드는 솔라피의 실제 코드를 쓴다 — 분류(`result-classification`)를 실제 발송과 같은 길로 탄다.
 */
import type { SmsDeliveryChannel } from '@/shared/contracts/sms';

export interface FakeSmsResult {
  /** 솔라피 상태코드 — 4000 받음 · 3032 미가입자(없는 번호) · 3040 전송시간 초과 */
  statusCode: string;
  /** 받은 방식. 실패면 null */
  channel: SmsDeliveryChannel | null;
}

export const FAKE_SMS_RESULT_GUIDE =
  '가짜 발송은 번호 끝자리로 결과를 정합니다 — 2: RCS 로 받음 · 3: 없는 번호 · 4: 시간초과 · 그 밖: LMS 로 받음';

export function fakeSmsResultForNumber(number: string): FakeSmsResult {
  const digits = number.replace(/[^0-9]/g, '');
  switch (digits.slice(-1)) {
    case '2':
      return { statusCode: '4000', channel: 'rcs' };
    case '3':
      return { statusCode: '3032', channel: null };
    case '4':
      return { statusCode: '3040', channel: null };
    default:
      return { statusCode: '4000', channel: 'lms' };
  }
}
