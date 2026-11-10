/**
 * 단건 문자 — 조사 대상 한 명에게 보낼 번호를 담당자가 고르는 규칙(순수, DB · 암호화 없음).
 *
 * 단건 발송 창의 번호 선택지와 「이 열의 번호로 보내도 되는가」 판정을 한 곳이 소유한다 — 창이 고를 수
 * 있다고 보인 열과 서버가 실제로 받아 주는 열이 갈리지 않게.
 *
 * 번호 판정(`send-number`)과의 관계:
 *  - **기본 선택**은 번호 판정의 결과 그대로다(`resolveSendNumber`) — 단체 발송 · 사전 점검 · 대체 발송과
 *    같은 번호가 미리 골라진다(없는 번호 · 수신거부 번호를 건너뛴 다음 순위).
 *  - **담당자가 고른 번호는 그대로 쓴다.** 이 설문에서 「없는 번호」여도 보낼 수 있다 — 일시정지였던
 *    번호를 다시 시험해 받음이 되면 다음 회차부터 다시 대상이 된다(CONTEXT.md 「없는 번호」).
 *  - **수신거부 번호는 고를 수 없다.** 사람의 뜻이라 담당자도 넘지 못한다.
 *
 * 컨택 결과(수신거부 · 부정적 결과)는 단건을 막지 않는다 — 담당자가 한 명을 직접 고른 것이다. 다만
 * 단체 발송이면 빠지는 대상이라는 것을 창이 한 줄로 알린다(`resolveSingleSmsContactResult`).
 *
 * 선택지에는 번호 평문이 없다 — 열 키와 가린 표시(`010-****-5678`)뿐이다.
 *
 * client-safe — 화면이 상태 글자를 같이 쓴다.
 */
import type { SingleSmsContactResult, SingleSmsNumberState } from '@/shared/contracts/sms-io';

import {
  type SendNumberCell,
  type SendNumberExclusions,
  isMobileNumber,
  maskPhoneNumber,
  normalizePhoneDigits,
  resolveSendNumber,
} from './send-number';

// 번호 칸의 상태 어휘(ok · dead · opted_out · not_mobile)는 계약(@/shared/contracts/sms-io)이 소유한다.
export type { SingleSmsContactResult, SingleSmsNumberState };

/** 번호 선택지 옆에 붙는 글자 — 보낼 수 있는 칸은 글자가 없다. */
export const SINGLE_SMS_NUMBER_STATE_LABEL: Record<SingleSmsNumberState, string> = {
  ok: '',
  dead: '없는 번호',
  opted_out: '수신거부 번호',
  not_mobile: '휴대폰 번호 아님',
};

export interface SingleSmsNumberOption {
  /** contact_pii.column_key */
  columnKey: string;
  /** 가린 표시. 휴대폰 번호 모양이 아닌 칸은 빈 글자 */
  phoneMask: string;
  state: SingleSmsNumberState;
  /** 담당자가 고를 수 있는가 — ok · dead */
  selectable: boolean;
}

function stateOf(number: string, exclusions: SendNumberExclusions): SingleSmsNumberState {
  if (!isMobileNumber(number)) return 'not_mobile';
  if (exclusions.isOptedOut?.(number)) return 'opted_out';
  if (exclusions.isDead?.(number)) return 'dead';
  return 'ok';
}

/**
 * 단건 창의 번호 선택지 — 넘겨받은 순서(문자 발송 순서)대로. 빈 칸 · 복호화하지 못한 칸은 싣지 않는다.
 * `defaultColumnKey` 는 번호 판정이 고른 열이고, 보낼 번호가 없으면 null 이다(담당자가 직접 고른다).
 */
export function listSingleSmsNumberOptions(
  cells: readonly SendNumberCell[],
  exclusions: SendNumberExclusions = {},
): { options: SingleSmsNumberOption[]; defaultColumnKey: string | null } {
  const options: SingleSmsNumberOption[] = [];
  for (const { columnKey, value } of cells) {
    if (value === null || !value.trim()) continue;
    const number = normalizePhoneDigits(value);
    const state = stateOf(number, exclusions);
    options.push({
      columnKey,
      phoneMask: state === 'not_mobile' ? '' : maskPhoneNumber(number),
      state,
      selectable: state === 'ok' || state === 'dead',
    });
  }
  const resolved = resolveSendNumber(cells, exclusions);
  return { options, defaultColumnKey: resolved.kind === 'send' ? resolved.columnKey : null };
}

export type SingleSmsRejectReason = 'column_not_found' | 'missing' | 'not_mobile' | 'opted_out';

export type SingleSmsNumberDecision =
  | { kind: 'send'; columnKey: string; number: string }
  | { kind: 'rejected'; reason: SingleSmsRejectReason };

/** 거부 이유마다 담당자에게 보일 문구. */
export const SINGLE_SMS_REJECT_MESSAGE: Record<SingleSmsRejectReason, string> = {
  column_not_found: '고른 번호 열을 찾을 수 없습니다. 창을 닫았다 다시 열어 번호를 고르세요.',
  missing: '고른 열에 번호가 없습니다.',
  not_mobile: '고른 열의 값이 휴대폰 번호가 아닙니다.',
  opted_out: '문자 수신거부 번호로는 보낼 수 없습니다.',
};

/**
 * 담당자가 고른 열의 번호로 보내는가. 없는 번호는 보지 않는다(고른 번호를 그대로 쓴다).
 * `cells` 는 번호 판정과 같은 후보 칸이다 — 후보가 아닌 열은 `column_not_found`.
 */
export function decideSingleSmsNumber(
  cells: readonly SendNumberCell[],
  columnKey: string,
  exclusions: SendNumberExclusions = {},
): SingleSmsNumberDecision {
  const cell = cells.find((c) => c.columnKey === columnKey);
  if (!cell) return { kind: 'rejected', reason: 'column_not_found' };
  if (cell.value === null || !cell.value.trim()) return { kind: 'rejected', reason: 'missing' };
  const number = normalizePhoneDigits(cell.value);
  if (!isMobileNumber(number)) return { kind: 'rejected', reason: 'not_mobile' };
  if (exclusions.isOptedOut?.(number)) return { kind: 'rejected', reason: 'opted_out' };
  return { kind: 'send', columnKey, number };
}

/**
 * 단체 발송이면 컨택 결과로 빠지는 대상인가 — 단건 창의 경고 재료. 순서는 단체 발송의 제외 이유와
 * 같다(`send-exclusion` 의 `decideSmsRecipient`: 수신거부가 부정적 결과보다 앞선다).
 */
export function resolveSingleSmsContactResult(input: {
  /** 최근 컨택 결과코드가 「수신거부」인가 */
  contactRefused: boolean;
  /** 부정적 컨택 결과를 받은 적이 있는가 */
  negativeCode: boolean;
}): SingleSmsContactResult | null {
  if (input.contactRefused) return 'contact_refused';
  if (input.negativeCode) return 'negative_code';
  return null;
}

/** 단건 창의 경고 한 줄 — 보내는 것은 막지 않는다. */
export const SINGLE_SMS_CONTACT_RESULT_WARNING: Record<SingleSmsContactResult, string> = {
  contact_refused:
    '이 대상은 컨택 결과가 수신거부입니다. 단체 문자에서는 빠지는 대상입니다 — 꼭 보내야 하면 그대로 보낼 수 있습니다.',
  negative_code:
    '이 대상은 부정적 컨택 결과를 받았습니다. 단체 문자에서는 빠지는 대상입니다 — 꼭 보내야 하면 그대로 보낼 수 있습니다.',
};
