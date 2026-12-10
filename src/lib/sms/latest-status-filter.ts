import {
  HEADER_FILTER_VALUE_SEPARATOR,
  type HeaderFilterMode,
} from '@/lib/operations/filter-shared';
import { CONTACT_SYSTEM_COLUMN } from '@/shared/contracts/contacts';
import { type SmsLatestStatus, isSmsLatestStatus } from '@/shared/contracts/sms';

/**
 * 문자 위저드의 「최근 문자」 머리글 조건 — 순수 모듈(서버 · 화면 공용, DB 없음).
 *
 * 메일 위저드의 열 머리 필터와 같은 자리 · 같은 주소 문법(hcol/hm/hv, in 모드 값은 구분자 조인)으로
 * 실려 오고, 회차 스냅샷에도 같은 모양(headerClauses 한 줄)으로 남는다. 다만 「최근 문자」는 조사 대상
 * 필터 해석(`read-models/contact-filter-resolution`)이 아는 열이 아니다 — 대상의 발송 후보 번호(파티션
 * 스킴의 문자 발송 순서)가 있어야 식을 세울 수 있어서, 문자 서비스가 해석 앞에서 이 모듈로 떼어 내 따로 건다.
 *
 * 모르는 값은 조용히 버리지 않는다 — 세어서 돌려주고, 읽기(화면)는 「적용할 수 없는 조건」 경고로,
 * 쓰기(필터 결과 전체 선택 · 발송)는 거부로 다룬다. 버리면 거른 명단이 화면이 보인 것보다 넓어진다.
 */

/**
 * 「최근 문자」 열 이름 — 조사 대상 목록의 「문자」 시스템 열(계약 `CONTACT_SYSTEM_COLUMN.SMS_STATUS`)과 같은 이름이라
 * 회차 스냅샷의 머리글 조건이 두 표면에서 같은 뜻으로 읽힌다. 값의 정본은 계약이다.
 */
export const SMS_LATEST_STATUS_SOURCE = CONTACT_SYSTEM_COLUMN.SMS_STATUS;

/** 머리글 조건 한 줄 — 주소의 hcol/hm/hv 한 벌 · 스냅샷 headerClauses 한 줄과 같은 모양. */
export interface SmsHeaderClause {
  source: string;
  mode: string;
  hv: string;
}

export interface SplitSmsLatestStatusHeader<T extends SmsHeaderClause> {
  /** 「최근 문자」를 뺀 머리글 조건 — 조사 대상 필터 해석으로 넘긴다 */
  contactHeaderClauses: T[];
  /** 걸 상태 값 — 조건이 없거나 읽을 값이 없으면 null(거르지 않음) */
  statuses: SmsLatestStatus[] | null;
  /** 읽지 못한 값 · 조건 수 — 0 보다 크면 화면이 경고하고 쓰기는 거부한다 */
  unknownCount: number;
}

/**
 * 머리글 조건에서 「최근 문자」를 떼어 읽는다. 같은 열이 둘이면 마지막이 이긴다(열 머리 필터 파서와 같다).
 * in 이 아니거나 값이 하나도 없는 줄은 통째로 읽지 못한 조건 하나다.
 */
export function splitSmsLatestStatusHeader<T extends SmsHeaderClause>(
  headerClauses: readonly T[] | undefined,
): SplitSmsLatestStatusHeader<T> {
  const contactHeaderClauses: T[] = [];
  let last: T | null = null;
  for (const clause of headerClauses ?? []) {
    if (clause.source === SMS_LATEST_STATUS_SOURCE) last = clause;
    else contactHeaderClauses.push(clause);
  }
  if (!last) return { contactHeaderClauses, statuses: null, unknownCount: 0 };

  const values = last.mode === 'in' ? last.hv.split(HEADER_FILTER_VALUE_SEPARATOR).filter(Boolean) : [];
  const statuses = [...new Set(values.filter(isSmsLatestStatus))];
  if (statuses.length === 0) return { contactHeaderClauses, statuses: null, unknownCount: 1 };
  return {
    contactHeaderClauses,
    statuses,
    unknownCount: values.filter((v) => !isSmsLatestStatus(v)).length,
  };
}

/** 값 목록 → 머리글 조건 한 줄 — 화면이 본 조건을 스냅샷 · 전체 선택으로 다시 보낼 때. */
export function smsLatestStatusHeaderEntry(statuses: readonly SmsLatestStatus[]): {
  source: string;
  mode: HeaderFilterMode;
  hv: string;
} {
  return {
    source: SMS_LATEST_STATUS_SOURCE,
    mode: 'in',
    hv: statuses.join(HEADER_FILTER_VALUE_SEPARATOR),
  };
}
