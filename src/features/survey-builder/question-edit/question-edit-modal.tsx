'use client';

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import {
  AlertTriangle,
  CheckSquare,
  ChevronDown,
  Circle,
  Eye,
  FileText,
  History,
  Info,
  ListOrdered,
  Settings,
  Table,
  Type,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { CompleteQuestionWrite } from '@/db/schema/question-persisted-fields';
import { QuestionConditionEditor } from '@/features/survey-builder/condition/question-condition-editor';
import { useEnsureSurveyInDb } from '@/features/survey-builder/hooks/use-ensure-survey-in-db';
import { useSurveySync } from '@/features/survey-builder/hooks/use-survey-sync';
import {
  persistConditionRemaps,
  settleCreatedQuestion,
} from '@/features/survey-builder/lib/persist-question';
import {
  createAddLevelOption,
  createAddOption,
  createAddSelectLevel,
  createRemoveLevelOption,
  createRemoveOption,
  createRemoveSelectLevel,
  createUpdateLevelOption,
  createUpdateOption,
  createUpdateOptionWithParent,
  createUpdateSelectLevel,
} from '@/features/survey-builder/question-option-helpers';
import { useSurveyBuilderStore } from '@/features/survey-builder/stores/survey-store';
import { useSurveyUIStore } from '@/features/survey-builder/stores/ui-store';
import { useSyncLatestRef } from '@/hooks/use-latest-ref';
import { resolveQuestionTitleHtml, titleHtmlHasMarks } from '@/lib/survey/question-title-html';
import { isValidUUID } from '@/lib/utils';
import { client } from '@/shared/lib/rpc';
import { isOptionListType } from '@/types/question-types';
import { Question, type QuestionConditionGroup } from '@/types/survey';
import { collectChoiceOptCells, resolveChoiceOptions } from '@/utils/choice-source';
import { collectRankingOptCells } from '@/utils/ranking-source';
import { runAsyncAction } from '@/utils/run-async-action';

import { QuestionBasicTab } from './question-basic-tab';
import { SumConstraintEditor } from './sum-constraint-editor';
import { TableValidationEditor } from './table-validation-editor';

interface QuestionEditModalProps {
  questionId: string | null;
  isOpen: boolean;
  onClose: () => void;
}

/** 편집 모달 hydrate 용 formData 스냅샷 생성 (options/branchRule 은 깊은 복사) */
function buildFormDataFromQuestion(question: Question): Partial<Question> {
  // options의 각 항목과 branchRule을 깊은 복사
  const optionsWithDeepBranchRule = question.options
    ? question.options.map((option) => ({
        ...option,
        ...(option.branchRule !== undefined ? { branchRule: { ...option.branchRule } } : {}),
      }))
    : [];

  return {
    title: question.title,
    ...(question.description !== undefined ? { description: question.description } : {}),
    required: question.required,
    ...(question.requiredMessage !== undefined
      ? { requiredMessage: question.requiredMessage }
      : {}),
    ...(question.groupId !== undefined ? { groupId: question.groupId } : {}),
    questionCode: question.questionCode || '',
    isCustomSpssVarName: question.isCustomSpssVarName || false,
    exportLabel: question.exportLabel || '',
    options: optionsWithDeepBranchRule,
    selectLevels: question.selectLevels ? [...question.selectLevels] : [],
    // exactOptionalPropertyTypes 하에서 undefined 명시 대입이 불가하므로
    // 값이 있을 때만 키를 싣는다 (없으면 키 부재 = 기존 undefined 와 동등).
    ...(question.tableTitle !== undefined ? { tableTitle: question.tableTitle } : {}),
    tableColumns: question.tableColumns ? [...question.tableColumns] : [],
    tableRowsData: question.tableRowsData ? [...question.tableRowsData] : [],
    ...(question.tableHeaderGrid !== undefined
      ? { tableHeaderGrid: question.tableHeaderGrid }
      : {}),
    allowOtherOption: question.allowOtherOption || false,
    ...(question.optionsColumns !== undefined ? { optionsColumns: question.optionsColumns } : {}),
    ...(question.optionsAlign !== undefined ? { optionsAlign: question.optionsAlign } : {}),
    ...(question.mobileOptionsColumns !== undefined
      ? { mobileOptionsColumns: question.mobileOptionsColumns }
      : {}),
    // 문항의 슬라이더 방향 — 싣지 않으면 켜진 문항을 열었을 때 스위치가 꺼져 보이고, 그대로 켜면 저장본의
    // 방향이 기본 방향으로 덮인다. 꺼진 문항(키 없음·빌더가 끈 null)은 싣지 않는다: 폼이 건드리지 않은
    // 필드는 부분 수정에서 「그대로 두기」여야 한다(끄기는 스위치가 null 을 적는다).
    ...(question.scaleSlider != null ? { scaleSlider: question.scaleSlider } : {}),
    ...(question.rankingConfig !== undefined ? { rankingConfig: question.rankingConfig } : {}),
    ...(question.minSelections !== undefined ? { minSelections: question.minSelections } : {}),
    ...(question.maxSelections !== undefined ? { maxSelections: question.maxSelections } : {}),
    ...(question.maxSelectionsSource !== undefined
      ? { maxSelectionsSource: question.maxSelectionsSource }
      : {}),
    noticeContent: question.noticeContent || '',
    ...(question.noticeBgColor !== undefined ? { noticeBgColor: question.noticeBgColor } : {}),
    requiresAcknowledgment: question.requiresAcknowledgment || false,
    placeholder: question.placeholder || '',
    piiEncrypted: question.piiEncrypted ?? false,
    ...(question.scaleMeanEnabled !== undefined
      ? { scaleMeanEnabled: question.scaleMeanEnabled }
      : {}),
    defaultValueTemplate: question.defaultValueTemplate ?? null,
    inputType: question.inputType ?? 'text',
    ...(question.emptyDefault !== undefined ? { emptyDefault: question.emptyDefault } : {}),
    ...(question.numberFormat !== undefined ? { numberFormat: question.numberFormat } : {}),
    ...(question.textValidation !== undefined ? { textValidation: question.textValidation } : {}),
    ...(question.inputRows != null ? { inputRows: question.inputRows } : {}),
    ...(question.inputAutoGrow != null ? { inputAutoGrow: question.inputAutoGrow } : {}),
    tableValidationRules: question.tableValidationRules || [],
    ...(question.rowRepeatConfig !== undefined
      ? { rowRepeatConfig: question.rowRepeatConfig }
      : {}),
    ...(question.stagedRowsConfig !== undefined
      ? { stagedRowsConfig: question.stagedRowsConfig }
      : {}),
    ...(question.dynamicRowConfigs !== undefined
      ? { dynamicRowConfigs: question.dynamicRowConfigs }
      : {}),
    hideTitle: question.hideTitle ?? false,
    collapseButtonLabel: question.collapseButtonLabel ?? null,
    collapseAttachToPrevious: question.collapseAttachToPrevious ?? false,
    ...(question.displayCondition !== undefined
      ? { displayCondition: question.displayCondition }
      : {}),
    ...(question.spssVarType !== undefined ? { spssVarType: question.spssVarType } : {}),
    ...(question.spssMeasure !== undefined ? { spssMeasure: question.spssMeasure } : {}),
    // 응답 인용 — hydrate 를 빠뜨리면 UPDATE 페이로드에서 키가 사라져 편집 화면은
    // 멀쩡한데 재진입 시 값이 비는 formData/store 이중상태 silent drop 이 된다.
    answerQuoteEnabled: question.answerQuoteEnabled ?? false,
    answerQuoteName: question.answerQuoteName ?? '',
    answerQuoteText: question.answerQuoteText ?? '',
  };
}

export function QuestionEditModal({ questionId, isOpen, onClose }: QuestionEditModalProps) {
  const updateQuestion = useSurveyBuilderStore((s) => s.updateQuestion);
  const remapOptionValueInConditions = useSurveyBuilderStore((s) => s.remapOptionValueInConditions);
  const setEditingQuestionId = useSurveyUIStore((s) => s.setEditingQuestionId);
  const questions = useSurveyBuilderStore(useShallow((s) => s.currentSurvey.questions));
  const question = questions.find((q) => q.id === questionId);
  const ensureSurvey = useEnsureSurveyInDb();
  // 옵션 value 리매핑은 편집 중인 질문 밖(다른 질문/그룹)까지 스토어를 바꾸므로,
  // 이 모달의 단일 질문 저장만으로는 DB 에 남지 않는다 — 리매핑이 있으면 설문 저장까지 함께 돌린다.
  const { saveSurveyScoped } = useSurveySync();

  const [formData, setFormData] = useState<Partial<Question>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [showBranchSettings, setShowBranchSettings] = useState(false);

  // 저장 없이 모달이 닫히면 silentUpdateQuestion 경로로 바꾼 설정을 롤백한다.
  const didSaveRef = useRef(false);

  // ── 로컬 state: 타이핑 성능을 위해 formData와 분리 ──
  const [localTitle, setLocalTitle] = useState('');
  // 제목 편집기의 서식본 — 평문 localTitle 과 짝이다. 저장 직전 flush 도 둘을 함께 한다.
  const [localTitleHtml, setLocalTitleHtml] = useState('');
  const [localExportLabel, setLocalExportLabel] = useState('');
  const debouncedTitleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debouncedExportLabelRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localTitleRef = useRef(localTitle);
  useSyncLatestRef(localTitleRef, localTitle);
  const localTitleHtmlRef = useRef(localTitleHtml);
  useSyncLatestRef(localTitleHtmlRef, localTitleHtml);
  const localExportLabelRef = useRef(localExportLabel);
  useSyncLatestRef(localExportLabelRef, localExportLabel);

  // handleSave에서 formData를 ref로 읽기 (이벤트 리스너 체인 안정화)
  const formDataRef = useRef(formData);
  useSyncLatestRef(formDataRef, formData);

  // 질문 레벨 옵션의 optionCode blur 커밋으로 발생한 value 변경(oldValue→newValue) 누적.
  // 저장(handleSave) 시점에 한 번에 remapOptionValueInConditions 로 다른 질문/그룹/행/열의
  // 표시조건에 반영한다 — blur 즉시 반영하면 모달을 "취소"했을 때도 다른 질문의 표시조건이
  // 이미 새 값을 참조해 불일치가 생긴다(Task 3과 동일한 원자성 원칙).
  const pendingOptionValueChangesRef = useRef<{ oldValue: string; newValue: string }[]>([]);

  // 모달 닫힐 때 debounce 타이머 cleanup
  useEffect(() => {
    return () => {
      if (debouncedTitleRef.current) clearTimeout(debouncedTitleRef.current);
      if (debouncedExportLabelRef.current) clearTimeout(debouncedExportLabelRef.current);
    };
  }, []);

  // editingQuestionId 라이프사이클 + store-only 설정 롤백
  useEffect(() => {
    // 이 effect 가 set up 한 질문 id 와 원래값을 렌더별 closure 로 캡처한다.
    // cleanup 에서 ref(questionIdRef.current)를 읽으면 React 가 새 effect setup 직전
    // 이미 "다음에 여는 질문 id" 로 갱신해둔 값을 읽게 되어, 직전 질문의 original 을
    // 새 질문에 덮어써 hideColumnLabels(열 라벨 숨김)가 풀리는 회귀가 난다.
    let originalHidden = false;
    let originalMobileTableDisplayMode: Question['mobileTableDisplayMode'];
    let originalMobileDrilldownOmitLeadingColumns: Question['mobileDrilldownOmitLeadingColumns'];
    let originalMobileDrilldownRepeatHeaderStartRow: Question['mobileDrilldownRepeatHeaderStartRow'];
    let originalMobileDrilldownRepeatHeaderEndRow: Question['mobileDrilldownRepeatHeaderEndRow'];
    let originalMobileDrilldownReverseColumns: Question['mobileDrilldownReverseColumns'];
    let originalMobileDrilldownColumnsPerView: Question['mobileDrilldownColumnsPerView'];
    let originalExportCellOrder: Question['exportCellOrder'];
    let originalStickyColumnCount: Question['stickyColumnCount'];
    let originalFitTableToWidth: Question['fitTableToWidth'];
    let originalMobileItemCardBlockColumns: Question['mobileItemCardBlockColumns'];
    let originalScaleSliderInTable: Question['scaleSliderInTable'];
    if (isOpen && questionId) {
      setEditingQuestionId(questionId);
      const q = useSurveyBuilderStore
        .getState()
        .currentSurvey.questions.find((q) => q.id === questionId);
      originalHidden = q?.hideColumnLabels ?? false;
      originalMobileTableDisplayMode = q?.mobileTableDisplayMode;
      originalMobileDrilldownOmitLeadingColumns = q?.mobileDrilldownOmitLeadingColumns;
      originalMobileDrilldownRepeatHeaderStartRow = q?.mobileDrilldownRepeatHeaderStartRow;
      originalMobileDrilldownRepeatHeaderEndRow = q?.mobileDrilldownRepeatHeaderEndRow;
      originalMobileDrilldownReverseColumns = q?.mobileDrilldownReverseColumns;
      originalMobileDrilldownColumnsPerView = q?.mobileDrilldownColumnsPerView;
      originalExportCellOrder = q?.exportCellOrder;
      originalStickyColumnCount = q?.stickyColumnCount;
      originalFitTableToWidth = q?.fitTableToWidth;
      originalMobileItemCardBlockColumns = q?.mobileItemCardBlockColumns;
      originalScaleSliderInTable = q?.scaleSliderInTable;
      didSaveRef.current = false;
    }
    return () => {
      // setup 과 동일 조건일 때만 — 즉 이 effect 가 실제로 연 질문에 대해서만 롤백한다.
      if (isOpen && questionId) {
        if (!didSaveRef.current) {
          useSurveyBuilderStore.setState((state) => ({
            currentSurvey: {
              ...state.currentSurvey,
              questions: state.currentSurvey.questions.map((question) => {
                if (question.id !== questionId) return question;

                const restoredQuestion = { ...question, hideColumnLabels: originalHidden };
                if (originalMobileTableDisplayMode === undefined) {
                  delete restoredQuestion.mobileTableDisplayMode;
                } else {
                  restoredQuestion.mobileTableDisplayMode = originalMobileTableDisplayMode;
                }
                if (originalMobileDrilldownOmitLeadingColumns === undefined) {
                  delete restoredQuestion.mobileDrilldownOmitLeadingColumns;
                } else {
                  restoredQuestion.mobileDrilldownOmitLeadingColumns =
                    originalMobileDrilldownOmitLeadingColumns;
                }
                if (originalMobileDrilldownRepeatHeaderStartRow === undefined) {
                  delete restoredQuestion.mobileDrilldownRepeatHeaderStartRow;
                } else {
                  restoredQuestion.mobileDrilldownRepeatHeaderStartRow =
                    originalMobileDrilldownRepeatHeaderStartRow;
                }
                if (originalMobileDrilldownRepeatHeaderEndRow === undefined) {
                  delete restoredQuestion.mobileDrilldownRepeatHeaderEndRow;
                } else {
                  restoredQuestion.mobileDrilldownRepeatHeaderEndRow =
                    originalMobileDrilldownRepeatHeaderEndRow;
                }
                if (originalMobileDrilldownReverseColumns === undefined) {
                  delete restoredQuestion.mobileDrilldownReverseColumns;
                } else {
                  restoredQuestion.mobileDrilldownReverseColumns =
                    originalMobileDrilldownReverseColumns;
                }
                if (originalMobileDrilldownColumnsPerView === undefined) {
                  delete restoredQuestion.mobileDrilldownColumnsPerView;
                } else {
                  restoredQuestion.mobileDrilldownColumnsPerView =
                    originalMobileDrilldownColumnsPerView;
                }
                if (originalExportCellOrder === undefined) {
                  delete restoredQuestion.exportCellOrder;
                } else {
                  restoredQuestion.exportCellOrder = originalExportCellOrder;
                }
                if (originalMobileItemCardBlockColumns === undefined) {
                  delete restoredQuestion.mobileItemCardBlockColumns;
                } else {
                  restoredQuestion.mobileItemCardBlockColumns = originalMobileItemCardBlockColumns;
                }
                if (originalStickyColumnCount === undefined) {
                  delete restoredQuestion.stickyColumnCount;
                } else {
                  restoredQuestion.stickyColumnCount = originalStickyColumnCount;
                }
                if (originalFitTableToWidth === undefined) {
                  delete restoredQuestion.fitTableToWidth;
                } else {
                  restoredQuestion.fitTableToWidth = originalFitTableToWidth;
                }
                if (originalScaleSliderInTable === undefined) {
                  delete restoredQuestion.scaleSliderInTable;
                } else {
                  restoredQuestion.scaleSliderInTable = originalScaleSliderInTable;
                }
                return restoredQuestion;
              }),
            },
          }));
        }
        useSurveyUIStore.getState().setEditingQuestionId(null);
      }
    };
  }, [isOpen, questionId, setEditingQuestionId]);

  // 질문 hydrate — 렌더 중 조정 패턴으로 바꾸면 React Compiler 가 이 컴포넌트의
  // 수동 메모이제이션을 보존하지 못해 컴파일을 통째로 건너뛴다(경고 1건 -> 13건).
  // set-state-in-effect 경고 1건을 감수하고 effect 를 유지한다.
  // 본문이 읽는 question 객체는 effect event 로 실행 시점의 최신값을 받는다.
  // 트리거 deps 는 그대로 둔다 — question reference 를 트리거로 삼으면 아래 주석의 회귀가 난다.
  const hydrateFormFromQuestion = useEffectEvent(() => {
    if (question) {
      setFormData(buildFormDataFromQuestion(question));

      // 이전 질문(또는 저장 없이 닫힌 이전 세션)의 pending value 변경이 새 세션으로 새지 않게 리셋.
      pendingOptionValueChangesRef.current = [];

      // 이전 세션의 검증 에러도 리셋 — 남으면 다른 질문(멀쩡한 표 질문 포함)의
      // 모달에 에러 배너가 넘어와 새 세션의 저장까지 막는다.
      setValidationErrors({});

      // 로컬 state 동기화 (이전 질문의 pending debounce 취소)
      if (debouncedTitleRef.current) {
        clearTimeout(debouncedTitleRef.current);
        debouncedTitleRef.current = null;
      }
      if (debouncedExportLabelRef.current) {
        clearTimeout(debouncedExportLabelRef.current);
        debouncedExportLabelRef.current = null;
      }
      setLocalTitle(question.title || '');
      // 서식본이 평문과 어긋나면(다른 경로가 평문만 고침) 버리고 평문에서 다시 시작한다.
      setLocalTitleHtml(
        resolveQuestionTitleHtml(question, {}, {}) !== undefined ? (question.titleHtml ?? '') : '',
      );
      setLocalExportLabel(question.exportLabel || '');
      // 옵션들 중 하나라도 branchRule이 있으면 조건부 분기 설정 표시
      // resolveChoiceOptions 는 manual 은 question.options, table-source 는 choice_opt 셀 파생
      // 옵션을 반환하므로 테이블 보기 옵션 셀의 분기 규칙도 함께 집계된다.
      setShowBranchSettings(resolveChoiceOptions(question).some((option) => option.branchRule));
    }
  });
  useEffect(() => {
    hydrateFormFromQuestion();
    // deps 를 question?.id 로 좁힘 — question 객체 reference 가 바뀐다고 formData 를 reset 하면
    // 모달 안에서 편집한 열/라벨/옵션이 zustand store 의 옛 값으로 덮어씌워진다.
    // (cell-content-modal 이 셀 저장 시 store 를 부분 갱신 → question reference 변경 → 이 effect 재발화 회귀)
    // 모달을 닫았다 다시 같은 질문으로 열면 새로 hydrate 되도록 isOpen 도 deps 에 포함.
  }, [question?.id, isOpen]);

  // 검증 로직 (formDataRef로 최신 값 참조 — deps에서 formData 제거)
  const validateForm = useCallback(() => {
    if (!question) return false;

    const currentFormData = formDataRef.current;
    // Case 2 (ranking + optionsSource='table') 는 manual options 검증 스킵
    const isRankingTableSource =
      question.type === 'ranking' && currentFormData.rankingConfig?.optionsSource === 'table';
    // Case A (radio/checkbox 설명 테이블 모드) 도 manual options 검증 스킵
    const isChoiceTableSource =
      (question.type === 'radio' || question.type === 'checkbox') &&
      collectChoiceOptCells(currentFormData.tableRowsData).length > 0;
    const needsOptions =
      isOptionListType(question.type) && !isRankingTableSource && !isChoiceTableSource;
    const needsSelectLevels = question.type === 'multiselect';
    const errors: Record<string, string> = {};

    if (!currentFormData.title?.trim()) {
      errors['title'] = '질문 제목은 필수입니다.';
    }

    if (needsOptions && (!currentFormData.options || currentFormData.options.length === 0)) {
      errors['options'] = '최소 하나의 선택 옵션이 필요합니다.';
    }

    if (
      needsSelectLevels &&
      (!currentFormData.selectLevels || currentFormData.selectLevels.length === 0)
    ) {
      errors['selectLevels'] = '최소 하나의 선택 레벨이 필요합니다.';
    }

    // 질문 내장 테이블 옵션: tableRowsData 에 ranking_opt 셀이 최소 1개는 있어야 함
    if (isRankingTableSource) {
      const hasRankingOpt = collectRankingOptCells(currentFormData.tableRowsData).length > 0;
      if (!hasRankingOpt) {
        errors['rankingOptions'] =
          '질문 내장 테이블에 "순위 옵션" 셀이 최소 1개는 있어야 합니다. 테이블 편집기에서 옵션으로 쓸 셀을 클릭 → 셀 편집 모달의 "순위 옵션" 탭으로 저장하세요.';
      }
    }

    // 설명 테이블 모드(radio/checkbox)인데 choice_opt 셀이 하나도 없으면 옵션 소스가 비어있음
    const choiceTableModeButEmpty =
      (question.type === 'radio' || question.type === 'checkbox') &&
      (currentFormData.tableColumns?.length ?? 0) > 0 &&
      collectChoiceOptCells(currentFormData.tableRowsData).length === 0;
    if (choiceTableModeButEmpty) {
      errors['options'] =
        '설명 테이블에 "보기 옵션" 셀이 최소 1개는 있어야 합니다. 선택 열 셀을 클릭 → "보기 옵션" 탭으로 저장하세요.';
    }

    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  }, [question]);

  // 저장 핸들러 (formDataRef로 최신 값 참조 — deps에서 formData 제거)
  /** 이월값 조건 탭은 표시 조건과 같은 즉시 저장 경로를 쓴다. 새 질문은 아직 DB 에 없어 건너뛴다. */
  const savePriorAnswerField = useCallback(
    async (data: {
      priorAnswerCondition?: QuestionConditionGroup | undefined;
      priorAnswerDisabled?: boolean;
    }) => {
      const store = useSurveyBuilderStore.getState();
      const isNewQuestion = !!store.questionChanges.added[questionId || ''];
      if (!questionId || !store.currentSurvey.id || !isValidUUID(questionId) || isNewQuestion)
        return;
      try {
        await client.surveyBuilder.questions.update({
          questionId,
          surveyId: store.currentSurvey.id,
          data,
        });
      } catch (error) {
        console.error('이월값 설정 저장 실패:', error);
      }
    },
    [questionId],
  );

  const priorAnswerEnabled =
    (formData.priorAnswerDisabled ?? question?.priorAnswerDisabled) !== true;

  const handleSave = useCallback(async () => {
    // debounce 중인 로컬 state를 formData에 flush
    if (debouncedTitleRef.current) {
      clearTimeout(debouncedTitleRef.current);
      debouncedTitleRef.current = null;
    }
    if (debouncedExportLabelRef.current) {
      clearTimeout(debouncedExportLabelRef.current);
      debouncedExportLabelRef.current = null;
    }
    // 로컬 state의 최신 값을 formData에 즉시 반영 (ref로 읽어 deps 분리)
    const currentTitle = localTitleRef.current;
    const currentTitleHtml = titleHtmlHasMarks(localTitleHtmlRef.current)
      ? localTitleHtmlRef.current
      : null;
    const currentExportLabel = localExportLabelRef.current;
    setFormData((prev) => ({
      ...prev,
      title: currentTitle,
      titleHtml: currentTitleHtml,
      exportLabel: currentExportLabel,
    }));
    // formDataRef를 직접 업데이트하여 아래 로직에서 최신 값 사용
    formDataRef.current = {
      ...formDataRef.current,
      title: currentTitle,
      titleHtml: currentTitleHtml,
      exportLabel: currentExportLabel,
    };

    if (!questionId || !validateForm()) return;

    // store에서 hideColumnLabels 최신값 머지 (silentUpdateQuestion으로 토글한 값)
    // choiceGroups(보기 옵션 그룹)도 formData 가 아닌 셀 모달의 silentUpdateQuestion 경로로
    // 스토어에만 반영되므로, 저장 페이로드(formData)가 누락해 CREATE 시 그룹이 사라진다.
    // hideColumnLabels 와 동일하게 저장 직전 스토어 값을 머지해 동기화한다.
    const storeQuestion = useSurveyBuilderStore
      .getState()
      .currentSurvey.questions.find((q) => q.id === questionId);
    const currentFormData: Partial<Question> = {
      ...formDataRef.current,
      ...(storeQuestion?.hideColumnLabels !== undefined
        ? { hideColumnLabels: storeQuestion.hideColumnLabels }
        : {}),
      ...(storeQuestion?.exportCellOrder !== undefined
        ? { exportCellOrder: storeQuestion.exportCellOrder }
        : {}),
      // 좌측 고정 열 개수도 표 에디터의 silentUpdateQuestion 경로로 store 에만 쓰인다.
      ...(storeQuestion?.mobileItemCardBlockColumns !== undefined
        ? { mobileItemCardBlockColumns: storeQuestion.mobileItemCardBlockColumns }
        : {}),
      ...(storeQuestion?.stickyColumnCount !== undefined
        ? { stickyColumnCount: storeQuestion.stickyColumnCount }
        : {}),
      // 화면 폭에 맞춰 표 줄이기도 같은 경로(표 에디터 토글 → store)다.
      ...(storeQuestion?.fitTableToWidth !== undefined
        ? { fitTableToWidth: storeQuestion.fitTableToWidth }
        : {}),
      // 모바일 표 표시 설정도 표 에디터의 silentUpdateQuestion 경로로 store에만 쓰인다.
      ...(storeQuestion?.mobileOriginalTable !== undefined
        ? { mobileOriginalTable: storeQuestion.mobileOriginalTable }
        : {}),
      ...(storeQuestion?.mobileTableDisplayMode !== undefined
        ? { mobileTableDisplayMode: storeQuestion.mobileTableDisplayMode }
        : {}),
      ...(storeQuestion?.mobileDrilldownOmitLeadingColumns !== undefined
        ? { mobileDrilldownOmitLeadingColumns: storeQuestion.mobileDrilldownOmitLeadingColumns }
        : {}),
      ...(storeQuestion?.mobileDrilldownRepeatHeaderStartRow !== undefined
        ? { mobileDrilldownRepeatHeaderStartRow: storeQuestion.mobileDrilldownRepeatHeaderStartRow }
        : {}),
      ...(storeQuestion?.mobileDrilldownRepeatHeaderEndRow !== undefined
        ? { mobileDrilldownRepeatHeaderEndRow: storeQuestion.mobileDrilldownRepeatHeaderEndRow }
        : {}),
      ...(storeQuestion?.mobileDrilldownReverseColumns !== undefined
        ? { mobileDrilldownReverseColumns: storeQuestion.mobileDrilldownReverseColumns }
        : {}),
      ...(storeQuestion?.mobileDrilldownColumnsPerView !== undefined
        ? { mobileDrilldownColumnsPerView: storeQuestion.mobileDrilldownColumnsPerView }
        : {}),
      // 표 안 슬라이더도 같은 경로(표 에디터의 스위치 → store)다. 끈 값(false)도 그대로 싣는다.
      ...(storeQuestion?.scaleSliderInTable !== undefined
        ? { scaleSliderInTable: storeQuestion.scaleSliderInTable }
        : {}),
      ...(storeQuestion?.choiceGroups !== undefined
        ? { choiceGroups: storeQuestion.choiceGroups }
        : {}),
    };
    setIsSaving(true);
    // try/finally 는 React Compiler 가 낮추지 못한다 — 러너에 가둔다(B-2a 선례).
    const runSave = async () => {
      // R2 삭제 제거 — 발행 스냅샷·복제·보관함이 같은 URL 을 참조하므로 즉시 삭제는
      // 소실 사고를 유발 (2026-07-27 orphan 감사). 정리는 후속 GC 과제.
      updateQuestion(questionId, currentFormData);

      // 옵션 optionCode blur 로 발생한 value 변경을 저장 시점에 한 번에 리매핑한다.
      // 이 질문 자신의 options 는 위 updateQuestion 이 이미 반영했으므로, 여기서는
      // 이 질문을 sourceQuestionId 로 참조하는 다른 질문/그룹/행/열의 표시조건만 대상.
      const remapScopes: Array<{ questionIds: string[]; groupIds: string[] }> = [];
      if (pendingOptionValueChangesRef.current.length > 0) {
        for (const change of pendingOptionValueChangesRef.current) {
          remapScopes.push(
            remapOptionValueInConditions(questionId, change.oldValue, change.newValue),
          );
        }
        pendingOptionValueChangesRef.current = [];
      }

      const store = useSurveyBuilderStore.getState();
      if (store.currentSurvey.id && questionId) {
        // 새 질문 판별: questionChanges.added에 있으면 아직 DB에 없는 질문
        const isNewQuestion = !!store.questionChanges.added[questionId];

        // React Compiler 는 try 문 안의 조건·옵셔널 체이닝을 낮추지 못한다 — 본문을 안쪽 함수로 뺀다.
        const persistQuestion = async () => {
          await ensureSurvey();

          if (!isNewQuestion) {
            // 기존 질문: UPDATE 경로
            const resolvedPlaceholder =
              currentFormData.placeholder !== undefined
                ? currentFormData.placeholder
                : question?.placeholder;
            const updateData: Partial<Question> = { ...currentFormData };
            // 평균 산출은 콘솔 「척도 평균」 소유 — 옛 탭 저장이 콘솔 값을 되돌리지 않게 싣지 않는다
            delete updateData.scaleMeanEnabled;
            if (resolvedPlaceholder !== undefined) {
              updateData.placeholder = resolvedPlaceholder;
            }
            await client.surveyBuilder.questions.update({
              questionId,
              surveyId: store.currentSurvey.id,
              data: updateData,
            });
          } else {
            // 새 질문: CREATE 경로.
            // 가드: PERSISTED_QUESTION_FIELDS 를 모두 포함하도록 satisfies 로 강제한다.
            // 신규 영속 컬럼이 SSOT 에 추가되면 여기 누락이 컴파일 에러로 호명되어
            // hideColumnLabels/choiceGroups 류 silent create-drop 회귀를 봉인한다.
            // (id/surveyId 는 CompleteQuestionWrite 의 index signature 가 흡수)
            const createPayload = {
              id: questionId,
              surveyId: store.currentSurvey.id,
              groupId: currentFormData.groupId ?? question?.groupId,
              type: currentFormData.type || question?.type || 'text',
              title: currentFormData.title || question?.title || '',
              titleHtml:
                currentFormData.titleHtml !== undefined
                  ? currentFormData.titleHtml
                  : question?.titleHtml,
              description: currentFormData.description || question?.description,
              required: currentFormData.required ?? question?.required ?? false,
              requiredMessage: currentFormData.requiredMessage ?? question?.requiredMessage ?? null,
              order: question?.order ?? 0,
              options: currentFormData.options || question?.options,
              selectLevels: currentFormData.selectLevels || question?.selectLevels,
              tableTitle: currentFormData.tableTitle || question?.tableTitle,
              tableColumns: currentFormData.tableColumns || question?.tableColumns,
              tableRowsData: currentFormData.tableRowsData || question?.tableRowsData,
              // null = 다단계 헤더 해제 — ?? 로 폴백하면 해제가 question 값으로 되살아난다.
              tableHeaderGrid:
                currentFormData.tableHeaderGrid !== undefined
                  ? currentFormData.tableHeaderGrid
                  : question?.tableHeaderGrid,
              allowOtherOption: currentFormData.allowOtherOption ?? question?.allowOtherOption,
              optionsColumns: currentFormData.optionsColumns ?? question?.optionsColumns,
              optionsAlign: currentFormData.optionsAlign ?? question?.optionsAlign,
              mobileOptionsColumns:
                currentFormData.mobileOptionsColumns !== undefined
                  ? currentFormData.mobileOptionsColumns
                  : question?.mobileOptionsColumns,
              minSelections: currentFormData.minSelections ?? question?.minSelections,
              maxSelections: currentFormData.maxSelections ?? question?.maxSelections,
              // null = 연동 해제가 유효값이므로 ?? 폴백 금지
              maxSelectionsSource:
                currentFormData.maxSelectionsSource !== undefined
                  ? currentFormData.maxSelectionsSource
                  : question?.maxSelectionsSource,
              noticeContent: currentFormData.noticeContent || question?.noticeContent,
              // null = 기본 파랑 복귀가 유효값이므로 ?? 폴백 금지
              noticeBgColor:
                currentFormData.noticeBgColor !== undefined
                  ? currentFormData.noticeBgColor
                  : question?.noticeBgColor,
              requiresAcknowledgment:
                currentFormData.requiresAcknowledgment ?? question?.requiresAcknowledgment,
              placeholder:
                currentFormData.placeholder !== undefined
                  ? currentFormData.placeholder
                  : question?.placeholder,
              defaultValueTemplate:
                currentFormData.defaultValueTemplate !== undefined
                  ? currentFormData.defaultValueTemplate
                  : question?.defaultValueTemplate,
              inputType:
                currentFormData.inputType !== undefined
                  ? currentFormData.inputType
                  : question?.inputType,
              emptyDefault:
                currentFormData.emptyDefault !== undefined
                  ? currentFormData.emptyDefault
                  : question?.emptyDefault,
              piiEncrypted:
                currentFormData.piiEncrypted !== undefined
                  ? currentFormData.piiEncrypted
                  : question?.piiEncrypted,
              tableValidationRules:
                currentFormData.tableValidationRules || question?.tableValidationRules,
              numberFormat:
                currentFormData.numberFormat !== undefined
                  ? currentFormData.numberFormat
                  : question?.numberFormat,
              textValidation:
                currentFormData.textValidation !== undefined
                  ? currentFormData.textValidation
                  : question?.textValidation,
              inputRows:
                currentFormData.inputRows !== undefined
                  ? currentFormData.inputRows
                  : question?.inputRows,
              inputAutoGrow:
                currentFormData.inputAutoGrow !== undefined
                  ? currentFormData.inputAutoGrow
                  : question?.inputAutoGrow,
              sumConstraints: currentFormData.sumConstraints || question?.sumConstraints,
              displayCondition: currentFormData.displayCondition || question?.displayCondition,
              priorAnswerCondition:
                currentFormData.priorAnswerCondition || question?.priorAnswerCondition,
              priorAnswerDisabled:
                currentFormData.priorAnswerDisabled ?? question?.priorAnswerDisabled,
              dynamicRowConfigs: currentFormData.dynamicRowConfigs || question?.dynamicRowConfigs,
              rowRepeatConfig: currentFormData.rowRepeatConfig ?? question?.rowRepeatConfig,
              stagedRowsConfig: currentFormData.stagedRowsConfig ?? question?.stagedRowsConfig,
              hideTitle: currentFormData.hideTitle ?? question?.hideTitle,
              collapseButtonLabel:
                currentFormData.collapseButtonLabel !== undefined
                  ? currentFormData.collapseButtonLabel
                  : question?.collapseButtonLabel,
              collapseAttachToPrevious:
                currentFormData.collapseAttachToPrevious ?? question?.collapseAttachToPrevious,
              // 문항 사이의 중복 불가 묶음은 편집 칸이 없어 formData 가 소유하지 않는다(스크립트로 적는다) —
              // 저장본의 값을 그대로 실어 모달 저장이 묶음을 지우지 않게 한다.
              distinctGroup: question?.distinctGroup,
              // 문항의 슬라이더 방향 — null = 끄기가 유효값이므로 ?? 폴백 금지. 폼이 건드리지 않았으면
              // 저장본의 값을 그대로 실어 복제본·보관함에서 꺼낸 문항의 CREATE 가 방향을 떨어뜨리지 않게 한다.
              scaleSlider:
                currentFormData.scaleSlider !== undefined
                  ? currentFormData.scaleSlider
                  : question?.scaleSlider,
              // 표 안 슬라이더는 표 에디터의 스위치가 store 에만 쓴다(위 currentFormData 머지). 건드리지
              // 않았으면 저장본의 값을 그대로 실어 CREATE 가 켠 값을 떨어뜨리지 않게 한다.
              scaleSliderInTable:
                currentFormData.scaleSliderInTable ?? question?.scaleSliderInTable,
              // pageBreakBefore 는 질문 목록의 가위 토글로 store 에만 쓰여 formData 가
              // 소유하지 않는다 — hideColumnLabels 와 동일한 silent drop 방지 머지.
              pageBreakBefore: currentFormData.pageBreakBefore ?? question?.pageBreakBefore,
              rankingConfig: currentFormData.rankingConfig || question?.rankingConfig,
              choiceGroups: currentFormData.choiceGroups ?? question?.choiceGroups,
              // hideColumnLabels 도 silentUpdateQuestion(표 에디터 토글)으로 store 에만 쓰여
              // formData 가 소유하지 않는다. currentFormData 머지값을 CREATE 에 전달해
              // 신규 질문에서 ON 토글이 default(false)로 silent drop 되는 회귀를 막는다.
              hideColumnLabels: currentFormData.hideColumnLabels ?? question?.hideColumnLabels,
              // null = 자동 판정 복귀가 유효값이므로 ?? 폴백 금지
              mobileItemCardBlockColumns:
                currentFormData.mobileItemCardBlockColumns !== undefined
                  ? currentFormData.mobileItemCardBlockColumns
                  : question?.mobileItemCardBlockColumns,
              stickyColumnCount:
                currentFormData.stickyColumnCount !== undefined
                  ? currentFormData.stickyColumnCount
                  : question?.stickyColumnCount,
              fitTableToWidth: currentFormData.fitTableToWidth ?? question?.fitTableToWidth,
              exportCellOrder: currentFormData.exportCellOrder ?? question?.exportCellOrder,
              mobileOriginalTable:
                currentFormData.mobileOriginalTable ?? question?.mobileOriginalTable,
              mobileTableDisplayMode:
                currentFormData.mobileTableDisplayMode ?? question?.mobileTableDisplayMode,
              mobileDrilldownOmitLeadingColumns:
                currentFormData.mobileDrilldownOmitLeadingColumns ??
                question?.mobileDrilldownOmitLeadingColumns,
              mobileDrilldownRepeatHeaderStartRow:
                currentFormData.mobileDrilldownRepeatHeaderStartRow !== undefined
                  ? currentFormData.mobileDrilldownRepeatHeaderStartRow
                  : question?.mobileDrilldownRepeatHeaderStartRow,
              mobileDrilldownRepeatHeaderEndRow:
                currentFormData.mobileDrilldownRepeatHeaderEndRow !== undefined
                  ? currentFormData.mobileDrilldownRepeatHeaderEndRow
                  : question?.mobileDrilldownRepeatHeaderEndRow,
              mobileDrilldownReverseColumns:
                currentFormData.mobileDrilldownReverseColumns ??
                question?.mobileDrilldownReverseColumns,
              // 「비움」은 null 이다 — ?? 로 받으면 null 이 옛 값으로 되돌아간다
              mobileDrilldownColumnsPerView:
                currentFormData.mobileDrilldownColumnsPerView !== undefined
                  ? currentFormData.mobileDrilldownColumnsPerView
                  : question?.mobileDrilldownColumnsPerView,
              questionCode: currentFormData.questionCode || question?.questionCode,
              isCustomSpssVarName:
                currentFormData.isCustomSpssVarName ?? question?.isCustomSpssVarName,
              exportLabel: currentFormData.exportLabel || question?.exportLabel,
              spssVarType: currentFormData.spssVarType ?? question?.spssVarType,
              spssMeasure: currentFormData.spssMeasure ?? question?.spssMeasure,
              answerQuoteEnabled:
                currentFormData.answerQuoteEnabled ?? question?.answerQuoteEnabled,
              answerQuoteName: currentFormData.answerQuoteName ?? question?.answerQuoteName,
              answerQuoteText: currentFormData.answerQuoteText ?? question?.answerQuoteText,
            } satisfies CompleteQuestionWrite;
            const createdQuestion = await client.surveyBuilder.questions.create(createPayload);

            const settled = settleCreatedQuestion(questionId, createdQuestion?.id);
            if (settled.remapScope) remapScopes.push(settled.remapScope);
          }
        };
        try {
          await persistQuestion();
        } catch (error) {
          console.error('질문 저장/업데이트 실패:', error);
          throw error;
        }
      }

      // 리매핑된 다른 질문/그룹은 스토어 dirty 로만 남아 있다 — 리매핑 범위만 영속해,
      // 모달만 닫고 이탈해도 DB 가 구 value/구 id 를 참조하지 않도록 한다. 질문은 스코프
      // 저장, 그룹 조건은 그룹 전용 RPC 로 개별 영속한다 (전역 메타데이터 저장에 실으면
      // 미저장 제목 변경·그룹 삭제까지 동반 커밋된다). 빌더에 대기 중인 무관한 pending 은
      // 건드리지 않는다.
      await persistConditionRemaps(remapScopes, saveSurveyScoped);

      didSaveRef.current = true;
      onClose();
    };
    await runAsyncAction(runSave, {
      onError: (error) => {
        console.error('저장 중 오류가 발생했습니다:', error);
      },
      onSettled: () => {
        setIsSaving(false);
      },
    });
  }, [
    ensureSurvey,
    questionId,
    validateForm,
    updateQuestion,
    remapOptionValueInConditions,
    saveSurveyScoped,
    onClose,
    question,
  ]);

  // Option helpers (setFormData를 바인딩, useMemo로 안정화하여 자식 리렌더 방지)
  const addOption = useMemo(() => createAddOption(setFormData), []);
  const updateOption = useMemo(() => createUpdateOption(setFormData), []);
  const removeOption = useMemo(() => createRemoveOption(setFormData), []);
  const addSelectLevel = useMemo(() => createAddSelectLevel(setFormData), []);
  const updateSelectLevel = useMemo(() => createUpdateSelectLevel(setFormData), []);
  const removeSelectLevel = useMemo(() => createRemoveSelectLevel(setFormData), []);
  const addLevelOption = useMemo(() => createAddLevelOption(setFormData), []);
  const updateOptionWithParent = useMemo(() => createUpdateOptionWithParent(setFormData), []);
  const updateLevelOption = useMemo(() => createUpdateLevelOption(setFormData), []);
  const removeLevelOption = useMemo(() => createRemoveLevelOption(setFormData), []);

  if (!question) return null;

  // 모달 크기 결정 (테이블 편집시 큰 화면 사용)
  const isTableType = question.type === 'table';
  // 모든 질문 편집 모달 폭을 테이블 편집 모달과 동일하게 통일
  const modalSize = 'max-w-6xl';

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        // X 버튼으로만 닫기 가능 (배경 클릭과 Escape는 차단)
        if (!open && !isSaving) {
          onClose();
        }
      }}
    >
      <DialogContent
        className={`${modalSize} flex max-h-[95vh] flex-col p-0`}
        onInteractOutside={(e) => {
          e.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
        }}
      >
        {/* 고정 헤더 */}
        <DialogHeader className="flex-shrink-0 border-b border-gray-200 px-6 py-4">
          <DialogTitle className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              {getQuestionTypeIcon(question.type)}
              <span>{getQuestionTypeLabel(question.type)} 편집</span>
            </div>
          </DialogTitle>
        </DialogHeader>

        {/* 스크롤 가능한 본문 */}
        <div className="flex-1 overflow-y-auto">
          <Tabs defaultValue="basic" className="w-full">
            <TabsList className="w-full justify-start rounded-none border-b px-6">
              <TabsTrigger value="basic" className="flex items-center gap-2">
                <Settings className="h-4 w-4" />
                기본 설정
              </TabsTrigger>
              {isTableType && (
                <TabsTrigger value="validation" className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" />
                  검증 규칙
                </TabsTrigger>
              )}
              <TabsTrigger value="display-condition" className="flex items-center gap-2">
                <Eye className="h-4 w-4" />
                표시 조건
              </TabsTrigger>
              <TabsTrigger value="prior-answer-condition" className="flex items-center gap-2">
                <History className="h-4 w-4" />
                이월값 조건
              </TabsTrigger>
            </TabsList>

            {/* 기본 설정 탭 */}
            <TabsContent value="basic" className="space-y-6 px-6 py-4">
              <QuestionBasicTab
                question={question}
                questionId={questionId || ''}
                questions={questions}
                formData={formData}
                setFormData={setFormData}
                validationErrors={validationErrors}
                setValidationErrors={setValidationErrors}
                showBranchSettings={showBranchSettings}
                setShowBranchSettings={setShowBranchSettings}
                localTitle={localTitle}
                setLocalTitle={setLocalTitle}
                localTitleHtml={localTitleHtml}
                setLocalTitleHtml={setLocalTitleHtml}
                localExportLabel={localExportLabel}
                setLocalExportLabel={setLocalExportLabel}
                debouncedTitleRef={debouncedTitleRef}
                debouncedExportLabelRef={debouncedExportLabelRef}
                addOption={addOption}
                updateOption={updateOption}
                removeOption={removeOption}
                onOptionValueChange={(change) => {
                  pendingOptionValueChangesRef.current = [
                    ...pendingOptionValueChangesRef.current,
                    change,
                  ];
                }}
                addSelectLevel={addSelectLevel}
                updateSelectLevel={updateSelectLevel}
                removeSelectLevel={removeSelectLevel}
                addLevelOption={addLevelOption}
                updateOptionWithParent={updateOptionWithParent}
                updateLevelOption={updateLevelOption}
                removeLevelOption={removeLevelOption}
              />
            </TabsContent>

            {/* 검증 규칙 탭 (테이블 타입만) */}
            {isTableType && (
              <TabsContent value="validation" className="px-6 py-4">
                <TableValidationEditor
                  question={question}
                  onUpdate={(rules) =>
                    setFormData((prev) => ({ ...prev, tableValidationRules: rules }))
                  }
                  allQuestions={questions}
                />

                <div className="mt-8 border-t border-gray-200 pt-6">
                  <SumConstraintEditor
                    constraints={formData.sumConstraints ?? question.sumConstraints ?? []}
                    tableColumns={formData.tableColumns ?? question.tableColumns ?? []}
                    tableRowsData={formData.tableRowsData ?? question.tableRowsData ?? []}
                    tableHeaderGrid={
                      // null = 편집 중 해제 — question 값으로 되살리면 안 된다.
                      (formData.tableHeaderGrid !== undefined
                        ? formData.tableHeaderGrid
                        : question.tableHeaderGrid) ?? undefined
                    }
                    hideColumnLabels={formData.hideColumnLabels ?? question.hideColumnLabels}
                    ownQuestion={{
                      ...question,
                      tableColumns: formData.tableColumns ?? question.tableColumns ?? [],
                      tableRowsData: formData.tableRowsData ?? question.tableRowsData ?? [],
                    }}
                    allQuestions={questions}
                    onUpdate={(sumConstraints) =>
                      setFormData((prev) => ({ ...prev, sumConstraints }))
                    }
                  />
                </div>
              </TabsContent>
            )}

            {/* 표시 조건 탭 */}
            <TabsContent value="display-condition" className="px-6 py-4">
              <QuestionConditionEditor
                question={question}
                onUpdate={async (conditionGroup) => {
                  setFormData((prev) => {
                    const next: Partial<Question> = { ...prev };
                    if (conditionGroup !== undefined) {
                      next.displayCondition = conditionGroup;
                    } else {
                      delete next.displayCondition;
                    }
                    return next;
                  });

                  // 조건 변경 시 즉시 DB에 저장 (질문 ID가 UUID이고 이미 DB에 존재하는 경우에만)
                  const store = useSurveyBuilderStore.getState();
                  const isNewQuestion = !!store.questionChanges.added[questionId || ''];
                  if (
                    questionId &&
                    store.currentSurvey.id &&
                    isValidUUID(questionId) &&
                    !isNewQuestion
                  ) {
                    try {
                      await client.surveyBuilder.questions.update({
                        questionId,
                        surveyId: store.currentSurvey.id,
                        data: { displayCondition: conditionGroup },
                      });
                    } catch (error) {
                      console.error('조건 저장 실패:', error);
                    }
                  }
                }}
                allQuestions={questions}
              />
            </TabsContent>

            {/* 이월값 조건 탭 — 표시 조건과 별개 축이다. 표시 조건은 문항을 보일지,
                이쪽은 보이는 문항에 지난 회차 값을 깔지 정한다. */}
            <TabsContent value="prior-answer-condition" className="px-6 py-4">
              <div className="mb-4 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600">
                조건을 만족할 때만 이 문항에 지난 회차 응답을 미리 채웁니다. 비워 두면 항상
                채웁니다. 이직 여부처럼 같은 문항 안에서 갈리는 경우에 씁니다 — 문항은 양쪽 다
                보이되 한쪽만 지난 값을 받게 하려면 표시 조건이 아니라 이 조건을 쓰세요.
              </div>

              {/* 아예 안 받는 경우는 조건이 아니라 이 스위치로 표현한다. 도달 불가능한
                  조건으로 막으면 "조건이 거짓으로 뒤집혔다" 와 구분되지 않는다. */}
              <div className="mb-4 flex items-start justify-between gap-4 rounded-md border border-gray-200 p-3">
                <div>
                  <Label className="text-sm font-medium">이월값 불러오기</Label>
                  <p className="mt-1 text-xs text-gray-500">
                    끄면 지난 회차 응답이 있어도 이 문항에는 채우지 않습니다. 응답자가 새로 입력한
                    값이 그대로 저장됩니다. 아래 조건은 켜져 있을 때만 적용됩니다.
                  </p>
                </div>
                <Switch
                  checked={priorAnswerEnabled}
                  onCheckedChange={(enabled: boolean) => {
                    const disabled = !enabled;
                    setFormData((prev) => {
                      const next: Partial<Question> = { ...prev };
                      if (disabled) next.priorAnswerDisabled = true;
                      else delete next.priorAnswerDisabled;
                      return next;
                    });
                    void savePriorAnswerField({ priorAnswerDisabled: disabled });
                  }}
                />
              </div>

              <div className={priorAnswerEnabled ? undefined : 'pointer-events-none opacity-50'}>
                <QuestionConditionEditor
                  question={question}
                  {...(formData.priorAnswerCondition
                    ? { initialCondition: formData.priorAnswerCondition }
                    : question.priorAnswerCondition
                      ? { initialCondition: question.priorAnswerCondition }
                      : {})}
                  onUpdate={async (conditionGroup) => {
                    setFormData((prev) => {
                      const next: Partial<Question> = { ...prev };
                      if (conditionGroup !== undefined) {
                        next.priorAnswerCondition = conditionGroup;
                      } else {
                        delete next.priorAnswerCondition;
                      }
                      return next;
                    });

                    await savePriorAnswerField({ priorAnswerCondition: conditionGroup });
                  }}
                  allQuestions={questions}
                />
              </div>
            </TabsContent>
          </Tabs>
        </div>

        {/* 고정 푸터 (액션 버튼) */}
        <div className="flex-shrink-0 border-t border-gray-200 bg-gray-50 px-6 py-4">
          <div className="flex items-center justify-between">
            {/* 저장 상태 표시 */}
            <div className="flex items-center text-sm text-gray-600">
              {isSaving && (
                <div className="flex items-center space-x-2">
                  <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-blue-600"></div>
                  <span>저장 중...</span>
                </div>
              )}
              {/* 해제 경로(basic-tab)가 키를 지우지 않고 '' 로 두므로 truthy 메시지만 센다 */}
              {Object.values(validationErrors).some(Boolean) && !isSaving && (
                <div className="space-y-0.5">
                  <div className="text-sm font-medium text-red-600">입력 정보를 확인해주세요</div>
                  {Object.entries(validationErrors)
                    .filter(([, msg]) => msg)
                    .map(([key, msg]) => (
                      <div key={key} className="text-xs text-red-600">
                        • {msg}
                      </div>
                    ))}
                </div>
              )}
            </div>

            {/* 액션 버튼 */}
            <div className="flex space-x-2">
              <Button variant="outline" onClick={onClose} disabled={isSaving}>
                취소
              </Button>
              <Button
                onClick={handleSave}
                // 검증 에러로는 비활성하지 않는다 — 셀 모달 등 에러 키를 지우지 않는
                // 경로로 문제를 고친 뒤 저장 클릭 → validateForm 재실행이 회복 경로다.
                // 비활성하면 재검증이 불가능한 데드락이 된다.
                disabled={isSaving}
                className="min-w-[80px]"
              >
                {isSaving ? (
                  <div className="flex items-center space-x-2">
                    <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-white"></div>
                    <span>저장</span>
                  </div>
                ) : (
                  '저장'
                )}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function getQuestionTypeIcon(type: string) {
  const icons = {
    notice: Info,
    text: Type,
    textarea: FileText,
    radio: Circle,
    checkbox: CheckSquare,
    select: ChevronDown,
    multiselect: Settings,
    ranking: ListOrdered,
    table: Table,
  };
  const IconComponent = icons[type as keyof typeof icons] || Type;
  return <IconComponent className="h-5 w-5" />;
}

function getQuestionTypeLabel(type: string): string {
  const labels = {
    notice: '공지사항',
    text: '단답형',
    textarea: '장문형',
    radio: '단일선택',
    checkbox: '다중선택',
    select: '드롭다운',
    multiselect: '다단계선택',
    ranking: '순위형',
    table: '테이블',
  };
  return labels[type as keyof typeof labels] || type;
}
