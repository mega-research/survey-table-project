import type { PiiFieldType } from '@/lib/crypto/pii-fields';
import {
  CONTACT_SYSTEM_COLUMN,
  CONTACT_SYSTEM_COLUMN_SOURCES,
  type ContactResultCode,
  type ContactSystemColumnSource,
} from '@/shared/contracts/contacts';
import type { LinkClickState } from '@/shared/contracts/mail-io';
import { type SmsLatestStatus, smsLatestStatusValues } from '@/shared/contracts/sms';
import type { ContactsSortKey, ContactsSystemSortKey } from './contacts-format';
import type { NumRange, Parity } from './range-list';

export type CombineOp = 'AND' | 'OR';
export type ConditionMode = 'idlist' | 'text' | 'exact' | 'enum' | 'boolean' | 'in' | 'any';

export interface FilterCondition {
  source: string;
  mode: ConditionMode;
  value: string;
  ranges?: NumRange[];
  /** mode === 'exact' (pii.*) 일 때만 populated. 그 외는 undefined. 소비자는 null-check 필수. */
  blindIndex?: string;
  /** mode === 'in' (헤더 체크박스 필터) 일 때만 populated. 컬럼 내 OR 값 목록. */
  values?: string[];
  /**
   * system.contact_result 전용 — "결과 없음"(최신 회차 result_code IS NULL) 을 OR 로 포함.
   * UI 센티널(FILTER_NONE_VALUE)을 파서가 여기로 승격시키므로 SQL 은 값 공간을 보지 않는다.
   * enum 모드에서는 이 플래그만으로 조건이 성립하고 value 는 URL 왕복용으로만 남는다.
   */
  includeNull?: boolean;
  /**
   * includeNull 의 여집합 — 값이 있는 행만 (빈 값 제외). 입력형 컬럼(pii·고카디널리티
   * attrs)의 "— 제외하고 보기" 토글이 단독 절로 만든다. includeNull 과 동시에 서지 않는다.
   */
  excludeNull?: boolean;
  /** mode === 'any' (전체 컬럼 검색) 일 때만 populated. OR 로 전개할 하위 조건. */
  subConditions?: FilterCondition[];
  /**
   * attrs.* + mode === 'idlist' 전용 — 값이 순수 정수가 아닌 행에 한해 부분검색(ILIKE)도
   * OR 로 함께 건다. 단일 숫자 입력("1")이 숫자 컬럼에서는 정확 매칭이면서
   * 텍스트 컬럼("A1")에서는 종전 부분검색으로 남게 하는 이음새.
   */
  textFallback?: boolean;
  /**
   * mode === 'idlist' 의 홀짝 키워드(`짝수`/`홀수`) — ranges 대신 번호 홀짝으로 건다.
   * 시스템ID 는 resid, attrs 는 값 전체가 숫자인 행만(앞자리 0 허용) 정수로 읽는다.
   */
  parity?: Parity;
  /**
   * 「문자」 열(`system.sms_status`) 전용 — 그 파티션 스킴의 문자 발송 순서(`lib/contacts/sms-mobile-order` 의
   * `SmsMobileOrder`, null 이면 휴대폰 열 전부). 최근 문자 상태의 「수신거부」 덮기가 볼 후보 번호 칸이다.
   * 파서가 해석 모듈이 넘긴 순서를 실어 절과 함께 다닌다 — SQL 쪽에는 스킴이 없다.
   */
  smsMobileOrder?: readonly string[] | null;
}

export interface FilterClause {
  condition: FilterCondition;
  op: CombineOp | null;
}

/**
 * 화면이 편집하는 절 — 서버의 `FilterClause` 를 평평하게 펼친 모양.
 *
 * 필터바가 값을 타이핑하는 동안은 `FilterCondition` 으로 접히지 않은 중간 상태(빈 source·빈
 * 값)가 정상이라 두 모양을 갈라 둔다. 소비자는 필터바(UI)와 조사 대상 목록 화면의 재료
 * (`ContactsListPageData`)이고, 그 둘이 서버·UI 경계 양쪽에 있어 어휘의 집이 여기다.
 */
export interface ClientFilterClause {
  op: CombineOp | null;
  source: string;
  value: string;
}

/**
 * 필터 source 문자열 상수 — 진척 보고/조사 대상 모듈 모두 공유.
 * 새 source 추가 시 한 곳에서만 갱신하면 모든 분기/검증/UI 가 따라간다.
 */
export const FILTER_SOURCE = {
  /** 전체 컬럼 검색 — 표시 중인 attrs ILIKE + pii blindIndex exact 를 OR 로 전개. */
  ALL: 'system.all',
  // 시스템 열 이름은 계약(`CONTACT_SYSTEM_COLUMN`)이 정본이다 — 여기서 다시 적지 않는다.
  ...CONTACT_SYSTEM_COLUMN,
  ATTRS_PREFIX: 'attrs.',
  PII_PREFIX: 'pii.',
  /**
   * 응답 내역 응답값 열 — `answer.<문항 id>[.<칸 id>]`(profile-columns-format 의 answerColumnKey).
   * 응답 JSONB 를 부분일치로 본다. 암호화 저장 칸은 후보에 오르지 않는다.
   */
  ANSWER_PREFIX: 'answer.',
} as const;

