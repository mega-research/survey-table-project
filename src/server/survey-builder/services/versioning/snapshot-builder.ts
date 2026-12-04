/**
 * 설문 스냅샷 빌더
 *
 * 설문 데이터를 불변 스냅샷 구조로 변환하는 순수 함수
 */

import type { LocalizedSurveyTexts } from '@/shared/contracts/survey';
import type { SurveyAnchorSnapshot } from '@/shared/contracts/survey-document';
import type { MobileTableDisplayMode } from '@/types/mobile-table-display';
import type {
  InputType,
  Question,
  QuestionGroup,
  Survey,
  SurveyLookup,
  SurveyResponseHeaderConfig,
} from '@/types/survey';
import { stripTableRowsData } from '@/utils/table-cell-optimizer';

export interface SurveySnapshot {
  title: string;
  description?: string | undefined;
  questions: SnapshotQuestion[];
  groups: SnapshotGroup[];
  settings: {
    isPublic: boolean;
    allowMultipleResponses: boolean;
    showProgressBar: boolean;
    shuffleQuestions: boolean;
    requireLogin: boolean;
    endDate?: string | undefined;
    maxResponses?: number | undefined;
    thankYouMessage: string;
    screenedOutMessage?: string | null | undefined;
    localizedMessages?: LocalizedSurveyTexts | null | undefined;
    // 컨택 attrs invite token 강제 — 스냅샷에 freeze (shared/contracts/survey 의 SurveyVersionSnapshot.settings 와 정렬)
    requireInviteToken?: boolean | undefined;
    // 화면 너비 강제 — 스냅샷에 freeze
    forceWideLayout?: boolean | undefined;
    responseHeader?: SurveyResponseHeaderConfig | undefined;
  };
  // 외부 데이터 LUT 사본 — publish 시점 freeze. 응답 페이지가 분기 조건 우변 룩업을 평가할 때 사용.
  lookups: SurveyLookup[];
  /**
   * 영역 앵커 사본 — publish 시점 freeze (LUT 사본과 같은 층위). 분할 레이아웃이
   * 앵커에서 파생되므로 앵커가 라이브면 진행 중인 응답의 페이지 구성이 발밑에서 바뀐다.
   *
   * **조사표 파일 참조는 여기 넣지 않는다** — 라이브다. 발행 뒤 오탈자 수정본 교체가
   * 재발행 없이 되어야 하고, 교체 가드도 두지 않는다 (ADR 0020).
   */
  anchors: SurveyAnchorSnapshot[];
}

