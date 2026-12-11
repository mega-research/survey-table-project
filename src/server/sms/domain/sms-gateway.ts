/**
 * 문자 게이트웨이 계약 — 문자 발송 서비스(솔라피)와 우리 사이의 유일한 얼굴.
 *
 * 구현은 둘이다 — 솔라피(직접 HTTP)와 가짜(`services/gateway-fake`). 발송 잡 · 재조정 · 사전 점검은
 * 이 계약만 알고 어느 구현인지 가르지 않는다. 어느 구현을 쓸지는 `services/gateway` 가 정한다.
 *
 * 발송은 **그룹 한 번**이다 — 그룹 만들기 → 메시지 넣기 → 발송. 그룹은 발송이 한 번만 허용되고
 * (두 번째는 `already_sent`), 메시지 넣기 전에 그룹을 조회해 아직 없는 수신자만 넣으므로 어느
 * 단계를 다시 돌려도 같은 문자가 두 번 나가지 않는다. 멱등 키는 없다 — 구현은 요청을 스스로
 * 다시 보내지 않는다(자동 재시도 0).
 *
 * 개인정보: 번호 · 본문은 이 계약을 건너는 순간에만 평문이다. 구현은 요청 · 응답 본문을 로그에
 * 싣지 않는다. 우리 쪽 식별자는 수신자 id(`recipientId`)만 싣는다 — 솔라피 `customFields` 로 돌아온다.
 *
 * client-safe 타입 모듈 — 런타임 의존 없음.
 */
import type { SmsDeliveryChannel } from '@/shared/contracts/sms';

/** 어느 구현인가 — 회차의 `simulated` 표식과 맞아야 한다(가짜 회차는 fake 로만 돈다). */
export type SmsGatewayKind = 'solapi' | 'fake';

/** 그룹에 넣을 메시지 한 통. */
export interface SmsGatewayMessage {
  /** 문자 수신자 id — 결과 짝짓기 키(솔라피 `customFields.recipientId`) */
  recipientId: string;
  /** 받는 번호 — 숫자만 */
  to: string;
  /** 발신번호 — 숫자만. 가짜 발송은 빈 글자 */
  from: string;
  /** LMS 제목(40byte 이하) */
  subject: string;
  /** 최종 본문(2,000byte 이하) — 링크 줄 · 수신거부 문구까지 붙은 글자 */
  text: string;
}

/** 메시지 넣기 결과 — 받아들인 것은 메시지 id 가 나오고, 거부된 것은 상태코드가 바로 온다. */
export interface SmsGatewayAddResult {
  accepted: { recipientId: string; messageId: string }[];
  rejected: { recipientId: string; statusCode: string }[];
}

/** 그룹 안 메시지 하나의 지금 상태. */
export interface SmsGatewayMessageState {
  messageId: string;
  /** 넣을 때 실은 수신자 id. 짝이 없으면 null */
  recipientId: string | null;
  /** 솔라피 상태코드 원본 — 2000 접수 · 3000 이통사 접수 · 4000 수신 완료 · 그 밖 실패 */
  statusCode: string;
  /** 받은 방식 — 결과가 받음일 때만 뜻이 있다. 모르면 null */
  channel: SmsDeliveryChannel | null;
}

export interface SmsGatewayMessagePage {
  messages: SmsGatewayMessageState[];
  /** 다음 쪽 열쇠 — 없으면 null */
  nextKey: string | null;
}

/** 그룹 발송 결과. `already_sent` 는 이미 발송된 그룹에 다시 요청한 것 — 성공으로 친다. */
export type SmsGatewaySendOutcome = 'sent' | 'already_sent';

export interface SmsGatewayGroupInfo {
  groupId: string;
  /** 발송 요청이 받아들여졌는가 */
  sent: boolean;
  /** 과금 합계(원). 아직 모르거나 가짜면 null */
  chargedAmount: number | null;
}

export interface SmsGatewayOptoutEntry {
  /** 수신거부한 번호 — 숫자만 */
  number: string;
  registeredAt: Date;
}

export interface SmsGatewayOptoutPage {
  entries: SmsGatewayOptoutEntry[];
  nextKey: string | null;
}

export interface SmsGateway {
  readonly kind: SmsGatewayKind;

  /** 그룹 만들기 — 발송 묶음 하나에 그룹 하나. 묶음 id 는 추적용으로만 싣는다. */
  createGroup(input: { campaignId: string; batchId: string }): Promise<{ groupId: string }>;

  /** 메시지 넣기 — 발송 전(PENDING) 그룹에만. 한 번에 최대 `SMS_GATEWAY_ADD_CHUNK` 통. */
  addMessages(groupId: string, messages: readonly SmsGatewayMessage[]): Promise<SmsGatewayAddResult>;

  /** 그룹 발송 — 한 번만 허용된다. 접수 거부(잔액 · 하루 한도)는 `SmsGatewayError` 로 던진다. */
  sendGroup(groupId: string): Promise<{ outcome: SmsGatewaySendOutcome }>;

  /** 그룹의 메시지 조회 — 한 쪽에 최대 `SMS_GATEWAY_LIST_PAGE` 건. 넣은 것 확인과 결과 재조정이 쓴다. */
  listGroupMessages(groupId: string, opts?: { startKey?: string }): Promise<SmsGatewayMessagePage>;

  /** 그룹 조회 — 발송됐는가와 과금 합계. 서비스에 없는 그룹이면 `not_found` 오류를 던진다. */
  getGroup(groupId: string): Promise<SmsGatewayGroupInfo>;

  /** 오늘 남은 발송 한도(건). */
  getDailyQuota(): Promise<{ remaining: number; limit: number }>;

