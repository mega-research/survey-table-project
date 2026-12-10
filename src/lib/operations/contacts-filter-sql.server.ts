import { sql, type SQL } from 'drizzle-orm';

import type { SmsMobileOrder } from '@/lib/contacts/sms-mobile-order';
import type { MailRecipientStatus } from '@/shared/contracts/mail';
import type { LinkClickState } from '@/shared/contracts/mail-io';
import {
  SMS_RECIPIENT_TO_LATEST_STATUS,
  isSmsLatestStatus,
  smsLatestStatusValues,
  type SmsDeliveryChannel,
  type SmsLatestStatus,
} from '@/shared/contracts/sms';
import { attrsSortKey } from './contacts-format';
import type { NumRange, Parity } from './range-list';
import {
  FILTER_SOURCE,
  UNSUBSCRIBE_RESULT_CODE_KEYWORD,
  contactColumnKindOf,
  escapeLikePattern,
  isUnsubscribeResultCode,
  type ContactColumnKind,
  type FilterClause,
  type FilterCondition,
} from './filter-shared';

/**
 * 컨택 필터 WHERE 빌더 — DB 의존 없는 순수 SQL 조립 모듈.
 *
 * read-models/contacts (조사대상목록) 와 mail/services/campaigns-read (단체 메일 후보) · sms/services/campaigns-read
 * (문자 대상 표 · 수신자 표) 가 공유한다.
 * `@/db` 를 import 하지 않으므로 단위 테스트에서 db mock 없이 검증 가능하고,
 * campaigns-read 가 무거운 read-models/contacts 전체를 끌어오지 않게 한다.
 */

// 최신 회차의 result_code — buildClauseSql(enum) 과 contacts.server SELECT 양쪽에서 사용.
// outer correlation 은 명시적 qualifier 필수 — Drizzle 의 sql template literal 안에서
// ${contactTargets.id} 는 unqualified "id" 로 렌더되어 inner contact_attempts.id 와
// 충돌하므로 "contact_targets"."id" 직접 박는다.
export const latestResultCodeExpr = sql<string | null>`(
  SELECT result_code FROM contact_attempts
  WHERE contact_target_id = "contact_targets"."id"
  ORDER BY attempt_no DESC LIMIT 1
)`;

/**
 * 「이 조사 대상의 발송 이력」 — `mail_recipients` ⨝ `mail_campaigns` 에 거는 조건. 보관한 회차·수신자를 빼고
 * 대상과 같은 파티션(실/테스트)의 회차만 본다. 수신 상황(latestMailStatusExpr)과 링크 클릭(linkClickStateExpr)이
 * 이 한 조각을 쓴다 — 범위가 갈리면 「클릭 있음」인데 메일 칸은 발송 이력 없음으로 보이는 행이 생긴다.
 */
const mailHistoryOfTargetSql = sql`mail_recipients.contact_target_id = "contact_targets"."id"
    AND mail_recipients.archived_at IS NULL
    AND mail_campaigns.archived_at IS NULL
    AND mail_campaigns.is_test = "contact_targets"."is_test"`;

// 조사 대상별 최신(created_at DESC) 메일 수신 상태 1건 — SELECT(메일 컬럼 표시)와
// 필터(mailStatusCondSql)·정렬(mailStatusRankExpr)이 공유.
// outer correlation 은 명시적 qualifier 필수 (latestResultCodeExpr 주석 참고).
// 인덱스: idx_mail_recipients_target_created (contact_target_id, created_at DESC).
export const latestMailStatusExpr = sql<MailRecipientStatus | null>`(
  SELECT mail_recipients.status FROM mail_recipients
  INNER JOIN mail_campaigns ON mail_campaigns.id = mail_recipients.campaign_id
  WHERE ${mailHistoryOfTargetSql}
  ORDER BY mail_recipients.created_at DESC LIMIT 1
)`;

/**
 * 유효 메일 상태 — 수신거부 신호(contact_targets.unsubscribed_at 또는 최근
 * 결과코드의 수신거부 기록)가 있으면 발송 이력과 무관하게 'skipped_unsubscribed',
 * 없으면 최신 수신 상태(latestMailStatusExpr).
 *
 * 표시(contacts.server SELECT)·필터(mailStatusCondSql)·정렬(mailStatusRankExpr)이
 * 반드시 이 단일 표현식을 공유해야 한다 — 갈라지면 셀에 수신거부로 보이는 행이
 * 열람/없음 필터에 다시 잡히는 어긋남이 생긴다.
 */
export const effectiveMailStatusExpr = sql<MailRecipientStatus | null>`(CASE
  WHEN "contact_targets".unsubscribed_at IS NOT NULL THEN 'skipped_unsubscribed'
  WHEN ${latestResultCodeExpr} LIKE '%' || ${UNSUBSCRIBE_RESULT_CODE_KEYWORD} || '%' THEN 'skipped_unsubscribed'
  ELSE ${latestMailStatusExpr}
END)`;

/**
 * 세 수신거부 신호(메일 해지 링크 unsubscribed_at · 발송 스킵 상태 · 최근 결과코드
 * 수신거부)를 하나로 접은 단일 판정. 컨택결과 필터의 수신거부 코드 선택도 이 판정을
 * OR 로 결합해, 어느 경로의 수신거부든 같은 조회로 잡히게 한다.
 */
