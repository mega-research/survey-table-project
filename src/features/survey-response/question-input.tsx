'use client';

import { useEffect, useEffectEvent, useMemo, useRef } from 'react';

import { Input } from '@/components/ui/input';
import { ChoiceTableResponse } from '@/features/question-renderer/choice-table-response';
import {
  useAnswerQuotes,
  useContactAttrs,
  useSurveyLookups,
} from '@/features/question-renderer/contact-attrs-context';
import { useClearDeselectedOptionTexts } from '@/features/question-renderer/hooks/use-clear-deselected-option-texts';
import { useFieldFocus } from '@/features/question-renderer/hooks/use-field-focus';
import { useInputFormatField } from '@/features/question-renderer/hooks/use-input-format-field';
import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import { NoticeRenderer } from '@/features/question-renderer/notice-renderer';
import { OptionTextInput } from '@/features/question-renderer/option-text-input';
import { OptionTextInputStack } from '@/features/question-renderer/option-text-input-stack';
import {
  usePriorAnswers,
  usePriorHighlight,
} from '@/features/question-renderer/prior-answers-context';
import {
  RadioQuestionScaleSlider,
  useRadioQuestionScaleSlider,
} from '@/features/question-renderer/radio-question-scale-slider';
import { RankingQuestion } from '@/features/question-renderer/ranking-question';
import {
  ResponseSourcesProvider,
  useResponseSources,
} from '@/features/question-renderer/response-sources';
import { useInlineSurveyLocale } from '@/features/question-renderer/survey-locale-context';
import { UserDefinedMultiLevelSelect } from '@/features/question-renderer/user-defined-multi-level-select';
import { withResolvedMaxSelections } from '@/features/question-renderer/utils/dynamic-selection-limit';
import {
  applyExclusiveSelection,
  choiceValueKey,
  countSelectionsTowardMax,
  satisfiesMinSelections,
} from '@/features/question-renderer/utils/exclusive-choice';
import { formatSampleValue } from '@/features/question-renderer/utils/input-format';
import {
  applyMobileOptionsGridOverride,
  resolveMobileOptionsColumns,
} from '@/features/question-renderer/utils/mobile-card-options';
import { getOptionsLayout } from '@/features/question-renderer/utils/options-layout';
import {
  PRIOR_HIGHLIGHT_CONTROL_CLS,
  PRIOR_HIGHLIGHT_TEXT_CLS,
  isPriorChoice,
  isPriorText,
} from '@/features/question-renderer/utils/prior-answer-highlight';
import {
  effectiveMaxLength,
  isPlainTextInput,
} from '@/features/question-renderer/utils/text-quality';
import { resolveTokenPrefill } from '@/features/question-renderer/utils/token-prefill';
import {
  type ValidationBannerItem,
  ValidationIssueBanner,
} from '@/features/question-renderer/validation-issue-banner';
import { collectUnfilledChoiceGroupCellIds } from '@/features/survey-response/lib/answer-validation';
import { buildValidationCtx } from '@/features/survey-response/lib/blocking-verdict';
import type { NumericIssue } from '@/features/survey-response/lib/numeric-validation';
import {
  collectTableSoftWarnings,
  resolveTextQualityViolation,
} from '@/features/survey-response/lib/numeric-validation';
import { liveResponseSources } from '@/features/survey-response/stores/live-response-sources';
import { useAutoGrowTextarea } from '@/hooks/use-auto-grow-textarea';
import { useFormattedNumericInput } from '@/hooks/use-formatted-numeric-input';
import { useMobileView } from '@/hooks/use-media-query';
import { isChoiceGroupTableQuestion } from '@/lib/survey/choice-selection';
import { type PriorAnswers, hasPriorAnswer, priorAnswerText } from '@/lib/survey/prior-answers';
import { substituteTokens, substituteTokensInHtml } from '@/lib/survey/substitute-tokens';
import { type InputFormat, isInputFormat } from '@/types/input-type';
import { Question, QuestionOption } from '@/types/survey';
import { type SurveyLocale, isSurveyLocale } from '@/types/survey-locale';
import { resolveChoicePrefill } from '@/utils/choice-prefill';
import { isChoiceTableSource } from '@/utils/choice-source';
import { systemText } from '@/utils/system-strings';

/**
 * 라디오·체크박스 옵션 목록의 좌우 인셋 — 질문 제목보다 옵션 블록을 안쪽으로 들여쓴다.
 * 세로 여백은 건드리지 않는다(컨트롤의 mt-1 첫 줄 정렬 유지).
 * 옵션 컨테이너 자체가 아니라 바깥을 감싸는 이유: getOptionsLayout 의 정렬 클래스
 * (mx-auto / ml-auto / pr-5)와 padding·margin 이 충돌하지 않게 하기 위함.
 */
const OPTIONS_INSET_X = 'px-1';

interface QuestionInputProps {
  question: Question;
  value: unknown;
  onChange: (value: unknown) => void;
  allResponses?: Record<string, unknown>;
  allQuestions?: Question[];
  /** 숫자 차단형 검증 위반 목록 — "다음"/제출 시도 후에만 채워짐(라이브 계산은 상위 소유). */
  numericIssues?: NumericIssue[] | undefined;
  selectedDynamicRowIds?: string[] | undefined;
  onDynamicRowSelectionChange?: ((rowIds: string[]) => void) | undefined;
  /** 미충족 필수 보기 그룹을 표에 표시할지 — 「다음」을 누른 뒤에만 켠다. */
  showRequiredHighlight?: boolean | undefined;
  /**
   * 보기를 표로 그리는 문항에서 화면에 보이는 셀 — 숨은 칸의 필수 그룹을 붉은 외곽선에서 빼고,
   * 숨은 칸을 가리키는 선택은 그룹을 채운 것으로 보지 않는다.
   * 필수 게이트와 같은 판정(resolveChoiceTableVisibleCellIds)으로 상위가 계산해 넘긴다.
   */
  requiredVisibleCellIds?: ReadonlySet<string> | undefined;
  /**
   * 문항 카드가 화면에 그린 제목 요소의 id — 척도 슬라이더로 그리는 라디오 문항이 라디오 묶음의 낭독 이름으로
   * 가리킨다. 그 요소가 문서에 있을 때만 넘긴다(제목을 숨긴 문항은 넘기지 않는다).
   */
  titleElementId?: string | undefined;
}

