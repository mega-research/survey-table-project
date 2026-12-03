import { normalizeQuestions, type QuestionVariant } from '@/lib/question';
import { hydrateQuestionsForSpss } from '@/lib/spss/hydrate-questions';
import { supportsChangeConfirmation } from '@/lib/survey/change-confirmation';
import type { QuestionGroup } from '@/types/survey';
import { resolveLanguageSetLocales } from '@/utils/survey-language';

import { applyExportRowExclusions } from './export-exclusions';
import { collectUsedRepeatCounts } from './row-repeat-usage';
import {
  generateSPSSColumns,
  type SPSSExportColumn,
  type SpssColumnOptions,
} from './spss-excel-export';
import { collectUnusedColumnIds } from './unused-column-usage';

/**
 * 내보내기 변수 계획 (CONTEXT.md 「내보내기 변수 계획」) — 설문 하나와 **쓰임**을 받아 「이 쓰임이 낼 변수」를 정한다.
 *
 * 맡는 것: 문항 순서 고정(order 오름차순) · 준비 사슬(정규화 → 보기·칸 코드 채우기 → 일회성 행 제외, 이 순서 —
 * 코드는 행 제외 **전에** 채워야 남은 행의 칸 이름이 제외와 무관하다) · 쓰임마다 응답에 따라 달라지는 넷
 * (변동 확인 · 사용 벌 · 안 쓴 열 · 언어 묶음)을 어떻게 다루는가. 열의 모양 · 이름 · 순서는 변수 생성
 * (`generateSPSSColumns`)이 그대로 소유한다.
 *
 * 순수하다 — DB 를 읽지 않는다. 응답 사실(변동 확인 대상 · 사용 벌 · 안 쓴 열)은 호출자 층의 로더가 그 쓰임의
 * 범위(`factRange`)로 읽어 값으로 넘긴다. 계획은 권한도 범위도 모른다.
 *
 * 비테스트 코드에서 준비 사슬 셋과 변수 생성을 직접 부르는 자리는 이 파일(과 그 아래)뿐이어야 한다.
 */

/** 변동 확인 열(`_CHG`)을 어느 문항에 붙이는가 */
type ChangeConfirmMode =
  /** 로더가 모은 사실 — 이월 값이 실제로 있는 문항만 */
  | 'facts'
  /** 변동 확인을 받을 수 있는 문항 전부 — 이월 응답이 붙기 전에 이름 충돌을 잡는 최악 집합 */
  | 'worstCase'
  /** 문항 전부 — 되읽기가 파일의 `_CHG` 열을 「모르는 변수명」으로 보고하지 않게 정의만 둔다 */
  | 'everyQuestion'
  /** 붙이지 않는다 */
  | 'none';

/** 행 반복의 뒤쪽 벌 · 「안 쓰면 뺀다」 열 · 행을 줄이는가 */
type ColumnUsageMode =
  /** 로더가 준 사실(행 또는 판정 결과)로 줄인다 */
  | 'facts'
  /** 줄이지 않는다 — 구조에 있는 열 전부(검사는 최악 집합, 구조 도구는 구조 전체) */
  | 'all';

/** 응답 사실이 어느 응답에서 오는가 — 로더가 지킨다(계획은 모른다) */
type FactRange =
  /** Raw 내보내기 모수 — 진행 중 · 이탈 포함, 「미응답자 포함」 · 「이월 응답 포함」 옵션이 만드는 행까지 */
  | 'rawPopulation'
  /** 완료 응답만 */
  | 'completed'
  /** 응답 사실을 쓰지 않는다 */
  | 'none';

interface ExportUseSpec {
  readonly changeConfirm: ChangeConfirmMode;
  readonly columnUsage: ColumnUsageMode;
  /** 언어 묶음끼리 같은 변수명을 한 열로 합치는가 (ADR 0034) */
  readonly mergeLanguages: boolean;
  /** 일회성 행 제외(`export-exclusions`)를 거는가 */
  readonly rowExclusions: boolean;
  readonly factRange: FactRange;
  /** 이 쓰임이 다른 쓰임과 **일부러** 다른 이유 — 다음 사람이 차이를 버그로 알고 고치지 않게 */
  readonly why: string;
}