export const isUnsubscribedSql = sql`${effectiveMailStatusExpr} = 'skipped_unsubscribed'`;

/**
 * 최근 결과코드가 수신거부 키워드인지 — 단체메일 배제(후보·preflight·createCampaign)와
 * 수신거부자 명단이 공유하는 축. 결과코드의 status(negative 여부)와 무관하게 성립한다 —
 * 수신거부는 "메일 거부" 의사라 모집단(진척률 분모)에서는 빼지 않되 단체메일에서는
 * 항상 제외해야 하므로, neutral 수신거부 코드도 이 축이 잡는다.
 *
 * COALESCE 필수 — 회차가 없으면 서브쿼리·LIKE 가 NULL 이고, 호출부의 `NOT (...)` 이
 * 3값 논리로 NULL 이 되어 회차 없는 정상 컨택 전부가 WHERE 에서 탈락한다.
 */
export const latestResultUnsubscribedSql = sql`COALESCE(${latestResultCodeExpr} LIKE '%' || ${UNSUBSCRIBE_RESULT_CODE_KEYWORD} || '%', FALSE)`;

/**
 * 메일 필터 값 1개 → SQL 조건. 'none' 은 발송 이력 없음(IS NULL), 그 외는
 * 유효 메일 상태 일치. 값 검증(MAIL_FILTER_VALUES)은 파서 책임.
 *
 * 유효 상태 기준이므로 수신거부 판정자는 'skipped_unsubscribed' 에서만 잡히고,
 * 원래 발송 상태(열람 등)나 'none' 필터에는 다시 잡히지 않는다.
 */
function mailStatusCondSql(value: string): SQL {
  return value === 'none'
    ? sql`${effectiveMailStatusExpr} IS NULL`
    : sql`${effectiveMailStatusExpr} = ${value}`;
}

/**
 * 링크 클릭 상태 — 'clicked'(어느 발송 회차에서든 설문 링크를 한 번이라도 눌렀다) · 'not_clicked'(발송 이력은
 * 있는데 누르지 않았다) · NULL(발송 이력 없음). CONTEXT.md 「링크 클릭」.
 *
 * 조사 대상 목록·엑셀·위저드의 칸과 필터가 이 식 하나를 쓴다. 「발송 이력」의 범위는 수신 상황과 같은 조각
 * (mailHistoryOfTargetSql)이다. 수신거부 여부와는 무관하다(수신거부한 사람도 눌렀으면 있음).
 * 설문 링크 클릭만 본다 — 수신거부 링크나 그 밖의 링크만 누른 대상은 'not_clicked' 다.
 */
export const linkClickStateExpr = sql<LinkClickState | null>`(CASE
  WHEN EXISTS (
    SELECT 1 FROM mail_link_clicks
    INNER JOIN mail_recipients ON mail_recipients.id = mail_link_clicks.recipient_id
    INNER JOIN mail_campaigns ON mail_campaigns.id = mail_recipients.campaign_id
    WHERE ${mailHistoryOfTargetSql}
      AND mail_link_clicks.link_kind = 'survey'
  ) THEN 'clicked'
  WHEN ${latestMailStatusExpr} IS NOT NULL THEN 'not_clicked'
  ELSE NULL
END)`;

// ─────────── 최근 문자 상태 (CONTEXT.md 「최근 문자 상태」) ───────────

/**
 * 이 대상에게 간 가장 최근 문자 수신자 한 줄에서 값 하나 — 가짜 회차는 빼고(실제로 나가지 않았다), 단건 · 대체
 * 회차는 넣는다. 대상은 한 설문 · 한 파티션에 속하므로 그 대상의 수신자가 곧 이 설문 · 이 파티션의 기록이다
 * (파티션은 메일 조각과 같이 한 번 더 맞춘다). 인덱스: sms_recipients_contact_created_idx.
 * outer correlation 은 명시적 qualifier 필수 (latestResultCodeExpr 주석 참고).
 */
const latestSmsRecipientSql = (selectExpr: SQL): SQL => sql`(
  SELECT ${selectExpr} FROM sms_recipients
  INNER JOIN sms_campaigns ON sms_campaigns.id = sms_recipients.campaign_id
  WHERE sms_recipients.contact_target_id = "contact_targets"."id"
    AND sms_campaigns.simulated = FALSE
    AND sms_campaigns.is_test = "contact_targets"."is_test"
  ORDER BY sms_recipients.created_at DESC, sms_recipients.id DESC
  LIMIT 1
)`;

/** 수신자 상태 → 최근 문자 상태 CASE — 대응은 계약의 표 하나(`SMS_RECIPIENT_TO_LATEST_STATUS`)에서 만든다. */
const latestSmsRecipientStatusSql = latestSmsRecipientSql(
  sql`CASE sms_recipients.status ${sql.join(
    Object.entries(SMS_RECIPIENT_TO_LATEST_STATUS).map(
      // 계약의 상수 어휘라 리터럴로 박는다 — 바인딩하면 CASE 결과의 타입을 정하지 못한다.
      ([recipient, latest]) => sql.raw(`WHEN '${recipient}' THEN '${latest}'`),
    ),
    sql` `,
  )} END`,
);