// 타입 정의
/**
 * @deprecated allowTextInput 기반 인라인 입력으로 전환 중. Phase 7 cleanup 에서 제거 예정.
 * checkbox/select 에서 하위 호환을 위해 임시 유지.
 */
export type OtherChoiceValue = {
  selectedValue: string;
  otherValue?: string;
  hasOther: true;
};

/** @deprecated OtherChoiceValue 와 함께 제거 예정. */
export function isOtherChoiceValue(value: unknown): value is OtherChoiceValue {
  if (!value || typeof value !== 'object') return false;
  return (
    'selectedValue' in value &&
    typeof (value as { selectedValue: unknown }).selectedValue === 'string' &&
    'hasOther' in value &&
    (value as { hasOther: unknown }).hasOther === true
  );
}

export type SingleChoiceResponse = string | null | OtherChoiceValue;
export type MultiChoiceResponse = Array<string | OtherChoiceValue>;

function buildTableValidationBannerItems(
  question: Question,
  numericIssues: NumericIssue[] | undefined,
): ValidationBannerItem[] | undefined {
  const rowKeyByCellId = new Map<string, string>();
  const rowLabelByKey = new Map<string, string>();
  for (const row of question.tableRowsData ?? []) {
    for (const cell of row.cells) rowKeyByCellId.set(cell.id, row.id);
    const mobileHeader = row.cells.find(
      (cell) =>
        cell.type === 'text' && cell.mobileDisplay === 'header' && Boolean(cell.content?.trim()),
    );
    const rowLabel = mobileHeader?.content?.trim() || row.label?.trim();
    if (rowLabel) rowLabelByKey.set(row.id, rowLabel);
  }

  const items = (numericIssues ?? [])
    .filter((issue) => issue.kind !== 'range')
    .flatMap((issue): ValidationBannerItem[] => {
      const cellIds = issue.cellIds ?? [];
      if (issue.kind !== 'required-cells' || cellIds.length < 2) {
        const rowIds = new Set(cellIds.map((cellId) => rowKeyByCellId.get(cellId)).filter(Boolean));
        const rowId = rowIds.size === 1 ? [...rowIds][0] : undefined;
        return [
          {
            message: issue.message,
            cellIds,
            ...(rowId ? { rowId } : {}),
            ...(issue.detailTargetIds ? { detailTargetIds: issue.detailTargetIds } : {}),
          },
        ];
      }

      const cellIdsByRow = new Map<string, string[]>();
      for (const cellId of cellIds) {
        const key = rowKeyByCellId.get(cellId) ?? `cell:${cellId}`;
        const rowCellIds = cellIdsByRow.get(key) ?? [];
        rowCellIds.push(cellId);
        cellIdsByRow.set(key, rowCellIds);
      }
      if (cellIdsByRow.size <= 1) {
        const rowId = [...cellIdsByRow.keys()][0];
        return [
          {
            message: issue.message,
            cellIds,
            ...(rowId && !rowId.startsWith('cell:') ? { rowId } : {}),
            ...(issue.detailTargetIds ? { detailTargetIds: issue.detailTargetIds } : {}),
          },
        ];
      }

      // 모바일 표는 행마다 카드가 되므로 필수 오류도 행별 항목으로 나눈다.
      // 여러 행의 상세 입력 target은 셀과 일대일 매핑할 수 없으므로 이 경우에는
      // 각 행의 오류 셀을 카드 이동 기준으로 사용한다.
      return [...cellIdsByRow.entries()].map(([rowKey, rowCellIds]) => ({
        message: issue.message,
        ...(!rowKey.startsWith('cell:') ? { rowId: rowKey } : {}),
        ...(rowLabelByKey.has(rowKey) ? { labelPrefix: rowLabelByKey.get(rowKey) } : {}),
        cellIds: rowCellIds,
      }));
    });
  return items.length > 0 ? items : undefined;
}

// 질문 유형별 입력 라우터
export function QuestionInput({ question, numericIssues, ...controlProps }: QuestionInputProps) {
  const control = (
    <QuestionInputControl question={question} numericIssues={numericIssues} {...controlProps} />
  );
  if (question.type === 'table')
    return (
      <ResponseSourcesProvider sources={liveResponseSources}>{control}</ResponseSourcesProvider>
    );

  // range·format·text-quality 는 입력칸 바로 아래에 이미 붙는다 — 배너로 한 번 더 말하지 않는다.
  const bannerItems = (numericIssues ?? [])
    .filter(
      (issue) => issue.kind !== 'range' && issue.kind !== 'format' && issue.kind !== 'text-quality',
    )
    .map((issue) => ({
      message: issue.message,
      cellIds: issue.cellIds,
      detailTargetIds: issue.detailTargetIds,
    }));
  return (
    <ResponseSourcesProvider sources={liveResponseSources}>
      {control}
      <ValidationIssueBanner items={bannerItems} questionId={question.id} />
    </ResponseSourcesProvider>
  );
}

/**
 * 표의 붉은 테두리 셀 — 차단형 검증 위반 셀에, 「다음」을 누른 뒤에는 미충족 필수 보기 그룹의
 * 보기 셀(보기 그룹 표)을 더한다. 판정은 필수 게이트와 같은 술어(collectUnfilledChoiceGroupCellIds)다.
 */
