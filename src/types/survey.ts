import type { ContactColumnScheme } from '@/shared/contracts/contacts';
import type { QuotaGate } from '@/shared/contracts/quota';
import type {
  GroupNameDesign,
  LocalizedSurveyTexts,
  SurveyEndRedirects,
  SurveyResponseHeaderConfig,
} from '@/shared/contracts/survey';
import type { InputType } from '@/types/input-type';
import type { MobileTableDisplayMode } from '@/types/mobile-table-display';
import type { ScaleSliderDirection } from '@/types/scale-slider';
import type { SurveyLocale } from '@/types/survey-locale';

// 타입 정의만 그대로 되내보낸다 — 정의는 각각 한 곳뿐이라 드리프트가 생길 수 없고,
// 소비자 대부분이 Question·QuestionGroup 과 같은 문장에서 함께 받는다.
// 질문 구조 옆에서 쓰이는 타입이라 import 를 한 자리에 두는 편이 읽기에 낫다.
// (얕은 모듈을 만드는 호환 재수출과는 다르다 — src/lib 잔류 기준 아래 재수출 원칙 참조)
// 같은 모듈의 런타임 값(MOBILE_TABLE_DISPLAY_MODES·INPUT_TYPES·isInputType)은 들이지
// 않는다 — 타입 모듈에 런타임 의존이 생기고, 실제 소비자(zod 스키마·DB 스키마)는 전부
// 어휘 SSOT 에서 직접 받는다.
export type { GroupNameDesign, SurveyResponseHeaderConfig };
export type { MobileTableDisplayMode } from '@/types/mobile-table-display';
export type { InputType } from '@/types/input-type';

export type QuestionType =
  | 'text'
  | 'textarea'
  | 'radio'
  | 'checkbox'
  | 'select'
  | 'multiselect'
  | 'ranking'
  | 'table'
  | 'notice';

// 옵션 그룹 블록 정렬 (radio/checkbox 전용)
export type OptionsAlign = 'left' | 'center' | 'right';

// 순위형 질문 설정
export interface RankingConfig {
  positions: number; // 매길 순위 개수 (1~10, 기본 3)
  allowDuplicateRanks?: boolean; // 중복 선택 허용 (기본 false)
  requireAllPositions?: boolean; // 모든 순위 입력 필수 (기본 false, required 와 별도)
  // 옵션 소스:
  // - 'manual' (기본): question.options 직접 입력
  // - 'table': 이 질문 자신의 tableRowsData 내 ranking_opt(rnk) 셀이 옵션 소스. 질문 안에 설명 테이블 내장 가능
  optionsSource?: 'manual' | 'table';
  // branchRule 판정 기준 순위 (기본 1 — 1순위로 선택된 옵션 기준으로 분기 평가).
  branchRankPosition?: number;
  // 1/2/3... 순위 드롭다운 배치 — getOptionsLayout 과 동일한 의미.
  // undefined/1 = 세로 1열(기본) / 0 = 가로(wrap) / N ≥ 2 = N열 그리드.
  // 일반 options 레이아웃(question.optionsColumns) 과 분리.
  positionsColumns?: number;
  // 응답 입력 방식 (질문 레벨 전용, 표 안 ranking 셀은 항상 드롭다운):
  // - undefined | 'dropdown' (기본): 순위마다 드롭다운
  // - 'click': 보기를 눌러 순위를 매김 (요약 칩 + 순위초기화). allowDuplicateRanks 와 배타 — 켜져 있으면 드롭다운
  inputMode?: 'dropdown' | 'click';
}

// 순위형 응답 단일 항목
export interface RankingAnswer {
  rank: number; // 1-based
  optionValue: string; // Case 1: 옵션 value / Case 2: ranking_opt 셀의 cellId / 기타: '__other__'
  /** @deprecated Phase 7. optionText 사용. '__other__' 매직값은 마이그레이션에서 실제 옵션 ID 로 변환됨. */
  otherText?: string;
  /** allowTextInput 옵션이 이 순위에 선택된 경우 사용자가 입력한 텍스트 */
  optionText?: string;
}

// 분기 동작 타입
export type BranchAction = 'goto' | 'end';

// 분기 규칙
export interface BranchRule {
  id: string;
  value: string; // 응답 값 (radio value, checkbox value, select value, table cell value 등)
  action: BranchAction;
  targetQuestionId?: string; // action이 'goto'일 때 이동할 질문 ID
  /**
   * action 이 'end' 일 때의 종료 결과.
   * 미지정은 'completed' 로 해석한다 — 기존 설문의 end 분기 동작을 그대로 보존하기 위함.
   * 'screened_out' 은 조사 대상 조건 불충족(부적격)을 뜻하며, 분모·분자 양쪽에서 제외된다.
   */
  endOutcome?: 'completed' | 'screened_out';
}

// 테이블 검증 규칙 타입
export type TableValidationType =
  | 'exclusive-check' // 특정 행만 체크된 경우 (예: "~만 있는 경우")
  | 'required-combination' // 특정 조합이 체크된 경우
  | 'any-of' // 여러 행 중 하나라도 체크된 경우
  | 'all-of' // 특정 행들이 모두 체크된 경우
  | 'none-of'; // 특정 행들이 모두 체크 안된 경우

// 테이블 검증 규칙
export interface TableValidationRule {
  id: string;
  type: TableValidationType;
  description?: string; // 규칙 설명
  conditions: {
    checkType: 'checkbox' | 'radio' | 'select' | 'input'; // 체크할 셀 타입
    rowIds: string[]; // 체크할 행 ID들
    cellColumnIndex?: number; // 체크할 열 인덱스 (선택사항, 없으면 모든 열 확인)
    expectedValues?: string[]; // 기대하는 값들 (select, radio, input용)
  };
  additionalConditions?: {
    cellColumnIndex: number; // 추가로 확인할 열 인덱스
    checkType: 'checkbox' | 'radio' | 'select' | 'input';
    rowIds?: string[]; // 특정 행만 확인 (없으면 메인 조건의 체크된 행 사용)
    expectedValues?: string[]; // 기대하는 값들
  };
  action: BranchAction;
  targetQuestionId?: string; // 기본 타겟 (targetQuestionMap이 없을 때 사용)
  targetQuestionMap?: Record<string, string>; // { "디지털 TV": "question-id-1", "UHD TV": "question-id-2" }
  /** action 이 'end' 일 때의 종료 결과. 미지정은 'completed'. BranchRule.endOutcome 과 같은 의미. */
  endOutcome?: 'completed' | 'screened_out';
  /** @deprecated 분기 규칙에서는 사용하지 않음. 입력 차단 메시지는 NumberFormat을 사용 */
  errorMessage?: string;
}

// ── 숫자 입력 표시 포맷·범위 설정 (단답형 숫자 모드 + 테이블 숫자 input 셀 공용) ──
// 콤마·환산 표시는 화면 전용이며 응답 저장값은 항상 raw 숫자 문자열이다.
export type NumberUnit =
  | 'one' // 일 (배수 1) — "기본"과 달리 환산 읽기를 표시한다 (만 미만 값은 정보가 없어 미표시)
  | 'thousand' // 천 (1e3)
  | 'tenThousand' // 만 (1e4)
  | 'million' // 백만 (1e6)
  | 'tenMillion' // 천만 (1e7)
  | 'hundredMillion' // 억 (1e8)
  | 'percent'; // % — 배수·환산 표시 없음. 빌더에서 max=100 프리셋

/**
 * 단답형·장문형 응답 품질 검사 설정 (questions.text_validation JSONB).
 * - minLength: 공백을 뺀 최소 글자 수. 양의 정수만 뜻이 있다.
 * - maxLength: 입력 상한(공백 포함, 표 input 셀의 inputMaxLength 와 같은 하드 캡 + 글자 수 표시).
 * - rejectMeaningless: 자음·모음·숫자만인 입력(ㅋㅋㅋ · 123124) 거부.
 */
export interface TextValidation {
  minLength?: number;
  maxLength?: number;
  rejectMeaningless?: boolean;
}

/**
 * 최대 선택 개수의 출처 (questions.max_selections_source JSONB).
 * "담당한 팀 수만큼만 고를 수 있다" 처럼 상한이 앞 문항 응답을 따라가는 경우에 쓴다.
 * 판정은 features/question-renderer/utils/dynamic-selection-limit 한 곳이다.
 */
export interface MaxSelectionsSource {
  questionId: string; // 숫자형 단답(text + inputType number) 문항
  unlimitedFrom?: number; // 참조값이 이 수 이상이면 제한 없음. 미지정 = 항상 참조값이 상한
}

export interface NumberFormat {
  thousandSeparator?: boolean; // 천단위 콤마 표시 (화면 전용)
  unit?: NumberUnit; // 미지정 = 기본 (배수 1, 환산 표시 없음)
  unitSuffix?: string; // 환산 읽기 끝에 붙는 단위 어절 (원, kg, t 등 자유 입력, 화면 전용)
  min?: number; // 미달 값은 "다음" 시점 검증 (빈 값은 검증 안 함)
  max?: number; // 초과 값은 타이핑 자체 차단
  decimalPlaces?: number; // undefined = 제한 없음, 0 = 정수만, N = 소수 N자리
  allowedValues?: number[]; // 지정 시 목록의 값 또는 그 값으로 완성 가능한 중간 입력만 허용
}

