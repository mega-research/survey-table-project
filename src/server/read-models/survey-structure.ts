import 'server-only';

import { cache } from 'react';

import { desc, eq } from 'drizzle-orm';

import { db } from '@/db';
import { questionGroups, questions, surveys } from '@/db/schema';
import { retentionTimestampToDate } from '@/lib/survey/pii-retention';
import { normalizeResponseHeaderConfig } from '@/lib/survey/response-header-config';
import { isCodedChoiceType } from '@/types/question-types';
import type {
  InputType,
  QuestionGroup,
  Question as QuestionType,
  Survey as SurveyType,
} from '@/types/survey';
import { generateAllOptionCodes } from '@/utils/option-code-generator';
import { generateAllCellCodes } from '@/utils/table-cell-code-generator';

// ========================
// 설문 조회 함수
// ========================

// 설문 목록 조회.
// 목록 화면(빌더 목록·분석 대시보드)이 실제로 읽는 컬럼만 투영한다.
// 전 컬럼 판과 8컬럼 판이 같은 이름으로 나뉘어 있던 것을 이쪽으로 합쳤다 —
// 전 컬럼 판의 유일한 소비자였던 analytics 대시보드가 읽는 5필드가 여기 포함된다.
export async function getSurveys() {
  const result = await db.query.surveys.findMany({
    columns: {
      id: true,
      title: true,
      listTitle: true,
      description: true,
      slug: true,
      privateToken: true,
      createdAt: true,
      updatedAt: true,
      isPublic: true,
    },
    orderBy: [desc(surveys.createdAt)],
  });
  return result;
}

// 설문 단일 조회. React `cache()` 로 동일 RSC pass 내 중복 호출을 dedupe
// (예: layout 과 page 가 같은 surveyId 를 동시에 조회해도 DB 한 번).
export const getSurveyById = cache(async (surveyId: string) => {
  const survey = await db.query.surveys.findFirst({
    where: eq(surveys.id, surveyId),
  });
  return survey;
});

// ========================
// 질문 그룹 조회 함수
// ========================

// 설문의 질문 그룹 조회
export async function getQuestionGroupsBySurvey(surveyId: string) {
  const groups = await db.query.questionGroups.findMany({
    where: eq(questionGroups.surveyId, surveyId),
    orderBy: [questionGroups.order],
  });
  return groups;
}

type QuestionGroupRow = Awaited<ReturnType<typeof getQuestionGroupsBySurvey>>[number];

/** DB 행 → 클라이언트 QuestionGroup 변환 — nullable 컬럼은 키를 싣지 않는다. */
export function mapGroupRow(g: QuestionGroupRow): QuestionGroup {
  return {
    id: g.id,
    surveyId: g.surveyId,
    name: g.name,
    ...(g.description != null ? { description: g.description } : {}),
    order: g.order,
    ...(g.parentGroupId != null ? { parentGroupId: g.parentGroupId } : {}),
    ...(g.color != null ? { color: g.color } : {}),
    ...(g.collapsed != null ? { collapsed: g.collapsed } : {}),
    ...(g.hideName != null ? { hideName: g.hideName } : {}),
    ...(g.nameDesign != null
      ? { nameDesign: g.nameDesign as NonNullable<QuestionGroup['nameDesign']> }
      : {}),
    ...(g.displayCondition != null
      ? { displayCondition: g.displayCondition as NonNullable<QuestionGroup['displayCondition']> }
      : {}),
  };
}

// ========================
// 질문 조회 함수
// ========================

// 설문의 질문 조회
export async function getQuestionsBySurvey(surveyId: string) {
  const result = await db.query.questions.findMany({
    where: eq(questions.surveyId, surveyId),
    orderBy: [questions.order],
  });
  return result;
}

// ========================
// 복합 조회 함수
// ========================

// 전체 설문 데이터 조회 (설문 + 그룹 + 질문)
type QuestionRow = typeof questions.$inferSelect;