function resolveTableErrorCellIds(
  question: Question,
  value: unknown,
  numericIssues: NumericIssue[] | undefined,
  showRequiredHighlight: boolean | undefined,
  visibleCellIds: ReadonlySet<string> | undefined,
): Set<string> | undefined {
  const ids = new Set<string>(numericIssues?.flatMap((i) => i.cellIds ?? []) ?? []);
  if (showRequiredHighlight && isChoiceGroupTableQuestion(question)) {
    for (const id of collectUnfilledChoiceGroupCellIds(question, value, { visibleCellIds }))
      ids.add(id);
  }
  return ids.size > 0 ? ids : undefined;
}

function QuestionInputControl({
  question: questionProp,
  value,
  onChange: onChangeProp,
  allResponses,
  allQuestions,
  numericIssues,
  selectedDynamicRowIds,
  onDynamicRowSelectionChange,
  showRequiredHighlight,
  requiredVisibleCellIds,
  titleElementId,
}: QuestionInputProps) {
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  const priorHighlight = usePriorHighlight();
  const { answers: priorAnswersForQuality } = usePriorAnswers();
  const inlineLocale = useInlineSurveyLocale();
  const lookups = useSurveyLookups();
  // 최대 선택 개수가 다른 문항 응답을 따라가는 문항은 여기서 상한을 갈아 끼운다 — 아래 렌더러들은
  // 고정 숫자만 읽는다. 출처가 없는 문항은 같은 참조가 그대로 돌아온다.
  const question = withResolvedMaxSelections(questionProp, allResponses);
  // 선택형 문항은 답이 바뀔 때 선택이 풀린 기타·상세 기재 입력값을 비운다(순위형과 같은 동작).
  const onChange = useClearDeselectedOptionTexts(question, onChangeProp);

  // choice_opt 테이블 소스 라디오/체크박스는 hooks 진입 전에 디스패처에서 분기
  if (
    (question.type === 'radio' || question.type === 'checkbox') &&
    isChoiceTableSource(question)
  ) {
    return (
      <ChoiceTableResponse
        question={question}
        value={value}
        onChange={onChange as (v: unknown) => void}
        allResponses={allResponses}
        allQuestions={allQuestions}
        selectedDynamicRowIds={selectedDynamicRowIds}
        onDynamicRowSelectionChange={onDynamicRowSelectionChange}
        // 미충족 필수 보기 그룹은 필수 게이트와 같은 술어로 여기서 계산해 넘긴다 — 렌더러는
        // 응답 검증 규칙(answer-validation)을 모른다. 함수가 그룹 없는 문항은 빈 집합으로 접는다.
        unfilledGroupCellIds={
          showRequiredHighlight
            ? collectUnfilledChoiceGroupCellIds(question, value, {
                visibleCellIds: requiredVisibleCellIds,
              })
            : undefined
        }
      />
    );
  }

  switch (question.type) {
    case 'notice': {
      const noticeVal =
        value && typeof value === 'object' && 'agreed' in (value as Record<string, unknown>)
          ? (value as { agreed: boolean; agreedAt?: string })
          : { agreed: typeof value === 'boolean' ? value : false };
      return (
        <NoticeRenderer
          content={substituteTokensInHtml(question.noticeContent || '', attrs, quotes)}
          bgColor={question.noticeBgColor}
          {...(question.requiresAcknowledgment !== undefined
            ? { requiresAcknowledgment: question.requiresAcknowledgment }
            : {})}
          value={noticeVal.agreed}
          onChange={(v) =>
            onChange(v ? { agreed: true, agreedAt: new Date().toISOString() } : { agreed: false })
          }
        />
      );
    }

    case 'text':
      return (
        <TextResponseInput question={question} value={value} onChange={onChange} attrs={attrs} />
      );

    case 'textarea':
      return (
        <TextareaResponseInput
          question={question}
          value={value}
          onChange={onChange}
          priorAnswers={priorAnswersForQuality}
          priorHighlightCls={
            isPriorText(priorHighlight, question.id, value) ? PRIOR_HIGHLIGHT_TEXT_CLS : ''
          }
        />
      );

    case 'radio':
      return (
        <div className={OPTIONS_INSET_X}>
          <RadioQuestion
            question={question}
            value={(value ?? null) as SingleChoiceResponse}
            onChange={onChange}
            titleElementId={titleElementId}
          />
        </div>
      );

    case 'checkbox':
      return (
        <div className={OPTIONS_INSET_X}>
          <CheckboxQuestion
            question={question}
            value={value as MultiChoiceResponse | unknown}
            onChange={onChange}
          />
        </div>
      );

    case 'select':
      return (
        <SelectQuestion
          question={question}
          value={(value ?? '') as SingleChoiceResponse}
          onChange={onChange}
        />
      );

    case 'multiselect':
      return question.selectLevels ? (
        <UserDefinedMultiLevelSelect
          levels={question.selectLevels}
          values={Array.isArray(value) ? (value as string[]) : []}
          onChange={(v) => onChange(v)}
          className="w-full"
          questionId={question.id}
          priorHighlight={priorHighlight}
        />
      ) : (
        <div className="py-4 text-center text-gray-500">다단계 선택이 구성되지 않았습니다.</div>
      );

    case 'ranking':
      return <RankingQuestion question={question} value={value} onChange={(v) => onChange(v)} />;

    case 'table':
      return question.tableColumns && question.tableRowsData ? (
        <InteractiveTableResponse
          questionId={question.id}
          {...(question.tableTitle !== undefined ? { tableTitle: question.tableTitle } : {})}
          columns={question.tableColumns}
          rows={question.tableRowsData}
          {...(question.tableHeaderGrid ? { tableHeaderGrid: question.tableHeaderGrid } : {})}
          {...(typeof value === 'object' && value !== null
            ? { value: value as Record<string, unknown> }
            : {})}
          onChange={onChange as (v: Record<string, unknown>) => void}
          className="border-0 shadow-none"
          allResponses={allResponses}
          allQuestions={allQuestions}
          {...(question.dynamicRowConfigs !== undefined
            ? { dynamicRowConfigs: question.dynamicRowConfigs }
            : {})}
          {...(question.rowRepeatConfig != null
            ? { rowRepeatConfig: question.rowRepeatConfig }
            : {})}
          {...(question.stagedRowsConfig != null
            ? { stagedRowsConfig: question.stagedRowsConfig }
            : {})}
          {...(question.hideColumnLabels !== undefined
            ? { hideColumnLabels: question.hideColumnLabels }
            : {})}
          {...(question.stickyColumnCount !== undefined
            ? { stickyColumnCount: question.stickyColumnCount }
            : {})}
          fitTableToWidth={question.fitTableToWidth ?? false}
          {...(question.mobileOriginalTable !== undefined
            ? { mobileOriginalTable: question.mobileOriginalTable }
            : {})}
          {...(question.mobileTableDisplayMode !== undefined
            ? { mobileTableDisplayMode: question.mobileTableDisplayMode }
            : {})}
          {...(question.mobileDrilldownOmitLeadingColumns !== undefined
            ? {
                mobileDrilldownOmitLeadingColumns: question.mobileDrilldownOmitLeadingColumns,
              }
            : {})}
          {...(question.mobileDrilldownRepeatHeaderStartRow !== undefined
            ? {
                mobileDrilldownRepeatHeaderStartRow: question.mobileDrilldownRepeatHeaderStartRow,
              }
            : {})}
          {...(question.mobileDrilldownRepeatHeaderEndRow !== undefined
            ? { mobileDrilldownRepeatHeaderEndRow: question.mobileDrilldownRepeatHeaderEndRow }
            : {})}
          mobileDrilldownReverseColumns={question.mobileDrilldownReverseColumns}
          mobileDrilldownColumnsPerView={question.mobileDrilldownColumnsPerView}
          scaleSliderInTable={question.scaleSliderInTable}
          {...(question.mobileItemCardBlockColumns != null
            ? { mobileItemCardBlockColumns: question.mobileItemCardBlockColumns }
            : {})}
          choiceGroups={question.choiceGroups}
          errorCellIds={resolveTableErrorCellIds(
            question,
            value,
            numericIssues,
            showRequiredHighlight,
            requiredVisibleCellIds,
          )}
          errorItems={buildTableValidationBannerItems(question, numericIssues)}
          // 경고만 하는 제약 — 「다음」을 막지 않고 값을 고칠 때까지 표 아래 노란 안내로만 보인다
          softWarnings={collectTableSoftWarnings(
            question,
            value,
            // 차단 판정과 같은 조립 — 조건(when · whenQuestion · 보이는 칸)은 인용값을 얹어, 수식은 명단 값으로 푼다
            buildValidationCtx(
              {
                responses: allResponses ?? { [question.id]: value },
                questions: allQuestions ?? [question],
                contactAttrs: attrs,
                answerQuotes: quotes,
                lookups,
              },
              question.id,
            ),
            inlineLocale,
          ).map((warning) => warning.message)}
        />
      ) : (
        <div className="py-4 text-center text-gray-500">테이블이 구성되지 않았습니다.</div>
      );

    default:
      return <div className="py-4 text-center text-gray-500">지원하지 않는 질문 유형입니다.</div>;
  }
}

