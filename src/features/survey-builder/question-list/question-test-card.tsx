'use client';

import { useMemo } from 'react';

import { Input } from '@/components/ui/input';
import { ChoiceTableResponse } from '@/features/question-renderer/choice-table-response';
import { withResolvedMaxSelections } from '@/features/question-renderer/utils/dynamic-selection-limit';
import { useClearDeselectedOptionTexts } from '@/features/question-renderer/hooks/use-clear-deselected-option-texts';
import { computeTableEstimatedHeight } from '@/features/question-renderer/hooks/use-row-heights';
import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import { NoticeRenderer } from '@/features/question-renderer/notice-renderer';
import { OptionTextInput } from '@/features/question-renderer/option-text-input';
import { OptionTextInputStack } from '@/features/question-renderer/option-text-input-stack';
import {
  OPTION_TEXT_BARE_INPUT_CLS,
  OptionTextRow,
} from '@/features/question-renderer/option-text-row';
import {
  RadioQuestionScaleSlider,
  useRadioQuestionScaleSlider,
} from '@/features/question-renderer/radio-question-scale-slider';
import { RankingQuestion } from '@/features/question-renderer/ranking-question';
import { ResponseSourcesProvider } from '@/features/question-renderer/response-sources';
import { UserDefinedMultiLevelSelect } from '@/features/question-renderer/user-defined-multi-level-select';
import {
  DYNAMIC_ROW_SELECTIONS_KEY,
  getDynamicRowSelections,
  updateDynamicRowSelections,
} from '@/utils/dynamic-row-selection-sidecar';
import { getOptionsLayout } from '@/features/question-renderer/utils/options-layout';
import { previewResponseSources } from '@/features/survey-builder/stores/preview-response-sources';
import { useSurveyBuilderStore } from '@/features/survey-builder/stores/survey-store';
import { useTestResponseStore } from '@/features/survey-builder/stores/test-response-store';
import { useAnswerQuotes, useContactAttrs } from '@/features/question-renderer/contact-attrs-context';
import {
  applyExclusiveSelection,
  choiceValueKey,
  countSelectionsTowardMax,
  satisfiesMinSelections,
} from '@/features/question-renderer/utils/exclusive-choice';
import { substituteTokensInHtml } from '@/lib/survey/substitute-tokens';
import { Question, SurveyLookup } from '@/types/survey';
import { evaluateNumericComparisonV2 } from '@/utils/branch-logic';
import { isChoiceTableSource } from '@/utils/choice-source';

import { ConditionDebugPanel } from './condition-debug-panel';
import { LazyMount } from './sortable-question-list';

// 기타 옵션 관련 타입 정의
type OtherChoiceValue = {
  selectedValue: string;
  otherValue?: string;
  hasOther: true;
};

export function isOtherChoiceValue(value: unknown): value is OtherChoiceValue {
  if (!value || typeof value !== 'object') return false;
  return (
    'selectedValue' in value &&
    typeof (value as { selectedValue: unknown }).selectedValue === 'string' &&
    'hasOther' in value &&
    (value as { hasOther: unknown }).hasOther === true
  );
}

type SingleChoiceResponse = string | null | OtherChoiceValue;
type MultiChoiceResponse = Array<string | OtherChoiceValue>;

