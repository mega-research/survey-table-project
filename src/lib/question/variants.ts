import type { ChoiceGroupType, EmbeddedTableType, OptionListType } from '@/types/question-types';
import type { Question } from '@/types/survey';

/**
 * Question 판별 유니언 variant 정의.
 *
 * 필드 타입의 단일 출처는 기존 flat Question(types/survey.ts) — 모든 variant 필드를
 * Pick 으로 합성해 optional 정밀도(exactOptionalPropertyTypes)와 필드 타입이 flat 과
 * 구조적으로 동일함을 보장한다. variant 가 결정하는 것은 "유형별 필드 집합"뿐이다.
 *
 * 필드 집합은 2026-06-12 실측 매트릭스(8방향 탐색 + 적대 검증)를 따른다:
 * - 내장 테이블 capability 는 table 전용이 아니라 radio/checkbox(choice_opt 옵션 소스)·
 *   ranking(optionsSource='table' 의 ranking_opt)·table 4유형이 공유한다.
 * - choiceGroups 는 radio/checkbox/ranking + table. table 은 보기 그룹 표(choice_opt 셀 +
 *   choiceGroups, 선택은 표 응답 안 `__choiceGroups`)로 소비한다 — 2026-09-11 추가.
 * - textarea 는 전용 필드 0 — base 만으로 구성되는 가장 얇은 variant.
 *
 * 런타임 검증은 schema.ts 의 zod discriminatedUnion 이 담당하며, 두 기술의 키셋
 * 드리프트는 schema.ts 의 keyof 동치 게이트가 컴파일로 차단한다.
 */

/** 전 유형 공통 필드 — 실측에서 무가드 공통 접근으로 검증된 집합. */
type QuestionBase = Pick<
  Question,
  | 'id'
  | 'title'
  | 'titleHtml'
  | 'collapseButtonLabel'
  | 'collapseAttachToPrevious'
  | 'distinctGroup'
  | 'description'
  | 'required'
  | 'groupId'
  | 'order'
  | 'displayCondition'
  | 'questionCode'
  | 'isCustomSpssVarName'
  | 'exportLabel'
  | 'spssVarType'
  | 'spssMeasure'
>;

/** 내장 테이블 capability — radio/checkbox/ranking/table 4유형 공유. */
type EmbeddedTableFields = Pick<
  Question,
  | 'tableTitle'
  | 'tableColumns'
  | 'tableRowsData'
  | 'tableHeaderGrid'
  | 'hideColumnLabels'
  | 'stickyColumnCount'
  | 'fitTableToWidth'
  | 'exportCellOrder'
>;

/**
 * 문항의 슬라이더 방향 — radio 전용. 보통 라디오 문항(보기 목록)과 묶음 없는 보기 소스 표(radio + 내장 표)가
 * 읽는다. 묶음이 있는 표·table 유형은 묶음(choiceGroups) 안의 방향을 쓰므로 이 필드를 갖지 않는다.
 */
type ScaleSliderFields = Pick<Question, 'scaleSlider'>;

/** 평균 산출(척도 평균) — 단일값 변수를 내는 radio/select/table 3유형 전용. */
type ScaleMeanFields = Pick<Question, 'scaleMeanEnabled'>;

/** 테이블 레벨 옵션 그룹 — radio/checkbox/ranking 전용. */
type ChoiceGroupFields = Pick<Question, 'choiceGroups'>;

/** question.options 옵션 리스트 — radio/checkbox/select/ranking(manual). */
type OptionListFields = Pick<
  Question,
  'options' | 'optionsColumns' | 'mobileOptionsColumns' | 'optionsAlign' | 'allowOtherOption'
>;

/** 모바일 테이블 표시 capability — radio/checkbox/table 3유형 전용. */
type MobileTableDisplayFields = Pick<
  Question,
  | 'mobileOriginalTable'
  | 'mobileTableDisplayMode'
  | 'mobileDrilldownOmitLeadingColumns'
  | 'mobileDrilldownRepeatHeaderStartRow'
  | 'mobileDrilldownRepeatHeaderEndRow'
  | 'mobileDrilldownReverseColumns'
  | 'mobileDrilldownColumnsPerView'
  | 'mobileItemCardBlockColumns'
  | 'scaleSliderInTable'
>;