/**
 * 대상의 문자 발송 후보 번호 칸 — 번호 판정(`server/read-models/sms-send-number` 의 후보 조건)과 같은 집합:
 * 휴대폰으로 암호화된 명단 칸, 순서(`resolveSmsMobileOrder`)가 있으면 순위에 든 열만. 칸 별칭은 `sms_pp`.
 */
function smsCandidateCellsSql(order: SmsMobileOrder): SQL {
  const ranked =
    order && order.length > 0
      ? sql` AND sms_pp.column_key IN (${sql.join(
          order.map((key) => sql`${key}`),
          sql`, `,
        )})`
      : sql``;
  return sql`FROM contact_pii sms_pp
    WHERE sms_pp.contact_target_id = "contact_targets"."id"
      AND sms_pp.field_type = 'mobile'${ranked}`;
}

/**
 * 후보 번호가 하나 이상 있고 그 전부가 문자 수신거부 번호인가(PRD 「이 PRD 가 정한 것」 1). 대조는 blind index
 * 끼리다(`sms_optout_numbers` 머리 주석 — 평문 비교 없음). 후보가 없으면(휴대폰 번호가 없다) 거짓이다.
 */
function allSmsCandidatesOptedOutSql(order: SmsMobileOrder): SQL {
  const cells = smsCandidateCellsSql(order);
  return sql`(EXISTS (SELECT 1 ${cells})
    AND NOT EXISTS (
      SELECT 1 ${cells}
        AND NOT EXISTS (
          SELECT 1 FROM sms_optout_numbers
          WHERE sms_optout_numbers.phone_blind_index = sms_pp.blind_index
        )
    ))`;
}

/**
 * 최근 문자 상태 — 조사 대상 행(`contact_targets`)에 상관된 식. 값은 늘 어휘 안이다(NULL 없음 — 보낸 적 없으면 'none').
 * 문자 위저드의 「최근 문자」 칸 · 머리글 조건과 조사 대상 목록의 「문자」 열(표시 · 거르기 · 정렬)이 이 식 하나를
 * 쓴다 — 갈라지면 칸에 수신거부로 보이는 행이 다른 상태로 걸러진다.
 *
 * `order` 는 그 파티션 스킴의 문자 발송 순서(`loadSmsMobileOrder` · `resolveSmsMobileOrder`)다 — 파티션마다 스킴이
 * 따로라 조회하는 파티션의 것을 넘긴다. 정렬 순위는 계약 어휘 배열(`smsLatestStatusValues`)의 순서다.
 *
 * 수신거부 덮기는 「후보 번호 전부」다. 번호 판정(`resolveSendNumber`)은 보낼 칸이 없을 때 거부 번호가 하나라도
 * 있으면 「수신거부 번호」로 답하므로, 후보 칸이 거부 번호와 「없는 번호」 · 휴대폰 모양이 아닌 값으로만 섞인 대상은
 * 발송에서는 수신거부로 빠지는데 여기서는 최근 상태로 보인다(평문 · 없는 번호 판정을 SQL 에서 하지 않는다).
 */
export function latestSmsStatusExpr(order: SmsMobileOrder): SQL<SmsLatestStatus> {
  return sql<SmsLatestStatus>`(CASE
  WHEN ${allSmsCandidatesOptedOutSql(order)} THEN 'optout'
  ELSE COALESCE(${latestSmsRecipientStatusSql}, 'none')
END)`;
}

/** 최근 한 통을 받은 방식(rcs · lms) — 받음일 때만, 그 밖은 NULL. 수신거부 덮기와 무관한 표시 재료다. */
export const latestSmsDeliveryChannelExpr = latestSmsRecipientSql(
  sql`CASE WHEN sms_recipients.status = 'delivered' THEN sms_recipients.delivery_channel END`,
) as SQL<SmsDeliveryChannel | null>;

/** 「최근 문자」 조건 — 값 목록 중 하나인 대상. 값 검증(어휘)은 호출부 책임. 빈 목록은 FALSE. */
export function latestSmsStatusInSql(
  order: SmsMobileOrder,
  values: readonly SmsLatestStatus[],
): SQL {
  if (values.length === 0) return sql`FALSE`;
  return inListSql(latestSmsStatusExpr(order), values);
}

/**
 * 최근 문자 상태의 정렬 순위 — 계약 어휘 배열 순서(보낸 적 없음 1 → 발송 중 → 받음 → 실패 → 건너뜀 → 수신거부 6).
 * 상태 식이 NULL 을 내지 않으므로 모든 대상이 순위를 갖는다. 표시 · 거르기와 같은 식(`latestSmsStatusExpr`)을 쓴다.
 */
export function latestSmsStatusRankExpr(order: SmsMobileOrder): SQL<number> {
  return sql<number>`(CASE ${latestSmsStatusExpr(order)} ${sql.join(
    // 계약의 상수 어휘라 리터럴로 박는다(latestSmsRecipientStatusSql 과 같은 이유).
    smsLatestStatusValues.map((value, i) => sql.raw(`WHEN '${value}' THEN ${i + 1}`)),
    sql` `,
  )} END)`;
}

/**
 * 조사 대상 목록 「문자」 열(`system.sms_status`)의 술어 — 조건 줄 값 하나(boolean) · 여러 값(in).
 * 후보 번호 칸은 절에 실려 온 그 파티션의 문자 발송 순서다(`FilterCondition.smsMobileOrder` — 해석 모듈이 싣는다).
 * 순서가 실려 있지 않은 절은 만들어질 수 없지만(파서가 버린다) 들어오면 FALSE 다 — 넓어지지 않는다.
 */
