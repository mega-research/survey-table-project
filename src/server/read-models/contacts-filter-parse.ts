import 'server-only';

import { blindIndex } from '@/lib/crypto/blind';
import type { ContactResultCode } from '@/shared/contracts/contacts';
import {
  FILTER_NONE_VALUE,
  FILTER_NOT_NONE_VALUE,
  FILTER_SOURCE,
  HEADER_FILTER_MODES,
  HEADER_FILTER_VALUE_SEPARATOR,
  LINK_CLICK_FILTER_VALUES,
  MAIL_FILTER_VALUES,
  SMS_STATUS_FILTER_VALUES,
  WEB_FILTER_VALUES,
  contactColumnKindOf,
  parseIdListToken,
  placeholderFor as sharedPlaceholderFor,
  type ContactColumnKind,
  type ColumnCandidateWithPii,
  type CombineOp,
  type FilterClause,
  type FilterCondition,
  type HeaderFilterMode,
} from '@/lib/operations/filter-shared';
import {
  hasLeadingZeroToken,
  parseIdListInput,
  parseParityKeyword,
  SINGLE_COLUMN_ID_LIST_MAX,
} from '@/lib/operations/range-list';

export type ColumnCandidate = ColumnCandidateWithPii;

/** 조사 대상용 — attrs.* fallback 은 '검색어' (위젯 분기 있어 일반화). */
export function placeholderFor(source: string): string {
  return sharedPlaceholderFor(source);
}

/**
 * 전체 검색 idlist 전개 상한 — 범위 토큰 수 × 표시 attrs 컬럼 수.
 * 조건당 바인드 파라미터 ~4개 기준으로 65,535 한계 대비 충분한 여유.
 */
const MAX_ALL_RANGE_EXPANSION = 5000;