// 테이블 숫자 input 셀 비교 제약 (질문 레벨, table 타입 전용).
// tableValidationRules(분기 전용)와 별개 — 이쪽은 "다음"/제출 차단형 검증이다.
// 레거시(cellIds 합계 vs target 리터럴)에 leftExpr/targetExpr 를 optional 로 얹은
// 하위호환 확장 — 기존 저장 데이터는 필드 그대로 유효하다.
export interface SumConstraint {
  id: string;
  /**
   * 좌변 집계 방식 (leftExpr 없을 때). 미지정·'sum' = 선택 셀 값의 합계, 'count' = 선택한 칸 중
   * **입력된 칸 수**("10행 중 하나 이상 입력"). count 는 숫자 칸뿐 아니라 인터랙티브 셀 전부
   * (입력·라디오·체크박스·셀렉트·순위)를 대상으로 하고, 합계와 달리 대상이 전부 비어 있어도·표를
   * 건드리지 않았어도 검사한다. leftExpr·targetExpr·tolerance 는 쓰지 않는다 (CONTEXT.md "입력된 칸 수").
   */
  aggregate?: 'sum' | 'count';
  cellIds: string[]; // leftExpr 없을 때 좌변 = 선택 셀 합계(또는 입력된 칸 수). 존재하지 않는 id는 평가 시 무시
  leftExpr?: CalcExpr; // 있으면 좌변 = 이 수식 (cellIds 무시)
  operator: 'eq' | 'ne' | 'gte' | 'lte' | 'gt' | 'lt'; // 같음/다름/이상/이하/초과/미만
  target: number; // targetExpr 없을 때 우변 리터럴. 기본 100
  targetExpr?: CalcExpr; // 있으면 우변 = 이 수식 (셀/질문응답/attrs/LUT/복합)
  tolerance?: number; // eq/ne 전용 절대 오차. 기본 0 — 부등호 연산자는 무시
  errorMessage?: string; // 미지정 시 자동 생성 메시지 사용
  /**
   * 행 반복 벌마다 — 1벌(틀) 칸으로 만든 제약을 1벌과 적기 시작한 벌마다 복제해 검사한다
   * (`resolveBundleSumConstraints`). 참조하는 칸(cellIds·수식의 같은 질문 셀 참조·적용 조건 컨트롤러)이
   * 전부 블록 안일 때만 쓴다 — 묶음마다 그 묶음의 칸으로 옮긴다.
   */
  perRepeatBundle?: boolean;
  /**
   * 경고만 — 걸려도 「다음」을 막지 않고 표 아래 노란 안내만 띄운다(「단위를 확인해 주세요」).
   * 판정은 차단과 같은 평가기, 목록은 `collectTableSoftWarnings`(numeric-validation). 없으면 차단.
   */
  severity?: 'warn';
  /** 적용 조건 — 같은 표 칸 조건(게이팅과 같은 모양). 충족할 때만 이 제약을 검사한다(경고·차단 공용). */
  when?: CellEnableCondition;
  /**
   * 다른 문항 적용 조건 — 문항 표시 조건과 같은 모양·같은 평가기. 충족할 때만 검사한다(경고·차단 공용).
   * 평가 재료(응답 전체)가 없으면 검사하지 않는다(막지 않는 쪽).
   */
  whenQuestion?: QuestionConditionGroup;
  /** 칸 수 모드(`aggregate: 'count'`)에서 채운 칸 대신 이 값을 고른 칸만 센다(선택값 정본 해석기). */
  countValues?: string[];
  /**
   * 행 반복 묶음 가로지르기 — 1벌 칸을 1벌 + 적기 시작한 벌의 같은 자리 칸으로 넓혀 **한 제약**으로 검사한다
   * (「2025를 고른 줄 수 = 0」). `perRepeatBundle` 과 배타, 수식·`when` 과 같이 쓰지 않는다.
   */
  acrossRepeatBundles?: boolean;
}

// 질문 표시 조건 논리 타입
export type ConditionLogicType = 'AND' | 'OR' | 'NOT';

// 분기 조건 좌변 — 단일 셀 또는 1단계 binop (L5 폭증 방지)
export type CellRef = { kind: 'cell'; questionId: string; cellId: string };

export type LeftOperand =
  | CellRef
  | {
      kind: 'binop';
      op: '+' | '-' | '*' | '/';
      left: CellRef;
      right: CellRef | { kind: 'literal'; value: number };
    };

// 분기 조건 우변 — literal (기존 L2) 또는 LUT 룩업 (신규 L4)
export type RightOperand =
  | { kind: 'literal'; value: number }
  | {
      kind: 'lookup';
      surveyLookupId: string;
      keyMapping: Array<{ lutKey: string; attrsKey: string }>;
      // LUT 가 다중 값 컬럼을 가질 수 있으므로 비교 시점에 어느 값 컬럼을 쓸지 명시.
      // 빈 문자열이면 평가 시 lookup-value-missing 으로 fail-safe SHOW.
      valueColumn: string;
    };

// 분기 조건 숫자 비교
export interface NumericComparison {
  operator: '==' | '!=' | '>' | '<' | '>=' | '<=';
  // 하위 호환: 기존 데이터는 left 가 없고 comparand 만 있음.
  // 평가 시 left undefined 면 "현재 평가 중인 cellValue" 를 좌변으로 본다.
  left?: LeftOperand;
  // 하위 호환: 기존 데이터는 comparand 사용. 새 데이터는 right 사용.
  comparand?: { kind: 'literal'; value: number };
  right?: RightOperand;
}

// 설문에 복사된 LUT 사본 (snapshot 시점 freeze)
// LUT 자체는 키/값 구분 없이 columns + rows 만 보유. 어떤 컬럼이 키이고 어떤 컬럼이
// 비교 값인지는 조건 에디터(RightOperand.lookup)에서 결정한다.
/**
 * 표 입력 칸 「목록에서 찾기」 설정 (TableCell.lookupSearch).
 * fills 의 cellId 는 같은 표의 입력 칸이다 — 셀 id 를 새로 발번하는 경로는 remapCellRefs 가 옮긴다.
 */
export interface CellLookupSearch {
  /** 설문 참조표 id (SurveyLookup.id) */
  lookupId: string;
  /** 후보로 보이고 이 칸에 들어갈 열 */
  labelColumn: string;
  /** 고르면 함께 채울 칸 — 참조표 열 → 같은 표의 입력 칸 */
  fills?: CellLookupFill[];
}

export interface CellLookupFill {
  column: string;
  cellId: string;
}

export interface SurveyLookup {
  id: string; // nanoid
  name: string;
  sourceSavedLookupId?: string;
  columns: string[];
  rows: Array<Record<string, string | number>>;
}

