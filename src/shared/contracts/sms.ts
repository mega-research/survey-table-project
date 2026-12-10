// 문자 어휘 계약 — sms_campaigns · sms_send_batches · sms_recipients · sms_optout_numbers 의 CHECK 어휘.
// DB 스키마($type<>)·서버·UI 가 공유한다. 런타임 의존 없음(리터럴 상수 제외).
//
// 어휘마다 사본이 셋이다 — 이 배열 · 스키마 `check()`(src/db/schema/sms.ts) · 마이그레이션(0182 · 0183).
// 값을 늘리면 셋을 함께 고친다(루트 AGENTS.md 주의사항 1). `sms-vocabulary.test.ts` 가
// 이 배열과 마이그레이션 · 스키마의 목록이 같은지 대조한다.

// sms_campaigns.kind — 문자 회차 종류. bulk = 단체(1~) · single = 단건(1000001~) ·
// fallback = 대체(2000001~, 부모 회차 아래 하나). 번호 대역은 메일과 따로 센다.
export const smsCampaignKindValues = ['bulk', 'single', 'fallback'] as const;
export type SmsCampaignKind = (typeof smsCampaignKindValues)[number];

// sms_campaigns.status — 대기 → 발송 중 → 완료. 접수 실패(rejected)는 문자 발송 서비스가 묶음을
// 통째로 받지 않은 것(잔액 · 하루 한도)이고, 취소(cancelled)는 발송 전에 담당자가 거둔 것이다.
export const smsCampaignStatusValues = [
  'queued',
  'sending',
  'completed',
  'rejected',
  'cancelled',
] as const;
export type SmsCampaignStatus = (typeof smsCampaignStatusValues)[number];

// sms_send_batches.stage — 발송 묶음(솔라피 그룹 하나)의 단계.
// 만듦 → 메시지 넣음 → 발송함. 접수 실패(rejected)는 문자가 나가지 않은 채 닫힌 것(서비스가 발송을
// 거부 · 발송 전에 그룹이 사라짐 · 하루 넘게 멈춤). 메시지를 넣은 뒤 발송 전에 보내면 안 되는 수신자가
// 생기면 그 그룹을 버리고 「만듦」으로 되돌아간다(그룹 id 도 비운다 — 새 그룹으로 다시 보낸다).
export const smsSendBatchStageValues = ['created', 'messages_added', 'sent', 'rejected'] as const;
export type SmsSendBatchStage = (typeof smsSendBatchStageValues)[number];

// sms_recipients.status — 메일 수신자와 같은 이름 여섯.
// queued(대기) → sending(묶음에 넣음) → sent(접수됨) → delivered(받음) | failed(실패).
// skipped_unsubscribed 는 발송 직전 재확인에서 건너뛴 것(수신거부 번호 · 대상 삭제 · 응답 완료 ·
// 설문의 개인정보 보관기한 경과). 이유는 error_reason 에 글자로 남는다.
export const smsRecipientStatusValues = [
  'queued',
  'sending',
  'sent',
  'delivered',
  'failed',
  'skipped_unsubscribed',
] as const;
export type SmsRecipientStatus = (typeof smsRecipientStatusValues)[number];

// sms_recipients.failure_category — 실패 이유. 상태를 늘리지 않고 따로 적는다(솔라피 상태코드
// 원본은 status_code 열에 그대로 남는다 — 분류 규칙을 고치면 지난 기록도 다시 분류할 수 있다).
//   dead_number 없는 번호 · timeout 시간초과 · 일시 실패 · optout 080 수신거부 ·
//   platform 우리 쪽 문제 · unknown 결과 미확인
export const smsFailureCategoryValues = [
  'dead_number',
  'timeout',
  'optout',
  'platform',
  'unknown',
] as const;
export type SmsFailureCategory = (typeof smsFailureCategoryValues)[number];

// sms_recipients.delivery_channel — 받은 방식. 한 통이 RCS 로 갔는지 LMS 로 갔는지.
export const smsDeliveryChannelValues = ['rcs', 'lms'] as const;
export type SmsDeliveryChannel = (typeof smsDeliveryChannelValues)[number];

// sms_optout_numbers.source — 문자 수신거부 번호가 들어온 길.
//   import 엑셀 들여오기 · solapi_080 솔라피 080 목록(하루 한 번 가져온다) ·
//   send_result 발송 결과의 080 수신거부(결과가 온 즉시)
export const smsOptoutSourceValues = ['import', 'solapi_080', 'send_result'] as const;
export type SmsOptoutSource = (typeof smsOptoutSourceValues)[number];

// 최근 문자 상태 (CONTEXT.md 「최근 문자 상태」) — 이 설문에서 그 조사 대상에게 간 가장 최근 문자 한 통
// (가짜 회차 제외, 단건 · 대체 포함)의 결과. 대상의 발송 후보 번호가 모두 문자 수신거부 번호면 보낸 적이
// 있든 없든 optout 이 덮는다. 저장하는 값이 아니라 읽을 때 계산한다(DB CHECK 없음 — 사본은 이 배열 하나).
// 배열 순서가 곧 정렬 순서다: 보낸 적 없음 → 발송 중 → 받음 → 실패 → 건너뜀 → 수신거부.
// 식은 `lib/operations/contacts-filter-sql.server` 의 `latestSmsStatusExpr`, 글자 · 색은
// `features/operations/sms-campaign/sms-status` 의 `SMS_LATEST_STATUS_META`.
export const smsLatestStatusValues = [
  'none',
  'pending',
  'delivered',
  'failed',
  'skipped',
  'optout',
] as const;
export type SmsLatestStatus = (typeof smsLatestStatusValues)[number];

export function isSmsLatestStatus(value: string): value is SmsLatestStatus {
  return (smsLatestStatusValues as readonly string[]).includes(value);
}

/**
 * 수신자 상태 → 최근 문자 상태. 접수됐으나 결과가 없는 것(queued · sending · sent)은 「발송 중」이다 —
 * 회차 상세의 수신자 글자와 같은 묶음. optout 과 none 은 수신자 상태에서 오지 않는다.
 */
export const SMS_RECIPIENT_TO_LATEST_STATUS: Record<
  SmsRecipientStatus,
  Exclude<SmsLatestStatus, 'none' | 'optout'>
> = {
  queued: 'pending',
  sending: 'pending',
  sent: 'pending',
  delivered: 'delivered',
  failed: 'failed',
  skipped_unsubscribed: 'skipped',
};

/** 끝난 수신자 상태 — 더 기다릴 결과가 없다. */
export function isSettledSmsRecipientStatus(status: SmsRecipientStatus): boolean {
  return status === 'delivered' || status === 'failed' || status === 'skipped_unsubscribed';
}

/**
 * sms_campaigns.filter_snapshot — 마법사에서 대상을 고른 조건. 조사 대상 목록 주소와 같은 직렬화다.
 * 메일의 `CampaignFilterSnapshot` 에서 채널과 무관한 부분만 같은 이름으로 둔다.
 */
export interface SmsCampaignFilterSnapshot {
  clauses?: { source: string; value: string; op: 'AND' | 'OR' | null }[];
  headerClauses?: { source: string; mode: 'in' | 'text' | 'exact'; hv: string }[];
  unrespondedOnly?: boolean;
}