/**
 * DB 행 → 클라이언트 Question 변환 — 발행 스냅샷·빌더 로드가 공유하는 유일한 읽기 매퍼.
 * 신규 영속 컬럼은 여기 명시 등재가 필요하며, 누락은 곁의 map-question-row.test.ts
 * 가 PERSISTED_QUESTION_FIELDS 전수 대조로 잡는다 (쓰기 채널 SSOT 의 읽기 방향 거울).
 */
export function mapQuestionRow(q: QuestionRow): QuestionType {
  const mapped: QuestionType = {
    id: q.id,
    type: q.type as QuestionType['type'],
    title: q.title,
    ...(q.description != null ? { description: q.description } : {}),
    required: q.required,
    ...(q.requiredMessage != null ? { requiredMessage: q.requiredMessage } : {}),
    ...(q.groupId != null ? { groupId: q.groupId } : {}),
    ...(q.options != null ? { options: q.options as NonNullable<QuestionType['options']> } : {}),
    ...(q.selectLevels != null
      ? { selectLevels: q.selectLevels as NonNullable<QuestionType['selectLevels']> }
      : {}),
    ...(q.tableTitle != null ? { tableTitle: q.tableTitle } : {}),
    ...(q.tableColumns != null
      ? { tableColumns: q.tableColumns as NonNullable<QuestionType['tableColumns']> }
      : {}),
    ...(q.tableRowsData != null
      ? { tableRowsData: q.tableRowsData as NonNullable<QuestionType['tableRowsData']> }
      : {}),
    ...(q.tableHeaderGrid != null
      ? { tableHeaderGrid: q.tableHeaderGrid as NonNullable<QuestionType['tableHeaderGrid']> }
      : {}),
    order: q.order,
    ...(q.allowOtherOption != null ? { allowOtherOption: q.allowOtherOption } : {}),
    ...(q.optionsColumns != null ? { optionsColumns: q.optionsColumns } : {}),
    ...(q.optionsAlign != null ? { optionsAlign: q.optionsAlign } : {}),
    ...(q.mobileOptionsColumns != null ? { mobileOptionsColumns: q.mobileOptionsColumns } : {}),
    ...(q.rankingConfig != null ? { rankingConfig: q.rankingConfig } : {}),
    ...(q.choiceGroups != null ? { choiceGroups: q.choiceGroups } : {}),
    ...(q.minSelections != null ? { minSelections: q.minSelections } : {}),
    ...(q.maxSelections != null ? { maxSelections: q.maxSelections } : {}),
    ...(q.maxSelectionsSource != null
      ? {
          maxSelectionsSource: q.maxSelectionsSource as NonNullable<
            QuestionType['maxSelectionsSource']
          >,
        }
      : {}),
    ...(q.noticeContent != null ? { noticeContent: q.noticeContent } : {}),
    ...(q.noticeBgColor != null ? { noticeBgColor: q.noticeBgColor } : {}),
    ...(q.requiresAcknowledgment != null
      ? { requiresAcknowledgment: q.requiresAcknowledgment }
      : {}),
    ...(q.placeholder != null ? { placeholder: q.placeholder } : {}),
    ...(q.defaultValueTemplate != null ? { defaultValueTemplate: q.defaultValueTemplate } : {}),
    ...((q.inputType as InputType | null) != null
      ? { inputType: q.inputType as InputType }
      : {}),
    ...(q.emptyDefault != null ? { emptyDefault: q.emptyDefault } : {}),
    ...(q.tableValidationRules != null
      ? {
          tableValidationRules: q.tableValidationRules as NonNullable<
            QuestionType['tableValidationRules']
          >,
        }
      : {}),
    ...(q.dynamicRowConfigs != null
      ? { dynamicRowConfigs: q.dynamicRowConfigs as NonNullable<QuestionType['dynamicRowConfigs']> }
      : {}),
    ...(q.rowRepeatConfig != null
      ? { rowRepeatConfig: q.rowRepeatConfig as NonNullable<QuestionType['rowRepeatConfig']> }
      : {}),
    ...(q.stagedRowsConfig != null
      ? { stagedRowsConfig: q.stagedRowsConfig as NonNullable<QuestionType['stagedRowsConfig']> }
      : {}),
    ...(q.numberFormat != null
      ? { numberFormat: q.numberFormat as NonNullable<QuestionType['numberFormat']> }
      : {}),
    ...(q.textValidation != null
      ? { textValidation: q.textValidation as NonNullable<QuestionType['textValidation']> }
      : {}),
    ...(q.inputRows != null ? { inputRows: q.inputRows } : {}),
    ...(q.inputAutoGrow != null ? { inputAutoGrow: q.inputAutoGrow } : {}),
    ...(q.titleHtml != null ? { titleHtml: q.titleHtml } : {}),
    // 꺼진 값(NULL)은 싣지 않는다 — 기존 문항의 스냅샷·빌더 모양이 그대로다
    ...(q.collapseButtonLabel != null ? { collapseButtonLabel: q.collapseButtonLabel } : {}),
    ...(q.collapseAttachToPrevious ? { collapseAttachToPrevious: true } : {}),
    ...(q.distinctGroup != null ? { distinctGroup: q.distinctGroup } : {}),
    ...(q.scaleSlider != null ? { scaleSlider: q.scaleSlider } : {}),
    // 꺼진 값(기본)은 싣지 않는다 — 기존 문항의 스냅샷·빌더 모양이 그대로다
    ...(q.scaleSliderInTable ? { scaleSliderInTable: true } : {}),
    ...(q.sumConstraints != null
      ? { sumConstraints: q.sumConstraints as NonNullable<QuestionType['sumConstraints']> }
      : {}),
    ...(q.hideColumnLabels != null ? { hideColumnLabels: q.hideColumnLabels } : {}),
    ...(q.stickyColumnCount != null ? { stickyColumnCount: q.stickyColumnCount } : {}),
    // 꺼진 값(기본)은 싣지 않는다 — 기존 문항의 스냅샷·빌더 모양이 그대로다
    ...(q.fitTableToWidth ? { fitTableToWidth: true } : {}),
    ...(q.scaleMeanEnabled ? { scaleMeanEnabled: true } : {}),
    ...(q.exportCellOrder != null ? { exportCellOrder: q.exportCellOrder } : {}),
    ...(q.mobileOriginalTable != null ? { mobileOriginalTable: q.mobileOriginalTable } : {}),
    ...(q.mobileTableDisplayMode != null
      ? { mobileTableDisplayMode: q.mobileTableDisplayMode }
      : {}),
    ...(q.mobileDrilldownOmitLeadingColumns != null
      ? { mobileDrilldownOmitLeadingColumns: q.mobileDrilldownOmitLeadingColumns }
      : {}),
    mobileDrilldownRepeatHeaderStartRow: q.mobileDrilldownRepeatHeaderStartRow,
    mobileDrilldownRepeatHeaderEndRow: q.mobileDrilldownRepeatHeaderEndRow,
    // 꺼진 값(기본)은 싣지 않는다 — 기존 문항의 스냅샷·빌더 모양이 그대로다
    ...(q.mobileDrilldownReverseColumns ? { mobileDrilldownReverseColumns: true } : {}),
    ...(q.mobileDrilldownColumnsPerView != null
      ? { mobileDrilldownColumnsPerView: q.mobileDrilldownColumnsPerView }
      : {}),
    ...(q.mobileItemCardBlockColumns != null ? { mobileItemCardBlockColumns: q.mobileItemCardBlockColumns } : {}),
    ...(q.hideTitle != null ? { hideTitle: q.hideTitle } : {}),
    ...(q.pageBreakBefore != null ? { pageBreakBefore: q.pageBreakBefore } : {}),
    ...(q.displayCondition != null
      ? { displayCondition: q.displayCondition as NonNullable<QuestionType['displayCondition']> }
      : {}),
    ...(q.priorAnswerCondition != null
      ? {
          priorAnswerCondition: q.priorAnswerCondition as NonNullable<
            QuestionType['priorAnswerCondition']
          >,
        }
      : {}),
    ...(q.priorAnswerDisabled != null ? { priorAnswerDisabled: q.priorAnswerDisabled } : {}),
    ...(q.questionCode != null ? { questionCode: q.questionCode } : {}),
    ...(q.isCustomSpssVarName != null ? { isCustomSpssVarName: q.isCustomSpssVarName } : {}),
    ...(q.exportLabel != null ? { exportLabel: q.exportLabel } : {}),
    ...(q.spssVarType != null
      ? { spssVarType: q.spssVarType as NonNullable<QuestionType['spssVarType']> }
      : {}),
    ...(q.spssMeasure != null
      ? { spssMeasure: q.spssMeasure as NonNullable<QuestionType['spssMeasure']> }
      : {}),
    ...(q.piiEncrypted != null ? { piiEncrypted: q.piiEncrypted } : {}),
    ...(q.answerQuoteEnabled != null ? { answerQuoteEnabled: q.answerQuoteEnabled } : {}),
    ...(q.answerQuoteName != null ? { answerQuoteName: q.answerQuoteName } : {}),
    ...(q.answerQuoteText != null ? { answerQuoteText: q.answerQuoteText } : {}),
  };
  // strip된 셀 데이터를 hydrate (cellCode, exportLabel, spssVarType 등 복원)
  if (mapped.type === 'table' && mapped.tableRowsData && mapped.tableColumns) {
    mapped.tableRowsData = generateAllCellCodes(
      mapped.questionCode,
      mapped.title,
      mapped.tableColumns,
      mapped.tableRowsData,
    );
  }
  // 일반 질문 옵션 코드 복원
  if (mapped.options && isCodedChoiceType(mapped.type)) {
    mapped.options = generateAllOptionCodes(mapped.options);
  }
  return mapped;
}