function smsStatusPredicate(cond: FilterCondition): SQL | null {
  if (cond.smsMobileOrder === undefined) return null;
  const raw = cond.mode === 'boolean' ? [cond.value] : cond.mode === 'in' ? (cond.values ?? []) : null;
  if (raw === null) return null;
  return latestSmsStatusInSql(cond.smsMobileOrder, raw.filter(isSmsLatestStatus));
}

/** 링크 클릭 필터 값 1개 → SQL 조건. 'none' 은 발송 이력 없음(IS NULL). 값 검증은 파서 책임. */
function linkClickCondSql(value: string): SQL {
  return value === 'none'
    ? sql`${linkClickStateExpr} IS NULL`
    : sql`${linkClickStateExpr} = ${value}`;
}

/**
 * 메일 컬럼 상태 순위 정렬 표현식 — MAIL_FILTER_OPTIONS 순서(잘된 순: 열람 →
 * 전달 완료 → … → 실패)와 동일 축. 발송 이력 없음은 NULL 로 축 밖 — orderExpr 의
 * NULLS LAST 가 방향과 무관하게 항상 마지막에 고정한다 (web 정렬과 같은 규칙).
 * 축은 유효 메일 상태 — 수신거부 판정자는 원래 발송 상태가 아니라 수신거부 순위로 선다.
 */
export const mailStatusRankExpr = sql<number | null>`(CASE ${effectiveMailStatusExpr}
  WHEN 'opened' THEN 1
  WHEN 'delivered' THEN 2
  WHEN 'sent' THEN 3
  WHEN 'sending' THEN 4
  WHEN 'queued' THEN 5
  WHEN 'skipped_unsubscribed' THEN 6
  WHEN 'bounced' THEN 7
  WHEN 'complained' THEN 8
  WHEN 'failed' THEN 9
  ELSE NULL END)`;

/**
 * 절 SQL 이 참조하는 컬럼 주입 — 조사 대상은 `contact_targets` 실컬럼(기본값),
 * 응답 내역은 numbered subquery 의 컨택 LEFT JOIN 컬럼을 넘긴다. attrs/pii/resid
 * 절 로직을 페이지별로 복제하지 않기 위한 이음새.
 */
export interface ClauseColumnRefs {
  /** 시스템ID 정수 컬럼 */
  resid: SQL;
  /** 컨택 attrs JSONB 컬럼 */
  attrs: SQL;
  /** contact_pii 상관용 컨택 id */
  contactId: SQL;
  /**
   * 페이지 전용 source 의 절 빌더 (예: 응답 내역의 idx/browser/status).
   * SQL 을 반환하면 그 절로 확정, null 이면 공용 분기로 계속 진행한다.
   */
  extra?: (cond: FilterCondition) => SQL | null;
}

// 「현재 컨택원」 — contact_targets 전용 컬럼이라 refs 주입과 무관하다 (응답 내역 파서는 미생성).
const CONTACT_OWNER_COL = sql`"contact_targets".assignment_id`;

const CONTACT_TARGET_REFS: ClauseColumnRefs = {
  resid: sql`"contact_targets".resid`,
  attrs: sql`"contact_targets".attrs`,
  // contact_pii 도 id 컬럼이 있어 unquoted id 는 pp.id 로 해석된다 — 반드시 큰따옴표 사용.
  contactId: sql`"contact_targets"."id"`,
};

/**
 * 범위 목록 → 절 SQL. 단건은 IN 한 방(1개면 =), 범위 토큰만 BETWEEN, OR 결합.
 * 붙여넣은 ID 수천 개가 `= $1 OR = $2 OR …` 로 늘어지지 않게 한다.
 * 자체 괄호 — 외부 AND 결합 (eq(surveyId) 또는 다중 절) 시 PG AND>OR 우선순위로
 * 인한 cross-survey 누락/누출 방지.
 */
function rangesToSql(expr: SQL, ranges: NumRange[]): SQL {
  const singles = ranges.filter((r) => r.from === r.to).map((r) => r.from);
  const spans = ranges.filter((r) => r.from !== r.to);
  const parts: SQL[] = [];
  if (singles.length === 1) {
    parts.push(sql`${expr} = ${singles[0]}`);
  } else if (singles.length > 1) {
    parts.push(
      sql`${expr} IN (${sql.join(
        singles.map((v) => sql`${v}`),
        sql`, `,
      )})`,
    );
  }
  for (const r of spans) parts.push(sql`${expr} BETWEEN ${r.from} AND ${r.to}`);
  return sql`(${sql.join(parts, sql` OR `)})`;
}

/**
 * 홀짝 절 — 정수식의 나머지. 식이 NULL(숫자가 아닌 attrs 값·빈 값)이면 비교도 NULL 이라
 * 짝수에도 홀수에도 걸리지 않는다.
 */
function paritySql(expr: SQL, parity: Parity): SQL {
  return sql`(${expr} % 2 = ${parity === 'even' ? 0 : 1})`;
}