// 테스트 모드용 Radio 질문 컴포넌트
function RadioTestInput({
  question,
  value,
  onChange,
  titleElementId,
}: {
  question: Question;
  value: SingleChoiceResponse;
  onChange: (value: SingleChoiceResponse) => void;
  /** 카드 머리의 제목 요소 id — 척도 슬라이더로 그릴 때의 낭독 이름. 보기 목록은 쓰지 않는다 */
  titleElementId?: string | undefined;
}) {
  const otherInput = isOtherChoiceValue(value) ? (value.otherValue ?? '') : '';

  const handleOptionChange = (optionValue: string, optionId: string) => {
    const isOtherOption = optionId === 'other-option';
    const isSelected = isOtherChoiceValue(value)
      ? value.selectedValue === optionValue
      : value === optionValue;

    if (isSelected) {
      onChange(null);
      return;
    }

    if (isOtherOption) {
      onChange({
        selectedValue: optionValue,
        otherValue: otherInput,
        hasOther: true,
      });
    } else {
      onChange(optionValue);
    }
  };

  const handleOtherInputChange = (inputValue: string) => {
    if (isOtherChoiceValue(value)) {
      onChange({
        ...value,
        otherValue: inputValue,
      });
    }
  };

  const isSelected = (optionValue: string) => {
    if (isOtherChoiceValue(value)) {
      return value.selectedValue === optionValue;
    }
    return value === optionValue;
  };

  // 척도 슬라이더(문항 설정) — 응답 화면의 라디오 문항과 같은 조각을 부른다(그릴지의 판정이 한 곳).
  // 모델이 없으면(설정 없음·폴백) 아래 보기 목록이 지금과 똑같이 그려진다.
  const sliderModel = useRadioQuestionScaleSlider(question);
  if (sliderModel) {
    const selectedValue = isOtherChoiceValue(value) ? value.selectedValue : value;
    return (
      <RadioQuestionScaleSlider
        question={question}
        model={sliderModel}
        selectedValue={typeof selectedValue === 'string' ? selectedValue : null}
        onToggleOption={handleOptionChange}
        titleElementId={titleElementId}
      />
    );
  }

  const layout = getOptionsLayout(question.optionsColumns, question.optionsAlign);

  // 기타 입력란: 응답 페이지(question-input)·표 셀과 같은 패턴 — 옵션 그리드 칸 안이 아니라
  // 그리드 아래에 [옵션 라벨 칩 | 풀폭 입력란] 행으로 렌더한다. 칸 안에 두면 열 폭에 갇혀 좁아진다.
  const selectedTextOption = question.options?.find(
    (option) => option.id !== 'other-option' && option.allowTextInput && isSelected(option.value),
  );
  const selectedLegacyOther = question.options?.find(
    (option) => option.id === 'other-option' && isSelected(option.value),
  );

  return (
    <div className="space-y-3">
      <div className={layout.className} style={layout.style}>
        {question.options?.map((option) => (
          // items-start + mt-0.5: 라벨(text-sm)이 2줄로 감겨도 라디오가 첫 줄 중앙에 고정
          <div key={option.id} className="flex items-start space-x-3">
            <input
              type="radio"
              id={`${question.id}-${option.id}`}
              name={question.id}
              value={option.value}
              checked={isSelected(option.value)}
              onChange={() => handleOptionChange(option.value, option.id)}
              onClick={() => handleOptionChange(option.value, option.id)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <label
              htmlFor={`${question.id}-${option.id}`}
              onClick={(e) => {
                e.preventDefault();
                handleOptionChange(option.value, option.id);
              }}
              className="flex-1 cursor-pointer text-sm whitespace-pre-line text-gray-700"
            >
              {option.label}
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
              label: selectedTextOption.label.trim() || '(라벨 없음)',
            },
          ]}
        />
      )}
      {/* other-option 매직 ID 호환 경로 (@deprecated) — 같은 셸로 그린다 */}
      {selectedLegacyOther && (
        <OptionTextRow label={selectedLegacyOther.label.trim() || '기타'}>
          <input
            type="text"
            aria-label={selectedLegacyOther.label.trim() || '기타'}
            placeholder="기타 내용을 입력하세요..."
            value={otherInput}
            onChange={(e) => handleOtherInputChange(e.target.value)}
            className={OPTION_TEXT_BARE_INPUT_CLS}
          />
        </OptionTextRow>
      )}
    </div>
  );
}