// 보관함 LUT
export interface SavedLookup {
  id: string;
  name: string;
  description?: string;
  category: string;
  tags: string[];
  columns: string[];
  rows: Array<Record<string, string | number>>;
  usageCount: number;
  isPreset: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// expression 조건 모드 — operand 재귀 union
export type ExpressionOperand =
  | { kind: 'literal'; value: number | string }
  | { kind: 'cell'; questionId: string; cellId: string }
  | { kind: 'question'; questionId: string }
  | {
      kind: 'lookup';
      surveyLookupId: string;
      keyMapping: Array<{ lutKey: string; attrsKey: string }>;
      valueColumn: string;
    }
  | { kind: 'attr'; attrsKey: string }
  | {
      kind: 'binop';
      op: '+' | '-' | '*' | '/';
      left: ExpressionOperand;
      right: ExpressionOperand;
    };

export interface ExpressionComparison {
  left: ExpressionOperand;
  op: '==' | '!=' | '>' | '<' | '>=' | '<=';
  right: ExpressionOperand;
}

export type ExpressionClause =
  | { kind: 'comparison'; comparison: ExpressionComparison }
  | { kind: 'group'; group: ExpressionConditionConfig };

export interface ExpressionConditionConfig {
  clauses: ExpressionClause[];
  joinOps: Array<'AND' | 'OR'>;
}

// 질문 표시 조건
export interface QuestionCondition {
  id: string;
  name?: string; // 조건 이름 (선택사항)
  sourceQuestionId: string; // 조건을 확인할 질문 ID
  conditionType: 'value-match' | 'table-cell-check' | 'expression' | 'custom'; // 조건 타입
  // conditionType === 'expression' 일 때만 사용
  expressionConfig?: ExpressionConditionConfig;
  // value-match: 특정 값과 일치하는지 확인 (radio, select 등)
  requiredValues?: string[]; // 필요한 값들
  // table-cell-check: 테이블의 특정 셀이 체크되었는지 확인
  tableConditions?: {
    rowIds: string[]; // 체크 확인할 행 ID들
    cellColumnIndex?: number; // 체크할 열 인덱스
    checkType: 'any' | 'all' | 'none'; // any: 하나라도, all: 모두, none: 모두 아님
    expectedValues?: string[]; // 기대하는 값들 (checkbox, radio, select 옵션의 value)
    numericComparison?: NumericComparison; // 신규
  };
  additionalConditions?: {
    cellColumnIndex: number; // 추가로 확인할 열 인덱스
    checkType: 'checkbox' | 'radio' | 'select' | 'input';
    rowIds?: string[]; // 특정 행만 확인 (없으면 메인 조건의 체크된 행 사용)
    expectedValues?: string[]; // 기대하는 값들
    numericComparison?: NumericComparison; // 신규
  };
  logicType: ConditionLogicType; // 여러 조건 결합 시
  enabled?: boolean; // 조건 활성화 여부 (기본값: true)
}

// 질문 표시 조건 그룹 (여러 조건 조합)
export interface QuestionConditionGroup {
  conditions: QuestionCondition[];
  logicType: ConditionLogicType; // 조건들을 AND/OR로 결합
}

export interface QuestionOption {
  id: string;
  label: string;
  value: string;
  textBold?: boolean;
  backgroundColor?: string;
  textColor?: string;
  optionCode?: string; // 엑셀 내보내기용 옵션 코드 (예: "1", "01")
  spssNumericCode?: number; // SPSS 숫자코드 (옵션 생성 시 할당, 순서 변경해도 유지)
  isCustomOptionCode?: boolean; // 사용자가 수동 편집한 옵션코드인지 여부
  // 테이블-소스 choice 옵션(choice_opt 셀)에서 전달되는 셀 엑셀라벨. raw export 헤더 행2에 우선 사용.
  exportLabel?: string;
  /**
   * 선택 시 사이드카 텍스트 입력 받기.
   * 빌더의 "+ 텍스트 옵션 추가" 버튼으로 생성된 옵션은 true.
   * SPSS export 시 `{questionVar}_{변수번호}_text` 라는 STRING 변수가 자동 생성됨.
   */
  allowTextInput?: boolean;
  /** 주관식 입력칸 placeholder 텍스트. 비어있으면 응답/테스트 모드에서 '상세 기재' 기본값 사용. */
  textInputPlaceholder?: string;
  /**
   * 내용 선택 입력 — 켜면 이 보기를 고르고 글자를 비워도 필수 검증에 걸리지 않는다(기본은 꺼짐:
   * 필수 문항에서 고른 상세 기재 보기는 글자가 있어야 넘어간다). `allowTextInput` 이 켜진 보기에서만 뜻이 있다.
   * 판정은 survey-response/lib/required-option-text-validation 하나. 빌더 편집 화면은 없다(스크립트로 적는다).
   */
  textInputOptional?: boolean;
  /** 사이드카 텍스트 입력 모드 — 'number' 면 숫자만 (입력 셀과 같은 타이핑 규칙) */
  textInputType?: InputType;
  /** textInputType='number' 전용 표시·범위 형식 (입력 셀·단답형과 같은 NumberFormat) */
  textInputNumberFormat?: NumberFormat;
  /**
   * 단독 선택 보기 (CONTEXT.md) — 체크박스 문항에서 이것을 고르면 나머지가 풀리고, 다른 보기를
   * 고르면 이것이 풀린다. 「없음 · 해당 없음 · 모름」류. 라디오에서는 의미 없어 빌더가 노출하지 않는다.
   */
  exclusiveChoice?: boolean;
  /**
   * 평균에서 제외 (CONTEXT.md 「척도 평균」) — 「모름」·「해당 없음」처럼 척도 밖인 보기. 이 보기를 고른 응답은
   * 척도 평균의 평균·응답수에서 빠진다. 문항의 scaleMeanEnabled 가 꺼져 있으면 의미 없다.
   */
  excludeFromMean?: boolean;
  /**
   * 언어 보기 (CONTEXT.md 「언어 문항」) — radio 문항의 보기에 붙으면 그 문항이 언어 문항이 되고,
   * 응답자가 이 보기를 고르면 현재 언어가 이 값이 된다. 다른 유형의 보기에서는 의미 없다.
   */
  locale?: SurveyLocale;
  /** @deprecated Phase 7 cleanup 에서 제거. allowTextInput 사용. */
  hasOther?: boolean;
  // 조건부 분기
  branchRule?: BranchRule;
  /** 응답 인용 문구. 이 항목이 선택되면 이 문구가 인용에 합류한다. 비우면 수집 제외. */
  answerQuoteText?: string;
  /**
   * 보기 표시 조건 — **표 문항 select 셀의 보기 전용**. 같은 표의 컨트롤러 칸 값이 조건을 만족할 때만
   * 드롭다운 목록에 나온다(유가공업 문3: 설비구분 → 주요 설비명). 칸 게이팅(`TableCell.enabledWhen`)과
   * 같은 조건 모델·평가기를 쓰고, 고른 보기가 거짓이 되면 값을 지운다(화면·저장 경계 모두).
   * 미지정 = 늘 보인다. 판정은 `lib/survey/cell-gating` 의 `hiddenSelectOptionValues`.
   */
  enabledWhen?: CellEnableCondition;
}

// 셀 수식 트리 — 계산 셀(표시)과 숫자 input 셀(검증)이 공유한다.
// 그룹 = 연산자 1개 + 항 N개. 연산자를 섞으려면 그룹을 중첩한다 (우선순위 모호성 원천 차단).
// lookup variant 는 분기 RightOperand.lookup 과 동일한 3필드 (evaluate-lookup 재사용).
export type CalcExpr =
  | { kind: 'literal'; value: number }
  | { kind: 'cell'; questionId?: string; cellId: string } // questionId 생략 = 같은 질문
  | { kind: 'question'; questionId: string } // 숫자형 단답(text + inputType number)
  | {
      kind: 'lookup';
      surveyLookupId: string;
      keyMapping: Array<{ lutKey: string; attrsKey: string }>;
      valueColumn: string;
    }
  | { kind: 'attr'; attrsKey: string } // 컨택 attrs 값 (숫자 해석). 키 미설정은 빈 항, 런타임 미해결은 무효 전파
  | { kind: 'agg'; fn: 'sum' | 'avg'; items: CalcExpr[] }
  | { kind: 'group'; op: '+' | '-' | '*' | '/'; terms: CalcExpr[] };

// 계산 셀 표시값 비교 검증 — 계산 결과가 기준 수식(이전 질문 응답·컨택 attrs·LUT 등)을
// 만족하지 않으면 다음/제출을 차단한다. 셀 필드라 tableRowsData 에 실려 저장된다.
export interface CalcCellValidation {
  operator: SumConstraint['operator']; // 같음/다름/이상/이하/초과/미만
  target: CalcExpr; // 기준값 수식
  tolerance?: number; // eq/ne 전용 절대 오차. 기본 0
  errorMessage?: string; // 미지정 시 연산자별 기본 문구
}

// 셀 활성 조건(게이팅) — 같은 표 컨트롤러 셀 값에 따라 대상 셀의 입력 가능 여부를 제어한다.
// 잎 조건 = 컨트롤러 셀 하나 + 판정 하나.
export type CellEnableLeafCondition =
  | { kind: 'option'; controllerCellId: string; values: string[] }
  | { kind: 'filled'; controllerCellId: string }
  /**
   * 보기 옵션(choice_opt) 셀이 선택되면 활성 — 보기 소스 표 전용. 컨트롤러 값은 셀이 아니라
   * 문항 응답(선택된 보기 id 집합)에 있으므로 평가기에 그 집합을 따로 넘긴다.
   */
  | { kind: 'choice-selected'; controllerCellId: string }
  | {
      kind: 'numeric';
      controllerCellId: string;
      op: '>' | '>=' | '<' | '<=' | '==' | '!=';
      value: number;
    };

/**
 * 조건 묶음 — 연산자 1개 + 조건 N개. 연산자를 섞으려면 묶음을 중첩한다(계산 셀 수식 CalcExpr 의
 * group 과 같은 모델 — 우선순위 모호성이 구조적으로 생기지 않는다). 연산자 어휘와 뜻은 문항
 * 표시조건과 같다: AND 모두 충족 · OR 하나라도 충족 · NOT 하나도 충족하지 않음(NOR).
 * 조건이 0개인 묶음은 "조건 없음" = 충족이다(표시조건의 빈 그룹 규칙과 동일, 빌더가 경고).
 * 트리 순회는 `@/utils/cell-gate-tree` 하나로 한다 — 컨트롤러가 하나라고 가정하지 말 것.
 */
export interface CellEnableGroupCondition {
  kind: 'group';
  op: ConditionLogicType;
  terms: CellEnableCondition[];
}

export type CellEnableCondition = CellEnableLeafCondition | CellEnableGroupCondition;

export interface TableCell {
  id: string;
  textBold?: boolean;
  /**
   * 첫 줄만 굵게 — "제목 한 줄 + 설명 여러 줄" 칸용. `textBold`(셀 전체)와 배타이며
   * 빌더가 한쪽만 켜지도록 3지선다로 낸다. 저장값은 여전히 평문이라 내보내기·SPSS
   * 라벨·토큰 치환은 무변경이다.
   */
  boldFirstLine?: boolean;
  backgroundColor?: string;
  textColor?: string;
  cellCode?: string; // ✨ 셀 코드 (예: "Q4-1_r1_c1") — 자동생성 또는 수동 입력
  isCustomCellCode?: boolean; // 사용자가 수동 편집한 셀코드인지 여부
  exportLabel?: string; // ✨ 엑셀 열 이름 (예: "가구TV보유_TV종류_UHD")
  isCustomExportLabel?: boolean; // 사용자가 수동 편집한 라벨인지 여부
  /**
   * 오른쪽 세로선 숨김 — 응답 화면·미리보기에서 이 셀과 다음 셀이 한 칸처럼 이어져 보인다
   * (년 칸 | 월 칸 처럼 입력칸 둘을 나란히 둘 때). 빌더 편집 격자는 셀 경계를 보여야 해서 그대로 그린다.
   */
  hideRightBorder?: boolean;
  /**
   * 상세 기재 입력칸을 표 아래에 — 체크박스·라디오·선택 칸의 「기타」 입력칸을 좁은 칸 안이 아니라
   * 표 아래 한 줄(열 제목 · 행 제목 라벨 + 입력칸)로 그린다. 격자 표(데스크톱·모바일 원본 표)에서만
   * 옮기고, 모바일 카드는 칸이 넓어 그대로 칸 안에 둔다. 값이 사는 자리(`__optTexts__`)는 같다.
   * 테이블 유형 문항 전용 — 판정은 question-renderer/utils/option-text-below-table.
   */
  optionTextBelowTable?: boolean;
  // 이 보기 셀이 속한 옵션 그룹 (ChoiceGroup.id). 없으면 그룹 미소속.
  choiceGroupId?: string;
  /**
   * 단독 선택 보기 (choice_opt 셀, 체크박스 그룹 전용 — CONTEXT.md). 범위는 이 셀이 속한 그룹이다.
   * QuestionOption.exclusiveChoice 와 같은 규칙(`features/question-renderer/utils/exclusive-choice.ts`)을 탄다.
   */
  exclusiveChoice?: boolean;
  /**
   * 단독 선택 보기의 범위 — 미지정·'group' 이면 속한 그룹만, 'table' 이면 이 표의 모든 그룹.
   * 「없음」 열이 하나뿐인 표에서 한 번에 두 열을 비울 때 쓴다. 표 전체면 필수 판정도 표의 그룹
   * 전부를 충족한 것으로 본다(다른 그룹이 비어 있어도 「다음」이 막히지 않는다).
   */
  exclusiveScope?: 'group' | 'table';
  /**
   * 따라 선택 (CONTEXT.md) — 이 보기 칸(choice_opt, 체크박스 그룹)을 고르면 함께 골라질 같은 표의 보기 칸 id.
   * 한 방향이고 고를 때만 따라간다. 자격·사슬 판정은 `features/question-renderer/utils/implied-selection.ts` 하나다.
   * 테이블 유형 문항 전용.
   */
  impliedCellIds?: string[];
  /**
   * 평균에서 제외 (CONTEXT.md 「척도 평균」) — 보기 칸(choice_opt)이나 행렬 척도의 radio 칸이 「모름」처럼
   * 척도 밖일 때. 이 칸을 고른 응답은 척도 평균의 평균·응답수에서 빠진다.
   */
  excludeFromMean?: boolean;
  // SPSS 변수 타입 / 측정 수준 (셀 단위)
  spssVarType?: 'Numeric' | 'String' | 'Date' | 'DateTime';
  spssMeasure?: 'Nominal' | 'Ordinal' | 'Continuous';
  // SPSS 숫자코드 (ranking_opt 셀이 Case 2 옵션 소스로 쓰일 때 사용. 비어있으면 1-based 인덱스 자동)
  spssNumericCode?: number;
  /**
   * 보기 칸(choice_opt)의 변수번호 — 일반 보기의 optionCode 와 같은 자리(`D2_1_opt01`, `D2_1_opt04_text`).
   * 비우면 종전대로 순번이다. 빌더 편집 폼에는 아직 칸이 없다(스크립트로만 적는다).
   */
  optionCode?: string;
  content: string;
  /**
   * 셀 본문의 서식본(HTML) — 글자 일부에 색·굵게를 준 경우에만 채운다. `content` 는 여전히
   * 같은 글의 **평문**이라 내보내기·SPSS 라벨·보기 라벨·행 높이 측정·행 라벨 비교는 무변경이고,
   * 화면 표시(CellText)만 이 서식본을 우선한다. 서식이 없으면 키를 두지 않는다.
   * 허용 마크는 굵게(strong)·글자색(span style=color)뿐이고, 문단은 `content` 의 줄바꿈과 1:1 이다.
   */
  contentHtml?: string;
  imageUrl?: string;
  videoUrl?: string;
  type:
    | 'text'
    | 'image'
    | 'video'
    | 'checkbox'
    | 'radio'
    | 'select'
    | 'input'
    | 'ranking' // Case 3: 셀 내부 랭킹 (셀별 옵션 + 순위 드롭다운 N개)
    | 'ranking_opt' // Case 2: 이 셀이 질문 레벨 ranking 의 옵션 소스로 사용됨
    | 'choice_opt' // Case A: 이 셀이 질문 레벨 radio/checkbox 의 옵션 소스로 사용됨
    | 'calc'; // 수식 기반 읽기 전용 계산 셀
  // 체크박스/라디오 버튼 관련 속성
  checkboxOptions?: CheckboxOption[];
  radioOptions?: RadioOption[];
  radioGroupName?: string; // 라디오 버튼 그룹명
  // select 관련 속성
  selectOptions?: QuestionOption[];
  allowOtherOption?: boolean; // 기타 옵션 허용 여부 (ranking 셀에서도 재사용)
  // 셀 내부 옵션 리스트 배치 (radio/checkbox/ranking 셀 공통)
  // undefined/1 = 세로 1열(기본) / 0 = 가로 한 줄(wrap) / N ≥ 2 = N열 그리드
  optionsColumns?: number;
  // 모바일 카드에서의 옵션 배치 명시 override — 미지정이면 라벨 길이 휴리스틱
  mobileOptionsColumns?: number;
  // input 관련 속성
  placeholder?: string; // 단문형 입력 필드 placeholder
  inputMaxLength?: number; // 단문형 입력 필드 최대 길이
  /**
   * 여러 줄 입력 높이(줄 수). 미지정·1 이면 한 줄 `<input>`, 2 이상이면 `<textarea>`.
   *
   * 새 셀 타입을 만들지 않고 `input` 셀의 옵션으로 둔다 — 값 저장 형태(문자열)·필수 검증·
   * 내보내기 변수·게이팅·PII 암호화·placeholder 가 전부 같고, 다른 건 그리는 높이뿐이다.
   * 숫자 모드·입력 형식과는 배타다(전화번호에 줄바꿈이 들어갈 자리가 없다).
   */
  inputRows?: number;
  /**
   * 입력한 만큼 여러 줄 입력칸의 높이를 늘린다. 켜면 줄 수가 1 이어도 여러 줄 칸으로 그리고,
   * `inputRows` 는 최소 높이가 된다. 기존 여러 줄 칸의 고정 높이를 지키려고 켠 셀에만 적용한다.
   * 숫자 모드·입력 형식과는 배타다(`inputRows` 와 같은 규칙).
   */
  inputAutoGrow?: boolean;
  /**
   * 입력칸 너비(px). 미지정이면 셀 폭 전체. 지정하면 그 너비로 고정되고 셀의 가로 정렬을 따르며,
   * 오른쪽 단위 글자(년·월)가 입력칸 바로 뒤에 붙는다. 모바일 카드는 무시하고 폭 전체를 쓴다.
   */
  inputWidth?: number;
  /**
   * 목록에서 찾기 — 응답자가 글자를 치면 설문 참조표(LUT)의 행을 후보로 띄우고, 고르면 이 칸에
   * 표시 열 값을, 같은 표의 다른 입력 칸에 지정한 열 값을 채운다(기업명 → 법인번호·사업자번호).
   * 평문 한 줄 입력 칸 전용이고 목록에 없는 값도 직접 적을 수 있다. 판정은
   * features/question-renderer/utils/lookup-search.
   */
  lookupSearch?: CellLookupSearch;
  // input 셀 prefill 템플릿 — {{attrs_key}} 포함 가능
  defaultValueTemplate?: string;
  /**
   * prefill 값을 응답자가 고칠 수 있게 둔다. 켜면 명단 값은 잠금 값이 아니라 **처음 한 번 깔리는
   * 초기값**이다 — 칸은 평범한 입력칸이라 형식·품질 검사를 받고, 응답자가 고치거나 지운 값이 남는다.
   * 미지정이면 종전대로 명단 값으로 잠근다. 표 input 셀 전용(단답형 문항에는 없다).
   */
  prefillEditable?: boolean;
  /**
   * 고친 경우만 따로 내보내기 — 고칠 수 있는 프리필 칸에서 응답자가 명단 값과 다르게 낸 경우에만 채워지는
   * `<변수>_upd` 열을 내보내기에 더한다(웹 버전의 「수정 전화번호」). 판정은 응답 확정 때 사이드카
   * `__prefillEdits__`(`utils/prefill-edits-sidecar`)에 적는다. `prefillEditable` 과 템플릿이 있을 때만 의미가 있다.
   */
  exportPrefillEdit?: boolean;
  // input 셀 입력 모드 — 'number' 면 응답자가 숫자만 입력 가능. 미지정/'text' 면 기존 자유 입력.
  inputType?: InputType;
  // input 셀 개인정보 암호화 — 이 셀의 응답값을 encryptPii 암호문으로 저장 (질문 단위
  // piiEncrypted 와 같은 규칙, ADR-0012). 저장 경로는 스냅샷 ∪ 라이브 셀 플래그 합집합.
  piiEncrypted?: boolean;
  // 숫자 input 셀(inputType==='number')의 초기 prefill 값. 정의되어 있으면 응답자 첫 진입 시
  // 자동으로 이 값이 입력란에 채워져 저장됨. 응답자가 backspace 로 지우면 빈 응답으로 저장 가능 (자동 재채움 X).
  emptyDefault?: number;
  // 숫자 input 셀 표시 포맷·범위 (inputType==='number' 일 때만 의미)
  numberFormat?: NumberFormat;
  // input 셀 응답 품질 검사 — 단답형 문항의 textValidation 과 같은 규칙(평문 모드 전용, features/question-renderer/utils/text-quality)
  textValidation?: TextValidation | null;
  // input 셀 필수 여부 — 지정 셀이 채워져야 "다음" 통과. 테이블 미접촉(전 셀 빈 값) 시 스킵
  required?: boolean;
  // 필수 셀 미응답 안내 문구 — 미지정 시 기본 문구 사용
  requiredMessage?: string;
  // 체크박스 선택 개수 제한 (체크박스 타입 셀 전용)
  minSelections?: number; // 최소 선택 개수
  maxSelections?: number; // 최대 선택 개수
  // 순위형 셀 (type='ranking') — 셀 자체가 독립 랭킹 질문
  rankingConfig?: RankingConfig;
  rankingOptions?: QuestionOption[]; // 셀별 옵션 리스트
  // SPSS 변수명 접미사 템플릿 (기본 '_rk{k}').
  // {k} 는 rank 번호(1-based)로 치환. 예: '_rk{k}' → _rk1/_rk2, '_rnk{k}' → _rnk1/_rnk2
  // SPSS 변수명은 대소문자 미구분이므로 소문자 권장.
  rankSuffixPattern?: string;
  // 각 순위별 SPSS 변수명 수동 오버라이드 (배열 index = rank-1).
  // 특정 항목이 비어있으면 rankSuffixPattern 기반 자동 생성으로 폴백.
  rankVarNames?: string[];
  // ranking_opt 셀 (type='ranking_opt') — Case 2 의 옵션 소스로 쓰일 때의 라벨
  // 이미지/비디오 셀이면 필수, 텍스트 셀이면 비워두고 content 평문을 자동 사용
  rankingLabel?: string;
  // ranking_opt 셀 전용: 이 셀을 랭킹 질문의 "기타 (직접 입력)" 엔트리로 사용.
  // 선택 시 RankingAnswer.optionValue='__other__' + otherText 자유입력 저장.
  // 질문 당 최대 1개.
  isOtherRankingCell?: boolean;
  // choice_opt 셀 (type='choice_opt') — Case A radio/checkbox 옵션 소스
  // 옵션 라벨. 선택 열 셀은 보통 content 가 비어 있어(라벨은 다른 열) 명시적으로 지정.
  choiceLabel?: string;
  // 이 옵션 선택 시 분기. (resolveChoiceOptions 가 QuestionOption.branchRule 로 전달)
  branchRule?: BranchRule;
  // 선택 시 사이드카 텍스트 입력 (radio/checkbox 옵션과 동일 의미). __optTexts__ 로 저장됨.
  allowTextInput?: boolean;
  textInputPlaceholder?: string;
  /** 내용 선택 입력 — 보기(QuestionOption.textInputOptional)와 같은 뜻. choice_opt·ranking_opt 칸에 적는다. */
  textInputOptional?: boolean;
  /** 사이드카 텍스트 입력 모드 — 'number' 면 숫자만 (입력 셀과 같은 타이핑 규칙) */
  textInputType?: InputType;
  /** textInputType='number' 전용 표시·범위 형식 (입력 셀·단답형과 같은 NumberFormat) */
  textInputNumberFormat?: NumberFormat;
  // 셀 병합 관련 속성
  rowspan?: number; // 행 병합 (세로)
  colspan?: number; // 열 병합 (가로)
  isHidden?: boolean; // rowspan/colspan으로 인해 숨겨진 셀인지 여부
  // 셀 컨텐츠 정렬 관련 속성
  horizontalAlign?: 'left' | 'center' | 'right'; // 가로 정렬 (기본값: left)
  verticalAlign?: 'top' | 'middle' | 'bottom'; // 세로 정렬 (기본값: top)
  // 셀 텍스트(content) 위치 — input/checkbox/radio/select/ranking 셀에서 텍스트와 입력 영역의 상대 위치
  // 기본값(undefined)은 'top' 과 동일 — 기존 동작 유지
  textPosition?: 'top' | 'bottom' | 'left' | 'right';
  // 입력값 자체의 가로 정렬 — input 셀의 입력 텍스트, calc 셀의 계산값 표시에 적용.
  // 셀 블록 정렬인 horizontalAlign 과 별개다: horizontalAlign 은 셀 안 콘텐츠 덩어리의 위치이고
  // 이 필드는 입력/값 텍스트가 칸 안에서 어느 쪽부터 채워지는지를 정한다.
  // 미지정이면 horizontalAlign 상속(기존 동작) — 숫자는 오른쪽 정렬이 자릿수 비교에 유리하다.
  inputTextAlign?: 'left' | 'center' | 'right';
  // 모바일 카드 표시 설정.
  // - text/image/video 표시 셀: 미지정 = hidden, header/inline/collapsed 로 콘텐츠 노출 방식 지정.
  // - input/radio/checkbox/select/ranking 계열 인터랙티브 셀: hidden 이면 모바일 엑셀라벨만 숨김.
  //   미지정 또는 inline/collapsed/header 는 라벨 표시로 취급하며, 입력 컨트롤은 항상 렌더된다.
  //   'legend' 는 text 셀 전용 — 셀 내용이 이 표의 "모든" 응답 카드 상단에 한 행
  //   (양끝 정렬) 범례로 표시된다. 스케일 표의 앵커 라벨(전혀/매우 등)용.
  mobileDisplay?: 'hidden' | 'header' | 'inline' | 'collapsed' | 'legend';
  // 모바일 카드/드릴다운에서 입력 컨트롤 위에 표시할 제목. 입력 셀 계열 전용.
  // 비어 있으면 exportLabel(엑셀 라벨) → 열 제목 순으로 폴백한다.
  // 순수 표시용 — SPSS/엑셀 export 라벨에는 관여하지 않는다.
  mobileLabel?: string;
  /**
   * 보기 소스 표의 text 셀 전용 — 같은 행 보기 중 상세 기재가 켜지고 **선택된** 것의 입력칸을
   * 표 아래 스택 대신 이 셀 안에 가로로 나란히 그린다(하나면 100%, 둘이면 50:50). 아무것도
   * 안 골랐으면 셀 텍스트를 그대로 보여준다. 값 저장은 여전히 `__optTexts__` 사이드카라
   * 데이터·검증·내보내기 무변경. 모바일 카드는 카드 아래 스택 그대로다.
   */
  optionTextSlot?: boolean;
  /**
   * 보기 소스 표의 보기 칸(choice_opt) 전용 — 이 보기를 골랐을 때 상세 기재 입력칸을 표 아래 스택이
   * 아니라 **이 칸 안, 라벨 오른쪽 같은 줄**에 그린다(「☑ ⑩ 기타 [직접 기입]」). 두 칸을 합친 넓은
   * 「기타」 칸용이고 기본은 꺼짐. 데스크톱 격자 전용 — 모바일은 종전대로 보기 아래다. 값이 사는
   * 자리(`__optTexts__`)는 같아 검증·내보내기 무변경. 빌더 편집 화면은 없다(스크립트로 적는다).
   * 판정은 question-renderer/utils/option-text-in-cell.
   */
  optionTextInCell?: boolean;
  /**
   * 제목 아래 입력칸 — input 셀 전용. 모바일 「행별 원본」·「행별 척도」에서 이 칸이 그 줄 조각의 유일한 응답
   * 칸이면 원본 표 조각(가로로 미는 표)을 그리지 않고 행 제목 바로 아래에 화면 폭으로 그린다(척도 표 맨 아래
   * 서술형 줄). 조각에 다른 응답 칸이 남는 줄에서는 읽지 않는다. 기본 꺼짐, 빌더 화면 없이 스크립트로 적는다.
   * 판정은 question-renderer/utils/mobile-row-wise-original.
   */
  mobileBelowRowTitle?: boolean;
  /**
   * 중복 불가 묶음 이름 (선택 칸 전용). 같은 이름의 선택 칸끼리는 같은 보기를 두 번 고를 수 없다 —
   * 다른 칸이 고른 보기는 목록에 비활성으로 남고, 이미 들어온 중복은 차단형 검증이 막는다.
   * 열·행 배치와 무관하게 이름만으로 묶는다 (CONTEXT.md "중복 불가 묶음").
   */
  distinctGroup?: string;
  // 런타임 전용: 셀렉터 경계에서 분리된 continuation 셀 마커
  _isContinuation?: boolean;
  // 런타임 전용: 이 세로 병합 칸이 표 안에 끼운 버튼 줄(행 차례로 열기)을 가로질러 덮는 줄 수.
  // 격자 배치에만 쓰고 의미상 rowspan(접근성·모바일 투영)은 건드리지 않는다.
  _gridRowSpanExtra?: number;
  /**
   * 응답 인용 사용 여부. 그 자체가 질문 노릇을 하는 셀
   * (radio/checkbox/select/input/ranking)에서만 의미가 있다.
   */
  answerQuoteEnabled?: boolean;
  /** 응답 인용 토큰 이름. 다른 질문 본문에서 {{{이 값}}} 으로 참조한다. */
  answerQuoteName?: string;
  /**
   * 응답 인용 문구. choice_opt/ranking_opt 셀은 "선택되면 수집, 비우면 제외",
   * input 셀은 "값이 있으면 수집, 비우면 입력값 그대로" 로 해석된다.
   */
  answerQuoteText?: string;
  // 수식 (type='calc' 표시 셀 / type='input' && inputType='number' 검증 셀 공용)
  formula?: CalcExpr;
  // 검증 모드 절대 오차 허용. 기본 0 = 정확 일치
  formulaTolerance?: number;
  // 검증 실패 메시지 커스텀. 미지정 시 기본 문구 (계산값 미노출)
  formulaErrorMessage?: string;
  // 계산 셀(type='calc') 전용 — 표시된 계산값의 비교 검증. input 셀 검증(formula 3필드)과 별개.
  calcValidation?: CalcCellValidation;
  // 셀 활성 조건 (게이팅) — 같은 행 컨트롤러 셀 값에 따라 이 input 셀의 입력 가능 여부 제어.
  // 미지정 = 항상 활성. 컨트롤러 미응답 = 미충족 = 비활성. 스펙 docs/superpowers/specs/2026-08-05-cell-gating-design.md
  enabledWhen?: CellEnableCondition;
  // 활성 상태일 때 필수. 게이팅 셀에서 기존 required 는 이 필드와 같은 의미로 수렴한다
  // — 검증은 (required || requiredWhenEnabled) && 활성 하나다.
  requiredWhenEnabled?: boolean;
}

export interface CheckboxOption {
  id: string;
  label: string;
  value: string;
  optionCode?: string; // 엑셀 내보내기용 옵션 코드
  spssNumericCode?: number; // SPSS 숫자코드
  isCustomOptionCode?: boolean; // 사용자가 수동 편집한 옵션코드인지 여부
  checked?: boolean;
  /**
   * 선택 시 사이드카 텍스트 입력 받기.
   * 빌더의 "+ 텍스트 옵션 추가" 버튼으로 생성된 옵션은 true.
   * SPSS export 시 `{questionVar}_{변수번호}_text` 라는 STRING 변수가 자동 생성됨.
   */
  allowTextInput?: boolean;
  /** 주관식 입력칸 placeholder 텍스트. 비어있으면 응답/테스트 모드에서 '상세 기재' 기본값 사용. */
  textInputPlaceholder?: string;
  /**
   * 내용 선택 입력 — 켜면 이 보기를 고르고 글자를 비워도 필수 검증에 걸리지 않는다(기본은 꺼짐:
   * 필수 문항에서 고른 상세 기재 보기는 글자가 있어야 넘어간다). `allowTextInput` 이 켜진 보기에서만 뜻이 있다.
   * 판정은 survey-response/lib/required-option-text-validation 하나. 빌더 편집 화면은 없다(스크립트로 적는다).
   */
  textInputOptional?: boolean;
  /** 사이드카 텍스트 입력 모드 — 'number' 면 숫자만 (입력 셀과 같은 타이핑 규칙) */
  textInputType?: InputType;
  /** textInputType='number' 전용 표시·범위 형식 (입력 셀·단답형과 같은 NumberFormat) */
  textInputNumberFormat?: NumberFormat;
  /**
   * 단독 선택 보기 (CONTEXT.md) — 체크박스 문항에서 이것을 고르면 나머지가 풀리고, 다른 보기를
   * 고르면 이것이 풀린다. 「없음 · 해당 없음 · 모름」류. 라디오에서는 의미 없어 빌더가 노출하지 않는다.
   */
  exclusiveChoice?: boolean;
  /** @deprecated Phase 7 cleanup 에서 제거. allowTextInput 사용. */
  hasOther?: boolean;
  // 조건부 분기
  branchRule?: BranchRule;
  /** 응답 인용 문구. 이 항목이 선택되면 이 문구가 인용에 합류한다. 비우면 수집 제외. */
  answerQuoteText?: string;
}

export interface RadioOption {
  id: string;
  label: string;
  value: string;
  optionCode?: string; // 엑셀 내보내기용 옵션 코드
  spssNumericCode?: number; // SPSS 숫자코드
  isCustomOptionCode?: boolean; // 사용자가 수동 편집한 옵션코드인지 여부
  selected?: boolean;
  /**
   * 평균에서 제외 (CONTEXT.md 「척도 평균」) — 「모름」·「해당 없음」처럼 척도 밖인 보기. 이 보기를 고른 응답은
   * 척도 평균의 평균·응답수에서 빠진다. 문항의 scaleMeanEnabled 가 꺼져 있으면 의미 없다.
   */
  excludeFromMean?: boolean;
  /**
   * 선택 시 사이드카 텍스트 입력 받기.
   * 빌더의 "+ 텍스트 옵션 추가" 버튼으로 생성된 옵션은 true.
   * SPSS export 시 `{questionVar}_{변수번호}_text` 라는 STRING 변수가 자동 생성됨.
   */
  allowTextInput?: boolean;
  /** 주관식 입력칸 placeholder 텍스트. 비어있으면 응답/테스트 모드에서 '상세 기재' 기본값 사용. */
  textInputPlaceholder?: string;
  /**
   * 내용 선택 입력 — 켜면 이 보기를 고르고 글자를 비워도 필수 검증에 걸리지 않는다(기본은 꺼짐:
   * 필수 문항에서 고른 상세 기재 보기는 글자가 있어야 넘어간다). `allowTextInput` 이 켜진 보기에서만 뜻이 있다.
   * 판정은 survey-response/lib/required-option-text-validation 하나. 빌더 편집 화면은 없다(스크립트로 적는다).
   */
  textInputOptional?: boolean;
  /** 사이드카 텍스트 입력 모드 — 'number' 면 숫자만 (입력 셀과 같은 타이핑 규칙) */
  textInputType?: InputType;
  /** textInputType='number' 전용 표시·범위 형식 (입력 셀·단답형과 같은 NumberFormat) */
  textInputNumberFormat?: NumberFormat;
  /**
   * 단독 선택 보기 (CONTEXT.md) — 체크박스 문항에서 이것을 고르면 나머지가 풀리고, 다른 보기를
   * 고르면 이것이 풀린다. 「없음 · 해당 없음 · 모름」류. 라디오에서는 의미 없어 빌더가 노출하지 않는다.
   */
  exclusiveChoice?: boolean;
  /** @deprecated Phase 7 cleanup 에서 제거. allowTextInput 사용. */
  hasOther?: boolean;
  // 조건부 분기
  branchRule?: BranchRule;
  /** 응답 인용 문구. 이 항목이 선택되면 이 문구가 인용에 합류한다. 비우면 수집 제외. */
  answerQuoteText?: string;
}

export interface TableRow {
  id: string;
  rowCode?: string; // ✨ 엑셀 내보내기용 행 코드 (예: "UHD", "DIGITAL", "r1")
  label: string;
  cells: TableCell[];
  height?: number; // 행 높이 (픽셀 단위)
  minHeight?: number; // 최소 높이
  displayCondition?: QuestionConditionGroup; // 행 표시 조건
  /**
   * 안 쓰면 내보내기에서 빼기 — 응답 전체에서 이 행의 칸에 값이 하나도 없으면 엑셀·SPSS 에 이 행의 변수를
   * 내지 않는다(열의 `TableColumn.exportOmitIfUnused` 와 같은 판정, 2026-11-06). 조건으로 나타나는 줄을
   * 넉넉히 만들어 둔 표용 — 행 반복 벌은 이미 미사용 벌을 뺀다. 판정 `lib/analytics/unused-column-usage`.
   */
  exportOmitIfUnused?: boolean;
  dynamicGroupId?: string; // 소속 동적 그룹 ID (undefined = 항상 표시)
  showWhenDynamicGroupId?: string; // 이 그룹에 선택 있으면 함께 표시 (소계 행용)
  /**
   * 행 반복(rowRepeatConfig)으로 펼쳐진 벌 번호 (1..maxRepeats). 없으면 비반복 행.
   * 1벌은 템플릿 행 자체다 — 펼치기가 원본 행에 1을 붙인다.
   */
  repeatIndex?: number;
  /** 이 행이 복제된 원본 템플릿 행 id. 1벌은 자기 자신을 가리킨다. */
  repeatSourceRowId?: string;
}

/**
 * 행 반복 설정 (테이블 타입 전용) — 응답자가 `+` 로 같은 모양의 행 묶음을 늘린다.
 *
 * 동적 행 그룹(DynamicRowGroupConfig)과 의미가 다르다: 저쪽은 빌더가 만들어 둔 행 풀에서
 * 응답자가 고르는 것이고, 이쪽은 같은 칸을 원하는 벌 수만큼 반복하는 것이다. 설정은
 * 분리하고 렌더 파이프라인만 공유한다.
 *
 * 구조에는 저장 시점에 maxRepeats 벌까지 실제로 펼쳐 둔다 — 응답값 키가 발행 스냅샷 안의
 * cell.id 로 유지되어 저장·검증·내보내기·이월 임포트가 전부 무변경이다.
 */
export interface RowRepeatConfig {
  enabled: boolean;
  /** 반복 단위가 되는 연속 행 묶음 — 원본 1벌의 행 id 목록 */
  templateRowIds: string[];
  /** 최대 반복 벌 수 (기본 20) */
  maxRepeats: number;
  /** 추가 버튼 문구 (기본 '행 추가') */
  addLabel?: string;
  /**
   * 줄 번호 변수명 — 틀이 1줄이면 벌마다 rowCode 를 `r01`·`r02` …로 짓는다(기본은 `r01_01`·`r01_02` …).
   * 틀이 2줄 이상이거나 표의 다른 행 코드와 겹치면 무시한다(`lib/question/row-repeat`).
   */
  flatRowCodes?: boolean;
  /**
   * 적기 시작한 벌도 1벌처럼 필수 — 응답 칸에 값이 하나라도 든 2벌 이후의 필수 칸을 검사한다.
   * 기본(꺼짐)은 1벌만 필수. 빈 채로 열어 둔 벌은 어느 쪽이든 막지 않는다.
   */
  requireStartedBundles?: boolean;
  /**
   * 블록 표시 조건 — 거짓이면 반복 블록 전체(모든 벌 행·추가/삭제 버튼)가 사라진다. 문항 표시 조건과 같은
   * 모양·평가기. 블록 행에 런타임으로 행 표시 조건을 얹어(`applyRepeatBlockCondition`) 화면·필수 검증·
   * 저장 경계 strip 이 기존 행 조건 경로를 그대로 탄다 — 숨은 블록의 값은 숨은 칸처럼 지워진다(2026-11-06).
   */
  displayCondition?: QuestionConditionGroup;
  /**
   * 처음엔 접어 두기 — 첫 벌도 숨기고 추가 버튼만 보인다. 값이 든 벌은 보인다(열린 벌 수는 값에서 파생).
   * 접힌 첫 벌은 필수 검사하지 않는다(적기 시작하면 검사). `expandWhen` 이 참이면 펼쳐 둔다(2026-11-06).
   */
  startCollapsed?: boolean;
  /** 접어 두기의 예외 — 이 조건이 참이면 첫 벌을 펼쳐 둔다. 문항 표시 조건과 같은 모양·평가기 */
  expandWhen?: QuestionConditionGroup;
}

/**
 * 행 차례로 열기 — 저작자가 만든 연속된 행 묶음을 처음 몇 행만 보이고 응답자가 `+` 로 한 행씩 연다.
 *
 * 행 반복과 달리 구조를 건드리지 않는다. 묶음의 행은 평범한 행이고 이 설정은 가시성만 정한다
 * (CONTEXT.md "행 차례로 열기", ADR 0028).
 */
export interface StagedRowsConfig {
  enabled: boolean;
  /** 묶음을 이루는 연속 행 id 목록 */
  rowIds: string[];
  /** 처음 보이는 행 수 (1 이상, 묶음 행 수 미만) */
  initialVisibleCount: number;
  /** 추가 버튼 문구 (기본 '행 추가') */
  addLabel?: string;
}

// 동적 행 그룹 설정
export interface DynamicRowGroupConfig {
  groupId: string; // 그룹 고유 ID
  enabled: boolean;
  label?: string; // 선택 버튼 텍스트 (기본: "항목 선택")
  insertAfterRowId?: string; // 이 행 다음에 선택 버튼 배치 (미지정 시 헤더 바로 아래)
  buttonAlign?: 'left' | 'center' | 'right'; // 버튼 정렬 (기본: 'left')
  displayCondition?: QuestionConditionGroup; // 그룹 레벨 조건부 표시
}

/**
 * 테이블 레벨 옵션 그룹: 여러 보기 셀이 모여 하나의 radio/checkbox/ranking 질문을 이룬다.
 * 한 테이블에 N개 공존(rad1, rad2, cb1 ...). 그룹 정보는 이 registry 한 곳에만 저장하고
 * 셀은 choiceGroupId로 참조만 한다. 지정 UI와 응답 렌더는 후속 plan.
 */
export interface ChoiceGroup {
  id: string;
  groupKey: string; // 변수명 식별자: rad1/cb1/rnk1. 자동 발번 + 수동 오버라이드.
  type: 'radio' | 'checkbox' | 'ranking';
  label: string; // 그룹 제목 - SPSS 변수 라벨 접두
  minSelections?: number;
  maxSelections?: number;
  // 그룹별 필수 오버라이드 — 미설정이면 질문 레벨 required 를 따른다.
  // 질문 필수 ON 에서 false = 이 그룹만 선택 사항, 질문 필수 OFF 에서 true = 이 그룹만 필수.
  required?: boolean;
  // 이 그룹 미응답 시 안내 문구. 없으면 질문 requiredMessage → 기본 문구 폴백.
  requiredMessage?: string;
  // 모바일 「행 단위 그룹 카드」에서 이 그룹을 세로 타일 대신 행별 원본과 같은 원본 표 조각(그룹 열만
  // 잘라 낸 헤더 + 보기 셀, 원본 열 폭·가로 스크롤)으로 그린다. 11점 척도처럼 보기가 많은 그룹용 —
  // 기본 꺼짐(기존 타일 유지). radio/checkbox 그룹 전용.
  // 판정·배치는 features/question-renderer/utils/choice-group-original-line.
  mobileOriginalLine?: boolean;
  // 모바일 「행 단위 그룹 카드」에서 이 그룹을 가로 스크롤 없는 척도 막대(칸 글자 + 구간 띠 + 양끝·가운데
  // 라벨)로 그린다. mobileOriginalLine 과 배타 — 읽기·쓰기는 features/question-renderer/utils/
  // choice-group-mobile-view, 판정은 choice-group-scale-bar. 그릴 수 없으면 원본 한 줄로 폴백한다.
  mobileScaleBar?: boolean;
  // 척도 막대의 가운데 구간 이름 — 척도 한가운데의 여러 칸짜리 구간 이름(10점 척도의 「보통」)도 그 띠 아래에
  // 적는다. 기본 꺼짐(한 칸짜리 정가운데 구간만 가운데 라벨). 양끝 이름이 길면 겹칠 수 있어 그룹마다 켠다.
  // 빌더 화면 없이 스크립트로 적는다. 판정은 choice-group-scale-bar 의 projectScaleBar.
  mobileScaleBarMiddleLabel?: boolean;
  // 이 그룹을 척도 슬라이더(타일 줄 + 트랙)로 그린다 — 값이 있으면 켜진 것이고 그 값이 긍정 방향이다
  // (어휘 @/types/scale-slider). 모바일 전용인 위 두 모양과 달리 웹과 모바일 둘 다에 적용한다. 보기 모양 넷은
  // 서로 배타이고 읽기 우선순위는 슬라이더 → 척도 막대 → 원본 한 줄 → 세로 타일이다 — 읽기·쓰기는
  // features/question-renderer/utils/choice-group-mobile-view. radio 그룹 전용(순위·체크박스 그룹에 적힌 값은
  // 읽지 않는다).
  scaleSlider?: ScaleSliderDirection;
}

export interface TableColumn {
  id: string;
  columnCode?: string; // ✨ 엑셀 내보내기용 열 코드
  label: string;
  textBold?: boolean;
  backgroundColor?: string;
  textColor?: string;
  /**
   * 머리글 오른쪽 세로선 숨김 — 응답 화면·미리보기에서 이 열 머리글과 오른쪽 머리글 사이 선을 그리지 않는다
   * (다단 헤더가 없는 표의 한 줄 머리글). 빌더 편집 화면은 경계를 그대로 보인다. `HeaderCell.hideRightBorder` 와 같다.
   */
  hideRightBorder?: boolean;
  width?: number; // 열 너비 (픽셀 단위)
  minWidth?: number; // 최소 너비
  // 컬럼 헤더 병합 관련 속성
  colspan?: number; // 헤더 가로 병합
  isHeaderHidden?: boolean; // 다른 컬럼의 colspan에 의해 숨겨진 헤더
  displayCondition?: QuestionConditionGroup; // 열 표시 조건
  /**
   * 안 쓰면 내보내기에서 뺀다 — 응답 전체에서 이 열의 칸에 값이 하나도 없으면 엑셀·SPSS 에
   * 이 열의 변수를 내지 않는다(CONTEXT.md 「안 쓴 열 빼기」). 「기타 원료 1~3」처럼 넉넉히
   * 만들어 둔 열용이다. 판정은 설문 전체 기준이고(분할 파일 간 열 구성이 같도록) 응답 화면·
   * 저장·변수명은 무변경이다. 판정 `lib/analytics/unused-column-usage`.
   */
  exportOmitIfUnused?: boolean;
  /**
   * 열 차례로 열기 단계 (CONTEXT.md 「열 차례로 열기」) — 2 이상이면 처음에는 가려 두고 응답자가
   * 표 아래 `+` 를 누를 때마다 다음 단계의 열이 함께 열린다(「기타1」 원료명·투입량 두 열이
   * 한 단계). 미지정·1 은 항상 보인다. 열린 단계는 저장하지 않고 값에서 파생한다
   * (`features/question-renderer/utils/staged-columns`). 테이블 유형 문항 전용.
   */
  revealStep?: number;
  /** 열 차례로 열기 버튼 문구 — 단계 열 중 처음 적힌 것을 쓴다(기본 「열 추가」). */
  revealAddLabel?: string;
  /**
   * 이 열이 설명하는 응답 열의 id — 모바일 「축 단위 카드」에서 이 열의 설명 셀(「바로 표시」 글자 셀)을
   * 그 열의 카드에만 붙인다(「공급 설명 | 활용 설명 | 공급 ☐ | 활용 ☐」처럼 설명 열이 축마다 따로인 표).
   * 미지정이면 그 행의 모든 축 카드에 붙고, 가리킨 열이 지금 보이지 않으면 어느 카드에도 붙지 않는다.
   * 데스크톱 표·저장·내보내기는 무변경. 빌더 화면은 없고 스크립트로 적는다. 판정은
   * `features/question-renderer/utils/column-axis-cards`.
   */
  describesColumnId?: string;
}

// 다단계 헤더 셀 (headerGrid용)
export interface HeaderCell {
  id: string;
  label: string;
  textBold?: boolean;
  backgroundColor?: string;
  textColor?: string;
  colspan: number; // 가로 병합 (기본 1)
  rowspan: number; // 세로 병합 (기본 1)
  /**
   * 오른쪽 세로선 숨김 — 응답 화면·미리보기에서 이 머리글 칸과 오른쪽 칸 사이 선을 그리지 않는다
   * (「전혀 만족하지 않음 | … | 보통 | … | 매우 만족함」을 끊김 없는 한 줄로). 빌더 편집 격자는 칸 경계를
   * 보여야 병합·선택이 되므로 그대로 그린다. 표의 마지막 열에 닿는 칸은 지우지 않는다 — 표의 오른쪽 끝선이다.
   * 클래스는 `features/question-renderer/utils/table-grid-utils` 의 `getHeaderRightBorderClass` 하나.
   */
  hideRightBorder?: boolean;
  /**
   * 머리글 입력칸 — 같은 표 본문의 입력칸 하나를 이 머리글 자리에 그린다(「기타(원료명 직접 작성)」).
   * 값은 그 본문 칸 키에 그대로 산다(저장·검증·내보내기 무변경). 판정·올린 행은
   * `features/question-renderer/utils/header-input-cells` 하나. 무효 연결은 무시하고 글자로 그린다.
   */
  inputCellId?: string;
  /** 열 차례로 열기 버튼(추가·빼기)을 이 머리글 칸 안에 둔다 — 데스크톱 표·모바일 원본만. */
  hostsColumnReveal?: boolean;
}

export interface SelectLevel {
  id: string;
  label: string;
  placeholder?: string;
  order: number;
  options: QuestionOption[];
}

// 질문 그룹 (2단계 계층 구조 지원)
export interface QuestionGroup {
  id: string;
  surveyId: string; // 소속 설문 ID
  name: string; // 그룹 이름 (예: "공통", "응답자 정보", "1번", "III. 지상파 직접 수신")
  description?: string; // 그룹 설명
  order: number; // 그룹 순서
  parentGroupId?: string; // 상위 그룹 ID (하위 그룹인 경우)
  color?: string; // 그룹 색상 (UI용)
  collapsed?: boolean; // 접힘 상태 (UI용)
  hideName?: boolean; // 응답 페이지에서 그룹 이름 숨김 여부 (기본 false = 표시)
  nameDesign?: GroupNameDesign; // 루트 그룹 이름 배지 디자인 (미설정 시 기본 배지)
  displayCondition?: QuestionConditionGroup; // 그룹 표시 조건
}

export interface Question {
  id: string;
  questionCode?: string; // ✨ SPSS 변수명 (예: "Q1", "Q2M1", "Q1_U1_R0_C0")
  isCustomSpssVarName?: boolean; // ✨ 수동 편집 여부 (true면 자동 재할당 시 보존)
  exportLabel?: string; // ✨ 엑셀 헤더용 라벨 (예: "성별", "TV보유현황")
  type: QuestionType;
  title: string;
  description?: string;
  required: boolean;
  requiredMessage?: string | null; // 필수 미응답 안내 문구 — 미입력 시 기본 문구 사용
  groupId?: string; // 소속 그룹 ID (QuestionGroup의 id 참조)
  options?: QuestionOption[];
  selectLevels?: SelectLevel[]; // 다단계 select용