  /** 잔액(원). */
  getBalance(): Promise<{ balance: number }>;

  /** 한 통의 단가(원). RCS 를 켜지 않았으면 rcsLms 는 null */
  getUnitPrice(): Promise<{ lms: number; rcsLms: number | null }>;

  /**
   * 080 수신거부 목록 — 발신번호 하나의 것. 솔라피는 080 거부를 발신번호마다 따로 적으므로 가져오기는
   * 계정의 발신번호마다 부른다(`optout-sync`).
   */
  listOptoutNumbers(opts: { senderNumber: string; startKey?: string }): Promise<SmsGatewayOptoutPage>;

  /**
   * 계정에 등록된 발신번호(삭제한 번호 제외) — 번호를 저장할 때의 확인 · 회차를 만들 때 「쓸 수 있는가」
   * · 팀 화면의 만료 표시가 읽는다. 쓸 수 있는 것은 `active` 뿐이다.
   */
  listSenderNumbers(): Promise<SmsSenderNumberInfo[]>;
}

/** 서비스에 등록된 발신번호 하나 — 번호는 숫자만. */
export interface SmsSenderNumberInfo {
  number: string;
  /** 솔라피 ACTIVE 면 active, 그 밖(심사 중 · 만료 · 차단 · 모르는 상태)은 inactive */
  status: 'active' | 'inactive';
  /** 만료 시각 — 서비스가 주지 않으면 null */
  expiresAt: Date | null;
}

/**
 * 메시지에 싣는 우리 식별자의 이름 — 솔라피 `customFields` 의 키. 값은 문자 수신자 id 다.
 * 넣을 때(솔라피 구현)와 받을 때(웹훅 `server/sms/services/solapi-webhook`)가 같은 이름을 쓴다.
 */
export const SMS_GATEWAY_RECIPIENT_FIELD = 'recipientId';

/** 메시지 넣기 한 번에 싣는 통 수 — 솔라피는 호출 1회에 10,000건까지 받는다. */
export const SMS_GATEWAY_ADD_CHUNK = 1000;
/** 메시지 조회 한 쪽의 건수 — 솔라피 `limit` 상한 */
export const SMS_GATEWAY_LIST_PAGE = 500;

/**
 * 게이트웨이 오류의 종류 — 구현이 서비스의 응답을 이 어휘로 옮긴다.
 * - insufficient_balance · quota_exceeded: 접수 거부. 묶음 · 회차를 「접수 실패」로 닫는 재료
 * - auth: 키 · 서명 · 비활성 키. 다시 해도 같다
 * - rate_limited · unavailable: 잠시 뒤 다시 하면 될 수 있다(타임아웃 · 429 · 5xx · 연결 끊김)
 * - invalid_request: 요청 형식(우리 버그)
 * - not_found: 없는 자원 — 그룹이 서비스에 없다(발송 요청이 없는 그룹은 24시간 뒤 스스로 지워진다)
 * - unknown: 표에 없는 응답
 */
export type SmsGatewayErrorKind =
  | 'insufficient_balance'
  | 'quota_exceeded'
  | 'auth'
  | 'rate_limited'
  | 'unavailable'
  | 'invalid_request'
  | 'not_found'
  | 'unknown';

/**
 * 게이트웨이 오류. `message` 는 로그 · 화면에 실려도 되는 글자만 담는다 — 번호 · 본문 · 링크 금지.
 * `code` 는 서비스가 준 오류 이름(예: `NotEnoughBalance`).
 */
export class SmsGatewayError extends Error {
  readonly kind: SmsGatewayErrorKind;
  readonly code: string | null;

  constructor(kind: SmsGatewayErrorKind, message: string, code: string | null = null) {
    super(message);
    this.name = 'SmsGatewayError';
    this.kind = kind;
    this.code = code;
  }
}

/**
 * 서비스가 발송 요청은 받았지만 그룹을 실패로 돌려줄 때 구현이 싣는 오류 이름(`code`).
 * 이유(잔액인지 한도인지)를 알 수 없어 종류는 `unknown` 이다.
 */
export const SMS_GATEWAY_GROUP_FAILED_CODE = 'GroupFailed';

/**
 * 서비스가 그룹을 통째로 받지 않았는가 — 잔액 · 하루 한도로 거부했거나(`isSmsGatewayRejection`),
 * 이유 없이 그룹을 실패로 돌려줬다(`GroupFailed`). 어느 쪽이든 다시 해도 같으므로 묶음 · 회차를
 * 「접수 실패」로 닫는다.
 */
export function isSmsGatewayBatchRejection(error: unknown): error is SmsGatewayError {
  return (
    isSmsGatewayRejection(error) ||
    (error instanceof SmsGatewayError && error.code === SMS_GATEWAY_GROUP_FAILED_CODE)
  );
}

/**
 * 그룹이 서비스에 없다는 오류인가 — 발송 요청 없이 지워진 그룹이다. 지워진 그룹은 발송된 적이 없고
 * (발송된 그룹은 이력으로 남는다) 다시 해도 같으므로, 그 묶음은 「접수 실패」로 닫는다.
 */
export function isSmsGatewayGroupMissing(error: unknown): error is SmsGatewayError {
  return error instanceof SmsGatewayError && error.kind === 'not_found';
}

/** 접수 자체가 거부된 오류인가 — 다시 해도 같으므로 묶음을 닫아야 한다. */
export function isSmsGatewayRejection(error: unknown): error is SmsGatewayError {
  return (
    error instanceof SmsGatewayError &&
    (error.kind === 'insufficient_balance' || error.kind === 'quota_exceeded')
  );
}