/**
 * 단일 절 SQL — 페이지 전용 훅(`refs.extra`) → 전체 컬럼 검색(`any`) 전개 → 열 종류별 술어(`CONTACT_COLUMN_SQL`).
 * 열이 받지 않는 모드·조사 대상 열이 아닌 source 는 FALSE 다.
 *
 * SECURITY: cond.source 는 호출자에서 contactColumns 화이트리스트 검증 끝난 값만
 * 전달된다고 가정. value/from/to/blindIndex/key 모두 parameter binding 으로 안전.
 *
 * pii.* 평문 미노출 (사전 계산된 blindIndex 만 SQL 에 진입).
 * system.contact_result / system.web 은 contact_targets 전용 상관 서브쿼리라
 * refs 주입과 무관하게 조사 대상 절에서만 유효하다 (응답 내역 파서는 미생성).
 */
export function buildClauseSql(
  cond: FilterCondition,
  refs: ClauseColumnRefs = CONTACT_TARGET_REFS,
): SQL {
  const extraSql = refs.extra?.(cond) ?? null;
  if (extraSql) return extraSql;

  const kind = contactColumnKindOf(cond.source);
  // 시스템ID 는 ID 목록(idlist)만 받는다 — 전체 검색 전개보다 먼저 자기 술어로 닫는다(그 밖의 모드는 FALSE).
  if (cond.mode === 'any' && kind !== 'system.resid') {
    // 전체 컬럼 검색 — 하위 조건 OR 전개. 자체 괄호로 외부 AND 결합에 안전.
    const subs = (cond.subConditions ?? []).map((c) => buildClauseSql(c, refs));
    if (subs.length === 0) return sql`FALSE`;
    return sql`(${sql.join(subs, sql` OR `)})`;
  }
  if (!kind) return sql`FALSE`;
  // in 모드(헤더 체크박스·여러 값): includeNull("— 인 것만")·excludeNull("— 제외")은 값 없이도 성립한다.
  if (
    cond.mode === 'in' &&
    (cond.values ?? []).length === 0 &&
    cond.includeNull !== true &&
    cond.excludeNull !== true
  ) {
    return sql`FALSE`;
  }
  return CONTACT_COLUMN_SQL[kind].predicate(cond, refs) ?? sql`FALSE`;
}

/** in 모드 값 목록 → `expr IN (...)`. `ANY(${arr})` 는 length=1 silent unwrap 함정이 있어 sql.join 으로 조립한다. */
function inListSql(expr: SQL, values: readonly string[]): SQL {
  return sql`${expr} IN (${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )})`;
}

/** 값 하나씩의 조건을 OR 로 — 'none'(IS NULL) 이 섞일 수 있는 어휘 열. 자체 괄호로 외부 AND 결합에 안전. */
function orEachSql(values: readonly string[], condOf: (value: string) => SQL): SQL {
  return sql`(${sql.join(values.map(condOf), sql` OR `)})`;
}

function residPredicate(cond: FilterCondition, refs: ClauseColumnRefs): SQL | null {
  if (cond.mode !== 'idlist') return null;
  if (cond.parity) return paritySql(refs.resid, cond.parity);
  if (!cond.ranges || cond.ranges.length === 0) return sql`FALSE`;
  return rangesToSql(refs.resid, cond.ranges);
}

function contactResultPredicate(cond: FilterCondition): SQL | null {
  if (cond.mode === 'enum') {
    // includeNull = "결과 없음" — 회차 이력이 없거나 최신 회차 result_code 가 NULL.
    // 표(latestResultCode ?? '—')와 같은 판정이라 화면과 필터가 어긋나지 않는다.
    if (cond.includeNull === true) return sql`${latestResultCodeExpr} IS NULL`;
    // 수신거부 코드 선택은 메일 경로 수신거부(해지 링크·발송 스킵)까지 함께 잡는다.
    return isUnsubscribeResultCode(cond.value)
      ? sql`(${latestResultCodeExpr} = ${cond.value} OR ${isUnsubscribedSql})`
      : sql`${latestResultCodeExpr} = ${cond.value}`;
  }
  if (cond.mode !== 'in') return null;
  // 코드 IN 절과 "결과 없음"(IS NULL) 을 OR 로 묶는다 — NULL 은 IN 목록으로 표현 불가.
  const values = cond.values ?? [];
  const parts: SQL[] = [];
  if (values.length > 0) parts.push(inListSql(latestResultCodeExpr, values));
  if (cond.includeNull === true) parts.push(sql`${latestResultCodeExpr} IS NULL`);
  // 수신거부 코드가 선택에 포함되면 메일 경로 수신거부(해지 링크·발송 스킵)도 함께 잡는다.
  if (values.some((v) => isUnsubscribeResultCode(v))) parts.push(isUnsubscribedSql);
  return sql`(${sql.join(parts, sql` OR `)})`;
}

function contactOwnerPredicate(cond: FilterCondition): SQL | null {
  if (cond.mode === 'enum') {
    // 배정 없음 = assignment_id IS NULL. 값 검증(이 설문·파티션의 컨택원)은 파서 책임.
    if (cond.includeNull === true) return sql`${CONTACT_OWNER_COL} IS NULL`;
    return sql`${CONTACT_OWNER_COL} = ${cond.value}`;
  }
  if (cond.mode !== 'in') return null;
  // 컨택원 IN 목록과 배정 없음(IS NULL)을 OR 로 묶는다 — NULL 은 IN 으로 표현 불가.
  const values = cond.values ?? [];
  const parts: SQL[] = [];
  if (values.length > 0) parts.push(inListSql(CONTACT_OWNER_COL, values));
  if (cond.includeNull === true) parts.push(sql`${CONTACT_OWNER_COL} IS NULL`);
  return sql`(${sql.join(parts, sql` OR `)})`;
}