  // 테이블 구조 — table 전용이 아니라 radio/checkbox(choice_opt 소스)·ranking(ranking_opt 소스)도 보유
  tableTitle?: string;
  tableColumns?: TableColumn[];
  tableRowsData?: TableRow[];
  // 다단계 헤더 그리드 (없으면 tableColumns로 단일 행 폴백).
  // null = 다단계 헤더 해제(명시적). undefined(키 부재) = 미변경 — 저장 경로가
  // 부재 키를 미변경으로 읽으므로 토글 OFF 는 반드시 null 로 표현해야 한다.
  tableHeaderGrid?: HeaderCell[][] | null;
  order: number;
  allowOtherOption?: boolean; // 기타 옵션 허용 여부 (radio, checkbox, select용)
  // 옵션 리스트 렌더 방식 (radio/checkbox/ranking 공통)
  // undefined 또는 1 = 세로 1열(기본) / 0 = 가로 한 줄(wrap) / N ≥ 2 = N열 그리드
  optionsColumns?: number;
  // 옵션 그룹 블록 정렬 (radio/checkbox 전용). null/undefined = left.
  // 가로(0)/세로(1)에서만 유효, N열 그리드는 무시. 내부는 항상 좌측 정렬(체크박스 세로선 유지).
  optionsAlign?: OptionsAlign;
  // 모바일 옵션 배치 명시 override (radio/checkbox 전용)
  // null/undefined = 자동(라벨 길이 휴리스틱) / 0 = 가로 / 1 = 세로 / N ≥ 2 = N열 그리드
  mobileOptionsColumns?: number | null;
  // 체크박스 선택 개수 제한 (checkbox 타입 전용)
  minSelections?: number; // 최소 선택 개수
  maxSelections?: number; // 최대 선택 개수
  // 최대 선택 개수를 다른 문항의 숫자 응답에서 가져온다 (비그룹 checkbox 전용, 0130).
  // 참조값을 못 읽으면 위 고정 maxSelections 로 폴백한다.
  maxSelectionsSource?: MaxSelectionsSource | null;
  // 순위형(ranking) 타입 전용. optionsSource='table' 이면 Case 2 (tableRowsData 의 ranking_opt 셀을 옵션으로)
  rankingConfig?: RankingConfig;
  // 테이블 레벨 옵션 그룹 정의 (보기 셀 묶음 - SPSS 그룹 변수/MRSET 단위)
  choiceGroups?: ChoiceGroup[];
  // 공지사항(notice) 타입용
  noticeContent?: string; // TipTap HTML 콘텐츠
  noticeBgColor?: string; // 패널 배경색 — 미지정=기본 파랑, 'none'=무색(패널 제거), '#rrggbb'=커스텀
  requiresAcknowledgment?: boolean; // 이해했다는 체크 필요 여부
  // 단답형(text) 타입용
  placeholder?: string; // 입력 필드 placeholder
  // 단답형 prefill 템플릿 — {{attrs_key}} 포함 가능. (0022 마이그레이션)
  defaultValueTemplate?: string | null;
  // 단답형 숫자 입력 모드 — 셀 input 과 동일 의미. 'number' 면 응답자가 숫자만 입력 가능.
  inputType?: InputType;
  // 숫자 모드 첫 진입 시 입력란 자동 채움 값(선택). 토큰 prefill 없을 때만 적용.
  emptyDefault?: number;
  // 단답형 숫자 모드 표시 포맷·범위 (inputType==='number' 일 때만 의미)
  numberFormat?: NumberFormat | null;
  // 단답형·장문형 응답 품질 검사 — 최소 글자 수·의미 없는 입력 거부 (features/question-renderer/utils/text-quality).
  // 숫자 모드·입력 형식과 배타(그쪽은 자기 검사가 있다). NULL = 검사 없음(기존 전부).
  textValidation?: TextValidation | null;
  // 문항 제목 서식본 (0125) — 굵게·밑줄·글자색·글자 크기. 정본은 평문 title 이고 응답 화면 표시만
  // 이것을 우선한다(표 셀 contentHtml 과 같은 규칙). 서식이 없으면 두지 않는다.
  titleHtml?: string | null;
  /**
   * 문항 접어 두기 버튼 글자 (모든 유형, 2026-11-05). 비었거나 공백뿐이면 꺼짐 = 기존 화면. 글자가 있으면 응답 화면에서
   * 문항 자리에 이 글자의 버튼만 보이고, 누르면 문항 전체가 펼쳐지며 다시 누르면 접힌다. 펼침은 저장하지 않고,
   * 검증 문제가 있는 문항은 접힌 채로 두지 않는다(GroupStepItem `resolveCollapsedQuestionOpen`).
   */
  collapseButtonLabel?: string | null;
  /**
   * 접어 둔 문항을 페이지에서 바로 앞에 보이는 문항의 설명 밑에 붙인다(`collapseButtonLabel` 이 있을 때만, 2026-11-05).
   * 문항 id 로 잇지 않고 「바로 앞」으로 정해 복제·보관함에서 연결이 깨지지 않는다. 앞에 보이는 문항이 없으면(페이지 첫 문항)
   * 제자리에 그린다(survey-response `groupAttachedItems`).
   */
  collapseAttachToPrevious?: boolean;
  /**
   * 문항 사이의 중복 불가 묶음 이름 (0171, CONTEXT.md 「중복 불가 묶음」). 같은 이름을 적은 단일 선택 문항(radio·select,
   * 보기를 직접 가진 문항)끼리 같은 보기를 고른 채 「다음」으로 넘어갈 수 없다(「가장 만족」·「가장 불만족」 한 쌍).
   * 화면에서는 막지 않고 차단 검증만 건다. NULL·공백 = 없음. 판정은 `question-renderer/utils/distinct-question-group`.
   * 빌더 편집 칸은 없다(스크립트로 적는다).
   */
  distinctGroup?: string | null;
  /**
   * 문항의 슬라이더 방향 (0173, CONTEXT.md 「척도 슬라이더」). 값이 있으면 이 문항을 척도 슬라이더로 그리고 그 값이
   * 긍정 방향이다. 없음·null = 꺼짐(기존 화면). 읽는 곳은 둘뿐이다 — 보통 라디오 문항(보기 목록)과, 묶음 없는
   * 보기 소스 표의 보기 칸. 묶음이 있는 표는 묶음의 `ChoiceGroup.scaleSlider` 만 보고 이 값을 읽지 않는다.
   * 값·저장 모양·검증·내보내기는 바꾸지 않는다(모양만). null 은 「끄기」다 — 문항 부분 수정에서 싣지 않은 것
   * (그대로 두기)과 구별하려고 받는다. 로드한 문항에는 null 이 실리지 않는다(꺼진 문항은 키가 없다).
   */
  scaleSlider?: ScaleSliderDirection | null;
  /**
   * 표 안 슬라이더 (0176, CONTEXT.md 「표 안 슬라이더」). 척도 슬라이더가 켜진 표를 넓은 화면(PC · 패드)에서 행
   * 단위 배치로 바꾸지 않고 원본 표 그대로 두고(척도 칸만 트랙), 좁은 화면은 슬라이더 자리에 척도 막대로 그린다.
   * 없음·false = 꺼짐(지금의 행 단위 슬라이더). 표를 그리는 문항(표 문항 · 표가 있는 라디오/체크박스 문항)이 읽고,
   * 슬라이더로 그려지는 행이 없으면 참이어도 아무 일도 없다. 보통 라디오 문항(표 없음)은 읽지 않는다.
   * 읽는 자리는 표 배치 판정 하나다(features/question-renderer/utils/scale-slider-table-layout).
   * 끄기는 false 다 — NOT NULL 컬럼이라 null 을 쓰지 않는다. 로드한 문항에는 꺼진 값이 실리지 않는다(키가 없다).
   */
  scaleSliderInTable?: boolean;
  // 단답형·장문형 입력칸 줄 수 (0124). 미지정 = 유형 기본(단답형 한 줄, 장문형 4줄).
  // 단답형에서 2 이상이면 여러 줄 칸. 숫자 모드·입력 형식은 한 줄 고정(표 input 셀 inputRows 와 같은 규칙).
  inputRows?: number | null;
  // 입력한 만큼 높이 늘리기 (0124) — 켜면 inputRows(또는 유형 기본)가 최소 높이. 켠 문항만 적용한다.
  inputAutoGrow?: boolean | null;
  // 단답형·장문형 개인정보 암호화 토글 — 응답값을 encryptPii 암호문으로 저장 (ADR-0012)
  piiEncrypted?: boolean;
  // 테이블 검증 규칙 (테이블 타입 전용)
  tableValidationRules?: TableValidationRule[];
  // 숫자 셀 합계 제약 (테이블 타입 전용, 차단형 검증)
  sumConstraints?: SumConstraint[] | null;
  // 동적 행 그룹 설정 (테이블 타입 전용)
  dynamicRowConfigs?: DynamicRowGroupConfig[];
  // 행 반복 설정 (테이블 타입 전용) — 응답자가 + 로 행 묶음을 늘린다
  rowRepeatConfig?: RowRepeatConfig | null;
  // 행 차례로 열기 — 처음 몇 행만 보이고 + 로 여는 저작된 행 묶음 (null = 꺼짐)
  stagedRowsConfig?: StagedRowsConfig | null;
  // 열 라벨 숨기기 (테이블 타입 전용, UI에서만 숨기고 데이터는 보존)
  hideColumnLabels?: boolean;
  /**
   * 좌측 고정 열 개수 (표를 그리는 문항 전용). null/undefined = 자동 판정(기존 동작),
   * 0 = 고정 안 함, 1~3 = 앞에서 그 개수만큼 강제 고정.
   */
  stickyColumnCount?: number | null;
  /**
   * 화면 폭에 맞춰 표 줄이기 (표를 그리는 문항 전용). 켜면 패드 폭(768~1023px)에서 열 폭을 비율로 바꿔
   * 화면에 맞춰 줄인다. 데스크톱(1024px 이상)은 켜 두어도 지정 px 그대로다. 끔/미지정 = 지정 px 고정(기존).
   */
  fitTableToWidth?: boolean;
  /**
   * 평균 산출 (CONTEXT.md 「척도 평균」, 콘솔 「척도 평균」의 「문항 선택」이 켠다) — 켠 문항의 단일값 변수가 운영 콘솔
   * 척도 평균 표의 줄이 된다. 단일 선택(radio·select)과 표 문항(행렬 척도 radio 칸) 전용, 기본 꺼짐.
   */
  scaleMeanEnabled?: boolean;
  /** 테이블 문항 내보내기 셀 순서 — 행 우선(기본) | 열 우선. Raw·분할·코딩북·.sav 공통 적용 */
  exportCellOrder?: 'row-first' | 'column-first';
  // 모바일에서도 원본 표 레이아웃(가로 스크롤)으로 표시 — 카드/스테퍼 전환 안 함
  // (table 타입 + 설명 테이블 소스 radio/checkbox 전용)
  // 레거시 읽기 호환 전용 — 새 데이터는 mobileTableDisplayMode 사용
  mobileOriginalTable?: boolean;
  mobileTableDisplayMode?: MobileTableDisplayMode;
  mobileDrilldownOmitLeadingColumns?: number;
  mobileDrilldownRepeatHeaderStartRow?: number | null;
  mobileDrilldownRepeatHeaderEndRow?: number | null;
  /**
   * 조각 좌우 반전 — 좁은 화면의 원본 표 조각에서 열을 작성 순서의 반대로 그린다(평균에서 제외하는 보기 칸이
   * 조각 양끝에 있으면 그 칸은 제자리). 표 구조·응답값·PC 화면은 그대로다. 끔/미지정 = 작성 순서.
   * 판정은 features/question-renderer/utils/mobile-piece-arrangement.
   */
  mobileDrilldownReverseColumns?: boolean;
  /**
   * 조각 한 화면 칸 수 — 좁은 화면의 원본 표 조각에서 자리 폭을 이 수로 나눠 칸 폭을 정한다.
   * 범위는 `@/types/mobile-table-display`. null/미지정 = 원본 열 폭 그대로. 빌더 스토어에는 「비움」으로 null 이 온다.
   */
  mobileDrilldownColumnsPerView?: number | null;
  // 「항목 단위 카드」 블록 시작 열(1부터, 작성 열 순서) — 좌우로 붙은 표를 모바일에서 블록마다 차례로 세운다.
  // 비어 있으면 블록 없이 행 순서 그대로다 (CONTEXT.md "블록 단위로 세우기")
  mobileItemCardBlockColumns?: number[] | null;
  // 응답 페이지에서 질문 제목 숨기기 (기본 false = 표시)
  hideTitle?: boolean;
  // 응답 페이지 수동 페이지 구분점 — 이 질문 앞에서 새 페이지를 시작한다
  pageBreakBefore?: boolean;
  // 질문 표시 조건 (이 질문을 표시하기 위한 조건)
  displayCondition?: QuestionConditionGroup;
  /**
   * 이월값 불러오기 조건 (추적조사). 표시 조건과 별개 축 — 표시 조건은 문항을 보일지,
   * 이 조건은 **보이는 문항에 이월값을 깔지** 정한다. 미설정이면 불러온다.
   */
  priorAnswerCondition?: QuestionConditionGroup;
  /**
   * 이 문항은 이월값을 불러오지 않는다. 조건보다 우선하고, 회수 대상도 아니다.
   *
   * 조건에 도달 불가능한 값을 넣어 막던 우회를 대체한다 — 그 우회는 "조건이 거짓으로
   * 뒤집혔다" 와 구분되지 않아 회수가 응답자의 입력을 지웠다(2026-09-08 DQ7 매출액).
   */
  priorAnswerDisabled?: boolean;
  // SPSS .sav 내보내기 오버라이드 (없으면 질문 타입 기반 자동 판단)
  spssVarType?: 'Numeric' | 'String' | 'Date' | 'DateTime';
  spssMeasure?: 'Nominal' | 'Ordinal' | 'Continuous';
  /** 응답 인용 사용 여부. 켜면 옵션마다 인용 문구 입력칸이 노출된다. */
  answerQuoteEnabled?: boolean;
  /** 응답 인용 토큰 이름. 다른 질문 본문에서 {{{이 값}}} 으로 참조한다. */
  answerQuoteName?: string;
  /** 단답형(text) 전용 인용 문구. 비우면 응답값을 그대로 사용한다. */
  answerQuoteText?: string;
}

export interface Survey {
  id: string;
  title: string;
  description?: string;
  slug?: string; // 공개 설문용 커스텀 URL 슬러그
  privateToken?: string; // 비공개 설문용 보안 토큰 (UUID)
  contactEmail?: string | null; // 중복 응답 차단 화면에 표시할 문의 이메일
  status?: string; // draft | published | closed(설문 종료, ADR-0030)
  currentVersionId?: string | null; // 현재 배포된 버전 ID
  groups?: QuestionGroup[]; // 질문 그룹 목록
  questions: Question[];
  settings: SurveySettings;
  lookups?: SurveyLookup[]; // 설문에 복사된 LUT 사본 목록
  // 컨택리스트 표시 컬럼 스킴 — 빌더에서 attrs 키 셀렉터·LUT 키 매핑 UI 가 참조.
  contactColumns?: ContactColumnScheme;
  // 쿼터 게이트 — enabled면 이 문항들 응답 직후 checkQuota 발동 + 런타임 필수 강제. null=쿼터 없음/미집행.
  quotaGate?: QuotaGate | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SurveySettings {
  isPublic: boolean;
  allowMultipleResponses: boolean;
  showProgressBar: boolean;
  shuffleQuestions: boolean;
  requireLogin: boolean;
  endDate?: Date;
  maxResponses?: number;
  thankYouMessage: string;
  // 자격미달 종료 문구 — 종료 결과가 screened_out 일 때 완료 화면 문구. 비어 있으면 thankYouMessage 로 폴백 (0110)
  screenedOutMessage?: string | null;
  // 언어별 설문 글자 — 제목·설명·완료·자격미달의 다른 언어판. 빈 칸은 한국어 폴백 (0145, CONTEXT.md 「다국어 설문」)
  localizedMessages?: LocalizedSurveyTexts | null;
  // 컨택 attrs 토큰 — invite token 강제 (0022 마이그레이션)
  requireInviteToken?: boolean;
  // 화면 너비 — true 면 응답 페이지 컨테이너를 표 유무와 무관하게 항상 넓게(max-w-7xl).
  // false/미설정 = 표 총폭 기준 자동 판정 (0063 마이그레이션)
  forceWideLayout?: boolean;
  responseHeader?: SurveyResponseHeaderConfig;
  // 개인정보 보관기한 — 'YYYY-MM-DD' 날짜 문자열(해당일 포함 보유). null/미설정 = 파기하지 않음.
  piiRetentionUntil?: string | null;
  // 추적조사 회차 라벨 — 응답 화면의 이월 응답 문구에 쓰는 지난 회차 이름(예: 2025년 조사).
  // 버전 스냅샷에 넣지 않는 라이브 값이라, 응답 페이지는 control 로 전달받는다 (0094 마이그레이션).
  priorWaveLabel?: string | null;
  // 문항별 변동 확인 사용 여부 — false(기본)면 이월 값을 표시되는 문항의 답으로 미리 깔고
  // 응답자가 고치면 덮어쓴다. true 면 잠긴 표시 + 문항별 확인 + 내보내기 _CHG 변수.
  // 버전 스냅샷에 넣지 않는 라이브 값이라 응답 페이지는 control 로 전달받는다 (0101 마이그레이션).
  changeConfirmEnabled?: boolean;
  // 종료 후 이동 주소 (패널 연동) — 완료·자격미달·쿼터 마감별 주소. 키가 없으면 종료 화면.
  // 버전 스냅샷에 넣지 않는 라이브 값이라 응답 페이지는 control 로 전달받는다 (0138 마이그레이션).
  endRedirects?: SurveyEndRedirects | null;
}

// 기타 옵션 입력값 처리를 위한 타입
export interface OtherInputValue {
  optionId: string;
  inputValue: string;
}

// 설문 응답데이터 타입 (단일 질문 응답)
export interface SurveyResponse {
  questionId: string;
  value: string | string[] | { [key: string]: string | string[] | object };
  /**
   * 옵션 단위 사이드카 텍스트 입력.
   * key = optionId, value = 사용자가 입력한 텍스트.
   * 응답 제출 시점에 "선택된" 옵션의 텍스트만 남기고 나머지는 drop (filterOptionTextsForSubmission).
   */
  optionTexts?: Record<string, string>;
  /** @deprecated Phase 7 cleanup. optionTexts 사용. 마이그레이션 호환용. */
  otherInputs?: OtherInputValue[];
}

// 설문 제출 데이터 타입 (DB 레코드)
export interface SurveySubmission {
  id: string;
  surveyId: string;
  sessionId?: string | null;
  startedAt: Date;
  completedAt?: Date | null;
  isCompleted: boolean;
  questionResponses: Record<string, unknown>; // JSON 저장된 응답들 (questionId -> value)
  userAgent?: string | null;
  updatedAt: Date;
}

// 보관함 (라이브러리용)
export interface SavedQuestion {
  id: string;
  question: Question;
  name: string; // 사용자가 지정한 이름 (예: "성별 질문", "연령대 선택")
  description?: string; // 설명
  tags: string[]; // 태그 (예: ["인구통계", "기본정보"])
  category: string; // 카테고리 (예: "인구통계", "만족도", "NPS")
  usageCount: number; // 사용 횟수
  isPreset: boolean; // 프리셋 질문 여부
  createdAt: Date;
  updatedAt: Date;
}

// 셀 보관함
export interface SavedCell {
  id: string;
  cell: TableCell;
  name: string;
  cellType: TableCell['type'];
  usageCount: number;
  createdAt: Date;
  updatedAt: Date;
}

// 질문 카테고리
export interface QuestionCategory {
  id: string;
  name: string;
  color: string;
  icon?: string;
  order: number;
}

// 기본 카테고리 목록
