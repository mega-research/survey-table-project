import { ORPCError } from '@orpc/server';
import 'server-only';

import { and, eq, inArray, sql } from 'drizzle-orm';

import {
  assertSurveyCapability,
  SurveyAccessError,
  type SurveyAccessUser,
} from '@/server/survey-access';
import { db, type DbTransaction } from '@/db';
import {
  NewQuestion,
  NewQuestionGroup,
  questionGroups,
  questions,
  surveys,
} from '@/db/schema';
import type { CompleteQuestionWrite } from '@/db/schema/question-persisted-fields';
import { extractR2KeysFromJsonbValue } from '@/server/storage-lifecycle/key-extract';
import { collectSaveDiffAndRevival } from '@/server/storage-lifecycle/save-diff-collector';
import { normalizeEndRedirects } from '@/lib/survey/end-redirect';
import { retentionDateToTimestamp } from '@/lib/survey/pii-retention';
import {
  promoteSurveyImages,
  promoteSurveyResponseHeader,
} from '@/lib/survey/survey-image-promote';
import { promoteNoticeAttachments } from '@/lib/survey/notice-attachment-promote';
import type { Survey as SurveyType } from '@/types/survey';
import { stripOptionCodes } from '@/utils/option-code-generator';
import { stripTableRowsData } from '@/utils/table-cell-optimizer';

import {
  CrossSurveyRowError,
  type SaveResult,
  type SurveyDiffPayload,
  type SurveyDiffPayloadInput,
} from '../domain/survey-save';
import { resolveNewSurveyOwnership } from './surveys';

// 원본 interface SurveyDiffPayload 를 re-export(소비처 use-survey-sync 가 import type).
export type { SurveyDiffPayload };

/**
 * slug 정규화: 빈 문자열('')을 null 로 변환한다.
 *
 * 사용자가 커스텀 URL 입력을 비우면 store 는 slug:'' 를 그대로 보낸다(undefined 가 아니라
 * payload 에 포함됨). slug 컬럼은 UNIQUE 이고 Postgres 는 여러 NULL 은 충돌로 보지 않지만
 * 여러 '' 는 충돌로 본다. 따라서 '' 를 그대로 쓰면 두 번째 빈 slug 저장에서 친절한
 * '이미 사용 중인 URL입니다' 대신 raw unique-constraint 에러가 난다. '' 를 null 로
 * 정규화해 컬럼 의미(미설정 = NULL)에 맞춘다. 공백만 입력한 경우도 미설정으로 간주.
 */
export function normalizeSlug(slug: string | null | undefined): string | null {
  if (slug == null) return null;
  const trimmed = slug.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 추적조사 회차 라벨 정규화. 공백만 입력한 경우는 미설정(NULL)으로 본다 —
 * 응답 화면이 기본 문구로 떨어지게 하려면 '' 이 아니라 NULL 이어야 한다.
 */
export function normalizePriorWaveLabel(label: string | null | undefined): string | null {
  if (label == null) return null;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// ========================
// Diff 기반 설문 저장 (변경분만 전송)
// ========================
//
// 인증은 authed 미들웨어가 담당(requireAuth 제거). 캐시 갱신(revalidatePath)은
// 소비처 query invalidation(use-survey-sync)으로 대체한다.

// 저장 diff 수집용 — 값에서 추출한 R2 키를 집합에 누적 (두 저장 경로 공용)
const addKeys = (set: Set<string>, value: unknown): void => {
  for (const k of extractR2KeysFromJsonbValue(value)) set.add(k);
};

/**
 * 질문 한 건을 영속 행으로 조립한다.
 *
 * saveSurveyDiff 와 saveSurveyWithDetails 가 같은 맵을 각각 갖고 있었고 두 사본이 글자
 * 하나 다르지 않았다. satisfies CompleteQuestionWrite 가 신규 컬럼 누락을 컴파일 에러로
 * 호명하기는 하지만, 두 벌을 모두 고쳐야 한다는 사실 자체는 없애지 못한다.
 *
 * duplicateSurvey 의 행 조립은 여기 합치지 않는다 — 그쪽은 stripOptionCodes 와
 * stripTableRowsData 를 걸지 않고 updatedAt 도 두지 않아 의미가 다르다.
 */
/**
 * payload 가 지목한 하위 행이 **이 설문 것인지** 확인한다 (Codex 리뷰).
 *
 * 질문·그룹은 전역 PK 라 `where id in (...)` 한 줄이면 남의 설문 행에도 닿는다. 저장 관문은
 * 부모 surveyId 하나만 보므로, 이 확인이 없으면 편집 권한이 있는 설문의 payload 에 타 팀
 * 질문 id 를 섞어 그 질문을 지우거나 내용을 덮어쓸 수 있다.
 *
 * 존재하지 않는 id 는 통과시킨다 — 새 행의 삽입이 정상 동선이다. 잠그는 이유는 확인과 쓰기
 * 사이에 그 행이 다른 설문으로 옮겨가는 창을 닫기 위해서다(현재 그런 경로는 없지만, 확인의
 * 근거가 잠기지 않은 값이면 확인이 아니다).
 */
async function assertQuestionsBelongToSurvey(
  tx: DbTransaction,
  ids: readonly string[],
  surveyId: string,
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: questions.id, surveyId: questions.surveyId })
    .from(questions)
    .where(inArray(questions.id, [...new Set(ids)]))
    .for('update');
  if (rows.some((row) => row.surveyId !== surveyId)) throw new CrossSurveyRowError('question');
}

async function assertGroupsBelongToSurvey(
  tx: DbTransaction,
  ids: readonly string[],
  surveyId: string,
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: questionGroups.id, surveyId: questionGroups.surveyId })
    .from(questionGroups)
    .where(inArray(questionGroups.id, [...new Set(ids)]))
    .for('update');
  if (rows.some((row) => row.surveyId !== surveyId)) throw new CrossSurveyRowError('group');
}