/**
 * 쓰임 표 — 쓰임마다 일부러 다른 것을 호출자의 조건문이 아니라 여기 한 표에 적는다.
 * 관계(어느 쓰임이 어느 쓰임의 상위 집합인가)는 `export-variable-plan.test.ts` 가 단언한다.
 */
export const EXPORT_VARIABLE_USES = {
  raw: {
    changeConfirm: 'facts',
    columnUsage: 'facts',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'rawPopulation',
    why: 'Raw 엑셀 3행 — 실무가 에디팅해 SPSS 로 읽는 파일이라 기준 집합이다',
  },
  rawSplit: {
    changeConfirm: 'facts',
    columnUsage: 'facts',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'rawPopulation',
    why: 'Raw 와 같다 — 모든 시트가 한 판정을 공유해야 파일 안에서 열 구성이 갈리지 않는다',
  },
  splitPreview: {
    changeConfirm: 'facts',
    columnUsage: 'facts',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'rawPopulation',
    why: '분할 내려받기의 숫자 · 「분할 불가」 판정 — 실제 분할 워크북과 같은 집합이어야 한다(Q12)',
  },
  sps: {
    changeConfirm: 'facts',
    columnUsage: 'facts',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'rawPopulation',
    why: 'Raw 엑셀을 SPSS 로 읽은 데이터에 돌리는 문법이라 Raw 3행과 같은 변수를 설명한다',
  },
  sav: {
    changeConfirm: 'facts',
    columnUsage: 'facts',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'completed',
    why: '.sav 는 완료 응답만 담는다 — 그 행으로 줄인다(Raw 와 범위를 맞추는 일은 범위 밖)',
  },
  publishGate: {
    changeConfirm: 'worstCase',
    columnUsage: 'all',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'none',
    why: '발행 시점에는 응답이 없다 — 어떤 내보내기도 이 집합의 부분집합이라 여기를 통과하면 내보내기 400 이 없다',
  },
  structureGate: {
    changeConfirm: 'worstCase',
    columnUsage: 'all',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'none',
    why: '`survey:check` 의 변수명 검사 — 점검 통과가 발행 통과를 뜻하게 발행 검사와 같다',
  },
  structureVariables: {
    changeConfirm: 'none',
    columnUsage: 'all',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'none',
    why: '`survey:vars` · `survey:check` 의 열 — 「구조가 만드는 변수 전체」(패치 전후 비교용)',
  },
  structureCount: {
    changeConfirm: 'none',
    columnUsage: 'all',
    mergeLanguages: false,
    rowExclusions: true,
    factRange: 'none',
    why: '`survey:check` 의 문항별 변수 개수 — 언어판마다 따로 센다',
  },
  scaleMean: {
    changeConfirm: 'none',
    columnUsage: 'all',
    mergeLanguages: true,
    rowExclusions: true,
    factRange: 'none',
    why: '척도 평균 화면 — .sav 와 같은 열(합친 언어판)로 평균을 낸다. 변동 확인 열은 척도가 아니다',
  },
  responseHistory: {
    changeConfirm: 'none',
    columnUsage: 'all',
    mergeLanguages: false,
    rowExclusions: true,
    factRange: 'none',
    why: '응답 내역 응답값 열 후보 — 문항 · 칸 id 로 저장하는 열이라 언어판을 합치지 않고 전부 고를 수 있다',
  },
  priorImport: {
    changeConfirm: 'everyQuestion',
    columnUsage: 'all',
    mergeLanguages: false,
    rowExclusions: true,
    factRange: 'none',
    why: '이월 응답 되읽기 — 합친 열은 어느 언어판 값인지 몰라 되읽지 않고 보고한다. `_CHG` 는 정의만 둔다',
  },
  quotaLanguageBridge: {
    changeConfirm: 'none',
    columnUsage: 'all',
    mergeLanguages: false,
    rowExclusions: false,
    factRange: 'none',
    why: '쿼터 언어 다리 — 변수가 아니라 보기 코드만 쓴다. 행 제외는 변수 쓰임의 규칙이라 걸지 않는다',
  },
} as const satisfies Record<string, ExportUseSpec>;

