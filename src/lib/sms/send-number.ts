/**
 * 번호 판정 — 조사 대상 한 명에게 문자를 어느 번호로 보내는가의 규칙(순수, DB · 암호화 없음).
 * 메일의 「발송 주소」(`lib/mail/send-address`)에 대응한다.
 *
 * 후보는 휴대폰으로 암호화된 명단 열의 칸들이고 **넘겨받은 순서대로** 훑어 보낼 수 있는 첫 칸을 쓴다.
 * 순서를 정하는 것은 호출부(`server/read-models/sms-send-number`)다 — 컬럼 설정의 문자 발송 순서
 * (`smsOrder`, `lib/contacts/sms-mobile-order`)에 든 열을 순위대로, 지정이 없으면 열 키 오름차순으로 넘긴다.
 *
 * 보낼 수 없는 칸:
 *  - 비었거나 복호화에 실패한 칸
 *  - 휴대폰 번호 모양이 아닌 값(일반 전화 · 자릿수가 모자란 값)
 *  - 문자 수신거부 번호 — `exclusions.isOptedOut`
 *  - 이 설문에서 「없는 번호」 — `exclusions.isDead`
 * 뒤 둘의 재료는 호출부가 넘긴다. 넘기지 않으면 아무 번호도 빠지지 않는다.
 *
 * 단체 발송 · 사전 점검 · 대체 발송 · 단건 창의 기본 선택이 모두 이 규칙을 탄다.
 */

/** 번호 후보 칸 하나 — 문자 발송 순서대로 넘긴다. */
export interface SendNumberCell {
  /** contact_pii.column_key */
  columnKey: string;
  /** 복호화한 칸 값. null = 복호화 실패 */
  value: string | null;
}

/** 정규화한 번호(숫자만)를 받아 보내지 않을 번호인지 판정한다. */
export type SendNumberExclusion = (number: string) => boolean;

export interface SendNumberExclusions {
  /** 문자 수신거부 번호인가(전사 공통) */
  isOptedOut?: SendNumberExclusion;
  /** 이 설문에서 없는 번호인가 — 그 번호로 간 가장 최근 문자의 결과 */
  isDead?: SendNumberExclusion;
}

/**
 * 조사 대상 한 명의 번호 해석 — 다섯 중 하나.
 * - send — 보낼 번호(숫자만)와 그 번호를 꺼낸 열
 * - missing — 번호 없음(휴대폰 열이 없거나 전부 비었거나 복호화 실패)
 * - not_mobile — 휴대폰 번호 아님(값은 있으나 휴대폰 번호 모양인 칸이 없다)
 * - opted_out — 수신거부 번호(쓸 번호가 수신거부 번호에 걸렸다)
 * - dead — 없는 번호뿐(쓸 번호가 전부 이 설문에서 없는 번호다)
 */
export type SendNumberResolution =
  | { kind: 'send'; columnKey: string; number: string }
  | { kind: 'missing' }
  | { kind: 'not_mobile' }
  | { kind: 'opted_out' }
  | { kind: 'dead' };

export type SendNumberSkipKind = Exclude<SendNumberResolution['kind'], 'send'>;

/** 번호 값에서 숫자만 — `lib/crypto/pii-fields` 의 휴대폰 정규화와 같아 blind index 가 맞는다. */
export function normalizePhoneDigits(value: string): string {
  return value.replace(/[^0-9]/g, '');
}

// 국내 휴대폰 — 010 은 8자리, 옛 식별번호(011 · 016 · 017 · 018 · 019)는 7~8자리가 뒤따른다.
const MOBILE_PATTERN = /^01(?:0\d{8}|[16789]\d{7,8})$/;

/** 숫자만 남긴 값이 국내 휴대폰 번호 모양인가. 일반 전화(02 · 031 …) · 080 · 자릿수가 틀린 값은 아니다. */
export function isMobileNumber(value: string): boolean {
  return MOBILE_PATTERN.test(normalizePhoneDigits(value));
}

/**
 * 화면에 보이는 가린 표시 — 가운데를 가리고 앞 식별번호와 끝 네 자리만 남긴다(`010-****-5678`).
 * 번호 모양이 아니면 빈 글자다.
 */
export function maskPhoneNumber(value: string): string {
  const digits = normalizePhoneDigits(value);
  if (digits.length < 7) return '';
  return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
}

/**
 * 순서대로 훑어 보낼 수 있는 첫 칸. 없으면 왜 없는지 하나로 답한다.
 *
 * 보낼 칸이 없을 때의 이유는 강한 쪽이 이긴다 — 수신거부 번호 > 없는 번호뿐 > 휴대폰 번호 아님 >
 * 번호 없음. 수신거부는 사람의 뜻이라 번호 사정(없는 번호 · 모양)보다 먼저 알린다.
 */
export function resolveSendNumber(
  cells: readonly SendNumberCell[],
  exclusions: SendNumberExclusions = {},
): SendNumberResolution {
  let sawOptedOut = false;
  let sawDead = false;
  let sawNotMobile = false;

  for (const { columnKey, value } of cells) {
    if (value === null) continue;
    if (!value.trim()) continue;
    const number = normalizePhoneDigits(value);
    if (!MOBILE_PATTERN.test(number)) {
      sawNotMobile = true;
      continue;
    }
    if (exclusions.isOptedOut?.(number)) {
      sawOptedOut = true;
      continue;
    }
    if (exclusions.isDead?.(number)) {
      sawDead = true;
      continue;
    }
    return { kind: 'send', columnKey, number };
  }

  if (sawOptedOut) return { kind: 'opted_out' };
  if (sawDead) return { kind: 'dead' };
  if (sawNotMobile) return { kind: 'not_mobile' };
  return { kind: 'missing' };
}

/** 발송 확인 창 · 회차 만들기 결과에 보이는 제외 이유 글자. */
export const SEND_NUMBER_SKIP_LABEL: Record<SendNumberSkipKind, string> = {
  missing: '번호 없음',
  not_mobile: '휴대폰 번호 아님',
  opted_out: '수신거부 번호',
  dead: '없는 번호뿐',
};