interface SnapshotQuestion {
  id: string;
  type: string;
  title: string;
  description?: string | undefined;
  required: boolean;
  requiredMessage?: string | null | undefined;
  groupId?: string | undefined;
  options?: Question['options'] | undefined;
  selectLevels?: Question['selectLevels'] | undefined;
  tableTitle?: string | undefined;
  tableColumns?: Question['tableColumns'] | undefined;
  tableRowsData?: Question['tableRowsData'] | undefined;
  tableHeaderGrid?: Question['tableHeaderGrid'] | undefined;
  order: number;
  allowOtherOption?: boolean | undefined;
  optionsColumns?: number | undefined;
  optionsAlign?: Question['optionsAlign'] | undefined;
  mobileOptionsColumns?: Question['mobileOptionsColumns'] | undefined;
  rankingConfig?: Question['rankingConfig'] | undefined;
  choiceGroups?: Question['choiceGroups'] | undefined;
  minSelections?: number | undefined;
  maxSelections?: number | undefined;
  maxSelectionsSource?: Question['maxSelectionsSource'] | undefined;
  noticeContent?: string | undefined;
  noticeBgColor?: string | undefined;
  requiresAcknowledgment?: boolean | undefined;
  placeholder?: string | undefined;
  tableValidationRules?: Question['tableValidationRules'] | undefined;
  dynamicRowConfigs?: Question['dynamicRowConfigs'] | undefined;
  rowRepeatConfig?: Question['rowRepeatConfig'] | undefined;
  stagedRowsConfig?: Question['stagedRowsConfig'] | undefined;
  hideColumnLabels?: boolean | undefined;
  stickyColumnCount?: number | null | undefined;
  fitTableToWidth?: boolean | undefined;
  scaleMeanEnabled?: boolean | undefined;
  mobileOriginalTable?: boolean | undefined;
  mobileTableDisplayMode?: MobileTableDisplayMode | undefined;
  mobileDrilldownOmitLeadingColumns?: number | undefined;
  mobileDrilldownRepeatHeaderStartRow?: number | null | undefined;
  mobileDrilldownRepeatHeaderEndRow?: number | null | undefined;
  mobileDrilldownReverseColumns?: boolean | undefined;
  mobileDrilldownColumnsPerView?: number | undefined;
  mobileItemCardBlockColumns?: number[] | null | undefined;
  hideTitle?: boolean | undefined;
  pageBreakBefore?: boolean | undefined;
  displayCondition?: Question['displayCondition'] | undefined;
  priorAnswerCondition?: Question['priorAnswerCondition'] | undefined;
  priorAnswerDisabled?: boolean | undefined;
  questionCode?: string | undefined;
  /**
   * 엑셀 라벨. export 는 라이브 설정을 보므로 원래는 스냅샷에 담지 않았다.
   * 조사표 사각형의 이름이 이 값을 먼저 쓰게 되면서 응답 화면도 알아야 한다 —
   * 만든 화면과 답하는 화면이 같은 칸을 다른 이름으로 부르면 안 된다.
   */
  exportLabel?: string | undefined;
  defaultValueTemplate?: string | null | undefined;
  inputType?: InputType | undefined;
  emptyDefault?: number | undefined;
  piiEncrypted?: boolean | undefined;
  numberFormat?: Question['numberFormat'] | undefined;
  textValidation?: Question['textValidation'] | undefined;
  inputRows?: Question['inputRows'] | undefined;
  inputAutoGrow?: Question['inputAutoGrow'] | undefined;
  titleHtml?: Question['titleHtml'] | undefined;
  collapseButtonLabel?: Question['collapseButtonLabel'] | undefined;
  collapseAttachToPrevious?: boolean | undefined;
  distinctGroup?: Question['distinctGroup'] | undefined;
  scaleSlider?: NonNullable<Question['scaleSlider']> | undefined;
  scaleSliderInTable?: boolean | undefined;
  sumConstraints?: Question['sumConstraints'] | undefined;
  answerQuoteEnabled?: boolean | undefined;
  answerQuoteName?: string | undefined;
  answerQuoteText?: string | undefined;
}

interface SnapshotGroup {
  id: string;
  surveyId: string;
  name: string;
  description?: string | undefined;
  order: number;
  parentGroupId?: string | undefined;
  color?: string | undefined;
  collapsed?: boolean | undefined;
  hideName?: boolean | undefined;
  nameDesign?: QuestionGroup['nameDesign'] | undefined;
  displayCondition?: QuestionGroup['displayCondition'] | undefined;
}

/**
 * Survey 데이터를 불변 스냅샷으로 변환
 *
 * - 런타임 상태(createdAt, updatedAt) 제거
 * - endDate를 ISO string으로 변환
 * - 질문/그룹 순서대로 정렬
 * - 영역 앵커를 좌표만 남겨 복사 (조사표 파일 참조는 라이브라 실리지 않는다)
 */
