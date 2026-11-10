/**
 * 문자 결과 분류 — 솔라피 상태코드를 우리 분류로 옮긴다(순수).
 *
 * 원본 코드는 수신자 기록에 그대로 남으므로(`sms_recipients.status_code`) 이 표를 고치면 지난 기록도
 * 다시 분류할 수 있다. 표에 없는 코드는 「우리 쪽 문제」로 둔다 — 「없는 번호」로 치면 다음 순위
 * 번호로 문자가 더 나가므로 모르는 코드는 넓히지 않는 쪽으로 접는다.
 *
 * 지금 표는 뼈대다 — 진행 중 · 받음 · 없는 번호 넷 · 시간초과 하나만 안다. 조사 문서
 * (`.scratch/sms-channel/research/solapi-api.md` Q4)의 상태코드 표 전수는 결과 반영 조각이 채운다.
 */
import type { SmsFailureCategory } from '@/shared/contracts/sms';

export type SmsResultClassification =
  /** 아직 결과가 정해지지 않았다(접수 · 이통사 접수) */
  | { kind: 'pending' }
  | { kind: 'delivered' }
  | { kind: 'failed'; category: SmsFailureCategory };

/** 「없는 번호」로 확정하는 코드 — 수신번호 형식 오류 · 전송할 수 없음 · 미가입자 · 문자를 못 받는 단말 */
export const SMS_DEAD_NUMBER_CODES: readonly string[] = ['3010', '3031', '3032', '3050'];

const PENDING_CODES = new Set(['2000', '3000']);
const DEAD_NUMBER_CODES = new Set(SMS_DEAD_NUMBER_CODES);
const TIMEOUT_CODES = new Set(['3040']);

export function classifySmsStatusCode(statusCode: string): SmsResultClassification {
  if (PENDING_CODES.has(statusCode)) return { kind: 'pending' };
  if (statusCode === '4000') return { kind: 'delivered' };
  if (DEAD_NUMBER_CODES.has(statusCode)) return { kind: 'failed', category: 'dead_number' };
  if (TIMEOUT_CODES.has(statusCode)) return { kind: 'failed', category: 'timeout' };
  return { kind: 'failed', category: 'platform' };
}

/** 실패 이유 글자 — 회차 상세 · 조사 대상 상세가 같이 쓴다. */
export const SMS_FAILURE_CATEGORY_LABEL: Record<SmsFailureCategory, string> = {
  dead_number: '없는 번호',
  timeout: '시간초과',
  optout: '수신거부',
  platform: '우리 쪽 문제',
  unknown: '결과 미확인',
};