// 단일선택(Radio) 질문 컴포넌트
function RadioQuestion({
  question,
  value,
  onChange,
  titleElementId,
}: {
  question: Question;
  value: SingleChoiceResponse;
  onChange: (value: SingleChoiceResponse) => void;
  /** 문항 카드의 제목 요소 id — 척도 슬라이더로 그릴 때의 낭독 이름. 보기 목록은 쓰지 않는다 */
  titleElementId?: string | undefined;
}) {
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  // 명단 값 프리필 — 맞는 보기를 하나로 정했을 때만 골라 두고 잠근다(utils/choice-prefill).
  // 서버 완료 검사가 같은 판정으로 조작을 되돌린다(restorePrefillAnswers).
  const { markSeedWrite } = useResponseSources();
  const prefilledValue = resolveChoicePrefill(question, attrs);
  const isLocked = prefilledValue !== null;
  const isSelected = (optionValue: string) => {
    if (isOtherChoiceValue(value)) {
      return value.selectedValue === optionValue;
    }
    return value === optionValue;
  };

  // 프리필 결과가 바뀔 때만 저장값을 덮어쓴다 — 단답형 TextResponseInput 과 같은 패턴.
  const applyPrefill = useEffectEvent(() => {
    if (prefilledValue !== null && !isSelected(prefilledValue)) {
      markSeedWrite?.(question.id);
      onChange(prefilledValue);
    }
  });
  useEffect(() => {
    applyPrefill();
  }, [prefilledValue]);

  const handleOptionChange = (optionValue: string) => {
    if (isLocked) return;
    if (isSelected(optionValue)) {
      onChange(null);
      return;
    }
    onChange(optionValue);
  };

  const priorHighlight = usePriorHighlight();

  const isMobileView = useMobileView();

  // 척도 슬라이더(문항 설정) — 켜져 있고 그릴 수 있으면 보기 목록 대신 슬라이더다. 그릴지는 렌더러의 조각이
  // 정하고(빌더 미리보기 카드와 같은 판정), 쓰기는 위의 변경 처리 그대로라 값·잠금 규칙이 달라지지 않는다.
  // 모델이 없으면(설정 없음·폴백) 아래 보기 목록이 지금과 똑같이 그려진다. 열 배치 설정은 여기서 읽지 않는다.
  const sliderModel = useRadioQuestionScaleSlider(question);
  if (sliderModel) {
    const selectedValue = isOtherChoiceValue(value) ? value.selectedValue : value;
    return (
      <RadioQuestionScaleSlider
        question={question}
        model={sliderModel}
        selectedValue={typeof selectedValue === 'string' ? selectedValue : null}
        onToggleOption={handleOptionChange}
        locked={isLocked}
        titleElementId={titleElementId}
      />
    );
  }

  const effectiveColumns = isMobileView
    ? resolveMobileOptionsColumns(
        question.mobileOptionsColumns,
        question.options?.map((o) => o.label) ?? [],
      )
    : question.optionsColumns;
  const layout = getOptionsLayout(effectiveColumns, question.optionsAlign);
  const layoutStyle = isMobileView
    ? applyMobileOptionsGridOverride(layout.style, effectiveColumns)
    : layout.style;

  // 기타 입력란(1d): 선택한 allowTextInput 옵션의 입력란을 옵션 그리드 아래
  // [옵션 라벨 칩 | 풀폭 입력란] 행으로 렌더 (테이블 셀과 동일 패턴).
  const selectedTextOption = question.options?.find(
    (option) => option.allowTextInput && isSelected(option.value),
  );

  return (
    <div className="space-y-3">
      <div className={layout.className} style={layoutStyle}>
        {question.options?.map((option: QuestionOption) => (
          // items-start + mt-1: 라벨이 2줄로 감겨도 라디오가 첫 줄 중앙에 고정 (한 줄일 때 위치 동일)
          <div key={option.id} className="flex items-start space-x-3">
            <input
              type="radio"
              id={`${question.id}-${option.id}`}
              name={question.id}
              value={option.value}
              checked={isSelected(option.value)}
              disabled={isLocked}
              onChange={() => handleOptionChange(option.value)}
              onClick={() => handleOptionChange(option.value)}
              className={`mt-1 h-4 w-4 shrink-0 border-gray-300 text-blue-600 focus:ring-blue-500 ${
                isLocked ? 'cursor-not-allowed' : 'cursor-pointer'
              } ${
                isSelected(option.value) && isPriorChoice(priorHighlight, question.id, option.value)
                  ? PRIOR_HIGHLIGHT_CONTROL_CLS
                  : ''
              }`}
            />
            <label
              htmlFor={`${question.id}-${option.id}`}
              // 언어 보기는 그 언어로 읽고 그린다(스크린리더 발음 · 베트남어·중국어 글꼴)
              lang={isSurveyLocale(option.locale) ? option.locale : undefined}
              onClick={(e) => {
                e.preventDefault();
                handleOptionChange(option.value);
              }}
              className={`flex-1 text-base whitespace-pre-line ${
                isLocked
                  ? `cursor-not-allowed ${isSelected(option.value) ? 'text-gray-700' : 'text-gray-400'}`
                  : 'cursor-pointer text-gray-700'
              }`}
            >
              {substituteTokens(option.label, attrs, quotes)}
            </label>
          </div>
        ))}
      </div>
      {selectedTextOption && (
        <OptionTextInputStack
          questionId={question.id}
          entries={[
            {
              option: selectedTextOption,
              label:
                substituteTokens(selectedTextOption.label, attrs, quotes).trim() || '(라벨 없음)',
            },
          ]}
        />
      )}
    </div>
  );
}