/**
 * web(응답 상태) 필터 값 어휘 — 표시(StatusPill)·정렬(responseStatusRankExpr)과 같은
 * 상태 축. 검색바 dropdown(value-widget)과 헤더 필터(header-filter-popover)가 공유.
 * 구 URL 의 'true'/'false'(respondedAt 이진)는 WEB_FILTER_VALUES 로만 계속 수용하고
 * UI 옵션에는 노출하지 않는다.
 *
 * 종결 상태 3종(screened_out/quotaful_out/bad)의 라벨은 응답 내역 표
 * (mapStatusPill · profiles 필터)와 같은 문자열이어야 한다 — 같은 상태를 두 화면이
 * 다르게 부르면 운영자가 서로 다른 축으로 착각한다.
 * 유일한 예외는 엑셀 export(rawdata·조사 대상) — formatExportStatusLabel 이
 * 자격 미달을 완료 계열("완료(자격 미달)")로 표기한다.
 */
export const WEB_FILTER_OPTIONS = [
  { value: 'completed', label: '응답 완료' },
  { value: 'in_progress', label: '진행 중' },
  { value: 'drop', label: '이탈' },
  { value: 'screened_out', label: '자격 미달' },
  { value: 'quotaful_out', label: '쿼터마감' },
  { value: 'bad', label: '불량' },
  { value: 'none', label: '미응답' },
] as const;

/** web 필터로 수용 가능한 전체 값 (신규 상태 어휘 + 레거시 'true'/'false'). */
export const WEB_FILTER_VALUES: ReadonlySet<string> = new Set([
  ...WEB_FILTER_OPTIONS.map((o) => o.value),
  'true',
  'false',
]);

/**
 * "값 없음"(NULL / 미기록) 을 체크박스 한 줄로 표현하기 위한 센티널.
 * 컨택결과·수신자 그룹·반송 사유처럼 값 공간이 사용자 자유 텍스트라 in-band 충돌이
 * 원리상 가능한 축에서 쓴다 — 그래서 값 자체를 SQL 로 흘리지 않고, 파서가 이 문자열을
 * 별도 플래그(또는 IS NULL 분기)로 승격시킨다.
 *
 * 충돌 규칙은 "센티널이 항상 이긴다" 하나뿐이다. 실제 값이 이 문자열과 같으면 그 값을
 * 선택지에서 빼고(withNoneOption / facets / attrs distinct), 파서는 예외 없이 빈 값으로
 * 해석한다. 값 쪽을 살리려면 UI·파서·SQL 세 층이 같은 예외를 알아야 하는데 파서는
 * attrs 의 실제 값 목록을 모르므로 그 규칙은 구현이 불가능하다 — 한 층만 예외를 알면
 * 화면에서 고른 것과 실제로 걸리는 행이 갈라진다.
 */
export const FILTER_NONE_VALUE = '__none__';

/**
 * 빈 값 선택지의 공용 라벨 — 표에서 그 행이 실제로 어떻게 보이는지(대시)를 그대로 쓴다.
 * 컬럼마다 "결과 없음"·"발송 안 함"처럼 다른 말을 쓰면 같은 개념을 매번 다시 배워야 하고,
 * 화면의 '—' 와 필터 문구가 연결되지 않는다.
 */
export const FILTER_NONE_LABEL = '— (없음)';

/** 입력형 컬럼(pii·고카디널리티 attrs)의 빈 값 토글 라벨. 체크박스 목록 항목의 짝. */
export const FILTER_NONE_TOGGLE_LABEL = '— 인 것만 보기';

/**
 * FILTER_NONE_VALUE 의 여집합 센티널 — "값이 있는 행만"(빈 값 제외).
 * 같은 "센티널이 항상 이긴다" 규칙을 따르지만, 이 값은 체크박스 목록에는 절대
 * 오르지 않고 입력형 컬럼(pii·고카디널리티 attrs)의 토글에서 단독으로만 생성된다 —
 * 그래서 파서도 단독 값일 때만 센티널로 해석한다.
 */
export const FILTER_NOT_NONE_VALUE = '__not_none__';

/** 입력형 컬럼의 빈 값 제외 토글 라벨. FILTER_NONE_TOGGLE_LABEL 의 짝. */
export const FILTER_NOT_NONE_TOGGLE_LABEL = '— 제외하고 보기';

/**
 * 선택지 목록 끝에 빈 값 항목을 덧붙인다.
 * 센티널과 같은 실제 값은 제거한다 — 남겨두면 파서가 그것도 빈 값으로 해석해
 * 사용자가 고른 값과 다른 행이 걸린다.
 */
export function withNoneOption(
  options: Array<{ value: string; label: string }>,
  noneLabel: string = FILTER_NONE_LABEL,
): Array<{ value: string; label: string }> {
  return [
    ...options.filter((o) => o.value !== FILTER_NONE_VALUE),
    { value: FILTER_NONE_VALUE, label: noneLabel },
  ];
}

/**
 * 컨택결과 드롭다운/체크박스 선택지 — 등록 결과코드 + "결과 없음".
 * 검색바(value-widget)와 헤더 필터(header-filter-popover)가 공유한다.
 */
export function contactResultFilterOptions(
  resultCodes: ReadonlyArray<{ code: string; label: string }>,
): Array<{ value: string; label: string }> {
  return withNoneOption(resultCodes.map((rc) => ({ value: rc.code, label: rc.label })));
}