/** 어휘 열(응답 상태·메일·링크 클릭) — 조건 줄은 boolean 값 하나, 열 머리는 값마다 OR. */
function vocabularyPredicate(condOf: (value: string) => SQL) {
  return (cond: FilterCondition): SQL | null => {
    if (cond.mode === 'boolean') return condOf(cond.value);
    if (cond.mode === 'in') return orEachSql(cond.values ?? [], condOf);
    return null;
  };
}

function attrsPredicate(cond: FilterCondition, refs: ClauseColumnRefs): SQL | null {
  const key = cond.source.slice(FILTER_SOURCE.ATTRS_PREFIX.length);
  if (cond.mode === 'idlist') {
    // NO 같은 숫자 attrs 컬럼의 숫자 검색 (예: "3", "10-13, 15").
    // 숫자 가드는 반드시 CASE — `regex AND cast` 는 planner 가 AND 평가 순서를
    // 보장하지 않아 비숫자 값에서 cast 에러가 날 수 있다. 앞자리 0 은 그대로 숫자로 읽힌다.
    const numExpr = sql`(CASE WHEN ${refs.attrs}->>${key} ~ '^[0-9]+$' THEN (${refs.attrs}->>${key})::numeric END)`;
    if (cond.parity) return paritySql(numExpr, cond.parity);
    if (!cond.ranges || cond.ranges.length === 0) return sql`FALSE`;
    const conds: SQL[] = [rangesToSql(numExpr, cond.ranges)];
    if (cond.textFallback === true && cond.value.length > 0) {
      // 값이 순수 정수가 아닌 행(numExpr IS NULL)만 부분검색으로 건진다 — 숫자 값은
      // 위 숫자 매칭이 전담하므로 "1" 이 1044 를 다시 끌고 오지 않는다.
      const escaped = escapeLikePattern(cond.value);
      conds.push(
        sql`(${numExpr} IS NULL AND ${refs.attrs}->>${key} ILIKE '%' || ${escaped} || '%')`,
      );
    }
    return sql`(${sql.join(conds, sql` OR `)})`;
  }
  if (cond.mode === 'text') {
    const escaped = escapeLikePattern(cond.value);
    return sql`${refs.attrs}->>${key} ILIKE '%' || ${escaped} || '%'`;
  }
  if (cond.mode !== 'in') return null;
  if (cond.excludeNull === true) {
    // 키 부재(NULL)와 빈 문자열을 함께 제외 — 표가 둘 다 '—' 로 그린다.
    return sql`(${refs.attrs}->>${key} IS NOT NULL AND ${refs.attrs}->>${key} <> '')`;
  }
  const values = cond.values ?? [];
  const parts: SQL[] = [];
  if (values.length > 0) parts.push(inListSql(sql`${refs.attrs}->>${key}`, values));
  if (cond.includeNull === true) {
    // 키 부재(NULL)와 빈 문자열을 함께 접는다 — 표가 둘 다 '—' 로 그린다.
    parts.push(sql`(${refs.attrs}->>${key} IS NULL OR ${refs.attrs}->>${key} = '')`);
  }
  return sql`(${sql.join(parts, sql` OR `)})`;
}

function piiPredicate(cond: FilterCondition, refs: ClauseColumnRefs): SQL | null {
  const columnKey = cond.source.slice(FILTER_SOURCE.PII_PREFIX.length);
  if (cond.mode === 'exact') {
    if (!cond.blindIndex) return sql`FALSE`;
    return sql`EXISTS (
      SELECT 1 FROM contact_pii pp
      WHERE pp.contact_target_id = ${refs.contactId}
        AND pp.column_key = ${columnKey}
        AND pp.blind_index = ${cond.blindIndex}
    )`;
  }
  if (cond.mode !== 'in') return null;
  // pii 의 in 모드는 "값 없음"/"값 있음" 전용 (파서가 그 외를 통과시키지 않는다).
  // contact_pii 행은 빈 값/정규화 후 빈 값이면 애초에 생성되지 않으므로 행 부재가 곧
  // 미기재다 — 표의 '—' 표시와 같은 판정.
  const piiExists = sql`EXISTS (
    SELECT 1 FROM contact_pii pp
    WHERE pp.contact_target_id = ${refs.contactId}
      AND pp.column_key = ${columnKey}
  )`;
  if (cond.excludeNull === true) return piiExists;
  if (cond.includeNull !== true) return sql`FALSE`;
  return sql`NOT ${piiExists}`;
}

/**
 * web 컬럼용 매칭 응답 서브쿼리 — contact_targets.response_id 는 completeResponse
 * (완료 시점)에만 채워지므로 역참조(survey_responses.contact_target_id — 응답 시작
 * 시점부터 존재)로 찾는다. 확정 링크(response_id)가 있으면 그 행 우선, 없으면
 * 최신 활동 행. 표시(contacts.server 의 status/progress SELECT)·정렬(활동 시각
 * responseActivityAtExpr)·필터(webStatusCondSql)가 반드시 같은 매칭을 공유해야
 * 한다 — 갈라지면 화면엔 진행중으로 보이는 행이 필터·정렬에서 응답없음으로
 * 취급되는 어긋남이 생긴다.
 */