/**
 * payload 가 **참조하는** 그룹이 이 설문 것인지 확인한다 (Codex 2차 리뷰).
 *
 * 위 두 함수는 upsert 되는 **행 자신의 id** 만 본다. 그런데 행이 들고 오는 부모 참조
 * — `question.groupId` 와 `group.parentGroupId` — 는 그대로 쓰이고, DB FK 는 설문 경계를
 * 모르는 전역 참조라 타 설문 그룹 id 를 그대로 받아준다. 그러면 내 설문의 질문이 남의 설문
 * 그룹에 매달린 채 영속되고, 어느 화면으로도 고칠 수 없다(로더가 설문별로 그룹을 읽어 그
 * 참조를 보여주지도 않는다).
 *
 * **없는 id 도 같은 사유로 접는다.** 갈라 두면 FK 오류(500)와 거부(FORBIDDEN)의 차이가
 * 「그 그룹 id 가 존재하는가」를 알려주는 오라클이 된다 — 관문이 존재를 숨기려고 애쓰는
 * 것과 같은 정보다.
 *
 * `knownIds` 는 같은 payload 가 새로 만드는 그룹이다. 그것들은 `surveyId` 를 명시해 쓰므로
 * 정의상 이 설문 것이고, DB 에는 아직 없을 수 있어 조회로는 확인되지 않는다.
 *
 * 잠금이 `FOR SHARE` 인 것은 부모를 **읽기만** 하기 때문이다 — 같은 트랜잭션이 이미
 * `FOR UPDATE` 로 잡은 행과도 충돌하지 않는다.
 */
const EMPTY_GROUP_IDS: ReadonlySet<string> = new Set();

async function assertGroupRefsBelongToSurvey(
  tx: DbTransaction,
  refs: readonly (string | null | undefined)[],
  surveyId: string,
  knownIds: ReadonlySet<string>,
): Promise<void> {
  const ids = [...new Set(refs.filter((id): id is string => Boolean(id)))].filter(
    (id) => !knownIds.has(id),
  );
  if (ids.length === 0) return;

  const rows = await tx
    .select({ id: questionGroups.id, surveyId: questionGroups.surveyId })
    .from(questionGroups)
    .where(inArray(questionGroups.id, ids))
    .for('share');
  const ownerBy = new Map(rows.map((row) => [row.id, row.surveyId]));
  if (ids.some((id) => ownerBy.get(id) !== surveyId)) throw new CrossSurveyRowError('group');
}

function toQuestionRow(question: SurveyType['questions'][number], surveyId: string) {
  return ({
    id: question.id,
    surveyId,
    groupId: question.groupId || null,
    type: question.type,
    title: question.title,
    description: question.description,
    required: question.required,
    requiredMessage: question.requiredMessage ?? null,
    order: question.order,
    options: (question.options ? stripOptionCodes(question.options) : question.options) as NewQuestion['options'],
    selectLevels: question.selectLevels as NewQuestion['selectLevels'],
    tableTitle: question.tableTitle,
    tableColumns: question.tableColumns as NewQuestion['tableColumns'],
    tableRowsData: (question.type === 'table' && question.tableRowsData
      ? stripTableRowsData(question.tableRowsData)
      : question.tableRowsData) as NewQuestion['tableRowsData'],
    tableHeaderGrid: question.tableHeaderGrid as NewQuestion['tableHeaderGrid'],
    allowOtherOption: question.allowOtherOption,
    optionsColumns: question.optionsColumns,
    optionsAlign: question.optionsAlign,
    mobileOptionsColumns: question.mobileOptionsColumns,
    rankingConfig: question.rankingConfig as NewQuestion['rankingConfig'],
    choiceGroups: question.choiceGroups as NewQuestion['choiceGroups'],
    minSelections: question.minSelections,
    maxSelections: question.maxSelections,
    maxSelectionsSource: (question.maxSelectionsSource ?? null) as NewQuestion['maxSelectionsSource'],
    noticeContent: question.noticeContent,
    noticeBgColor: question.noticeBgColor,
    requiresAcknowledgment: question.requiresAcknowledgment,
    placeholder: question.placeholder,
    tableValidationRules:
      question.tableValidationRules as NewQuestion['tableValidationRules'],
    numberFormat: question.numberFormat as NewQuestion['numberFormat'],
    textValidation: question.textValidation as NewQuestion['textValidation'],
    inputRows: question.inputRows ?? null,
    inputAutoGrow: question.inputAutoGrow ?? null,
    titleHtml: question.titleHtml ?? null,
    collapseButtonLabel: question.collapseButtonLabel ?? null,
    collapseAttachToPrevious: question.collapseAttachToPrevious ?? false,
    distinctGroup: question.distinctGroup ?? null,
    // 빌더 저장은 문항을 통째로 다시 쓴다 — 키가 없으면 꺼진 것이다
    scaleSlider: question.scaleSlider ?? null,
    scaleSliderInTable: question.scaleSliderInTable ?? false,
    sumConstraints: question.sumConstraints as NewQuestion['sumConstraints'],
    dynamicRowConfigs:
      question.dynamicRowConfigs as NewQuestion['dynamicRowConfigs'],
    rowRepeatConfig: question.rowRepeatConfig as NewQuestion['rowRepeatConfig'],
    stagedRowsConfig: question.stagedRowsConfig as NewQuestion['stagedRowsConfig'],
    hideColumnLabels: question.hideColumnLabels,
    stickyColumnCount: question.stickyColumnCount ?? null,
    fitTableToWidth: question.fitTableToWidth ?? false,
    exportCellOrder: question.exportCellOrder ?? null,
    mobileOriginalTable: question.mobileOriginalTable,
    mobileTableDisplayMode: question.mobileTableDisplayMode,
    mobileDrilldownOmitLeadingColumns: question.mobileDrilldownOmitLeadingColumns,
    mobileDrilldownRepeatHeaderStartRow: question.mobileDrilldownRepeatHeaderStartRow,
    mobileDrilldownRepeatHeaderEndRow: question.mobileDrilldownRepeatHeaderEndRow,
    mobileDrilldownReverseColumns: question.mobileDrilldownReverseColumns ?? false,
    mobileDrilldownColumnsPerView: question.mobileDrilldownColumnsPerView ?? null,
    mobileItemCardBlockColumns: question.mobileItemCardBlockColumns ?? null,
    hideTitle: question.hideTitle,
    displayCondition: question.displayCondition as NewQuestion['displayCondition'],
    priorAnswerCondition:
      question.priorAnswerCondition as NewQuestion['priorAnswerCondition'],
    priorAnswerDisabled:
      question.priorAnswerDisabled as NewQuestion['priorAnswerDisabled'],
    questionCode: question.questionCode,
    isCustomSpssVarName: question.isCustomSpssVarName,
    exportLabel: question.exportLabel,
    spssVarType: question.spssVarType,
    spssMeasure: question.spssMeasure,
    defaultValueTemplate: question.defaultValueTemplate ?? null,
    inputType: question.inputType ?? null,
    emptyDefault: question.emptyDefault ?? null,
    piiEncrypted: question.piiEncrypted ?? false,
    pageBreakBefore: question.pageBreakBefore,
    answerQuoteEnabled: question.answerQuoteEnabled,
    answerQuoteName: question.answerQuoteName,
    answerQuoteText: question.answerQuoteText,
    updatedAt: new Date(),
  }) satisfies CompleteQuestionWrite;
}