/**
 * 단체 메일 수신자 목록 전용 깔때기 source. 컨택 절 파이프라인(FILTER_SOURCE)과
 * 별개 축이다 — mail_recipients 발송 스냅샷 위에서만 의미가 있고, 서버도 전용
 * 파서로 좁게 해석한다. 라벨은 표 헤더와 같은 문구.
 */
export const RECIPIENT_FILTER_SOURCE = {
  /** mail_recipients.error_reason — 표에서는 "메모" 로 노출 */
  ERROR: 'recipient.error',
  /** 컨택 최신 회차 result_code */
  RESULT: 'recipient.result',
} as const;

export const RECIPIENT_FILTER_LABEL: Record<string, string> = {
  [RECIPIENT_FILTER_SOURCE.ERROR]: '메모',
  [RECIPIENT_FILTER_SOURCE.RESULT]: '최근 결과코드',
};

/**
 * 메일(최신 수신 상태) 필터 값 어휘 — 순서가 곧 정렬 순위 축(잘된 순).
 * 라벨은 recipientStatusMeta(STATUS_LABEL)와 동일해야 한다 — 동기화는
 * 단위 테스트로 고정 (컴포넌트 → lib 역방향 import 를 피하기 위한 복제).
 * 'none' 은 발송 이력 없음 (latestMailStatus IS NULL) — 라벨은 FILTER_NONE_LABEL 공용.
 */
export const MAIL_FILTER_OPTIONS = [
  { value: 'opened', label: '열람' },
  { value: 'delivered', label: '전달 완료' },
  { value: 'sent', label: '발송됨' },
  { value: 'sending', label: '전송중' },
  { value: 'queued', label: '대기' },
  { value: 'skipped_unsubscribed', label: '수신거부' },
  { value: 'bounced', label: '반송' },
  { value: 'complained', label: '신고' },
  { value: 'failed', label: '실패' },
  // 발송 이력이 한 건도 없는 컨택 (latestMailStatus IS NULL).
  { value: 'none', label: FILTER_NONE_LABEL },
] as const;

/** 메일 필터로 수용 가능한 전체 값. */
export const MAIL_FILTER_VALUES: ReadonlySet<string> = new Set(
  MAIL_FILTER_OPTIONS.map((o) => o.value),
);

/** 조사 대상 목록·단체 메일 위저드 표의 「링크 클릭」 열 머리 글자. */
export const LINK_CLICK_COLUMN_LABEL = '링크 클릭';

/** 링크 클릭 상태의 글자 — 칸 표시 · 필터 선택지 · 엑셀이 이 한 곳을 쓴다. */
const LINK_CLICK_STATE_LABEL: Record<LinkClickState, string> = {
  clicked: '있음',
  not_clicked: '없음',
};

/**
 * 링크 클릭 칸의 글자 — 화면 칸과 엑셀이 함께 쓴다(CONTEXT.md 「링크 클릭」). 발송 이력이 없으면 빈 문자열이다
 * (화면은 「—」, 엑셀은 빈칸). 눌렀다는 것이지 응답했다는 것이 아니다 — 「응답」이라는 글자를 쓰지 않는다.
 */
export function linkClickLabel(state: LinkClickState | null | undefined): string {
  return state ? LINK_CLICK_STATE_LABEL[state] : '';
}

/**
 * 링크 클릭 필터의 값 어휘 — 열 머리 필터와 검색 조건 줄이 쓴다. 'clicked'·'not_clicked' 는 칸에 보이는 상태
 * 그대로이고, 'none' 은 발송 이력이 없는 대상이다(linkClickStateExpr 가 NULL).
 * 「없음」은 발송 이력이 있는데 누르지 않은 대상만이다 — 발송 이력이 없는 대상은 섞이지 않는다.
 *
 * 메일 필터의 'none' 과 범위가 다르다: 메일 필터는 수신거부 판정을 먼저 보므로 발송 이력 없는 수신거부자가
 * 'none' 에서 빠지지만, 여기는 수신거부 여부와 무관하게 발송 이력만 본다.
 * 셋째 글자는 공용 「— (없음)」을 쓰지 않는다 — 바로 위 「없음」과 나란히 서면 구분되지 않는다.
 */
export const LINK_CLICK_FILTER_OPTIONS = [
  { value: 'clicked', label: LINK_CLICK_STATE_LABEL.clicked },
  { value: 'not_clicked', label: LINK_CLICK_STATE_LABEL.not_clicked },
  { value: 'none', label: '— (발송 이력 없음)' },
] as const;

/** 링크 클릭 필터로 수용 가능한 전체 값. */
export const LINK_CLICK_FILTER_VALUES: ReadonlySet<string> = new Set(
  LINK_CLICK_FILTER_OPTIONS.map((o) => o.value),
);

/** 조사 대상 목록의 「문자」 열 머리 글자 — 스킴 기본 라벨(업로드 기본 스킴 · 읽을 때 끼우는 열). */
export const SMS_STATUS_COLUMN_LABEL = '문자';

/**
 * 최근 문자 상태의 글자(CONTEXT.md 「최근 문자 상태」) — 조사 대상 목록 칸 · 조건 줄 · 열 머리 선택지 · 엑셀 ·
 * 문자 위저드의 「최근 문자」 칸이 이 한 곳을 쓴다(문자 화면의 배지 표 `SMS_LATEST_STATUS_META` 가 여기를 가리킨다).
 * 수신자 상태에서 오는 넷(발송 중 · 받음 · 실패 · 건너뜀)은 회차 수신자 표의 글자와 같다.
 */