// 테스트 모드용 Checkbox 질문 컴포넌트
function CheckboxTestInput({
  question,
  value,
  onChange,
}: {
  question: Question;
  value: MultiChoiceResponse;
  onChange: (value: MultiChoiceResponse) => void;
}) {
  const currentValues = useMemo<MultiChoiceResponse>(
    () => (Array.isArray(value) ? (value as MultiChoiceResponse) : []),
    [value],
  );

  const otherInputs = useMemo(() => {
    const newOtherInputs: Record<string, string> = {};
    currentValues.forEach((val) => {
      if (isOtherChoiceValue(val)) {
        newOtherInputs[val.selectedValue] = val.otherValue || '';
      }
    });
    return newOtherInputs;
  }, [currentValues]);

  // 단독 선택 보기 판정 — 응답 페이지(question-input CheckboxQuestion)와 같은 규칙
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

  const handleOptionChange = (optionValue: string, optionId: string, isChecked: boolean) => {
    let newValues = [...currentValues];
    const isOtherOption = optionId === 'other-option';

    if (isChecked) {
      // 최대 선택 개수 체크 — 단독 선택 보기는 예외(고르면 그것 하나만 남는다)
      // 개수는 단독 보기를 뺀 것으로 센다 — 「없음」이 골라진 상태에서 일반 보기를 누르면 「없음」이 풀린다
      const maxSelections = question.maxSelections;
      if (
        !isExclusiveChoiceValue(optionValue) &&
        maxSelections !== undefined &&
        maxSelections > 0 &&
        countSelectionsTowardMax(newValues, isExclusiveChoiceValue) >= maxSelections
      ) {
        return;
      }

      const picked: MultiChoiceResponse[number] = isOtherOption
        ? {
            selectedValue: optionValue,
            otherValue: otherInputs[optionValue] || '',
            hasOther: true,
          }
        : optionValue;
      newValues = applyExclusiveSelection<MultiChoiceResponse[number]>(
        newValues,
        picked,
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

  const handleOtherInputChange = (optionValue: string, inputValue: string) => {
    const newValues = currentValues.map((val) => {
      if (isOtherChoiceValue(val) && val.selectedValue === optionValue) {
        return { ...val, otherValue: inputValue };
      }
      return val;
    });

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
  const isMinNotMet = !satisfiesMinSelections(
    currentValues,
    minSelections,
    isExclusiveChoiceValue,
  );

  const canSelect = (optionValue: string) => {
    if (isChecked(optionValue)) return true; // 이미 선택된 것은 해제 가능
    if (isMaxReached) return isExclusiveChoiceValue(optionValue); // 단독 선택 보기만 예외
    return true;
  };

  const layout = getOptionsLayout(question.optionsColumns, question.optionsAlign);

  // 기타 입력란: 응답 페이지(question-input)·표 셀과 같은 패턴 — 선택 순서(currentValues)대로
  // 옵션 그리드 아래에 [옵션 라벨 칩 | 풀폭 입력란] 행으로 쌓는다. 칸 안에 두면 열 폭에 갇혀 좁아진다.
  const selectedValues = currentValues
    .map((val) => (isOtherChoiceValue(val) ? val.selectedValue : val))
    .filter((val): val is string => typeof val === 'string');
  const textInputEntries = selectedValues
    .map((val) =>
      question.options?.find(
        (option) => option.id !== 'other-option' && option.allowTextInput && option.value === val,
      ),
    )
    .filter((option) => option !== undefined)
    .map((option) => ({ option, label: option.label.trim() || '(라벨 없음)' }));
  const legacyOtherOptions = selectedValues
    .map((val) =>
      question.options?.find((option) => option.id === 'other-option' && option.value === val),
    )
    .filter((option) => option !== undefined);

  return (
    <div className="space-y-3">
      <div className={layout.className} style={layout.style}>
        {question.options?.map((option) => {
          const checked = isChecked(option.value);
          const disabled = !canSelect(option.value);

          return (
            // items-start + mt-0.5: 라벨(text-sm)이 2줄로 감겨도 체크박스가 첫 줄 중앙에 고정
            <div key={option.id} className="flex items-start space-x-3">
              <input
                type="checkbox"
                id={`${question.id}-${option.id}`}
                checked={checked}
                disabled={disabled}
                onChange={(e) => handleOptionChange(option.value, option.id, e.target.checked)}
                className={`mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-blue-600 focus:ring-blue-500 ${
                  disabled ? 'cursor-not-allowed opacity-50' : ''
                }`}
              />
              <label
                htmlFor={`${question.id}-${option.id}`}
                className={`flex-1 text-sm whitespace-pre-line text-gray-700 ${
                  disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
                }`}
              >
                {option.label}
              </label>
            </div>
          );
        })}
      </div>

      <OptionTextInputStack questionId={question.id} entries={textInputEntries} />

      {/* other-option 매직 ID 호환 경로 (@deprecated) — 같은 셸로 그린다 */}
      {legacyOtherOptions.map((option) => (
        <OptionTextRow key={option.id} label={option.label.trim() || '기타'}>
          <input
            type="text"
            aria-label={option.label.trim() || '기타'}
            placeholder="기타 내용을 입력하세요..."
            value={otherInputs[option.value] || ''}
            onChange={(e) => handleOtherInputChange(option.value, e.target.value)}
            className={OPTION_TEXT_BARE_INPUT_CLS}
          />
        </OptionTextRow>
      ))}

      {/* 선택 개수 표시 */}
      {(maxSelections !== undefined || minSelections !== undefined) && (
        <div className="border-t border-gray-200 pt-2">
          <div className="flex items-center justify-between text-sm">
            <span className="text-gray-600">
              {maxSelections !== undefined && maxSelections > 0
                ? `${currentCount}/${maxSelections}개 선택됨`
                : `${currentCount}개 선택됨`}
            </span>
            {isMinNotMet && (
              <span className="text-orange-600">최소 {minSelections}개 이상 선택해주세요</span>
            )}
            {isMaxReached && <span className="text-blue-600">최대 선택 개수에 도달했습니다</span>}
          </div>
        </div>
      )}
    </div>
  );
}

// 테스트 모드용 Select 질문 컴포넌트
function SelectTestInput({
  question,
  value,
  onChange,
}: {
  question: Question;
  value: SingleChoiceResponse;
  onChange: (value: SingleChoiceResponse) => void;
}) {
  const selectedValue = isOtherChoiceValue(value) ? value.selectedValue : value || '';
  const otherInput = isOtherChoiceValue(value) ? (value.otherValue ?? '') : '';

  const handleSelectChange = (newValue: string) => {
    const selectedOption = question.options?.find((opt) => opt.value === newValue);

    if (selectedOption?.id === 'other-option') {
      onChange({
        selectedValue: newValue,
        otherValue: otherInput,
        hasOther: true,
      });
    } else {
      onChange(newValue);
    }
  };

  const handleOtherInputChange = (inputValue: string) => {
    if (selectedValue) {
      const selectedOption = question.options?.find((opt) => opt.value === selectedValue);
      if (selectedOption?.id === 'other-option') {
        onChange({
          selectedValue,
          otherValue: inputValue,
          hasOther: true,
        });
      }
    }
  };

  const showOtherInput = () => {
    if (!selectedValue) return false;
    const selectedOption = question.options?.find((opt) => opt.value === selectedValue);
    return selectedOption?.id === 'other-option';
  };

  return (
    <div className="space-y-3">
      <select
        value={selectedValue}
        onChange={(e) => handleSelectChange(e.target.value)}
        className="w-full rounded-lg border border-gray-300 p-3 focus:border-blue-500 focus:ring-2 focus:ring-blue-500"
      >
        <option value="">선택하세요...</option>
        {question.options?.map((option) => (
          <option key={option.id} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>

      {showOtherInput() && (
        <div>
          <Input
            placeholder="기타 내용을 입력하세요..."
            value={otherInput}
            onChange={(e) => handleOtherInputChange(e.target.value)}
            className="w-full"
          />
        </div>
      )}

      {(() => {
        if (!selectedValue) return null;
        const selectedOption = question.options?.find((opt) => opt.value === selectedValue);
        if (!selectedOption || selectedOption.id === 'other-option') return null;
        if (!selectedOption.allowTextInput) return null;
        return (
          <OptionTextInput questionId={question.id} option={selectedOption} className="w-full" />
        );
      })()}
    </div>
  );
}

// 질문 타입별 테스트 입력 컴포넌트
function QuestionTestInput({
  question: questionProp,
  value,
  onChange: onChangeProp,
  allResponses,
  allQuestions,
  selectedDynamicRowIds,
  onDynamicRowSelectionChange,
  titleElementId,
}: {
  question: Question;
  value: unknown;
  onChange: (value: unknown) => void;
  allResponses: Record<string, unknown>;
  allQuestions: Question[];
  selectedDynamicRowIds: string[];
  onDynamicRowSelectionChange: (rowIds: string[]) => void;
  titleElementId?: string | undefined;
}) {
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  // 응답 화면(QuestionInput)과 같이 — 최대 선택 개수가 다른 문항 응답을 따라가면 상한을 갈아 끼운다.
  const question = withResolvedMaxSelections(questionProp, allResponses);
  // 응답 화면(QuestionInput)과 같이 — 답이 바뀌면 선택이 풀린 기타·상세 기재 입력값을 비운다.
  const onChange = useClearDeselectedOptionTexts(question, onChangeProp);

  // choice_opt 테이블 소스 라디오/체크박스는 switch 진입 전에 단일 가드로 분기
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
        ignoreDisplayConditions
        selectedDynamicRowIds={selectedDynamicRowIds}
        onDynamicRowSelectionChange={onDynamicRowSelectionChange}
      />
    );
  }

  switch (question.type) {
    case 'text':
      return (
        <Input
          placeholder={question.placeholder || '답변을 입력하세요...'}
          value={(value as string) || ''}
          onChange={(e) => onChange(e.target.value)}
          className="w-full"
        />
      );

    case 'textarea':
      return (
        <textarea
          className="w-full resize-none rounded-lg border border-gray-300 p-3 focus:border-blue-500 focus:ring-2 focus:ring-blue-500"
          rows={3}
          placeholder={question.placeholder || '답변을 입력하세요...'}
          value={(value as string) || ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );

    case 'radio':
      return (
        <RadioTestInput
          question={question}
          value={value as SingleChoiceResponse}
          onChange={onChange as (value: SingleChoiceResponse) => void}
          titleElementId={titleElementId}
        />
      );

    case 'checkbox':
      return (
        <CheckboxTestInput
          question={question}
          value={value as MultiChoiceResponse}
          onChange={onChange as (value: MultiChoiceResponse) => void}
        />
      );

    case 'select':
      return (
        <SelectTestInput
          question={question}
          value={value as SingleChoiceResponse}
          onChange={onChange as (value: SingleChoiceResponse) => void}
        />
      );

    case 'multiselect':
      return question.selectLevels ? (
        <UserDefinedMultiLevelSelect
          levels={question.selectLevels}
          values={Array.isArray(value) ? value : []}
          onChange={onChange}
          className="w-full"
        />
      ) : null;

    case 'ranking':
      return <RankingQuestion question={question} value={value} onChange={(v) => onChange(v)} />;

    case 'table':
      return question.tableColumns && question.tableRowsData ? (
        <InteractiveTableResponse
          questionId={question.id}
          tableTitle={question.tableTitle}
          columns={question.tableColumns}
          rows={question.tableRowsData}
          tableHeaderGrid={question.tableHeaderGrid ?? undefined}
          value={
            typeof value === 'object' && value !== null
              ? (value as Record<string, unknown>)
              : undefined
          }
          onChange={onChange}
          choiceGroups={question.choiceGroups}
          className="border-0 shadow-none"
          dynamicRowConfigs={question.dynamicRowConfigs}
          rowRepeatConfig={question.rowRepeatConfig}
          stagedRowsConfig={question.stagedRowsConfig}
          allResponses={allResponses}
          allQuestions={allQuestions}
          ignoreDisplayConditions
          hideColumnLabels={question.hideColumnLabels}
          stickyColumnCount={question.stickyColumnCount}
          fitTableToWidth={question.fitTableToWidth ?? false}
          mobileOriginalTable={question.mobileOriginalTable}
          mobileTableDisplayMode={question.mobileTableDisplayMode}
          mobileDrilldownOmitLeadingColumns={question.mobileDrilldownOmitLeadingColumns}
          mobileItemCardBlockColumns={question.mobileItemCardBlockColumns}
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
        />
      ) : (
        <div className="py-4 text-center text-gray-500">테이블이 구성되지 않았습니다.</div>
      );

    case 'notice':
      return (
        <NoticeRenderer
          content={substituteTokensInHtml(question.noticeContent || '', attrs, quotes)}
          bgColor={question.noticeBgColor}
          requiresAcknowledgment={question.requiresAcknowledgment}
          value={typeof value === 'boolean' ? value : false}
          onChange={onChange}
          mode="preview"
        />
      );

    default:
      return (
        <div className="py-4 text-center text-gray-500">이 질문 유형은 테스트할 수 없습니다.</div>
      );
  }
}

// 테스트 모드용 인터랙티브 질문 카드 컴포넌트
/**
 * 실제 응답 렌더링 본문 — 편집 페이지 질문 카드의 미리보기로 사용.
 * 테스트 응답 스토어에 입력이 쌓이며(저장 안 됨) 분기·검증 동작까지 실제와 동일하다.
 * 카드 껍데기(번호·제목·설명)는 호출부(SortableQuestion)가 소유한다.
 */
export function QuestionTestBody({
  question,
  lookups = [],
  titleElementId,
}: {
  question: Question;
  /** 분기 조건 우변 LUT 룩업 평가에 사용. currentSurvey.lookups 를 전달. */
  lookups?: SurveyLookup[];
  /**
   * 카드 껍데기가 그린 문항 제목 요소의 id — 척도 슬라이더로 그리는 라디오 문항이 라디오 묶음의 낭독
   * 이름으로 가리킨다(응답 화면과 같은 규칙). 제목 요소 없이 본문만 그리는 자리는 넘기지 않는다.
   */
  titleElementId?: string | undefined;
}) {
  const testResponse = useTestResponseStore((s) => s.testResponses[question.id]);
  const updateTestResponse = useTestResponseStore((s) => s.updateTestResponse);
  // 디버그 패널 평가용 — 다른 질문 응답도 ctx 에 포함되도록 전체 testResponses 구독.
  const allTestResponses = useTestResponseStore((s) => s.testResponses);
  const allQuestions = useSurveyBuilderStore((s) => s.currentSurvey.questions);
  const selectedDynamicRowIds = getDynamicRowSelections(allTestResponses, question.id);
  const handleDynamicRowSelectionChange = (rowIds: string[]) => {
    updateTestResponse(
      DYNAMIC_ROW_SELECTIONS_KEY,
      updateDynamicRowSelections(allTestResponses[DYNAMIC_ROW_SELECTIONS_KEY], question.id, rowIds),
    );
  };
  // 토큰 치환 + 분기 조건 평가에 사용할 컨택 attrs (ContactAttrsProvider 가 주입).
  const attrs = useContactAttrs();

  const handleResponse = (value: unknown) => {
    updateTestResponse(
      question.id,
      value as string | string[] | Record<string, string | string[] | object>,
    );
  };

  // displayCondition 의 numericComparison 들을 평가해서 디버그 패널 prop 으로 변환.
  const debugConditions = useMemo(() => {
    const out: Array<{ label: string; result: ReturnType<typeof evaluateNumericComparisonV2> }> =
      [];
    const conds = question.displayCondition?.conditions ?? [];
    // responses 를 LookupEvalCtx 가 기대하는 형태로 평탄화 (table 응답만 의미 있음).
    const responsesShaped: Record<string, Record<string, string | undefined>> = {};
    for (const [qid, raw] of Object.entries(allTestResponses)) {
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const cells: Record<string, string | undefined> = {};
        for (const [cellId, cellVal] of Object.entries(raw as Record<string, unknown>)) {
          if (typeof cellVal === 'string') cells[cellId] = cellVal;
        }
        responsesShaped[qid] = cells;
      }
    }
    const ctx = { responses: responsesShaped, contactAttrs: attrs, lookups };

    conds.forEach((c, idx) => {
      const mainCmp = c.tableConditions?.numericComparison;
      const addCmp = c.additionalConditions?.numericComparison;
      if (mainCmp) {
        out.push({
          label: c.name?.trim() || `조건 ${idx + 1} (메인)`,
          result: evaluateNumericComparisonV2(mainCmp, '', ctx),
        });
      }
      if (addCmp) {
        out.push({
          label: `${c.name?.trim() || `조건 ${idx + 1}`} (추가)`,
          result: evaluateNumericComparisonV2(addCmp, '', ctx),
        });
      }
    });
    return out;
  }, [question.displayCondition, allTestResponses, attrs, lookups]);

  return (
    <ResponseSourcesProvider sources={previewResponseSources}>
      <div>
        <div className="space-y-3">
          {question.type === 'table' ? (
            <LazyMount
              questionId={question.id}
              estimatedHeight={computeTableEstimatedHeight(
                question.tableColumns ?? [],
                question.tableRowsData ?? [],
                question.tableHeaderGrid ?? undefined,
              )}
            >
              <QuestionTestInput
                question={question}
                value={testResponse}
                onChange={handleResponse}
                allResponses={allTestResponses}
                allQuestions={allQuestions}
                selectedDynamicRowIds={selectedDynamicRowIds}
                onDynamicRowSelectionChange={handleDynamicRowSelectionChange}
              />
            </LazyMount>
          ) : (
            <QuestionTestInput
              question={question}
              value={testResponse}
              onChange={handleResponse}
              allResponses={allTestResponses}
              allQuestions={allQuestions}
              selectedDynamicRowIds={selectedDynamicRowIds}
              onDynamicRowSelectionChange={handleDynamicRowSelectionChange}
              titleElementId={titleElementId}
            />
          )}
        </div>

        {debugConditions.length > 0 && (
          <div className="mt-4 space-y-2">
            <div className="text-xs font-semibold text-gray-500">표시 조건 평가</div>
            {debugConditions.map((c, idx) => (
              <ConditionDebugPanel key={idx} conditionLabel={c.label} result={c.result} />
            ))}
          </div>
        )}
      </div>
    </ResponseSourcesProvider>
  );
}