export const matchedResponseSubquery = (selectExpr: SQL): SQL => sql`(
  SELECT ${selectExpr} FROM survey_responses
  WHERE contact_target_id = "contact_targets"."id"
    AND deleted_at IS NULL
    AND is_test = "contact_targets"."is_test"
  ORDER BY (id = "contact_targets"."response_id") DESC NULLS LAST,
           last_activity_at DESC NULLS LAST,
           created_at DESC
  LIMIT 1
)`;

/**
 * 대상이 지금 맡겨진 컨택원 이름 — 발송 표(메일 · 문자의 대상 표 · 회차 상세 표 · 수신거부 명단)의 컨택원 열.
 * 꺼져 있으면 읽지 않고 NULL 이다 — 외부 주체 화면은 켜지 않는다. "contact_targets" 와 상관되므로
 * 쿼리의 FROM · JOIN 에 그 테이블이 그 이름으로 있어야 한다(대상이 지워진 수신자 행은 NULL).
 */
export function contactAssignmentNameExpr(include: boolean | undefined): SQL<string | null> {
  return include
    ? sql<string | null>`(SELECT name FROM contact_assignments WHERE id = "contact_targets".assignment_id)`
    : sql<string | null>`NULL::text`;
}

/**
 * web 필터 값 1개 → SQL 조건. 상태 어휘(WEB_FILTER_OPTIONS)는 표시/정렬과 같은
 * 매칭(matchedResponseSubquery) 기준, 'none' 은 매칭 응답 없음.
 * 레거시 'true'/'false'(구 URL) 는 기존 respondedAt 이진 의미를 그대로 보존한다 —
 * 'false' 는 미완료 전체(진행중·이탈·미응답)라 'none' 과 다르다.
 */
function webStatusCondSql(value: string): SQL {
  switch (value) {
    case 'completed':
    case 'in_progress':
    case 'drop':
    case 'screened_out':
    case 'quotaful_out':
    case 'bad':
      return sql`${matchedResponseSubquery(sql`status`)} = ${value}`;
    case 'none':
      return sql`${matchedResponseSubquery(sql`status`)} IS NULL`;
    case 'true':
      return sql`"contact_targets".responded_at IS NOT NULL`;
    case 'false':
      return sql`"contact_targets".responded_at IS NULL`;
    default:
      return sql`FALSE`;
  }
}

/**
 * attrs 컬럼 자연 정렬 표현식 쌍 — [숫자 CASE 캐스트, 텍스트 원본].
 *
 * 숫자로만 된 값은 numeric 으로 먼저 정렬되고(비숫자는 NULL → NULLS LAST 로 뒤),
 * 이어서 텍스트 사전순으로 정렬된다. NO 처럼 숫자인 attrs 컬럼이
 * 1, 10, 100, 11 사전순으로 꼬이는 문제를 해결한다.
 *
 * 숫자 판정은 앞뒤 공백(스페이스·탭·줄바꿈)을 떼고 한다 — 엑셀에서 글자로 올라온 ID 는 끝에 공백이
 * 붙어 오는 일이 흔하고, 그 한 칸 때문에 숫자 무리에서 빠져 목록 끝으로 밀리면 안 된다.
 * 캐스트도 뗀 값으로 한다(판정과 캐스트가 같은 글자를 봐야 캐스트 오류로 목록이 통째 죽지 않는다).
 * 글자 비교도 뗀 값으로 한다 — 「2」와 「2 」가 공백 하나로 갈려 그 뒤 꼬리 정렬(시스템ID)을 가로채지 않게.
 */
export function attrsNaturalSortExprs(
  attrsKey: string,
  // 응답 내역은 numbered subquery 의 컨택 LEFT JOIN 컬럼을 주입 (기본값 = 조사 대상).
  attrsRef: SQL = sql`"contact_targets".attrs`,
): [SQL, SQL] {
  return naturalTextSortExprs(sql`${attrsRef}->>${attrsKey}`);
}

/**
 * 글자 값 하나의 자연 정렬 표현식 쌍 — 위 규칙 그대로다. 명단 열을 직접 읽지 않고 이미 뽑아 둔
 * 글자 값(진척 보고의 그룹 대표값·분류 기준 값)을 정렬하는 자리가 같은 순서를 내도록 식을 나눠 둔다.
 */
export function naturalTextSortExprs(textExpr: SQL): [SQL, SQL] {
  const trimmedExpr = sql`btrim(${textExpr}, E' \\t\\r\\n')`;
  const numericExpr = sql`(CASE WHEN ${trimmedExpr} ~ '^[0-9]+(\\.[0-9]+)?$' THEN (${trimmedExpr})::numeric END)`;
  return [numericExpr, trimmedExpr];
}

/**
 * 기본 정렬 열(컬럼 설정 — `lib/contacts/default-sort`) 오름차순 ORDER BY 조각.
 * 조사 대상 목록 밖에서 조사 대상을 늘어놓는 표(수신거부 명단·캠페인 수신자 표 등)가 자기 정렬 앞에 붙인다.
 * 정렬 키가 `attrs.<key>` 가 아니면(지정 없음 = 시스템ID) 빈 배열 — 그 표의 종전 순서 그대로다.
 */