export const SMS_LATEST_STATUS_LABEL: Record<SmsLatestStatus, string> = {
  none: '보낸 적 없음',
  pending: '발송 중',
  delivered: '받음',
  failed: '실패',
  skipped: '건너뜀',
  optout: '수신거부',
};

/**
 * 「문자」 칸 · 엑셀의 글자 — 보낸 적 없으면 빈 문자열이다(화면은 「—」, 엑셀은 빈칸 — 메일 열과 같다).
 * 선택지에서는 「보낸 적 없음」을 글자로 고른다(`SMS_STATUS_FILTER_OPTIONS`).
 */
export function smsStatusLabel(status: SmsLatestStatus | null | undefined): string {
  return status && status !== 'none' ? SMS_LATEST_STATUS_LABEL[status] : '';
}

/**
 * 「문자」 거르기 값 여섯(시안 S3) — 순서가 곧 정렬 순서다(계약 어휘 순서: 보낸 적 없음 → 발송 중 → 받음 → 실패 →
 * 건너뜀 → 수신거부). 조건 줄 선택 상자 · 열 머리 체크박스 · 문자 위저드 「최근 문자」 깔때기가 쓴다.
 */
export const SMS_STATUS_FILTER_OPTIONS: Array<{ value: SmsLatestStatus; label: string }> =
  smsLatestStatusValues.map((value) => ({ value, label: SMS_LATEST_STATUS_LABEL[value] }));

/** 「문자」 거르기로 받는 값 전부 — 이 밖의 값이 섞인 조건은 통째로 읽지 않는다(파서). */
export const SMS_STATUS_FILTER_VALUES: ReadonlySet<string> = new Set(smsLatestStatusValues);

/**
 * 검색 조건 줄에서 열을 고른 직후의 값 — 조건 줄(`ClauseRow`)이 열을 고를 때 값으로 넣는다. 조사 대상 검색바 ·
 * 컨택원 수정 화면 · 외주 담당 범위 편집기가 이 한 곳을 넘긴다. 글자로 적는 열은 빈 문자열이다.
 * 값 위젯의 선택 상자는 실제 값만 보이고 비면 자리표시자를 보인다 — 빈 값에 이 값의 글자를 대신 보이면 화면에는
 * 골라진 것처럼 보이는데 조건은 전송 전에 버려진다(조건이 조용히 넓어진다).
 * 값은 열 정의 표(`CONTACT_COLUMN_DEFINITIONS`)의 `defaultValue` 다.
 */
export function defaultFilterValueForSource(source: string): string {
  return contactColumnDefinitionOf(source)?.defaultValue ?? '';
}

/**
 * 최근 결과코드명이 이 문자열을 포함하면 수신거부로 판정 — 조사 대상의
 * 유효 메일 상태(effectiveMailStatusExpr — 표시·필터·정렬 공유)가 쓰는
 * 단일 기준. 컨택 회차에서 수동 기록된 수신거부(예: "13.수신거부")를 메일
 * unsubscribed_at 과 같은 축으로 취급한다.
 */
export const UNSUBSCRIBE_RESULT_CODE_KEYWORD = '수신거부';

/** 결과코드가 수신거부 판정인지 — SQL 조립 분기·badge 표시가 공유하는 판정. */
export function isUnsubscribeResultCode(code: string | null | undefined): boolean {
  return code != null && code.includes(UNSUBSCRIBE_RESULT_CODE_KEYWORD);
}

/**
 * 현재 걸린 값 기준 web 필터 선택지 — 레거시 값('true'/'false', 구 URL·캠페인
 * 스냅샷 재발송 경유)이 있으면 실제 서버 의미 그대로 라벨링해 함께 노출한다.
 * 레거시를 새 옵션('미응답' 등)으로 위장 표시하면 화면과 실제 대상 집합이
 * 어긋난다 — 'false' 는 미완료 전체(진행중·이탈 포함)라 '미응답'보다 넓다.
 * 검색바(value-widget)와 헤더 필터(header-filter-popover)가 공유.
 */
export function webFilterOptionsFor(
  current: Iterable<string>,
): Array<{ value: string; label: string }> {
  const cur = new Set(current);
  return [
    ...(cur.has('true') ? [{ value: 'true', label: '응답 완료 · 구필터' }] : []),
    ...(cur.has('false')
      ? [{ value: 'false', label: '미완료 · 구필터 — 진행중·이탈 포함' }]
      : []),
    ...WEB_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
  ];
}

/**
 * 헤더 필터(hv 파라미터)에서 in 모드 값 목록을 조인하는 구분자.
 * unit separator — 엑셀 셀 텍스트에 등장할 가능성이 사실상 없는 제어 문자.
 * 클라이언트(드롭다운 직렬화)와 서버(parseHeaderFiltersFromUrl)가 공유한다.
 */
export const HEADER_FILTER_VALUE_SEPARATOR = '\u001f';