// 다중선택(Checkbox) 질문 컴포넌트
function CheckboxQuestion({
  question,
  value,
  onChange,
}: {
  question: Question;
  value: unknown;
  onChange: (value: MultiChoiceResponse) => void;
}) {
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  const priorHighlight = usePriorHighlight();
  const locale = useInlineSurveyLocale();
  const currentValues = useMemo<MultiChoiceResponse>(
    () => (Array.isArray(value) ? (value as MultiChoiceResponse) : []),
    [value],
  );

  // 단독 선택 보기 판정 — 값은 문자열 또는 기타 상세기재 객체({selectedValue})다
  const exclusiveChoiceValues = useMemo(
    () =>
      new Set(
        (question.options ?? []).filter((o) => o.exclusiveChoice === true).map((o) => o.value),
      ),
    [question.options],
  );
  const isExclusiveChoiceValue = (val: MultiChoiceResponse[number]) => {
    const key = choiceValueKey(val);
    return key !== undefined && exclusiveChoiceValues.has(key);
  };

  const handleOptionChange = (optionValue: string, isChecked: boolean) => {
    let newValues = [...currentValues];

    if (isChecked) {
      // 최대 선택 가드는 단독 선택 보기에는 걸지 않는다 — 고르면 그것 하나만 남아 상한 안이고,
      // "나중에 누른 쪽이 이긴다"는 규칙상 꽉 찬 상태에서도 「없음」은 들어가야 한다.
      // 개수도 단독 보기를 뺀 것으로 센다 — 「없음」이 골라진 상태에서 일반 보기를 누르면 「없음」이 풀린다.
      const maxSelections = question.maxSelections;
      if (
        !isExclusiveChoiceValue(optionValue) &&
        maxSelections !== undefined &&
        maxSelections > 0 &&
        countSelectionsTowardMax(newValues, isExclusiveChoiceValue) >= maxSelections
      ) {
        return;
      }

      // 단독 선택 보기 규칙 — 「없음」을 고르면 나머지가 풀리고, 일반 보기를 고르면 「없음」이 풀린다
      newValues = applyExclusiveSelection<MultiChoiceResponse[number]>(
        newValues,
        optionValue,
        isExclusiveChoiceValue,
      ).next;
    } else {
      newValues = newValues.filter((val) => {
        if (isOtherChoiceValue(val)) {
          return val.selectedValue !== optionValue;
        }
        return val !== optionValue;
      });
    }

    onChange(newValues);
  };

  const isChecked = (optionValue: string) => {
    return currentValues.some((val) => {
      if (isOtherChoiceValue(val)) {
        return val.selectedValue === optionValue;
      }
      return val === optionValue;
    });
  };

  const currentCount = currentValues.length;
  const maxSelections = question.maxSelections;
  const minSelections = question.minSelections;
  const isMaxReached =
    maxSelections !== undefined &&
    maxSelections > 0 &&
    countSelectionsTowardMax(currentValues, isExclusiveChoiceValue) >= maxSelections;
  const isMinNotMet = !satisfiesMinSelections(currentValues, minSelections, isExclusiveChoiceValue);

  const canSelect = (optionValue: string) => {
    if (isChecked(optionValue)) return true;
    // 단독 선택 보기는 꽉 찬 상태에서도 누를 수 있어야 한다 — 고르면 그것 하나만 남는다
    if (isMaxReached) return isExclusiveChoiceValue(optionValue);
    return true;
  };

  const isMobileView = useMobileView();
  const effectiveColumns = isMobileView
    ? resolveMobileOptionsColumns(
        question.mobileOptionsColumns,
        question.options?.map((o) => o.label) ?? [],
      )
    : question.optionsColumns;
  const layout = getOptionsLayout(effectiveColumns, question.optionsAlign);
  const layoutStyle = isMobileView
    ? applyMobileOptionsGridOverride(layout.style, effectiveColumns)
    : layout.style;

  // 기타 입력란(1d): 선택한 allowTextInput 옵션들의 입력란을 옵션 그리드 아래
  // 선택 순서(currentValues 순서)대로 [옵션 라벨 칩 | 풀폭 입력란] 행으로 쌓는다.
  const textInputEntries = currentValues
    .map((val) => (isOtherChoiceValue(val) ? val.selectedValue : val))
    .filter((val): val is string => typeof val === 'string')
    .map((val) => question.options?.find((option) => option.allowTextInput && option.value === val))
    .filter((option): option is QuestionOption => Boolean(option))
    .map((option) => ({
      option,
      label: substituteTokens(option.label, attrs, quotes).trim() || '(라벨 없음)',
    }));

  return (
    <div className="space-y-3">
      <div className={layout.className} style={layoutStyle}>
        {question.options?.map((option: QuestionOption) => {
          const checked = isChecked(option.value);
          const disabled = !canSelect(option.value);

          return (
            // items-start + mt-1: 라벨이 2줄로 감겨도 체크박스가 첫 줄 중앙에 고정 (한 줄일 때 위치 동일)
            <div key={option.id} className="flex items-start space-x-3">
              <input
                type="checkbox"
                id={`${question.id}-${option.id}`}
                checked={checked}
                disabled={disabled}
                onChange={(e) => handleOptionChange(option.value, e.target.checked)}
                className={`mt-1 h-4 w-4 shrink-0 rounded border-gray-300 text-blue-600 focus:ring-blue-500 ${
                  checked && isPriorChoice(priorHighlight, question.id, option.value)
                    ? PRIOR_HIGHLIGHT_CONTROL_CLS
                    : ''
                } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
              />
              <label
                htmlFor={`${question.id}-${option.id}`}
                className={`flex-1 text-base whitespace-pre-line text-gray-700 ${
                  disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
                }`}
              >
                {substituteTokens(option.label, attrs, quotes)}
              </label>
            </div>
          );
        })}
      </div>

      <OptionTextInputStack questionId={question.id} entries={textInputEntries} />

      {(maxSelections !== undefined || minSelections !== undefined) && (
        <div className="border-t border-gray-200 pt-2">
          <div className="flex items-center justify-between text-sm">
            <span className="text-gray-600">
              {maxSelections !== undefined && maxSelections > 0
                ? systemText('choice.selectedCountOf', locale, {
                    count: currentCount,
                    max: maxSelections,
                  })
                : systemText('choice.selectedCount', locale, { count: currentCount })}
            </span>
            {isMinNotMet && (
              <span className="text-orange-600">
                {systemText('choice.minSelections', locale, { min: minSelections ?? 0 })}
              </span>
            )}
            {isMaxReached && (
              <span className="text-blue-600">{systemText('choice.maxReached', locale)}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// 드롭다운(Select) 질문 컴포넌트
function SelectQuestion({
  question,
  value,
  onChange,
}: {
  question: Question;
  value: SingleChoiceResponse;
  onChange: (value: SingleChoiceResponse) => void;
}) {
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  const priorHighlight = usePriorHighlight();
  const locale = useInlineSurveyLocale();
  // OtherChoiceValue fallback: snapshot 호환 (Phase 7 cleanup 까지 유지)
  const selectedValue = isOtherChoiceValue(value)
    ? value.selectedValue
    : typeof value === 'string'
      ? value
      : '';
  const legacyOtherInput = isOtherChoiceValue(value) ? (value.otherValue ?? '') : '';

  const selectedOption = question.options?.find((opt) => opt.value === selectedValue);

  const handleSelectChange = (newValue: string) => {
    // 선택해제
    if (!newValue) {
      onChange('');
      return;
    }
    const opt = question.options?.find((o) => o.value === newValue);
    // other-option 매직 ID — OtherChoiceValue 호환 fallback (@deprecated)
    if (opt?.id === 'other-option') {
      onChange({
        selectedValue: newValue,
        otherValue: legacyOtherInput,
        hasOther: true,
      });
    } else {
      onChange(newValue);
    }
  };

  // OtherChoiceValue 경로 (other-option 전용, deprecated)
  const handleLegacyOtherInputChange = (inputValue: string) => {
    if (selectedValue) {
      const opt = question.options?.find((o) => o.value === selectedValue);
      if (opt?.id === 'other-option') {
        onChange({
          selectedValue,
          otherValue: inputValue,
          hasOther: true,
        });
      }
    }
  };

  const showLegacyOtherInput = selectedOption?.id === 'other-option';
  const showAllowTextInput = !showLegacyOtherInput && selectedOption?.allowTextInput === true;

  return (
    <div className="space-y-3">
      <select
        value={selectedValue}
        onChange={(e) => handleSelectChange(e.target.value)}
        className={`w-full rounded-lg border border-gray-300 p-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500 ${
          isPriorChoice(priorHighlight, question.id, selectedValue) ? PRIOR_HIGHLIGHT_TEXT_CLS : ''
        }`}
      >
        <option value="">{systemText('input.selectPlaceholder', locale)}</option>
        {question.options?.map((option: QuestionOption) => (
          <option key={option.id} value={option.value}>
            {substituteTokens(option.label, attrs, quotes)}
          </option>
        ))}
      </select>

      {/* allowTextInput 옵션 선택 시 인라인 텍스트 입력 */}
      {showAllowTextInput && selectedOption && (
        <OptionTextInput questionId={question.id} option={selectedOption} className="w-full" />
      )}

      {/* other-option 매직 ID 호환 경로 (@deprecated) */}
      {showLegacyOtherInput && (
        <Input
          placeholder={systemText('input.otherPlaceholder', locale)}
          value={legacyOtherInput}
          onChange={(e) => handleLegacyOtherInputChange(e.target.value)}
          className="w-full"
        />
      )}
    </div>
  );
}

/** 장문형 입력칸의 기본 줄 수 — inputRows 미지정 문항의 기존 높이. */
const TEXTAREA_DEFAULT_ROWS = 4;

/** 1~20 줄 수로 접는다. 범위 밖·비정수는 기본값. */
function clampInputRows(rows: number | null | undefined, fallback: number): number {
  if (typeof rows !== 'number' || !Number.isFinite(rows)) return fallback;
  return Math.min(20, Math.max(1, Math.floor(rows)));
}

/** 운영자가 placeholder 를 적지 않았을 때의 기본 문구. 형식 칸은 예시 값이 가장 친절하다. */
function defaultPlaceholder(
  isNumberMode: boolean,
  format: InputFormat | null,
  locale: SurveyLocale,
): string {
  if (format) return formatSampleValue(format);
  return systemText(isNumberMode ? 'input.placeholderNumber' : 'input.placeholder', locale);
}

// 단답형(text) prefill 지원 컴포넌트
/**
 * 장문형 입력 — 응답 품질 위반(최소·최대 글자 수·의미 없는 입력)은 칸을 벗어난 뒤 입력칸 아래에
 * 보인다. 치는 동안 띄우면 한글 조합 중 첫 자모(ㅇ)에 "자음만으로는 답할 수 없다" 가 스친다.
 */
function TextareaResponseInput({
  question,
  value,
  onChange,
  priorAnswers,
  priorHighlightCls,
}: {
  question: Question;
  value: unknown;
  onChange: (v: unknown) => void;
  priorAnswers: PriorAnswers | null;
  priorHighlightCls: string;
}) {
  const focus = useFieldFocus();
  const attrs = useContactAttrs();
  const locale = useInlineSurveyLocale();
  const quality = focus.focused
    ? null
    : resolveTextQualityViolation(question, value, attrs, priorAnswers, locale);
  const max = effectiveMaxLength(question.textValidation);
  const text = typeof value === 'string' ? value : '';
  // 줄 수 미지정이면 기존 4줄. 높이 늘리기를 켜면 줄 수가 최소 높이다.
  const rows = clampInputRows(question.inputRows, TEXTAREA_DEFAULT_ROWS);
  const autoGrow = question.inputAutoGrow === true;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useAutoGrowTextarea(textareaRef, text, autoGrow);
  return (
    <div className="w-full">
      <textarea
        ref={textareaRef}
        className={`w-full resize-none rounded-lg border border-gray-300 p-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500 ${autoGrow ? 'overflow-hidden' : ''} ${priorHighlightCls}`}
        rows={rows}
        placeholder={question.placeholder || systemText('input.placeholder', locale)}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onFocus={focus.onFocus}
        onBlur={focus.onBlur}
        {...(max !== null ? { maxLength: max } : {})}
      />
      {max !== null && <TextLengthCounter current={text.length} max={max} locale={locale} />}
      {quality && (
        <p className="mt-1 px-1 text-xs text-red-500" data-testid="text-quality-violation">
          * {quality.message}
        </p>
      )}
    </div>
  );
}

/** 「현재 / 최대자」 글자 수 표시 — 표 input 셀과 같은 모양. 상한에 닿으면 붉게. */
function TextLengthCounter({
  current,
  max,
  locale,
}: {
  current: number;
  max: number;
  locale: SurveyLocale;
}) {
  return (
    <div className="mt-1 flex justify-end px-1" data-testid="text-length-counter">
      <p className="text-xs text-gray-500">
        <span className={current >= max ? 'font-medium text-red-500' : ''}>{current}</span>
        {' / '}
        {systemText('input.charLimit', locale, { max })}
      </p>
    </div>
  );
}

function TextResponseInput({
  question,
  value,
  onChange,
  attrs,
}: {
  question: Question;
  value: unknown;
  onChange: (v: unknown) => void;
  attrs: Record<string, string>;
}) {
  // prefill·빈값 기본치는 응답자의 입력이 아니다 — 쓰기 직전에 호스트에게 알린다.
  const { markSeedWrite } = useResponseSources();
  // 명단 값이 비면 잠그지 않는다 — 그 문항은 응답자가 직접 적는 평범한 단답형이다(token-prefill).
  const prefilledValue = resolveTokenPrefill(question.defaultValueTemplate, attrs) ?? '';
  const isPrefilled = prefilledValue !== '';
  const currentValue = typeof value === 'string' ? value : '';
  const isNumberMode = question.inputType === 'number';
  const format = isInputFormat(question.inputType) ? question.inputType : null;
  // 응답 품질 검사 — 평문 모드·손대지 않은 이월 값 면제 판정은 검증 쪽 함수가 쥔다.
  // 문구는 포커스가 빠진 뒤에만(형식 검사와 같은 규칙 — 한글 조합 중 자모에 반응하지 않게).
  const { answers: priorAnswersForQuality } = usePriorAnswers();
  const focus = useFieldFocus();
  const locale = useInlineSurveyLocale();
  const qualityViolation = focus.focused
    ? null
    : resolveTextQualityViolation(question, currentValue, attrs, priorAnswersForQuality, locale);
  // 입력 상한 — 표 input 셀의 inputMaxLength 와 같은 하드 캡 + 글자 수 표시. 평문 모드에서만.
  const maxLength =
    isPlainTextInput(question) && !isPrefilled ? effectiveMaxLength(question.textValidation) : null;
  // 여러 줄 — 평문 모드에서만. 숫자·형식 칸은 한 줄 값을 전제로 한 서식·정돈 훅이 붙어 있다.
  // 줄 수 2 이상이거나 높이 늘리기를 켜면 textarea 로 그리고, 줄 수는 최소 높이가 된다.
  const isFreeText = !isNumberMode && !format;
  const multilineRows = isFreeText ? clampInputRows(question.inputRows, 1) : 1;
  const autoGrow = isFreeText && question.inputAutoGrow === true;
  const isMultiline = multilineRows >= 2 || autoGrow;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useAutoGrowTextarea(
    textareaRef,
    isPrefilled ? prefilledValue : currentValue,
    isMultiline && autoGrow,
  );

  const { displayValue, handleChange, handleFocus, handleBlur, unitReading, rangeViolation } =
    useFormattedNumericInput({
      rawValue: currentValue,
      onRawChange: onChange,
      numberFormat: question.numberFormat,
      enabled: isNumberMode,
      locale,
    });

  // 형식 칸의 blur 정돈·위반 문구. 프리필 잠금 칸은 응답자가 못 고치므로 대상이 아니고,
  // 이월 값을 손대지 않은 칸도 대상이 아니다(prior-answers 의 면제 규칙).
  const { answers: priorAnswersForFormat } = usePriorAnswers();
  const priorHighlight = usePriorHighlight();
  const formatField = useInputFormatField({
    format,
    rawValue: currentValue,
    onRawChange: onChange,
    enabled: !isPrefilled,
    priorOriginal: priorAnswerText(priorAnswersForFormat, question.id),
  });

  // prefill 결과가 바뀔 때만 저장값을 덮어쓴다. value/onChange 는 effect event 로 실행 시점의
  // 최신값을 읽는다(표 셀 input-cell.tsx 와 동일 사유 — value 를 deps 에 넣으면 재기록 루프 위험).
  const applyPrefill = useEffectEvent(() => {
    if (isPrefilled && value !== prefilledValue) {
      markSeedWrite?.(question.id);
      onChange(prefilledValue);
    }
  });
  useEffect(() => {
    applyPrefill();
  }, [isPrefilled, prefilledValue]);

  // 숫자 모드 + emptyDefault 정의 + 토큰 prefill 아님 + 값 미존재 → 첫 진입 시 자동 채움.
  // 응답자가 지워 빈 문자열이 되면 재채움하지 않음(의도 보존).
  //
  // **이월 값이 있는 문항은 건드리지 않는다.** 이 effect 는 자식이라 부모의 이월 값
  // 프리필보다 먼저 돈다 — 여기서 기본값을 써 버리면 프리필이 "이미 값이 있다"고 보고
  // 건너뛰어, 지난 회차 값이 0 으로 조용히 바뀐 채 제출된다.
  const { answers: priorAnswersForDefault } = usePriorAnswers();
  const hasPriorValue = hasPriorAnswer(priorAnswersForDefault, question.id);
  const applyEmptyDefault = useEffectEvent(() => {
    if (
      !isPrefilled &&
      !hasPriorValue &&
      isNumberMode &&
      typeof question.emptyDefault === 'number' &&
      (value === undefined || value === null)
    ) {
      markSeedWrite?.(question.id);
      onChange(String(question.emptyDefault));
    }
  });
  useEffect(() => {
    applyEmptyDefault();
  }, [value, isPrefilled, hasPriorValue, isNumberMode, question.emptyDefault]);

  const priorCls =
    !isPrefilled && isPriorText(priorHighlight, question.id, currentValue)
      ? PRIOR_HIGHLIGHT_TEXT_CLS
      : '';

  return (
    <div className="w-full">
      {isMultiline ? (
        <textarea
          ref={textareaRef}
          rows={multilineRows}
          placeholder={question.placeholder || defaultPlaceholder(false, null, locale)}
          value={isPrefilled ? prefilledValue : currentValue}
          onChange={(e) => onChange(e.target.value)}
          onFocus={focus.onFocus}
          onBlur={focus.onBlur}
          className={`w-full resize-none rounded-lg border border-gray-300 p-3 text-base focus:border-blue-500 focus:ring-2 focus:ring-blue-500 ${autoGrow ? 'overflow-hidden' : ''} ${priorCls}`}
          disabled={isPrefilled}
          data-prefilled={isPrefilled || undefined}
          {...(maxLength !== null ? { maxLength } : {})}
        />
      ) : (
        <Input
          type="text"
          inputMode={isNumberMode ? 'decimal' : formatField.inputMode}
          placeholder={question.placeholder || defaultPlaceholder(isNumberMode, format, locale)}
          value={isPrefilled ? prefilledValue : displayValue}
          onChange={format ? formatField.handleChange : handleChange}
          onFocus={() => {
            handleFocus();
            formatField.handleFocus();
            focus.onFocus();
          }}
          onBlur={() => {
            handleBlur();
            formatField.handleBlur();
            focus.onBlur();
          }}
          className={`w-full text-base ${priorCls}`}
          disabled={isPrefilled}
          data-prefilled={isPrefilled || undefined}
          {...(maxLength !== null ? { maxLength } : {})}
        />
      )}
      {maxLength !== null && (
        <TextLengthCounter current={currentValue.length} max={maxLength} locale={locale} />
      )}
      {(unitReading || rangeViolation || formatField.violation || qualityViolation) &&
        !isPrefilled && (
          <div className="mt-1 space-y-0.5 px-1">
            {unitReading && <p className="text-muted-foreground text-xs">{unitReading}</p>}
            {rangeViolation && <p className="text-xs text-red-500">* {rangeViolation}</p>}
            {formatField.violation && (
              <p className="text-xs text-red-500">* {formatField.violation}</p>
            )}
            {qualityViolation && (
              <p className="text-xs text-red-500" data-testid="text-quality-violation">
                * {qualityViolation.message}
              </p>
            )}
          </div>
        )}
    </div>
  );
}