/**
 * upsert 충돌 시 갱신할 컬럼 집합. 위 두 경로의 onConflictDoUpdate 가 같은 블록을
 * 각각 갖고 있었다. excluded 참조뿐이라 값이 없고 정적이므로 상수로 둔다.
 */
const QUESTION_UPSERT_SET = {
  groupId: sql`excluded.group_id`,
  type: sql`excluded.type`,
  title: sql`excluded.title`,
  description: sql`excluded.description`,
  required: sql`excluded.required`,
  requiredMessage: sql`excluded.required_message`,
  order: sql`excluded.order`,
  options: sql`excluded.options`,
  selectLevels: sql`excluded.select_levels`,
  tableTitle: sql`excluded.table_title`,
  tableColumns: sql`excluded.table_columns`,
  tableRowsData: sql`excluded.table_rows_data`,
  tableHeaderGrid: sql`excluded.table_header_grid`,
  allowOtherOption: sql`excluded.allow_other_option`,
  optionsColumns: sql`excluded.options_columns`,
  optionsAlign: sql`excluded.options_align`,
  mobileOptionsColumns: sql`excluded.mobile_options_columns`,
  rankingConfig: sql`excluded.ranking_config`,
  choiceGroups: sql`excluded.choice_groups`,
  minSelections: sql`excluded.min_selections`,
  maxSelections: sql`excluded.max_selections`,
  maxSelectionsSource: sql`excluded.max_selections_source`,
  noticeContent: sql`excluded.notice_content`,
  noticeBgColor: sql`excluded.notice_bg_color`,
  requiresAcknowledgment: sql`excluded.requires_acknowledgment`,
  placeholder: sql`excluded.placeholder`,
  tableValidationRules: sql`excluded.table_validation_rules`,
  numberFormat: sql`excluded.number_format`,
  textValidation: sql`excluded.text_validation`,
  inputRows: sql`excluded.input_rows`,
  inputAutoGrow: sql`excluded.input_auto_grow`,
  titleHtml: sql`excluded.title_html`,
  collapseButtonLabel: sql`excluded.collapse_button_label`,
  collapseAttachToPrevious: sql`excluded.collapse_attach_previous`,
  distinctGroup: sql`excluded.distinct_group`,
  scaleSlider: sql`excluded.scale_slider`,
  scaleSliderInTable: sql`excluded.scale_slider_in_table`,
  sumConstraints: sql`excluded.sum_constraints`,
  dynamicRowConfigs: sql`excluded.dynamic_row_config`,
  rowRepeatConfig: sql`excluded.row_repeat_config`,
  stagedRowsConfig: sql`excluded.staged_rows_config`,
  hideColumnLabels: sql`excluded.hide_column_labels`,
  stickyColumnCount: sql`excluded.sticky_column_count`,
  fitTableToWidth: sql`excluded.fit_table_to_width`,
  exportCellOrder: sql`excluded.export_cell_order`,
  mobileOriginalTable: sql`excluded.mobile_original_table`,
  mobileTableDisplayMode: sql`excluded.mobile_table_display_mode`,
  mobileDrilldownOmitLeadingColumns: sql`excluded.mobile_drilldown_omit_leading_columns`,
  mobileDrilldownRepeatHeaderStartRow:
    sql`excluded.mobile_drilldown_repeat_header_start_row`,
  mobileDrilldownRepeatHeaderEndRow:
    sql`excluded.mobile_drilldown_repeat_header_end_row`,
  mobileDrilldownReverseColumns: sql`excluded.mobile_drilldown_reverse_columns`,
  mobileDrilldownColumnsPerView: sql`excluded.mobile_drilldown_columns_per_view`,
  mobileItemCardBlockColumns: sql`excluded.mobile_item_card_block_columns`,
  hideTitle: sql`excluded.hide_title`,
  displayCondition: sql`excluded.display_condition`,
  priorAnswerCondition: sql`excluded.prior_answer_condition`,
  priorAnswerDisabled: sql`excluded.prior_answer_disabled`,
  questionCode: sql`excluded.question_code`,
  isCustomSpssVarName: sql`excluded.is_custom_spss_var_name`,
  exportLabel: sql`excluded.export_label`,
  spssVarType: sql`excluded.spss_var_type`,
  spssMeasure: sql`excluded.spss_measure`,
  defaultValueTemplate: sql`excluded.default_value_template`,
  inputType: sql`excluded.input_type`,
  emptyDefault: sql`excluded.empty_default`,
  piiEncrypted: sql`excluded.pii_encrypted`,
  pageBreakBefore: sql`excluded.page_break_before`,
  answerQuoteEnabled: sql`excluded.answer_quote_enabled`,
  answerQuoteName: sql`excluded.answer_quote_name`,
  answerQuoteText: sql`excluded.answer_quote_text`,
  updatedAt: sql`excluded.updated_at`,
} satisfies CompleteQuestionWrite;