/**
 * 조건 줄 값 하나에 여러 값을 담는다 — 컨택원 수정 화면 오른쪽 값 목록에서 체크한 값들.
 * 파서는 헤더 체크박스 필터와 같은 in 절로 읽는다(컬럼 내 OR). 양끝에도 구분자를 둬
 * 값 다듬기(trim)가 첫·끝 값의 앞뒤 공백을 지우지 않게 한다 — 엑셀 값엔 "서울 " 이 실존한다.
 */
export function encodeMultiClauseValue(values: readonly string[]): string {
  if (values.length === 0) return '';
  return `${HEADER_FILTER_VALUE_SEPARATOR}${values.join(HEADER_FILTER_VALUE_SEPARATOR)}${HEADER_FILTER_VALUE_SEPARATOR}`;
}

/**
 * 해석한 조건 줄을 다시 보낼 값(발송 위저드 스냅샷 `clauses[].value` · 「필터 결과 전체 선택」)으로 되돌린다.
 * 조건 줄에서 값을 여럿 고르면 해석 결과는 in 절이라 `values` 에만 담기고 `value` 는 비어 있다 —
 * `value` 를 그대로 옮기면 다시 읽을 때 조건이 통째로 빠져 화면보다 넓은 대상을 고른다.
 * 빈 값은 `values` 가 아니라 플래그로 담긴다 — 「빈 값」은 `includeNull`, 「빈 값 제외」(단독)는 `excludeNull` —
 * 파서가 받는 센티널로 되돌려야 다시 읽어도 같은 조건이다.
 */
export function clauseSnapshotValue(condition: FilterCondition): string {
  if (condition.mode !== 'in') return condition.value;
  if (condition.excludeNull) return encodeMultiClauseValue([FILTER_NOT_NONE_VALUE]);
  const picked = [...(condition.values ?? []), ...(condition.includeNull ? [FILTER_NONE_VALUE] : [])];
  return picked.length > 0 ? encodeMultiClauseValue(picked) : condition.value;
}

/** encodeMultiClauseValue 의 역 — 여러 값 형식이 아니면 null. 공백뿐인 토큰만 버린다. */
export function decodeMultiClauseValue(value: string): string[] | null {
  if (!value.includes(HEADER_FILTER_VALUE_SEPARATOR)) return null;
  return value.split(HEADER_FILTER_VALUE_SEPARATOR).filter((v) => v.trim().length > 0);
}

/**
 * 열 머리 필터 값(hv) 하나의 길이 한도 — 캠페인 스냅샷 스키마(`FilterSnapshotSchema`)가 받는 길이다.
 * 단체 메일 위저드는 화면의 조건을 스냅샷으로 다시 보내므로(필터 결과 전체 선택·발송) 깔때기가 이 길이를
 * 넘는 선택을 적용하지 않는다 — 넘겨 버리면 미리보기에는 걸리는데 전체 선택과 발송이 입력 검증에서 거부된다.
 */
export const HEADER_FILTER_VALUE_MAX_LENGTH = 2000;

/** 헤더 필터 URL hm 파라미터가 가질 수 있는 모드. */
export const HEADER_FILTER_MODES = ['in', 'text', 'exact'] as const;
export type HeaderFilterMode = (typeof HEADER_FILTER_MODES)[number];

/**
 * ILIKE wildcard escape — `%` `_` `\` 를 리터럴로 처리.
 * server 의 operations/profiles·operations/report-progress·read-models/contacts 가 공유.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * source 종류 → input placeholder 텍스트.
 *
 * @param attrsLabel attrs.* 등 텍스트 매칭 컬럼의 placeholder. 진척 보고는 '부분일치',
 *                   조사 대상 기본값은 숫자 검색 힌트 포함 (연번 등 숫자 컬럼 안내 —
 *                   숫자만 입력하면 그 숫자인 값만, 범위/목록도 숫자 매칭).
 */
export function placeholderFor(
  source: string | null,
  attrsLabel = '검색어 또는 번호 (예: 3, 1-10) · 엑셀 열 붙여넣기',
): string {
  if (!source) return '검색어';
  if (source === FILTER_SOURCE.ALL) return '전체 검색 (암호화 컬럼은 전문 일치)';
  if (source === FILTER_SOURCE.RESID) return '예: 1-30, 45 · 엑셀 열 붙여넣기';
  if (source.startsWith(FILTER_SOURCE.PII_PREFIX)) return '정확한 값 입력 (부분 검색 불가)';
  // 응답 내역 응답값 열(answer.<문항 id>[.<칸 id>]) — 번호 범위·목록 붙여넣기 없이 부분일치만.
  if (source.startsWith(FILTER_SOURCE.ANSWER_PREFIX)) return '검색어 (일부만 입력해도 찾습니다)';
  return attrsLabel;
}

/** 필터 컬럼 후보 기본 타입 — client 컴포넌트가 사용. */
export interface ColumnCandidate {
  source: string;
  label: string;
  /**
   * 컬럼 스킴에서 숨김 처리된 컬럼. 드롭다운에서 명시 선택하면 검색 가능하지만
   * 전체(system.all) 검색 전개에서는 제외 — 보이지 않는 컬럼에서의 매칭은
   * 사용자가 이유를 알 수 없기 때문.
   */
  hidden?: boolean;
}

/**
 * 단체 메일 마법사 미리보기 표의 깔때기 필터 컬럼 — 표가 고정 컬럼이라 후보도
 * 컨택 컬럼 스킴과 무관하게 고정한다 (스킴에서 system.* 컬럼을 지워도 마법사
 * 필터는 살아 있어야 한다). label 은 표 헤더와 같은 문구를 쓴다.
 * 페이지(서버 파싱 후보)와 마법사(헤더 렌더)가 이 한 목록을 공유한다.
 */