export function buildSurveySnapshot(
  survey: Survey,
  anchors: readonly SurveyAnchorSnapshot[] = [],
): SurveySnapshot {
  const sortedQuestions = [...(survey.questions || [])].sort((a, b) => a.order - b.order);
  const sortedGroups = [...(survey.groups || [])].sort((a, b) => a.order - b.order);

  return {
    title: survey.title,
    description: survey.description,
    questions: sortedQuestions.map((q) => ({
      id: q.id,
      type: q.type,
      title: q.title,
      description: q.description,
      required: q.required,
      requiredMessage: q.requiredMessage,
      groupId: q.groupId,
      options: q.options,
      selectLevels: q.selectLevels,
      tableTitle: q.tableTitle,
      tableColumns: q.tableColumns,
      tableRowsData: q.type === 'table' && q.tableRowsData
        ? stripTableRowsData(q.tableRowsData)
        : q.tableRowsData,
      tableHeaderGrid: q.tableHeaderGrid,
      order: q.order,
      allowOtherOption: q.allowOtherOption,
      optionsColumns: q.optionsColumns,
      optionsAlign: q.optionsAlign,
      mobileOptionsColumns: q.mobileOptionsColumns,
      rankingConfig: q.rankingConfig,
      choiceGroups: q.choiceGroups,
      minSelections: q.minSelections,
      maxSelections: q.maxSelections,
      maxSelectionsSource: q.maxSelectionsSource,
      noticeContent: q.noticeContent,
      noticeBgColor: q.noticeBgColor,
      requiresAcknowledgment: q.requiresAcknowledgment,
      placeholder: q.placeholder,
      tableValidationRules: q.tableValidationRules,
      dynamicRowConfigs: q.dynamicRowConfigs,
      rowRepeatConfig: q.rowRepeatConfig,
      stagedRowsConfig: q.stagedRowsConfig,
      hideColumnLabels: q.hideColumnLabels,
      stickyColumnCount: q.stickyColumnCount,
      fitTableToWidth: q.fitTableToWidth,
      scaleMeanEnabled: q.scaleMeanEnabled,
      mobileOriginalTable: q.mobileOriginalTable,
      mobileTableDisplayMode: q.mobileTableDisplayMode,
      mobileDrilldownOmitLeadingColumns: q.mobileDrilldownOmitLeadingColumns,
      mobileDrilldownRepeatHeaderStartRow: q.mobileDrilldownRepeatHeaderStartRow,
      mobileDrilldownRepeatHeaderEndRow: q.mobileDrilldownRepeatHeaderEndRow,
      // 꺼진 값은 싣지 않는다 — false·null 이 실려 와도 키를 남기지 않아 꺼진 문항의 스냅샷이 그대로다
      mobileDrilldownReverseColumns: q.mobileDrilldownReverseColumns || undefined,
      mobileDrilldownColumnsPerView: q.mobileDrilldownColumnsPerView ?? undefined,
      mobileItemCardBlockColumns: q.mobileItemCardBlockColumns,
      hideTitle: q.hideTitle,
      pageBreakBefore: q.pageBreakBefore,
      displayCondition: q.displayCondition,
      priorAnswerCondition: q.priorAnswerCondition,
      priorAnswerDisabled: q.priorAnswerDisabled,
      questionCode: q.questionCode,
      exportLabel: q.exportLabel,
      defaultValueTemplate: q.defaultValueTemplate,
      inputType: q.inputType,
      emptyDefault: q.emptyDefault,
      piiEncrypted: q.piiEncrypted,
      numberFormat: q.numberFormat,
      textValidation: q.textValidation,
      inputRows: q.inputRows,
      inputAutoGrow: q.inputAutoGrow,
      titleHtml: q.titleHtml,
      collapseButtonLabel: q.collapseButtonLabel,
      collapseAttachToPrevious: q.collapseAttachToPrevious,
      distinctGroup: q.distinctGroup,
      // 꺼진 값은 싣지 않는다 — null 이 실려 와도 키를 남기지 않아 꺼진 문항의 스냅샷이 그대로다
      scaleSlider: q.scaleSlider ?? undefined,
      // 꺼진 값(false)도 싣지 않는다 — 꺼진 문항의 스냅샷이 그대로다
      scaleSliderInTable: q.scaleSliderInTable || undefined,
      sumConstraints: q.sumConstraints,
      answerQuoteEnabled: q.answerQuoteEnabled,
      answerQuoteName: q.answerQuoteName,
      answerQuoteText: q.answerQuoteText,
    })),
    groups: sortedGroups.map((g) => ({
      id: g.id,
      surveyId: g.surveyId,
      name: g.name,
      description: g.description,
      order: g.order,
      parentGroupId: g.parentGroupId,
      color: g.color,
      collapsed: g.collapsed,
      hideName: g.hideName,
      nameDesign: g.nameDesign,
      displayCondition: g.displayCondition,
    })),
    settings: {
      isPublic: survey.settings.isPublic,
      allowMultipleResponses: survey.settings.allowMultipleResponses,
      showProgressBar: survey.settings.showProgressBar,
      shuffleQuestions: survey.settings.shuffleQuestions,
      requireLogin: survey.settings.requireLogin,
      endDate: survey.settings.endDate
        ? new Date(survey.settings.endDate).toISOString()
        : undefined,
      maxResponses: survey.settings.maxResponses,
      thankYouMessage: survey.settings.thankYouMessage,
      screenedOutMessage: survey.settings.screenedOutMessage ?? null,
      localizedMessages: survey.settings.localizedMessages ?? null,
      requireInviteToken: survey.settings.requireInviteToken,
      forceWideLayout: survey.settings.forceWideLayout,
      responseHeader: survey.settings.responseHeader,
    },
    lookups: survey.lookups ?? [],
    anchors: anchors.map((a) => ({
      ...(a.documentId !== undefined ? { documentId: a.documentId } : {}),
      ownerKind: a.ownerKind,
      ownerId: a.ownerId,
      page: a.page,
      x: a.x,
      y: a.y,
      w: a.w,
      h: a.h,
    })),
  };
}