export async function saveSurveyDiff(
  payload: SurveyDiffPayloadInput,
): Promise<SaveResult> {
  const { surveyId, metadata, groups: incomingGroups, questionChanges } = payload;

  // slug 정규화: '' -> null (UNIQUE 컬럼에 빈 문자열을 쓰면 두 번째부터 충돌)
  const normalizedSlug = metadata ? normalizeSlug(metadata.slug) : undefined;

  // slug 중복 사전 검사
  if (normalizedSlug) {
    const duplicate = await db.query.surveys.findFirst({
      where: and(eq(surveys.slug, normalizedSlug), sql`${surveys.id} != ${surveyId}`),
      columns: { id: true },
    });
    if (duplicate) {
      throw new ORPCError('CONFLICT', { message: '이미 사용 중인 URL입니다. 다른 URL을 입력해주세요.' });
    }
  }

  // tmp/ 이미지·첨부를 영구 prefix 로 R2 copy 하고 URL 을 바꾼다 — **트랜잭션을 열기 전에**.
  // 안에서 하면 R2 왕복 동안 풀러 연결과 설문 행 잠금을 쥔 채 기다린다. 순서를 바꿔도 잃는 보장은
  // 없다: R2 는 트랜잭션과 함께 롤백되지 않아, 안에서 복사해도 저장이 실패하면 복사본은 남았다.
  // 질문 하나 저장·보관함·설문 생성 경로도 같은 순서다. 관문은 procedure 가 이미 지났다.
  const promotedResponseHeader = metadata
    ? await promoteSurveyResponseHeader(metadata.settings.responseHeader)
    : undefined;
  const promotedUpserted =
    questionChanges && questionChanges.upserted.length > 0
      ? await promoteNoticeAttachments(await promoteSurveyImages(questionChanges.upserted))
      : [];

  return await db.transaction(async (tx) => {
    // 저장 diff 수집 — 비교는 payload 에 실려 온 범위(메타·삭제/업서트 질문)에
    // 한정한다. 빠진 키는 tx 끝에서 유예 삭제 큐에 등록되고 재등장 키는 취소된다.
    const oldContentKeys = new Set<string>();
    const newContentKeys = new Set<string>();

    // 1. 메타데이터 업데이트
    if (metadata) {
      const [oldSurveyContent] = await tx
        .select({
          responseHeader: surveys.responseHeader,
          description: surveys.description,
          thankYouMessage: surveys.thankYouMessage,
        })
        .from(surveys)
        .where(eq(surveys.id, surveyId));
      addKeys(oldContentKeys, oldSurveyContent);

      addKeys(newContentKeys, {
        responseHeader: promotedResponseHeader ?? null,
        description: metadata.description,
        thankYouMessage: metadata.settings.thankYouMessage,
      });
      await tx
        .update(surveys)
        .set({
          title: metadata.title,
          description: metadata.description,
          // slug 가 payload 에 실려 온 경우에만 set(diff 의미 보존). '' / 공백은 null 로 정규화해
          // UNIQUE 컬럼 충돌을 막는다. slug 미포함(undefined) 시에는 손대지 않아 기존 값 보존.
          ...(metadata.slug !== undefined ? { slug: normalizedSlug } : {}),
          // 링크 재발급(revocation): privateToken 변경분이 metadata 에 실려 오면 DB 에 반영해야
          // 옛 링크가 무효화된다. 누락 시 새 토큰이 영속되지 않아 기존 링크가 계속 유효한 버그.
          ...(metadata.privateToken !== undefined ? { privateToken: metadata.privateToken } : {}),
          contactEmail: metadata.contactEmail ?? null,
          isPublic: metadata.settings.isPublic,
          allowMultipleResponses: metadata.settings.allowMultipleResponses,
          showProgressBar: metadata.settings.showProgressBar,
          shuffleQuestions: metadata.settings.shuffleQuestions,
          requireLogin: metadata.settings.requireLogin,
          endDate: metadata.settings.endDate ? new Date(metadata.settings.endDate) : null,
          piiRetentionUntil: metadata.settings.piiRetentionUntil
            ? retentionDateToTimestamp(metadata.settings.piiRetentionUntil)
            : null,
          // maxResponses 는 쓰지 않는다 — 쓰지 않는 컬럼이다(전체 완료 수의 목표는 쿼터 플랜의 「완료」 조건).
          thankYouMessage: metadata.settings.thankYouMessage,
          screenedOutMessage: metadata.settings.screenedOutMessage ?? null,
          localizedMessages: metadata.settings.localizedMessages ?? null,
          requireInviteToken: metadata.settings.requireInviteToken ?? false,
          forceWideLayout: metadata.settings.forceWideLayout ?? false,
          priorWaveLabel: normalizePriorWaveLabel(metadata.settings.priorWaveLabel),
          changeConfirmEnabled: metadata.settings.changeConfirmEnabled ?? false,
          endRedirects: normalizeEndRedirects(metadata.settings.endRedirects),
          responseHeader: promotedResponseHeader ?? null,
          updatedAt: new Date(),
        })
        .where(eq(surveys.id, surveyId));
    }

    // 2. 그룹 처리 (displayCondition 보존 포함)
    if (incomingGroups) {
      // displayCondition 보존 로직
      const existingGroups = await tx.query.questionGroups.findMany({
        where: eq(questionGroups.surveyId, surveyId),
      });

      const preservedGroups = incomingGroups.map((group) => {
        if (group.displayCondition) return group;
        const existing = existingGroups.find((g) => g.id === group.id);
        if (existing?.displayCondition) {
          return {
            ...group,
            displayCondition: existing.displayCondition as NonNullable<
              SurveyType['groups']
            >[0]['displayCondition'],
          };
        }
        return group;
      });

      // 삭제된 그룹 처리
      const newGroupIds = new Set(preservedGroups.map((g) => g.id));
      const groupIdsToRemove = existingGroups
        .filter((g) => !newGroupIds.has(g.id))
        .map((g) => g.id);

      if (groupIdsToRemove.length > 0) {
        await tx
          .delete(questionGroups)
          .where(
            and(
              inArray(questionGroups.id, groupIdsToRemove),
              eq(questionGroups.surveyId, surveyId),
            ),
          );
      }

      if (preservedGroups.length > 0) {
        // 전역 PK upsert 라 타 설문 그룹 id 가 섞이면 그 그룹의 내용이 덮어써진다.
        await assertGroupsBelongToSurvey(
          tx,
          preservedGroups.map((g) => g.id),
          surveyId,
        );
        // 부모 참조도 같은 경계를 진다 — 쓰기 **전에** 본다(FK 오류로 갈리면 존재 오라클이 된다).
        await assertGroupRefsBelongToSurvey(
          tx,
          preservedGroups.map((g) => g.parentGroupId),
          surveyId,
          newGroupIds,
        );
        const groupValues = preservedGroups.map((group) => ({
          id: group.id,
          surveyId,
          name: group.name,
          description: group.description,
          order: group.order,
          parentGroupId: group.parentGroupId || null,
          color: group.color,
          collapsed: group.collapsed,
          hideName: group.hideName,
          nameDesign: group.nameDesign as NewQuestionGroup['nameDesign'],
          displayCondition: group.displayCondition as NewQuestionGroup['displayCondition'],
          updatedAt: new Date(),
        }));

        await tx
          .insert(questionGroups)
          .values(groupValues)
          .onConflictDoUpdate({
            target: questionGroups.id,
            set: {
              name: sql`excluded.name`,
              description: sql`excluded.description`,
              order: sql`excluded.order`,
              parentGroupId: sql`excluded.parent_group_id`,
              color: sql`excluded.color`,
              collapsed: sql`excluded.collapsed`,
              hideName: sql`excluded.hide_name`,
              nameDesign: sql`excluded.name_design`,
              displayCondition: sql`excluded.display_condition`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
      }
    }

    // 3. 질문 변경분 처리
    if (questionChanges) {
      // 3a. 삭제 — 질문 삭제 시 R2 이미지/영구 첨부 키는 지우지 않는다. 발행 스냅샷
      // (survey_versions, 불변·응답 페이지 서빙 중)·복제 설문·보관함(saved_questions/
      // saved_cells)이 같은 URL·키를 참조할 수 있어 무확인 삭제가 그쪽 콘텐츠를 파괴한다.
      if (questionChanges.deleted.length > 0) {
        // 삭제 id 는 payload 가 그대로 준 값이다 — 이 설문 것인지 먼저 묻는다.
        await assertQuestionsBelongToSurvey(tx, questionChanges.deleted, surveyId);
        // 삭제 전 행 콘텐츠를 읽어 diff 의 old 측에 넣는다 — 빠진 키는 큐 후보로만
        // 등록되고, 집행 시 전역 재확인이 공유 참조를 거른다.
        const deletedRows = await tx
          .select()
          .from(questions)
          .where(
            and(inArray(questions.id, questionChanges.deleted), eq(questions.surveyId, surveyId)),
          );
        addKeys(oldContentKeys, deletedRows);
        await tx
          .delete(questions)
          .where(
            and(inArray(questions.id, questionChanges.deleted), eq(questions.surveyId, surveyId)),
          );
      }

      // 3b. Upsert (추가 + 수정)
      if (questionChanges.upserted.length > 0) {
        // tmp 이미지·첨부는 트랜잭션 앞에서 이미 영구 prefix 로 옮겼다(promotedUpserted). 이전 영구
        // 첨부 키의 orphan cleanup 은 제거됨 — 발행 스냅샷/복제/보관함이 계속 참조할 수 있다.
        const promotedQuestions = promotedUpserted;

        // 전역 PK upsert 라 타 설문 질문 id 가 섞이면 그 질문의 내용이 덮어써진다.
        await assertQuestionsBelongToSurvey(
          tx,
          promotedQuestions.map((q) => q.id),
          surveyId,
        );
        // 질문이 매달릴 그룹도 이 설문 것이어야 한다 — FK 는 설문 경계를 모른다.
        // 이 시점에는 payload 의 새 그룹이 위에서 이미 삽입돼 있으므로 조회만으로 충분하다
        // (그룹 블록이 아예 없는 diff 라면 참조 대상은 원래부터 DB 에 있던 그룹이다).
        await assertGroupRefsBelongToSurvey(
          tx,
          promotedQuestions.map((q) => q.groupId),
          surveyId,
          EMPTY_GROUP_IDS,
        );

        // 업서트 대상의 이전 행을 읽어 old 측에, 새 콘텐츠를 new 측에 넣는다
        const oldUpsertedRows = await tx
          .select()
          .from(questions)
          .where(
            and(
              inArray(
                questions.id,
                promotedQuestions.map((q) => q.id),
              ),
              eq(questions.surveyId, surveyId),
            ),
          );
        addKeys(oldContentKeys, oldUpsertedRows);
        addKeys(newContentKeys, promotedQuestions);

        const questionValues = promotedQuestions.map((question) =>
          toQuestionRow(question, surveyId),
        );

        await tx
          .insert(questions)
          .values(questionValues)
          .onConflictDoUpdate({
            target: questions.id,
            set: QUESTION_UPSERT_SET,
          });
      }

      // 3c. 순서 변경 (reorderedIds에 있지만 upserted에 없는 질문들의 order 업데이트)
      if (questionChanges.reorderedIds) {
        const upsertedIds = new Set(questionChanges.upserted.map((q) => q.id));
        const orderUpdates = questionChanges.reorderedIds
          .map((id, index) => ({ id, order: index + 1 }))
          .filter(({ id }) => !upsertedIds.has(id)); // upsert된 질문은 이미 order 포함

        // 순서만 바꾸는 경로도 전역 PK 였다 — 타 설문 질문의 order 가 흔들렸다.
        await assertQuestionsBelongToSurvey(
          tx,
          orderUpdates.map(({ id }) => id),
          surveyId,
        );
        for (const { id, order } of orderUpdates) {
          await tx
            .update(questions)
            .set({ order, updatedAt: new Date() })
            .where(and(eq(questions.id, id), eq(questions.surveyId, surveyId)));
        }
      }
    }

    // 저장 diff 마무리 — payload 범위에서 빠진 키 등록 + 재등장 키 부활 취소 (같은 tx)
    await collectSaveDiffAndRevival(tx, {
      oldKeys: [...oldContentKeys],
      newKeys: [...newContentKeys],
      reason: `설문 저장: ${surveyId}`,
    });

    return { surveyId };
  });
}

// ========================
// 전체 설문 저장 (설문 + 그룹 + 질문 일괄)
// ========================

/**
 * 신규 생성(create 페이지)과 기존 갱신이 한 입구로 들어온다 — 모드 분기가 관문이다(티켓 09).
 *
 * 존재 확인과 쓰기를 같은 트랜잭션에 둔다. procedure 층에서 "행이 없으면 생성 모드" 를
 * 미리 정하면 판정과 쓰기 사이에 끼어든 생성이 남의 행 덮어쓰기가 되고, 삭제된 설문
 * id 로는 tombstone 이 조용히 되살아난다.
 *
 * - 기존 행: survey.edit capability 요구. 삭제된 행은 loadSurveyCapabilities 가 없는
 *   것으로 보므로 not_found — 저장 경로로는 tombstone 을 만질 수 없다.
 * - 새 행: 생성이므로 소유·배치를 스탬프한다. 범위는 요청 쿠키(work_scope)를 서버가
 *   다시 해석하며, 시스템 전체 보기·팀 미배치는 SurveyOwnershipRequiredError 로 막힌다.
 */
export async function saveSurveyWithDetails(
  actor: SurveyAccessUser,
  surveyData: SurveyType,
): Promise<SaveResult> {
  // slug 정규화: '' -> null (UNIQUE 컬럼에 빈 문자열을 쓰면 두 번째부터 충돌)
  const normalizedSlug = normalizeSlug(surveyData.slug);

  // slug 중복 사전 검사
  if (normalizedSlug) {
    const duplicate = await db.query.surveys.findFirst({
      where: and(eq(surveys.slug, normalizedSlug), sql`${surveys.id} != ${surveyData.id}`),
      columns: { id: true },
    });
    if (duplicate) {
      throw new ORPCError('CONFLICT', { message: '이미 사용 중인 URL입니다. 다른 URL을 입력해주세요.' });
    }
  }

  // R2 copy 는 트랜잭션을 열기 전에 한다(사유는 saveSurveyDiff 의 같은 자리). 관문은 트랜잭션 안에
  // 있으므로, 기존 설문이면 복사 **전에** 같은 거부를 한 번 미리 낸다 — 편집할 수 없는 사람의 요청이
  // 영구 사본을 만들지 않게, 그리고 거부 사유(not_found·forbidden)가 복사 실패에 가려지지 않게.
  // 최종 판정은 여전히 트랜잭션 안의 관문이다(사이에 삭제·권한 회수가 끼어도 거기서 막힌다).
  // 새 설문의 생성 가능 판정(작업 범위)은 트랜잭션 안에만 있다 — 거부되면 참조 없는 사본이 남는다.
  const existingBeforeCopy = await db.query.surveys.findFirst({
    where: eq(surveys.id, surveyData.id),
    columns: { id: true, deletedAt: true },
  });
  if (existingBeforeCopy) {
    if (existingBeforeCopy.deletedAt !== null) throw new SurveyAccessError('not_found');
    await assertSurveyCapability(actor, surveyData.id, 'survey.edit');
  }

  const promotedResponseHeader = await promoteSurveyResponseHeader(
    surveyData.settings.responseHeader,
  );
  const promotedQuestions =
    surveyData.questions && surveyData.questions.length > 0
      ? await promoteNoticeAttachments(await promoteSurveyImages(surveyData.questions))
      : [];

  return await db.transaction(async (tx) => {
    const existingSurvey = await tx.query.surveys.findFirst({
      where: eq(surveys.id, surveyData.id),
    });
    const surveyId = surveyData.id;

    // 관문 — 기존 행이면 편집 권한을 묻는다. 삭제된 행은 capability 로더도 없는 것으로
    // 보지만(로더의 deletedAt 필터), 티켓 17 이 복구 경로를 열며 그 필터를 손대도 저장
    // 경로가 tombstone 을 되살리지 않도록 여기서도 명시적으로 거른다.
    if (existingSurvey) {
      if (existingSurvey.deletedAt !== null) throw new SurveyAccessError('not_found');
      await assertSurveyCapability(actor, surveyId, 'survey.edit');
    }

    // 저장 diff 수집 — 전체 저장은 콘텐츠 전량이 payload 이므로 old 전량과 비교한다
    const oldContentKeys = new Set<string>();
    const newContentKeys = new Set<string>();
    if (existingSurvey) {
      addKeys(oldContentKeys, {
        responseHeader: existingSurvey.responseHeader,
        description: existingSurvey.description,
        thankYouMessage: existingSurvey.thankYouMessage,
      });
    }
    addKeys(newContentKeys, {
      responseHeader: promotedResponseHeader ?? null,
      description: surveyData.description,
      thankYouMessage: surveyData.settings.thankYouMessage,
    });

    if (existingSurvey) {
      // lookups 는 별도 server action(보관함 자동 sync, upsertSurveyLookupAction 등)으로
      // 갱신될 수 있어 빌더 store 가 stale 일 수 있다. surveyData.lookups 가 undefined 면
      // 명시적으로 set 하지 않아 DB 의 최신 값 보존.
      const updateSet: Record<string, unknown> = {
        title: surveyData.title,
        description: surveyData.description,
        contactEmail: surveyData.contactEmail ?? null,
        isPublic: surveyData.settings.isPublic,
        allowMultipleResponses: surveyData.settings.allowMultipleResponses,
        showProgressBar: surveyData.settings.showProgressBar,
        shuffleQuestions: surveyData.settings.shuffleQuestions,
        requireLogin: surveyData.settings.requireLogin,
        endDate: surveyData.settings.endDate ? new Date(surveyData.settings.endDate) : null,
        piiRetentionUntil: surveyData.settings.piiRetentionUntil
          ? retentionDateToTimestamp(surveyData.settings.piiRetentionUntil)
          : null,
        // maxResponses 는 쓰지 않는다 — 쓰지 않는 컬럼(위 metadata 저장 주석).
        thankYouMessage: surveyData.settings.thankYouMessage,
        screenedOutMessage: surveyData.settings.screenedOutMessage ?? null,
        localizedMessages: surveyData.settings.localizedMessages ?? null,
        requireInviteToken: surveyData.settings.requireInviteToken ?? false,
        forceWideLayout: surveyData.settings.forceWideLayout ?? false,
        priorWaveLabel: normalizePriorWaveLabel(surveyData.settings.priorWaveLabel),
        changeConfirmEnabled: surveyData.settings.changeConfirmEnabled ?? false,
        endRedirects: normalizeEndRedirects(surveyData.settings.endRedirects),
        responseHeader: promotedResponseHeader ?? null,
        updatedAt: new Date(),
      };
      // slug 가 실려 온 경우에만 set(undefined 면 기존 값 보존). '' / 공백은 null 로 정규화해
      // UNIQUE 컬럼 충돌을 막는다(여러 행이 '' 를 가지면 두 번째 저장부터 raw 제약 위반).
      if (surveyData.slug !== undefined) {
        updateSet['slug'] = normalizedSlug;
      }
      if (surveyData.lookups !== undefined) {
        updateSet['lookups'] = surveyData.lookups;
      }
      // 링크 재발급(revocation): privateToken 변경분이 실려 오면 DB 에 반영해야 옛 링크가 무효화됨
      // (saveSurveyDiff 의 metadata.set 과 동일한 누락 방지)
      if (surveyData.privateToken !== undefined) {
        updateSet['privateToken'] = surveyData.privateToken;
      }
      await tx
        .update(surveys)
        .set(updateSet)
        .where(eq(surveys.id, surveyData.id));
    } else {
      // 생성 모드 — 소유·배치 스탬프는 다른 생성 경로(ensure·create·duplicate)와 같은
      // 판정을 지난다. 범위는 요청 쿠키를 서버가 재해석한다(티켓 07·09).
      // 이미 트랜잭션 안이라 tx 를 넘긴다 — 팀 행 FOR SHARE 가 그때만 해산을 막는다.
      const ownership = await resolveNewSurveyOwnership(actor, undefined, tx);
      // INSERT 시점은 새 설문이라 lookups 가 비어있는 게 정상. surveyData.lookups 가 있으면 그대로, 없으면 빈 배열.
      await tx.insert(surveys).values({
        ...ownership,
        id: surveyData.id,
        title: surveyData.title,
        description: surveyData.description,
        slug: normalizedSlug,
        privateToken: surveyData.privateToken,
        contactEmail: surveyData.contactEmail ?? null,
        isPublic: surveyData.settings.isPublic,
        allowMultipleResponses: surveyData.settings.allowMultipleResponses,
        showProgressBar: surveyData.settings.showProgressBar,
        shuffleQuestions: surveyData.settings.shuffleQuestions,
        requireLogin: surveyData.settings.requireLogin,
        endDate: surveyData.settings.endDate ? new Date(surveyData.settings.endDate) : null,
        piiRetentionUntil: surveyData.settings.piiRetentionUntil
          ? retentionDateToTimestamp(surveyData.settings.piiRetentionUntil)
          : null,
        // maxResponses 는 쓰지 않는다 — 쓰지 않는 컬럼(위 metadata 저장 주석).
        thankYouMessage: surveyData.settings.thankYouMessage,
        screenedOutMessage: surveyData.settings.screenedOutMessage ?? null,
        localizedMessages: surveyData.settings.localizedMessages ?? null,
        requireInviteToken: surveyData.settings.requireInviteToken ?? false,
        forceWideLayout: surveyData.settings.forceWideLayout ?? false,
        priorWaveLabel: normalizePriorWaveLabel(surveyData.settings.priorWaveLabel),
        changeConfirmEnabled: surveyData.settings.changeConfirmEnabled ?? false,
        endRedirects: normalizeEndRedirects(surveyData.settings.endRedirects),
        responseHeader: promotedResponseHeader ?? null,
        lookups: surveyData.lookups ?? [],
      });
    }

    // 그룹 displayCondition 보존 로직
    if (existingSurvey && surveyData.groups) {
      const existingGroups = await tx.query.questionGroups.findMany({
        where: eq(questionGroups.surveyId, surveyId),
      });

      surveyData.groups = surveyData.groups.map((group) => {
        if (group.displayCondition) return group;
        const existingGroup = existingGroups.find((g) => g.id === group.id);
        if (existingGroup?.displayCondition != null) {
          return {
            ...group,
            displayCondition: existingGroup.displayCondition as NonNullable<
              SurveyType['groups']
            >[0]['displayCondition'],
          } as typeof group;
        }
        return group;
      });
    }

    if (!surveyData.questions) surveyData.questions = [];
    if (!surveyData.groups) surveyData.groups = [];

    // 질문 그룹 처리 (Bulk Upsert)
    if (surveyData.groups.length > 0) {
      const existingGroups = existingSurvey
        ? await tx.query.questionGroups.findMany({
            where: eq(questionGroups.surveyId, surveyId),
            columns: { id: true },
          })
        : [];

      const newGroupIds = new Set(surveyData.groups.map((g) => g.id));
      const groupIdsToRemove = existingGroups
        .filter((g) => !newGroupIds.has(g.id))
        .map((g) => g.id);

      if (groupIdsToRemove.length > 0) {
        await tx
          .delete(questionGroups)
          .where(
            and(
              inArray(questionGroups.id, groupIdsToRemove),
              eq(questionGroups.surveyId, surveyId),
            ),
          );
      }

      // 삭제 대상은 이 설문에서 읽은 것이라 안전하지만, upsert 는 전역 PK 라 payload 가
      // 들고 온 타 설문 그룹 id 가 그대로 그 그룹을 덮어쓴다.
      await assertGroupsBelongToSurvey(
        tx,
        surveyData.groups.map((g) => g.id),
        surveyId,
      );
      // 부모 참조도 같은 경계를 진다 — 쓰기 **전에** 본다(FK 오류로 갈리면 존재 오라클이 된다).
      await assertGroupRefsBelongToSurvey(
        tx,
        surveyData.groups.map((g) => g.parentGroupId),
        surveyId,
        newGroupIds,
      );

      const groupValues = surveyData.groups.map((group) => ({
        id: group.id,
        surveyId,
        name: group.name,
        description: group.description,
        order: group.order,
        parentGroupId: group.parentGroupId || null,
        color: group.color,
        collapsed: group.collapsed,
        hideName: group.hideName,
        nameDesign: group.nameDesign as NewQuestionGroup['nameDesign'],
        displayCondition: group.displayCondition as NewQuestionGroup['displayCondition'],
        updatedAt: new Date(),
      }));

      await tx
        .insert(questionGroups)
        .values(groupValues)
        .onConflictDoUpdate({
          target: questionGroups.id,
          set: {
            name: sql`excluded.name`,
            description: sql`excluded.description`,
            order: sql`excluded.order`,
            parentGroupId: sql`excluded.parent_group_id`,
            color: sql`excluded.color`,
            collapsed: sql`excluded.collapsed`,
            hideName: sql`excluded.hide_name`,
            nameDesign: sql`excluded.name_design`,
            displayCondition: sql`excluded.display_condition`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }

    // 질문 처리 (Bulk Upsert)
    if (surveyData.questions) {
      const existingQuestions = existingSurvey
        ? await tx.query.questions.findMany({
            where: eq(questions.surveyId, surveyId),
          })
        : [];
      // 전체 저장 diff 의 old 측 — 이번 저장으로 삭제되는 질문 포함 전량
      addKeys(oldContentKeys, existingQuestions);

      const newQuestionIds = new Set(surveyData.questions.map((q) => q.id));
      const questionIdsToRemove = existingQuestions
        .filter((q) => !newQuestionIds.has(q.id))
        .map((q) => q.id);

      if (questionIdsToRemove.length > 0) {
        // 질문 삭제 시 R2 이미지/영구 첨부 키는 지우지 않는다(사유는 saveSurveyDiff 3a 참조).
        await tx
          .delete(questions)
          .where(
            and(inArray(questions.id, questionIdsToRemove), eq(questions.surveyId, surveyId)),
          );
      }

      // upsert 는 전역 PK 라 타 설문 질문 id 가 섞이면 그 질문의 내용이 덮어써진다.
      await assertQuestionsBelongToSurvey(
        tx,
        surveyData.questions.map((q) => q.id),
        surveyId,
      );
      // 질문이 매달릴 그룹도 이 설문 것이어야 한다 — 위에서 payload 그룹을 이미 삽입했으므로
      // 조회만으로 충분하다.
      await assertGroupRefsBelongToSurvey(
        tx,
        surveyData.questions.map((q) => q.groupId),
        surveyId,
        EMPTY_GROUP_IDS,
      );

      if (promotedQuestions.length > 0) {
        // tmp 이미지·첨부는 트랜잭션 앞에서 이미 영구 prefix 로 옮겼다(promotedQuestions). 이전 영구
        // 첨부 키의 orphan cleanup 은 제거됨 — 발행 스냅샷/복제/보관함이 계속 참조할 수 있다.
        addKeys(newContentKeys, promotedQuestions);

        const questionValues = promotedQuestions.map((question) =>
          toQuestionRow(question, surveyId),
        );

        await tx
          .insert(questions)
          .values(questionValues)
          .onConflictDoUpdate({
            target: questions.id,
            set: QUESTION_UPSERT_SET,
          });
      }
    }

    // 저장 diff 마무리 — 빠진 키 등록 + 재등장 키 부활 취소 (같은 tx).
    // 신규 생성(existingSurvey 없음)은 old 가 비어 등록이 일어나지 않는다.
    await collectSaveDiffAndRevival(tx, {
      oldKeys: [...oldContentKeys],
      newKeys: [...newContentKeys],
      reason: `설문 전체 저장: ${surveyId}`,
    });

    return { surveyId };
  });
}
