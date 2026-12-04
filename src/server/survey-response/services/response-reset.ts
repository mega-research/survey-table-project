import { ORPCError } from '@orpc/server';

import { RESPONSE_RESET_ERROR_CODE } from '@/shared/contracts/survey-response';

/**
 * 잎 모듈 — 응답 쓰기 서비스 여럿(행 쓰기 · 중간 저장 · 제출 · 응답 시작 · 테스트 행 초기화)이 부르므로 아무 서비스도 import 하지
 * 않는다(테스트 행 초기화가 행 쓰기를 부르면 순환이 닫힌다).
 *
 * 응답 초기화 신호 — 응답자가 쓰던 응답 행이 지워졌다(휴지통 삭제 · 초기화 물리 삭제). 코드 있는 거부라 실패 보관함에 들어가지
 * 않고(`shouldRescue`) Sentry 로도 가지 않는다. 응답 화면은 이 코드를 받으면 처음 화면으로 간다(`RESPONSE_RESET_ERROR_CODE` 주석).
 * 행이 없는 것도 같은 신호다 — 응답자가 가진 응답 id 는 서버가 만들어 준 것이라, 없으면 지워진 것이다(아무 id 로 부르는 요청도
 * 받는 것은 「지워졌다」는 안내뿐이다).
 */
export function responseResetError(): ORPCError<typeof RESPONSE_RESET_ERROR_CODE, undefined> {
  return new ORPCError(RESPONSE_RESET_ERROR_CODE, { status: 410, message: '응답이 초기화되었습니다.' });
}