export function defaultSortOrderExprs(
  sortKey: string | null | undefined,
  attrsRef?: SQL,
): SQL[] {
  const key = sortKey ? attrsSortKey(sortKey) : null;
  if (key === null) return [];
  return attrsNaturalSortExprs(key, attrsRef).map((expr) => sql`${expr} ASC NULLS LAST`);
}

/**
 * 절 배열 → WHERE 절. 좌→우 평가, 각 절 (...) 괄호로 우선순위 모호함 제거.
 *
 * 혼합 AND/OR 는 누적마다 명시적 괄호로 그룹화해 좌→우 평가를 강제한다.
 * PG 는 AND > OR 우선순위를 가지므로 `A OR B AND C` 를 평탄 연결하면
 * `A OR (B AND C)` 로 재해석되어 의도한 `(A OR B) AND C` 와 어긋난다.
 * 또한 호출자가 결과를 `and(eq(surveyId), ..., 결과)` 로 결합하므로
 * 그룹화가 빠지면 OR 가지가 surveyId 제약을 탈출해 cross-survey 누출 위험이 있다.
 *
 * 빈 배열 → TRUE (전체 조회).
 */
export function buildContactsFilterSql(
  clauses: FilterClause[],
  refs: ClauseColumnRefs = CONTACT_TARGET_REFS,
): SQL {
  if (clauses.length === 0) return sql`TRUE`;
  const first = clauses[0];
  if (!first) return sql`TRUE`;
  // 첫 절도 괄호로 감싸 buildClauseSql 의 결과가 내부 OR 체인이어도 외부 AND 와 안전하게 결합.
  let expr: SQL = sql`(${buildClauseSql(first.condition, refs)})`;
  for (let i = 1; i < clauses.length; i++) {
    const clause = clauses[i];
    if (!clause) continue;
    const next = buildClauseSql(clause.condition, refs);
    const op = clause.op === 'OR' ? sql.raw('OR') : sql.raw('AND');
    // 누적 결합마다 (...) 로 그룹화 — PG AND>OR 우선순위가 좌→우 평가를 뒤엎지 못하게 한다.
    expr = sql`(${expr} ${op} (${next}))`;
  }
  return expr;
}

/** 열 종류 하나의 서버 쪽 — 술어와 값 목록 식. */
export interface ContactColumnSqlAdapter {
  /** 조건 하나 → 술어. 이 열이 받지 않는 모드면 null(→ FALSE). in 모드의 빈 값 가드는 `buildClauseSql` 이 먼저 본다. */
  predicate: (cond: FilterCondition, refs: ClauseColumnRefs) => SQL | null;
  /**
   * 값 목록 식 — 값별 인원을 셀 때의 값(컨택원 수정 오른쪽 값 목록). NULL 은 열 정의 표의 `emptyChoiceValue`
   * 인원이다. 값을 늘어놓을 수 없는 열(시스템ID·개인정보)은 null.
   */
  facetValueExpr: ((source: string) => SQL) | null;
}

/**
 * 조사 대상 열의 서버 adapter — 열 정의 표(`filter-shared` 의 `CONTACT_COLUMN_DEFINITIONS`)와 같은 키의 `Record` 라
 * 열 종류를 더하면 술어·값 목록 식의 빈 칸을 tsc 가 호명한다. 표시·필터·정렬이 같은 SQL 식을 쓰는 규칙은 그대로다
 * (`effectiveMailStatusExpr` · `linkClickStateExpr` · `matchedResponseSubquery`).
 */
export const CONTACT_COLUMN_SQL: Record<ContactColumnKind, ContactColumnSqlAdapter> = {
  'system.resid': { predicate: residPredicate, facetValueExpr: null },
  'system.contact_result': {
    predicate: contactResultPredicate,
    facetValueExpr: () => latestResultCodeExpr,
  },
  'system.web': {
    predicate: vocabularyPredicate(webStatusCondSql),
    facetValueExpr: () => matchedResponseSubquery(sql`status`),
  },
  'system.email_count': {
    predicate: vocabularyPredicate(mailStatusCondSql),
    facetValueExpr: () => effectiveMailStatusExpr,
  },
  'system.link_click': {
    predicate: vocabularyPredicate(linkClickCondSql),
    facetValueExpr: () => linkClickStateExpr,
  },
  'system.sms_status': {
    predicate: smsStatusPredicate,
    // 컨택원 수정 화면이 받지 않는 열이다(열 정의 표 `inAssignmentEditor: false`) — 값 목록 식은 문자 발송 순서를
    // 모른다.
    facetValueExpr: null,
  },
  'system.contact_owner': {
    predicate: contactOwnerPredicate,
    facetValueExpr: () => sql`${CONTACT_OWNER_COL}::text`,
  },
  attrs: {
    predicate: attrsPredicate,
    // 빈 문자열과 키 부재를 한 값(빈 값)으로 접는다 — 표가 둘 다 '—' 로 그린다.
    facetValueExpr: (source) =>
      sql`NULLIF("contact_targets".attrs->>${source.slice(FILTER_SOURCE.ATTRS_PREFIX.length)}, '')`,
  },
  pii: { predicate: piiPredicate, facetValueExpr: null },
};