export interface TextQuestion
  extends
    QuestionBase,
    Pick<
      Question,
      | 'placeholder'
      | 'defaultValueTemplate'
      | 'inputType'
      | 'emptyDefault'
      | 'numberFormat'
      | 'textValidation'
      | 'inputRows'
      | 'inputAutoGrow'
    > {
  type: 'text';
}

export interface TextareaQuestion
  extends QuestionBase,
    Pick<Question, 'textValidation' | 'inputRows' | 'inputAutoGrow'> {
  type: 'textarea';
}

export interface RadioQuestion
  extends
    QuestionBase,
    OptionListFields,
    EmbeddedTableFields,
    MobileTableDisplayFields,
    ChoiceGroupFields,
    ScaleMeanFields,
    ScaleSliderFields,
    Pick<Question, 'defaultValueTemplate'> {
  type: 'radio';
}

export interface CheckboxQuestion
  extends
    QuestionBase,
    OptionListFields,
    EmbeddedTableFields,
    MobileTableDisplayFields,
    ChoiceGroupFields,
    Pick<Question, 'minSelections' | 'maxSelections' | 'maxSelectionsSource'> {
  type: 'checkbox';
}

export interface SelectQuestion
  extends QuestionBase, ScaleMeanFields, Pick<Question, 'options' | 'allowOtherOption'> {
  type: 'select';
}

export interface MultiselectQuestion extends QuestionBase, Pick<Question, 'selectLevels'> {
  type: 'multiselect';
}

export interface RankingQuestion
  extends
    QuestionBase,
    OptionListFields,
    EmbeddedTableFields,
    ChoiceGroupFields,
    Pick<Question, 'rankingConfig'> {
  type: 'ranking';
}

export interface TableQuestion
  extends
    QuestionBase,
    EmbeddedTableFields,
    MobileTableDisplayFields,
    ChoiceGroupFields,
    ScaleMeanFields,
    Pick<
      Question,
      'tableValidationRules' | 'dynamicRowConfigs' | 'rowRepeatConfig' | 'stagedRowsConfig'
    > {
  type: 'table';
}

export interface NoticeQuestion
  extends QuestionBase, Pick<Question, 'noticeContent' | 'requiresAcknowledgment'> {
  type: 'notice';
}

export type QuestionVariant =
  | TextQuestion
  | TextareaQuestion
  | RadioQuestion
  | CheckboxQuestion
  | SelectQuestion
  | MultiselectQuestion
  | RankingQuestion
  | TableQuestion
  | NoticeQuestion;

/** question.options 를 옵션 소스로 쓰는 유형 (OPTION_LIST_TYPES 와 정렬). */
export type OptionListQuestion =
  RadioQuestion | CheckboxQuestion | SelectQuestion | RankingQuestion;

/** 내장 테이블 capability 보유 유형 (EMBEDDED_TABLE_TYPES 와 정렬). */
export type EmbeddedTableQuestion =
  RadioQuestion | CheckboxQuestion | RankingQuestion | TableQuestion;

/**
 * choiceGroups 를 소비할 수 있는 유형 (CHOICE_GROUP_TYPES 와 정렬) — capability 멤버십.
 * choiceGroups 실재로 분기하는 grouped 응답 shape 어휘(isGroupedChoiceQuestion)와
 * 다른 개념이라 이름을 Capable 로 구분한다 (guards.ts 헤더 주의 2).
 */
export type ChoiceGroupCapableQuestion =
  | RadioQuestion
  | CheckboxQuestion
  | RankingQuestion
  | TableQuestion;

// ── 그룹 union 정렬 게이트 ────────────────────────────────────────
// 위 3개 부분집합 union 의 판별자 집합이 question-types 의 그룹 상수와 동치임을
// 컴파일로 강제한다 — "와 정렬" 주석이 주장이 아니라 검사가 되도록.
type Expect<T extends true> = T;
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type QuestionGroupAlignmentGates = [
  Expect<MutuallyAssignable<OptionListQuestion['type'], OptionListType>>,
  Expect<MutuallyAssignable<EmbeddedTableQuestion['type'], EmbeddedTableType>>,
  Expect<MutuallyAssignable<ChoiceGroupCapableQuestion['type'], ChoiceGroupType>>,
];

// 전환기 호환성 축 — 모든 variant 는 기존 flat Question 에 캐스트 없이 단방향 할당
// 가능해야 한다. 이 보장이 깨지면(필드 타입/optional 정밀도 드리프트) 아래가 컴파일 에러.
export function toFlatQuestion(question: QuestionVariant): Question {
  return question;
}