function toArray(v: string[] | string | undefined): string[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * 페이지 전용 source 확장 훅 — 응답 내역(idx/browser/status)처럼 컨택 밖 컬럼을
 * 같은 절 파이프라인에 태우기 위한 이음새. SQL 쪽 짝은 ClauseColumnRefs.extra.
 */
export interface ParseExtraHooks {
  /** 검색바 절 — condition 반환 시 그 절로 확정, null 이면 공용 분기 진행. */
  clause?: (col: string, trimmed: string) => FilterCondition | null;
  /** 전체(system.all) 전개에 덧붙일 페이지 전용 하위 조건. */
  allSubConditions?: (trimmed: string) => FilterCondition[];
  /** 헤더 필터 절 — condition 반환 시 그 절로 확정, null 이면 공용 분기 진행. */
  header?: (col: string, mode: HeaderFilterMode, hv: string) => FilterCondition | null;
  /**
   * `list:<uuid>` 토큰 → 저장된 ID 목록. 페이지/서비스가 URL 의 q 에서 토큰을 골라
   * loadIdListsForValues 로 미리 읽어 넘긴다 (파서는 동기). 없는 토큰은 0건으로 접힌다.
   */
  idLists?: ReadonlyMap<string, number[]>;
  /**
   * 이 설문·이 세션 파티션의 컨택원 id — 「현재 컨택원」 절 검증용(결과코드 목록과 같은 역할).
   * 넘기지 않으면 그 절을 만들지 않는다 — 외부 주체 표면처럼 컨택원 조건이 없는 표면이
   * 주소 조작으로 이 조건을 받지 않게 하는 기본값이다.
   */
  assignmentIds?: ReadonlySet<string>;
  /**
   * 이 파티션 스킴의 문자 발송 순서(`SmsMobileOrder` — null 이면 휴대폰 열 전부) — 「문자」 절에 실려 최근 문자
   * 상태의 후보 번호 칸이 된다. 넘기지 않으면(undefined) 「문자」 절을 만들지 않는다 — 메일을 못 보는 주체의 표면과
   * 순서를 모르는 표면이 주소 조작으로 이 조건을 받지 않게 하는 기본값이다(`assignmentIds` 와 같은 결).
   */
  smsMobileOrder?: readonly string[] | null;
}

/** `짝수`/`홀수` 한 단어면 홀짝 idlist 절. 아니면 null (섞인 토큰은 종전 규칙). */
function parityCondition(col: string, trimmed: string): FilterCondition | null {
  const parity = parseParityKeyword(trimmed);
  if (!parity) return null;
  return { source: col, mode: 'idlist', value: trimmed, ranges: [], parity };
}

/**
 * `list:<uuid>` 토큰이면 저장된 목록으로 idlist 절. 토큰이 아니면 null.
 * 모르는 토큰(삭제된 목록·타 설문)은 빈 ranges → SQL FALSE — 텍스트 검색으로 새지 않는다.
 */
function idListTokenCondition(
  col: string,
  trimmed: string,
  extra?: ParseExtraHooks,
): FilterCondition | null {
  const token = parseIdListToken(trimmed);
  if (!token) return null;
  const ids = extra?.idLists?.get(token.id) ?? [];
  return {
    source: col,
    mode: 'idlist',
    value: trimmed,
    ranges: ids.map((n) => ({ from: n, to: n })),
  };
}

export function parseClausesFromUrl(
  cols: string[] | string | undefined,
  qs: string[] | string | undefined,
  ops: string[] | string | undefined,
  candidates: ColumnCandidate[],
  resultCodes: ContactResultCode[],
  extra?: ParseExtraHooks,
): FilterClause[] {
  const colsArr = toArray(cols);
  const qsArr = toArray(qs);
  const opsArr = toArray(ops);
  const len = Math.min(colsArr.length, qsArr.length);
  if (len === 0) return [];
  const clauses: FilterClause[] = [];
  for (let i = 0; i < len; i++) {
    const col = colsArr[i];
    const q = qsArr[i];
    if (col === undefined || q === undefined) continue;
    const clause = buildClause(col, q, opsArr[i] ?? '', candidates, resultCodes, extra);
    if (!clause) continue;
    // 출력 첫 절은 항상 op=null (URL 첫 절이 drop 되어도 invariant 보장).
    clauses.push({
      condition: clause.condition,
      op: clauses.length === 0 ? null : clause.op,
    });
  }
  return clauses;
}

/**
 * 헤더 필터 URL(hcol[]/hm[]/hv[]) → FilterClause[]. 전부 AND 결합 (첫 절만 op=null).
 *
 * 엑셀 오토필터 시맨틱: 컬럼 내 OR(in 값 목록), 컬럼 간 AND.
 * - attrs.*: in(구분자 조인 값 목록) 또는 text(고카디널리티 부분검색 폴백)
 * - pii.*: exact 만 (blind index 전문 일치)
 * - system.contact_result: in — 유효 결과코드 + "결과 없음" 센티널만 통과
 * - system.web: in — 'true'/'false' 만 통과
 * 같은 컬럼이 중복 등장하면 마지막 항목이 이긴다 (드롭다운 재적용 시나리오).
 * 검증 실패 절은 silent drop (URL 직접 조작 가드).
 */
export function parseHeaderFiltersFromUrl(
  hcols: string[] | string | undefined,
  hms: string[] | string | undefined,
  hvs: string[] | string | undefined,
  candidates: ColumnCandidate[],
  resultCodes: ContactResultCode[],
  extra?: ParseExtraHooks,
): FilterClause[] {
  const colsArr = toArray(hcols);
  const modesArr = toArray(hms);
  const valuesArr = toArray(hvs);
  const len = Math.min(colsArr.length, modesArr.length, valuesArr.length);
  if (len === 0) return [];

  // 같은 컬럼 중복 → 마지막이 이김.
  const bySource = new Map<string, FilterCondition>();
  for (let i = 0; i < len; i++) {
    const col = colsArr[i];
    const modeRaw = modesArr[i];
    const hv = valuesArr[i];
    if (col === undefined || modeRaw === undefined || hv === undefined) continue;
    if (!(HEADER_FILTER_MODES as readonly string[]).includes(modeRaw)) continue;
    const mode = modeRaw as HeaderFilterMode;
    const condition =
      extra?.header?.(col, mode, hv) ??
      buildHeaderCondition(col, mode, hv, candidates, resultCodes, extra);
    if (!condition) continue;
    bySource.set(col, condition);
  }

  return [...bySource.values()].map((condition, idx) => ({
    condition,
    op: idx === 0 ? null : ('AND' as const),
  }));
}

function buildHeaderCondition(
  col: string,
  mode: HeaderFilterMode,
  hv: string,
  candidates: ColumnCandidate[],
  resultCodes: ContactResultCode[],
  extra?: ParseExtraHooks,
): FilterCondition | null {
  const candidate = candidates.find((c) => c.source === col);
  if (!candidate) return null;
  const kind = contactColumnKindOf(col);
  if (!kind) return null;
  return COLUMN_PARSERS[kind].header(col, mode, hv, { candidate, resultCodes, extra });
}

/** 열 종류 하나의 파서가 받는 재료 — 후보 화이트리스트를 통과한 열의 후보 · 결과코드 · 훅. */
interface ColumnParseContext {
  candidate: ColumnCandidate;
  resultCodes: ContactResultCode[];
  extra: ParseExtraHooks | undefined;
}

/** 열 종류 하나의 파서 — 조건 줄 값 하나(다듬은 값)와 열 머리 필터 하나. 받지 않으면 null(절을 버린다). */
interface ColumnParser {
  clause: (col: string, trimmed: string, ctx: ColumnParseContext) => FilterCondition | null;
  header: (
    col: string,
    mode: HeaderFilterMode,
    hv: string,
    ctx: ColumnParseContext,
  ) => FilterCondition | null;
}

/** 어휘 열(응답 상태·메일·링크 클릭) — 조건 줄은 어휘 값 하나, 열 머리는 어휘 안 값들(in). */
function vocabularyParser(vocabulary: ReadonlySet<string>): ColumnParser {
  return {
    clause: (col, trimmed) =>
      vocabulary.has(trimmed) ? { source: col, mode: 'boolean', value: trimmed } : null,
    header: (col, mode, hv) => {
      if (mode !== 'in') return null;
      const values = splitHeaderValues(hv).filter((v) => vocabulary.has(v));
      if (values.length === 0) return null;
      return { source: col, mode: 'in', value: '', values };
    },
  };
}

/**
 * 「문자」 열 — 어휘 열과 같은 모양(조건 줄 값 하나 · 여러 값, 열 머리 in)이되 둘이 다르다.
 * ① 모르는 값이 하나라도 섞이면 절 전체를 버린다 — 해석 모듈이 그것을 「해석 안 되는 조건」으로 세어 읽기는 알리고
 *    쓰기는 거부한다(PRD 동작 표 「모르는 값 → 400」). 모르는 값만 떼고 나머지로 걸면 화면이 보인 조건과 다른 집합이다.
 * ② 절에 그 파티션의 문자 발송 순서를 싣는다 — 순서를 받지 못한 표면에서는 절을 만들지 않는다.
 */
function smsStatusCondition(col: string, values: string[], extra?: ParseExtraHooks): FilterCondition | null {
  const order = extra?.smsMobileOrder;
  if (order === undefined) return null;
  if (values.length === 0 || values.some((v) => !SMS_STATUS_FILTER_VALUES.has(v))) return null;
  const unique = [...new Set(values)];
  return { source: col, mode: 'in', value: '', values: unique, smsMobileOrder: order };
}

const smsStatusParser: ColumnParser = {
  clause: (col, trimmed, { extra }) => {
    const condition = smsStatusCondition(col, [trimmed], extra);
    if (!condition) return null;
    // 값 하나는 어휘 열의 조건 줄과 같은 boolean 모양 — 주소 · 스냅샷 왕복은 value 로 한다.
    return { source: col, mode: 'boolean', value: trimmed, smsMobileOrder: condition.smsMobileOrder ?? null };
  },
  header: (col, mode, hv, { extra }) =>
    mode === 'in' ? smsStatusCondition(col, splitHeaderValues(hv), extra) : null,
};

/**
 * 열 종류별 파서 — 열 정의 표(`CONTACT_COLUMN_DEFINITIONS`)·서버 adapter(`CONTACT_COLUMN_SQL`)와 같은 키의
 * `Record` 라 열 종류를 더하면 빈 칸을 tsc 가 호명한다. 갈래마다의 규칙은 아래 주석 그대로다.
 */
const COLUMN_PARSERS: Record<ContactColumnKind, ColumnParser> = {
  'system.resid': {
    clause: (col, trimmed, { extra }) => {
      const fromToken = idListTokenCondition(col, trimmed, extra);
      if (fromToken) return fromToken;
      const fromParity = parityCondition(col, trimmed);
      if (fromParity) return fromParity;
      const ranges = parseIdListInput(trimmed, { maxTokens: SINGLE_COLUMN_ID_LIST_MAX });
      if (ranges !== null) return { source: col, mode: 'idlist', value: trimmed, ranges };
      // 비숫자 입력 → text 폴백. resid 가 정수 컬럼이라 buildClauseSql 에서 FALSE 로 평가.
      return { source: col, mode: 'text', value: trimmed };
    },
    // 시스템ID 는 열 머리 깔때기가 없다.
    header: () => null,
  },
  'system.contact_result': {
    clause: (col, trimmed, { resultCodes }) => {
      // 센티널이 항상 이긴다. value 는 URL·스냅샷 왕복용으로 보존한다.
      if (trimmed === FILTER_NONE_VALUE) {
        return { source: col, mode: 'enum', value: FILTER_NONE_VALUE, includeNull: true };
      }
      if (!resultCodes.some((rc) => rc.code === trimmed)) return null;
      return { source: col, mode: 'enum', value: trimmed };
    },
    header: (col, mode, hv, { resultCodes }) => {
      if (mode !== 'in') return null;
      const valid = new Set(resultCodes.map((rc) => rc.code));
      const raw = splitHeaderValues(hv);
      // 센티널이 항상 이긴다 — 같은 이름의 코드는 UI 가 선택지에서 빼둔다.
      const includeNull = raw.includes(FILTER_NONE_VALUE);
      const values = raw.filter((v) => v !== FILTER_NONE_VALUE && valid.has(v));
      if (values.length === 0 && !includeNull) return null;
      return {
        source: col,
        mode: 'in',
        value: '',
        values,
        ...(includeNull ? { includeNull: true } : {}),
      };
    },
  },
  'system.web': vocabularyParser(WEB_FILTER_VALUES),
  'system.email_count': vocabularyParser(MAIL_FILTER_VALUES),
  'system.link_click': vocabularyParser(LINK_CLICK_FILTER_VALUES),
  'system.sms_status': smsStatusParser,
  'system.contact_owner': {
    clause: (col, trimmed, { extra }) => {
      if (!extra?.assignmentIds) return null;
      if (trimmed === FILTER_NONE_VALUE) {
        return { source: col, mode: 'enum', value: FILTER_NONE_VALUE, includeNull: true };
      }
      // 다른 설문·다른 파티션의 id 는 조건 미적용 — 조용히 0건이 되지 않게 절을 버린다.
      if (!extra.assignmentIds.has(trimmed)) return null;
      return { source: col, mode: 'enum', value: trimmed };
    },
    header: (col, mode, hv, { extra }) => {
      if (mode !== 'in' || !extra?.assignmentIds) return null;
      const assignmentIds = extra.assignmentIds;
      const raw = splitHeaderValues(hv);
      // 센티널이 항상 이긴다. 다른 설문·다른 파티션 id 는 버린다 — 남은 게 없으면 조건 미적용.
      const includeNull = raw.includes(FILTER_NONE_VALUE);
      const values = raw.filter((v) => v !== FILTER_NONE_VALUE && assignmentIds.has(v));
      if (values.length === 0 && !includeNull) return null;
      return {
        source: col,
        mode: 'in',
        value: '',
        values,
        ...(includeNull ? { includeNull: true } : {}),
      };
    },
  },
  attrs: {
    clause: (col, trimmed, { extra }) => attrsTextOrIdlistCondition(col, trimmed, extra),
    header: (col, mode, hv) => {
      if (mode === 'in') {
        const raw = splitHeaderValues(hv);
        // 빈 값 제외 센티널은 토글이 단독으로만 만든다 — 다른 값과 섞여 오면 값으로 본다.
        if (raw.length === 1 && raw[0] === FILTER_NOT_NONE_VALUE) {
          return { source: col, mode: 'in', value: '', values: [], excludeNull: true };
        }
        // 센티널은 값이 아니라 플래그로 승격. 같은 문자열의 실제 값은 distinct 조회가
        // 선택지에서 빼두므로 여기서 예외를 둘 필요가 없다 (FILTER_NONE_VALUE 주석 참조).
        const distinct = raw.filter((v) => v !== FILTER_NONE_VALUE);
        const includeNull = distinct.length !== raw.length;
        if (distinct.length === 0 && !includeNull) return null;
        return {
          source: col,
          mode: 'in',
          value: '',
          values: distinct,
          ...(includeNull ? { includeNull: true } : {}),
        };
      }
      if (mode === 'text') {
        const trimmed = hv.trim();
        if (trimmed.length === 0) return null;
        // 헤더 필터 텍스트 폴백에서도 범위 문법은 숫자 범위 검색으로 승격.
        return attrsTextOrIdlistCondition(col, trimmed);
      }
      return null;
    },
  },
  pii: {
    clause: (col, trimmed, { candidate }) => {
      if (!candidate.piiType) return null;
      // blindIndex 내부에서 normalizePii 호출 — 정규화 실패는 빈 문자열 반환으로 감지.
      const bi = blindIndex(candidate.piiType, trimmed);
      if (!bi) return null;
      return { source: col, mode: 'exact', value: trimmed, blindIndex: bi };
    },
    header: (col, mode, hv, { candidate }) => {
      // pii 는 blind index 라 distinct 열거가 불가능해 체크박스가 없다. 유일한 예외가
      // "값 없음"/"값 있음" 으로, 값 비교 없이 행 부재만 보면 되므로 in 모드 + 센티널로 들어온다.
      if (mode === 'in') {
        const raw = splitHeaderValues(hv);
        if (raw.length !== 1) return null;
        if (raw[0] === FILTER_NONE_VALUE) {
          return { source: col, mode: 'in', value: '', values: [], includeNull: true };
        }
        if (raw[0] === FILTER_NOT_NONE_VALUE) {
          return { source: col, mode: 'in', value: '', values: [], excludeNull: true };
        }
        return null;
      }
      if (mode !== 'exact' || !candidate.piiType) return null;
      const trimmed = hv.trim();
      if (trimmed.length === 0) return null;
      const bi = blindIndex(candidate.piiType, trimmed);
      if (!bi) return null;
      return { source: col, mode: 'exact', value: trimmed, blindIndex: bi };
    },
  },
};

/**
 * 선행 0 이 붙은 숫자 토큰("010", "007-010")이 하나라도 있는 입력.
 * 값 자체가 자릿수로 의미를 갖는 코드(휴대폰 앞자리·우편번호)라 숫자로 접으면
 * "010" 이 10 이 되어 원래 찾던 행이 사라진다 — 이런 입력은 숫자 해석을 포기한다.
 */
/**
 * attrs 검색어 해석 — 숫자 문법이면 idlist(숫자 매칭), 아니면 text(부분검색).
 *
 * 숫자 문법 판정: parseIdListInput 통과 + 선행 0 토큰 없음.
 * - "1-10, 12" → 범위/목록 숫자 매칭
 * - "1" → 숫자 1 인 값만 (부분검색이면 1044 까지 걸려 연번 검색이 무의미해진다)
 *
 * 단일 숫자에는 textFallback 을 붙인다 — 값이 순수 정수가 아닌 컬럼("A1", "서울1")은
 * 종전대로 부분검색으로 걸린다. 즉 바뀌는 건 "값이 숫자인 행은 숫자로 비교" 하나뿐이다.
 * 범위/목록 문법은 종전대로 숫자 값에만 걸린다 (텍스트 폴백 없음).
 */
function attrsTextOrIdlistCondition(
  col: string,
  trimmed: string,
  extra?: ParseExtraHooks,
): FilterCondition {
  const fromToken = idListTokenCondition(col, trimmed, extra);
  if (fromToken) return fromToken;
  const fromParity = parityCondition(col, trimmed);
  if (fromParity) return fromParity;
  // 단일 컬럼이라 전체 검색의 컬럼 곱연산 상한(200)이 아니라 인라인 상한(2,000)을 쓴다.
  const ranges = hasLeadingZeroToken(trimmed)
    ? null
    : parseIdListInput(trimmed, { maxTokens: SINGLE_COLUMN_ID_LIST_MAX });
  if (ranges !== null) {
    // 단일 숫자 하나만 텍스트 폴백 — 목록/범위(붙여넣기 포함)는 숫자 값에만 건다.
    const isSingleNumber = ranges.length === 1 && ranges[0]!.from === ranges[0]!.to;
    return {
      source: col,
      mode: 'idlist',
      value: trimmed,
      ranges,
      ...(isSingleNumber ? { textFallback: true } : {}),
    };
  }
  return { source: col, mode: 'text', value: trimmed };
}

/**
 * 구분자 조인 값 목록 → 공백뿐인 토큰만 제거, 값은 원형 보존.
 * 엑셀 적재가 셀 값을 trim 하지 않으므로 "서울 " 같은 값이 DB 에 실존한다 —
 * distinct 가 보여준 원형을 trim 하면 IN 비교가 0건이 되는 왕복 불일치가 생긴다.
 */
export function splitHeaderValues(hv: string): string[] {
  return hv.split(HEADER_FILTER_VALUE_SEPARATOR).filter((v) => v.trim().length > 0);
}

function buildClause(
  col: string,
  q: string,
  opRaw: string,
  candidates: ColumnCandidate[],
  resultCodes: ContactResultCode[],
  extra?: ParseExtraHooks,
): FilterClause | null {
  const trimmed = q.trim();
  if (trimmed.length === 0) return null;
  // op 는 AND/OR 만 결정 — 출력 첫 절 null 강제는 호출자가 담당 (통과 절 순서 기준).
  const op: CombineOp = opRaw === 'OR' ? 'OR' : 'AND';

  const extraCondition = extra?.clause?.(col, trimmed) ?? null;
  if (extraCondition) return { op, condition: extraCondition };

  // 여러 값(체크한 값들 — encodeMultiClauseValue)은 헤더 체크박스 필터와 같은 in 절이다.
  // 원형 q 를 넘긴다 — 값 앞뒤 공백까지 보존해야 IN 비교가 맞는다(splitHeaderValues 주석).
  if (q.includes(HEADER_FILTER_VALUE_SEPARATOR)) {
    const condition = buildHeaderCondition(col, 'in', q, candidates, resultCodes, extra);
    return condition ? { op, condition } : null;
  }

  // 전체 컬럼 검색 — candidates 화이트리스트 안의 attrs/pii 로만 전개하므로
  // whitelist 조회 없이 자체 처리 (전개 자체가 화이트리스트 검증).
  if (col === FILTER_SOURCE.ALL) {
    // 전체가 기본값이라 범위 입력(1-10)도 여기로 들어온다 — 범위 문법이면
    // attrs 컬럼별 숫자 범위 매칭(idlist)을 텍스트 부분검색과 함께 OR 로 건다.
    let allRanges = /[-,]/.test(trimmed) ? parseIdListInput(trimmed) : null;
    // 안전밸브: 범위 × 표시 attrs 컬럼 총량 상한 — postgres 바인드 파라미터
    // 한계(65,535) 보호. 초과하는 병리적 입력은 idlist 전개만 생략(텍스트 유지).
    if (allRanges !== null) {
      const attrsColCount = candidates.filter(
        (c) => !c.hidden && c.source.startsWith(FILTER_SOURCE.ATTRS_PREFIX),
      ).length;
      if (allRanges.length * attrsColCount > MAX_ALL_RANGE_EXPANSION) {
        allRanges = null;
      }
    }
    const subConditions: FilterCondition[] = [];
    for (const c of candidates) {
      // 숨긴 컬럼 제외 — 보이지 않는 컬럼의 매칭은 결과를 설명 불가능하게 만든다.
      if (c.hidden) continue;
      if (c.source.startsWith(FILTER_SOURCE.ATTRS_PREFIX)) {
        subConditions.push({ source: c.source, mode: 'text', value: trimmed });
        if (allRanges !== null) {
          subConditions.push({ source: c.source, mode: 'idlist', value: trimmed, ranges: allRanges });
        }
      } else if (c.source.startsWith(FILTER_SOURCE.PII_PREFIX) && c.piiType) {
        const bi = blindIndex(c.piiType, trimmed);
        if (bi) {
          subConditions.push({ source: c.source, mode: 'exact', value: trimmed, blindIndex: bi });
        }
      }
    }
    subConditions.push(...(extra?.allSubConditions?.(trimmed) ?? []));
    if (subConditions.length === 0) return null;
    return {
      op,
      condition: { source: FILTER_SOURCE.ALL, mode: 'any', value: trimmed, subConditions },
    };
  }

  const candidate = candidates.find((c) => c.source === col);
  if (!candidate) return null;
  const kind = contactColumnKindOf(col);
  if (!kind) return null;
  const condition = COLUMN_PARSERS[kind].clause(col, trimmed, { candidate, resultCodes, extra });
  return condition ? { op, condition } : null;
}