export const CAMPAIGN_HEADER_FILTER_COLUMNS: ReadonlyArray<ColumnCandidate> = [
  { source: FILTER_SOURCE.WEB, label: '응답' },
  { source: FILTER_SOURCE.EMAIL, label: '수신 상황' },
  { source: FILTER_SOURCE.LINK_CLICK, label: LINK_CLICK_COLUMN_LABEL },
  { source: FILTER_SOURCE.CONTACT_RESULT, label: '최근 결과코드' },
];

/** 서버 모듈에서 pii blindIndex 계산을 위해 piiType 포함. */
export interface ColumnCandidateWithPii extends ColumnCandidate {
  piiType?: PiiFieldType;
}

// ─────────── 조사 대상 열 정의 표 ───────────

/**
 * 조사 대상 열의 종류 — 시스템 열은 source 하나씩, 명단 열(`attrs.*`)·개인정보 열(`pii.*`)은 접두 하나로 묶는다.
 * 열 정의 표와 서버 adapter(`contacts-filter-sql.server` 의 `CONTACT_COLUMN_SQL`)·파서가 이 키의 `Record` 라
 * 열 종류를 더하면 빠진 칸을 tsc 가 호명한다. 열 이름의 정본은 계약의 `CONTACT_SYSTEM_COLUMN` 이다.
 */
export type ContactColumnKind = ContactSystemColumnSource | 'attrs' | 'pii';

/** source → 열 종류. 조사 대상 열이 아니면(전체 검색·응답 내역 열·페이지 전용 source) null. */
export function contactColumnKindOf(source: string): ContactColumnKind | null {
  if (source.startsWith(FILTER_SOURCE.ATTRS_PREFIX)) return 'attrs';
  if (source.startsWith(FILTER_SOURCE.PII_PREFIX)) return 'pii';
  return (CONTACT_SYSTEM_COLUMN_SOURCES as readonly string[]).includes(source)
    ? (source as ContactSystemColumnSource)
    : null;
}

/**
 * 필터 모드 — 조건 줄 값 위젯과 열 머리 깔때기가 무엇을 그리는가.
 * - `idlist`: ID 목록 입력(엑셀 붙여넣기 · 범위 · 홀짝). 열 머리 깔때기 없음
 * - `choices`: 고정 선택지(조건 줄 선택 상자 · 열 머리 체크박스)
 * - `values`: 명단 값(조건 줄 ID 목록/글자 · 열 머리 값 목록 체크박스 — 값이 많으면 글자 칸)
 * - `exact`: 전문 일치 글자(blind index — 값을 늘어놓을 수 없다)
 */
export type ContactColumnFilterMode = 'idlist' | 'choices' | 'values' | 'exact';

/** 고정 선택지의 출처 — `contactColumnChoices` 가 이것으로 선택지를 만든다. */
export type ContactColumnChoiceSource =
  | 'resultCodes'
  | 'web'
  | 'mail'
  | 'linkClick'
  | 'smsStatus'
  | 'assignments';

export interface ContactColumnDefinition {
  filterMode: ContactColumnFilterMode;
  /** 열 머리 깔때기가 서는가 */
  headerFilter: boolean;
  /** 고정 선택지 출처 — `choices` 열만 */
  choices: ContactColumnChoiceSource | null;
  /**
   * 빈 값 선택지의 값 — 값 목록이 NULL 을 이 값의 인원으로 센다. 메일 축·응답 상태는 어휘 안의 `'none'`,
   * 자유 값 공간(결과코드·컨택원)은 센티널 `FILTER_NONE_VALUE`. 선택지 열이 아니면 null.
   */
  emptyChoiceValue: string | null;
  /** 조건 줄에서 이 열을 고른 직후 값 — 빈 문자열이면 자리표시자를 보인다 */
  defaultValue: string;
  /** 목록 정렬 키 — `'byColumn'` 은 열 source 그대로(명단 열), null 은 정렬 없음 */
  sortKey: ContactsSystemSortKey | 'byColumn' | null;
  /** 메일 축 — `mail.view` 가 없는 주체(외주 실사 링크)의 열·후보·내려받기에서 빠진다 */
  mailAxis: boolean;
  /** 내부 전용 — 외부 주체(외부 계정·외주 실사 링크·클라이언트 링크)의 열·후보·선택지에서 빠진다 */
  internalOnly: boolean;
  /** 컨택원 수정 화면·교체 적용·외주 담당 범위 편집기의 조건 줄과 값 목록이 받는가 */
  inAssignmentEditor: boolean;
  /** 게스트·클라이언트 링크 콘솔 표에서 숨기는가 */
  hiddenInGuestConsole: boolean;
  /** 옛 실사 계정 콘솔 표에서 숨기는가 */
  hiddenInFieldworkAccountConsole: boolean;
}

const NO_CHOICES = { choices: null, emptyChoiceValue: null } as const;
const ALWAYS_ON = {
  mailAxis: false,
  internalOnly: false,
  inAssignmentEditor: true,
  hiddenInGuestConsole: false,
  hiddenInFieldworkAccountConsole: false,
} as const;