type Uses = typeof EXPORT_VARIABLE_USES;
export type ExportVariableUse = keyof Uses;

interface AnsweredRow {
  questionResponses: Record<string, unknown>;
}

/**
 * 사용 벌 · 안 쓴 열의 사실 — 손에 응답 행이 있으면 `rows`(계획이 판정한다), 조각 스캔 결과만 있으면 `judged`.
 * `gaveUp` 은 판정을 포기하고 전 열을 내는 것을 호출자가 **명시적으로** 고르는 값이다(상한 초과 등).
 */
export type ColumnUsageFacts =
  | { readonly kind: 'rows'; readonly rows: readonly AnsweredRow[] }
  | {
      readonly kind: 'judged';
      readonly usedRepeatCounts: ReadonlyMap<string, number>;
      readonly unusedColumnIds: ReadonlyMap<string, ReadonlySet<string>>;
    }
  | { readonly kind: 'gaveUp' };

type ChangeConfirmFacts<U extends ExportVariableUse> = Uses[U]['changeConfirm'] extends 'facts'
  ? { readonly changeConfirmQuestionIds: ReadonlySet<string> }
  : unknown;
type UsageFacts<U extends ExportVariableUse> = Uses[U]['columnUsage'] extends 'facts'
  ? { readonly columnUsage: ColumnUsageFacts }
  : unknown;
export type ExportResponseFacts<U extends ExportVariableUse> = ChangeConfirmFacts<U> & UsageFacts<U>;

type FactsField<U extends ExportVariableUse> = [keyof ExportResponseFacts<U>] extends [never]
  ? { readonly facts?: undefined }
  : { readonly facts: ExportResponseFacts<U> };
type GroupsField<U extends ExportVariableUse> = Uses[U]['mergeLanguages'] extends true
  ? { readonly groups: readonly QuestionGroup[] }
  : { readonly groups?: readonly QuestionGroup[] };

declare const preparedBrand: unique symbol;
/**
 * 준비 사슬을 이미 지난 문항(`prepareExportQuestions` 가 낸다). 내보내기 라우트는 행을 읽기 **전에** 준비된 문항이
 * 필요하고(이월값 판정 · 개인정보 가리기 재료) 계획은 행을 읽은 **뒤에** 세우므로, 사슬을 두 번 돌리지 않게 받는다.
 */
export type PreparedExportQuestions = readonly QuestionVariant[] & { readonly [preparedBrand]: true };

type QuestionsField =
  | {
      /** 설문 id — 없으면(조립 산출물 점검) 일회성 행 제외는 걸 것이 없다 */
      readonly surveyId: string | null;
      /** 문항 행(DB 행 · 정규화된 문항 어느 쪽이든 — 정규화는 멱등이다) */
      readonly questions: readonly unknown[];
      readonly prepared?: undefined;
    }
  | {
      readonly prepared: PreparedExportQuestions;
      readonly surveyId?: undefined;
      readonly questions?: undefined;
    };

export type ExportVariablePlanInput<U extends ExportVariableUse> = {
  readonly use: U;
} & QuestionsField &
  GroupsField<U> &
  FactsField<U>;

export interface ExportVariablePlan {
  readonly use: ExportVariableUse;
  /** 준비가 끝난 문항(order 오름차순) — 행 값 만들기 · MRSETS · 개인정보 가리기 · 분할 버킷이 같은 문항을 쓴다 */
  readonly questions: QuestionVariant[];
  /** 이 쓰임의 변수 생성 옵션 */
  readonly options: SpssColumnOptions;
  /** 이 쓰임의 변수 열 */
  readonly columns: SPSSExportColumn[];
  /** 문항 부분집합(분할 버킷)의 열 — 같은 사실로 낸다 */
  columnsFor(subset: readonly QuestionVariant[]): SPSSExportColumn[];
}