export async function getSurveyWithDetails(surveyId: string): Promise<SurveyType | null> {
  const survey = await getSurveyById(surveyId);
  if (!survey) return null;

  const groups = await getQuestionGroupsBySurvey(surveyId);
  const questionList = await getQuestionsBySurvey(surveyId);

  // DB 데이터를 클라이언트 타입으로 변환
  const surveyData: SurveyType = {
    id: survey.id,
    title: survey.title,
    ...(survey.description != null ? { description: survey.description } : {}),
    ...(survey.slug != null ? { slug: survey.slug } : {}),
    ...(survey.privateToken != null ? { privateToken: survey.privateToken } : {}),
    groups: groups.map(mapGroupRow),
    questions: questionList.map(mapQuestionRow),
    settings: {
      isPublic: survey.isPublic,
      allowMultipleResponses: survey.allowMultipleResponses,
      showProgressBar: survey.showProgressBar,
      shuffleQuestions: survey.shuffleQuestions,
      requireLogin: survey.requireLogin,
      ...(survey.endDate != null ? { endDate: survey.endDate } : {}),
      ...(survey.maxResponses != null ? { maxResponses: survey.maxResponses } : {}),
      ...(survey.piiRetentionUntil
        ? { piiRetentionUntil: retentionTimestampToDate(survey.piiRetentionUntil) }
        : {}),
      thankYouMessage: survey.thankYouMessage,
      screenedOutMessage: survey.screenedOutMessage ?? null,
      localizedMessages: survey.localizedMessages ?? null,
      requireInviteToken: survey.requireInviteToken,
      forceWideLayout: survey.forceWideLayout,
      priorWaveLabel: survey.priorWaveLabel,
      changeConfirmEnabled: survey.changeConfirmEnabled,
      endRedirects: survey.endRedirects ?? null,
      responseHeader: normalizeResponseHeaderConfig(survey.responseHeader),
    },
    lookups: survey.lookups ?? [],
    ...(survey.contactColumns != null ? { contactColumns: survey.contactColumns } : {}),
    contactEmail: survey.contactEmail ?? null,
    createdAt: survey.createdAt,
    updatedAt: survey.updatedAt,
  };

  return surveyData;
}