/**
 * 조사 대상 열 정의 표 — 열 하나의 필터 모드 · 고정 선택지 · 기본값 · 정렬 키 · 켜는 조건(PRD `.scratch/list-columns`).
 * 표 · 파서 · 깔때기 · 조건 줄 위젯 · 값 목록 · 콘솔 숨김이 이 표를 읽는다. 대조는 `contacts-filter-columns.test`.
 */
export const CONTACT_COLUMN_DEFINITIONS: Record<ContactColumnKind, ContactColumnDefinition> = {
  'system.resid': {
    filterMode: 'idlist',
    headerFilter: false,
    ...NO_CHOICES,
    defaultValue: '',
    sortKey: 'resid',
    ...ALWAYS_ON,
  },
  'system.contact_result': {
    filterMode: 'choices',
    headerFilter: true,
    choices: 'resultCodes',
    emptyChoiceValue: FILTER_NONE_VALUE,
    defaultValue: '',
    sortKey: null,
    ...ALWAYS_ON,
  },
  'system.web': {
    filterMode: 'choices',
    headerFilter: true,
    choices: 'web',
    emptyChoiceValue: 'none',
    // 레거시 'true' 는 구 URL 복원 전용이다.
    defaultValue: 'completed',
    // 매칭 응답의 활동 시각 — respondedAt 은 미완료 행이 전부 NULL 이라 순서가 생기지 않는다.
    sortKey: 'webActivity',
    ...ALWAYS_ON,
  },
  'system.email_count': {
    filterMode: 'choices',
    headerFilter: true,
    choices: 'mail',
    emptyChoiceValue: 'none',
    defaultValue: 'delivered',
    // 최신 수신 상태 순위(열람 → 전달 완료 → … → 실패, 없음 마지막).
    sortKey: 'mailStatus',
    ...ALWAYS_ON,
    mailAxis: true,
    hiddenInGuestConsole: true,
    hiddenInFieldworkAccountConsole: true,
  },
  'system.link_click': {
    filterMode: 'choices',
    headerFilter: true,
    choices: 'linkClick',
    emptyChoiceValue: 'none',
    // 쓰임이 독촉 대상 고르기라 누르지 않은 대상이 기본이다.
    defaultValue: 'not_clicked',
    sortKey: null,
    ...ALWAYS_ON,
    mailAxis: true,
    // 컨택원 수정 화면은 받지 않는다 — 범위 밖으로 정한 자리다(`.scratch/mail-link-click/PRD.md`).
    inAssignmentEditor: false,
    hiddenInGuestConsole: true,
    hiddenInFieldworkAccountConsole: true,
  },
  'system.sms_status': {
    filterMode: 'choices',
    headerFilter: true,
    choices: 'smsStatus',
    // 'none'(보낸 적 없음)은 어휘 안의 값이다 — 상태 식이 NULL 을 내지 않는다.
    emptyChoiceValue: 'none',
    // 쓰임이 「못 받은 대상」 고르기라 실패가 기본이다.
    defaultValue: 'failed',
    // 상태 순서(보낸 적 없음 → 발송 중 → 받음 → 실패 → 건너뜀 → 수신거부).
    sortKey: 'smsStatus',
    ...ALWAYS_ON,
    // 메일 열과 같은 권한(PRD Q11) — `mail.view` 가 없으면 열 · 후보 · 거르기 · 정렬이 닫힌다.
    mailAxis: true,
    // 컨택원 수정 화면 · 교체 적용 · 외주 담당 범위 편집기는 받지 않는다 — 이 티켓 범위 밖이고, 그 화면의 값 목록
    // 식(`facetValueExpr`)은 파티션의 문자 발송 순서를 모른다.
    inAssignmentEditor: false,
    hiddenInGuestConsole: true,
    hiddenInFieldworkAccountConsole: true,
  },
  'system.contact_owner': {
    filterMode: 'choices',
    headerFilter: true,
    choices: 'assignments',
    emptyChoiceValue: FILTER_NONE_VALUE,
    defaultValue: '',
    // 컨택원 순서 → 이름, 배정 없음 마지막.
    sortKey: 'owner',
    ...ALWAYS_ON,
    // 컨택원은 내부 실사 운영 정보다.
    internalOnly: true,
    // 게스트 표에는 빈 열로 남긴다 — 관리자 화면과 열 배치가 어긋나지 않게(`guest-contacts`).
    hiddenInFieldworkAccountConsole: true,
  },
  attrs: {
    filterMode: 'values',
    headerFilter: true,
    ...NO_CHOICES,
    defaultValue: '',
    sortKey: 'byColumn',
    ...ALWAYS_ON,
  },
  pii: {
    filterMode: 'exact',
    headerFilter: true,
    ...NO_CHOICES,
    defaultValue: '',
    sortKey: null,
    ...ALWAYS_ON,
  },
};

/** source 의 열 정의 — 조사 대상 열이 아니면 null. */
export function contactColumnDefinitionOf(source: string): ContactColumnDefinition | null {
  const kind = contactColumnKindOf(source);
  return kind ? CONTACT_COLUMN_DEFINITIONS[kind] : null;
}

/** 열 머리 깔때기가 서는 열인가. */
export function hasContactColumnHeaderFilter(source: string): boolean {
  return contactColumnDefinitionOf(source)?.headerFilter === true;
}