/** 변수 순서를 문항 순서에 고정한다(안정 정렬 — order 가 같으면 받은 순서). */
function sortByOrder(questions: readonly QuestionVariant[]): QuestionVariant[] {
  return [...questions].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * 준비 사슬 — 정규화 → 보기·칸 코드 채우기 → 일회성 행 제외(그 쓰임이 거는 경우), 그리고 order 정렬.
 * 순서가 계약이다: 코드 채우기 → 행 제외. 반대로 하면 제외된 행이 뒤 행의 폴백 번호를 민다.
 */
export function prepareExportQuestions(
  use: ExportVariableUse,
  surveyId: string | null,
  rows: readonly unknown[],
): PreparedExportQuestions {
  const hydrated = hydrateQuestionsForSpss(normalizeQuestions([...rows]));
  const excluded =
    EXPORT_VARIABLE_USES[use].rowExclusions && surveyId
      ? applyExportRowExclusions(surveyId, hydrated)
      : hydrated;
  return sortByOrder(excluded) as unknown as PreparedExportQuestions;
}

function changeConfirmIds(
  mode: ChangeConfirmMode,
  questions: readonly QuestionVariant[],
  facts: { changeConfirmQuestionIds?: ReadonlySet<string> } | undefined,
): ReadonlySet<string> | undefined {
  switch (mode) {
    case 'facts':
      if (!facts?.changeConfirmQuestionIds) {
        throw new Error('내보내기 변수 계획: 이 쓰임은 변동 확인 대상(changeConfirmQuestionIds)이 필요합니다.');
      }
      return facts.changeConfirmQuestionIds;
    case 'worstCase':
      return new Set(questions.filter(supportsChangeConfirmation).map((q) => q.id));
    case 'everyQuestion':
      return new Set(questions.map((q) => q.id));
    case 'none':
      return undefined;
  }
}

function columnUsageOptions(
  mode: ColumnUsageMode,
  questions: readonly QuestionVariant[],
  facts: { columnUsage?: ColumnUsageFacts } | undefined,
): Pick<SpssColumnOptions, 'usedRepeatCounts' | 'unusedColumnIds'> {
  if (mode === 'all') return {};
  const usage = facts?.columnUsage;
  if (!usage) {
    throw new Error('내보내기 변수 계획: 이 쓰임은 사용 벌 · 안 쓴 열 사실(columnUsage)이 필요합니다.');
  }
  if (usage.kind === 'gaveUp') return {};
  const usedRepeatCounts =
    usage.kind === 'rows' ? collectUsedRepeatCounts(questions, usage.rows) : usage.usedRepeatCounts;
  const unusedColumnIds =
    usage.kind === 'rows' ? collectUnusedColumnIds(questions, usage.rows) : usage.unusedColumnIds;
  return {
    ...(usedRepeatCounts.size > 0 ? { usedRepeatCounts } : {}),
    ...(unusedColumnIds.size > 0 ? { unusedColumnIds } : {}),
  };
}

export function planExportVariables<U extends ExportVariableUse>(
  input: ExportVariablePlanInput<U>,
): ExportVariablePlan {
  const spec: ExportUseSpec = EXPORT_VARIABLE_USES[input.use];
  const questions = sortByOrder(
    input.prepared ?? prepareExportQuestions(input.use, input.surveyId ?? null, input.questions ?? []),
  );
  const facts = input.facts as
    | { changeConfirmQuestionIds?: ReadonlySet<string>; columnUsage?: ColumnUsageFacts }
    | undefined;

  const changeConfirmQuestionIds = changeConfirmIds(spec.changeConfirm, questions, facts);
  const languageSetLocales = spec.mergeLanguages
    ? resolveLanguageSetLocales(questions, input.groups ?? [])
    : undefined;
  const options: SpssColumnOptions = {
    ...(changeConfirmQuestionIds ? { changeConfirmQuestionIds } : {}),
    ...columnUsageOptions(spec.columnUsage, questions, facts),
    ...(languageSetLocales && languageSetLocales.size > 0 ? { languageSetLocales } : {}),
  };

  let columns: SPSSExportColumn[] | undefined;
  return {
    use: input.use,
    questions,
    options,
    // 쿼터 언어 다리처럼 준비된 문항만 쓰는 쓰임은 열을 만들지 않는다.
    get columns() {
      columns ??= generateSPSSColumns(questions, options);
      return columns;
    },
    columnsFor: (subset) => generateSPSSColumns([...subset], options),
  };
}