/** 목록 정렬 키 — 정렬이 없는 열이면 null. */
export function contactColumnSortKey(source: string): ContactsSortKey | null {
  const sortKey = contactColumnDefinitionOf(source)?.sortKey ?? null;
  if (sortKey === 'byColumn') return source as ContactsSortKey;
  return sortKey;
}

/** 메일 축 열인가 — 수신 상황 · 링크 클릭 · 문자(메일 열과 같은 권한). */
export function isMailAxisColumn(source: string): boolean {
  return contactColumnDefinitionOf(source)?.mailAxis === true;
}

/** 고정 선택지를 만드는 재료 — 화면은 props 로, 서버는 읽은 값으로 넘긴다. */
export interface ContactColumnChoiceContext {
  resultCodes?: ReadonlyArray<Pick<ContactResultCode, 'code' | 'label'>>;
  assignmentOptions?: ReadonlyArray<{ id: string; name: string }>;
  /** 지금 걸린 값 — 응답 상태의 레거시 값('true'/'false')을 그 의미의 글자로 함께 보인다 */
  current?: Iterable<string>;
}

/**
 * 고정 선택지 열의 선택지 — 열 머리 깔때기 · 조건 줄 선택 상자 · 칩 글자 · 컨택원 수정 값 목록이 이 하나를 쓴다.
 * 선택지 열이 아니면 null.
 */
export function contactColumnChoices(
  source: string,
  ctx: ContactColumnChoiceContext = {},
): Array<{ value: string; label: string }> | null {
  const choices = contactColumnDefinitionOf(source)?.choices ?? null;
  switch (choices) {
    case null:
      return null;
    case 'resultCodes':
      return contactResultFilterOptions(ctx.resultCodes ?? []);
    case 'web':
      return webFilterOptionsFor(ctx.current ?? []);
    case 'mail':
      return MAIL_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
    case 'linkClick':
      return LINK_CLICK_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
    case 'smsStatus':
      return SMS_STATUS_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
    case 'assignments':
      return withNoneOption((ctx.assignmentOptions ?? []).map((o) => ({ value: o.id, label: o.name })));
  }
}

/**
 * 값 목록 후처리 한 벌 — 열 머리 값 목록 · 회차 수신자 깔때기 · 컨택원 수정 값 목록이 같은 규칙으로 다듬는다.
 * 빈 값(NULL)은 목록에서 빼 `hasEmpty` 로만 알리고, 센티널과 같은 실제 값은 뺀다(FILTER_NONE_VALUE 주석),
 * 숫자 인식 순서로 늘어놓는다. 상한을 넘으면 표면마다 다르게 접는다(지금 동작 그대로 — Q7):
 * - `flag`: 들어온 순서로 상한까지만 보고 `overflowed` 로 알린다(받는 쪽이 글자 칸·many 로 바꾼다)
 * - `cut`: 정렬한 뒤 상한에서 자른다(회차 수신자 깔때기 — 조용히 자른다)
 * `overflowed` 는 빈 값이 아닌 행 수(센티널 포함)가 상한을 넘었는가다.
 */
export function shapeColumnValues<T extends { value: string | null }>(
  rows: readonly T[],
  opts: { limit: number; overflow: 'flag' | 'cut' },
): { values: Array<T & { value: string }>; overflowed: boolean; hasEmpty: boolean } {
  const nonEmpty = rows.filter((r): r is T & { value: string } => r.value != null);
  const overflowed = nonEmpty.length > opts.limit;
  const byNumericText = (a: { value: string }, b: { value: string }) =>
    a.value.localeCompare(b.value, 'ko', { numeric: true });
  const kept = (opts.overflow === 'flag' ? nonEmpty.slice(0, opts.limit) : nonEmpty)
    .filter((r) => r.value !== FILTER_NONE_VALUE)
    .sort(byNumericText);
  return {
    values: opts.overflow === 'cut' ? kept.slice(0, opts.limit) : kept,
    overflowed,
    hasEmpty: nonEmpty.length !== rows.length,
  };
}

// ─────────── 저장된 ID 목록 참조 토큰 ───────────

/**
 * 단일 컬럼 인라인 상한(SINGLE_COLUMN_ID_LIST_MAX)을 넘는 붙여넣기 목록은 서버에 저장하고
 * URL 에는 `list:<uuid>[:<count>]` 토큰만 싣는다. count 는 위젯 표시용이며 서버는
 * uuid 만 본다 (검색·뒤로가기·캠페인 스냅샷 재현이 전부 URL 그대로 동작).
 */
const ID_LIST_TOKEN_PREFIX = 'list:';

const ID_LIST_TOKEN_REGEX = new RegExp(
  `^${ID_LIST_TOKEN_PREFIX}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::(\\d+))?$`,
  'i',
);

export interface IdListToken {
  /** contact_id_lists.id */
  id: string;
  /** 표시용 개수 (토큰에 없으면 null) */
  count: number | null;
}

export function parseIdListToken(value: string): IdListToken | null {
  const m = ID_LIST_TOKEN_REGEX.exec(value.trim());
  if (!m || m[1] === undefined) return null;
  return { id: m[1].toLowerCase(), count: m[2] !== undefined ? Number(m[2]) : null };
}

export function formatIdListToken(id: string, count: number): string {
  return `${ID_LIST_TOKEN_PREFIX}${id}:${count}`;
}
