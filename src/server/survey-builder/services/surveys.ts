import { ORPCError } from '@orpc/server';
import 'server-only';

import { eq } from 'drizzle-orm';

import { getSurveyById } from '@/server/read-models/survey-structure';
import type { CompleteQuestionCopy } from '@/db/schema/question-persisted-fields';
import { db } from '@/db';
import {
  NewQuestion,
  NewQuestionGroup,
  NewSurvey,
  questionGroups,
  questions,
  surveys,
} from '@/db/schema';
import { registerDeletionCandidates } from '@/server/storage-lifecycle/deletion-queue';
import { collectSurveyContentKeys } from '@/server/storage-lifecycle/entity-collectors';
import { deleteKeyRefsBySourceIds } from '@/server/storage-lifecycle/key-ref-index';
import { collectFieldLimitedSaveDiff } from '@/server/storage-lifecycle/save-diff-collector';
import { promoteSurveyResponseHeader } from '@/lib/survey/survey-image-promote';
import { generateId } from '@/lib/utils';
import { stripOptionCodes } from '@/utils/option-code-generator';
import { normalizeSurveyListTitle } from '@/utils/survey-card-title';
import { InternalFailure } from '@/server/internal-failure';

import type {
  CreateSurveyInput,
  EnsureSurveyInDbInput,
  EnsureSurveyResult,
  SetSurveyListTitleInput,
  SetSurveyListTitleOutput,
  SurveyIdInput,
  SurveyRow,
  UpdateSurveyInput,
} from '../domain/survey';

// ========================
// 설문 CRUD 서비스
// ========================
//
// 인증은 authed 미들웨어가 담당(requireAuth 제거). 캐시 갱신(revalidatePath)은
// 소비처 query invalidation(use-survey-sync)으로 대체한다.

// 설문이 DB에 존재하는지 확인하고, 없으면 최소한의 레코드를 생성 (idempotent)
export async function ensureSurveyInDb(
  input: EnsureSurveyInDbInput,
): Promise<EnsureSurveyResult> {
  const existing = await db.query.surveys.findFirst({
    where: eq(surveys.id, input.id),
    columns: { id: true },
  });

  if (existing) return { surveyId: input.id, created: false };

  await db.insert(surveys).values({
    id: input.id,
    title: input.title,
    privateToken: input.privateToken,
    isPublic: input.settings.isPublic ?? true,
    allowMultipleResponses: input.settings.allowMultipleResponses ?? false,
    showProgressBar: input.settings.showProgressBar ?? true,
    shuffleQuestions: input.settings.shuffleQuestions ?? false,
    requireLogin: input.settings.requireLogin ?? false,
    thankYouMessage: input.settings.thankYouMessage ?? '응답해주셔서 감사합니다!',
    screenedOutMessage: input.settings.screenedOutMessage ?? null,
    localizedMessages: input.settings.localizedMessages ?? null,
    responseHeader: (await promoteSurveyResponseHeader(input.settings.responseHeader)) ?? null,
  });

  return { surveyId: input.id, created: true };
}

// 설문 생성
export async function createSurvey(data: CreateSurveyInput): Promise<SurveyRow> {
  const newSurvey: NewSurvey = {
    title: data.title,
    description: data.description,
    slug: data.slug,
    isPublic: data.isPublic ?? true,
    allowMultipleResponses: data.settings?.allowMultipleResponses ?? false,
    showProgressBar: data.settings?.showProgressBar ?? true,
    shuffleQuestions: data.settings?.shuffleQuestions ?? false,
    requireLogin: data.settings?.requireLogin ?? false,
    endDate: data.settings?.endDate ? new Date(data.settings.endDate) : null,
    maxResponses: data.settings?.maxResponses ?? null,
    thankYouMessage: data.settings?.thankYouMessage ?? '응답해주셔서 감사합니다!',
    screenedOutMessage: data.settings?.screenedOutMessage ?? null,
    localizedMessages: data.settings?.localizedMessages ?? null,
    responseHeader: (await promoteSurveyResponseHeader(data.settings?.responseHeader)) ?? null,
  };

  const [survey] = await db.insert(surveys).values(newSurvey).returning();
  if (!survey) throw new InternalFailure('createSurvey: 설문 생성 실패');

  return survey;
}

// 설문 업데이트
export async function updateSurvey(input: UpdateSurveyInput): Promise<SurveyRow> {
  const { surveyId } = input;
  // max_responses 는 쓰지 않는 컬럼이다 — 입력 타입에서 뺐지만 z.custom 은 런타임에 거르지 않으므로,
  // 실려 와도 아래 spread 가 쓰지 않게 여기서 버린다(survey-save 와 같은 규칙).
  const { maxResponses: _consoleOwned, ...data } = input.data as typeof input.data & {
    maxResponses?: unknown;
  };
  void _consoleOwned;

  // responseHeader 가 실려 온 경우에만 로고 tmp-to-permanent 승격 후 set(미포함 시 기존 값 보존)
  const dataToUpdate =
    data.responseHeader === undefined
      ? data
      : {
          ...data,
          responseHeader: await promoteSurveyResponseHeader(data.responseHeader),
        };

  // 저장 전 행 read → write → 저장 diff 등록·부활 취소를 같은 트랜잭션으로.
  // 로고 교체 시 빠진 키가 유예 삭제 큐 후보로 등록된다 (payload 존재 필드 한정).
  return db.transaction(async (tx) => {
    const [oldRow] = await tx.select().from(surveys).where(eq(surveys.id, surveyId));

    const [updated] = await tx
      .update(surveys)
      .set({
        ...dataToUpdate,
        updatedAt: new Date(),
      })
      .where(eq(surveys.id, surveyId))
      .returning();
    if (!updated) throw new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다.' });

    if (oldRow) {
      await collectFieldLimitedSaveDiff(tx, {
        oldRow,
        payloadRow: dataToUpdate as Record<string, unknown>,
        reason: `설문 설정 수정: ${oldRow.title || surveyId}`,
      });
    }

    return updated;
  });
}

/**
 * 카드 제목(목록 카드에만 쓰는 이름)을 정한다. 빈 값이거나 설문 제목과 같으면 지운다 — 그 설문은 설문 제목을 따라간다.
 *
 * 설문 내용이 아니라 목록의 이름표라 `updatedAt` 을 올리지 않는다(카드의 「수정일」과 빌더의 저장 리비전이
 * 이름표 때문에 움직이면 안 된다). 설문이 없으면 null.
 */
export async function setSurveyListTitle(
  input: SetSurveyListTitleInput,
): Promise<SetSurveyListTitleOutput | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ title: surveys.title })
      .from(surveys)
      .where(eq(surveys.id, input.surveyId))
      .for('update');
    if (!row) return null;
    const listTitle = normalizeSurveyListTitle(input.listTitle, row.title);
    await tx.update(surveys).set({ listTitle }).where(eq(surveys.id, input.surveyId));
    return { listTitle };
  });
}

// 설문 삭제 — 질문 이미지는 R2 에서 지우지 않는다. 복제 설문·보관함(saved_questions)이
// 같은 URL 을 공유 참조할 수 있어 무확인 삭제가 다른 설문/보관함 콘텐츠를 파괴한다.
export async function deleteSurvey(input: SurveyIdInput): Promise<void> {
  const { surveyId } = input;

  // CASCADE 로 소멸될 콘텐츠 전체의 키를 삭제 전에 같은 트랜잭션에서 수집해
  // 유예 삭제 큐에 등록한다 — 삭제 후에는 참조를 복원할 수 없다.
  await db.transaction(async (tx) => {
    const { keys, versionIds } = await collectSurveyContentKeys(tx, surveyId);
    await registerDeletionCandidates(tx, {
      keys,
      source: 'survey-delete',
      reason: `설문 삭제: ${surveyId}`,
    });
    // r2_key_refs 에는 FK 가 없어 CASCADE 가 닿지 않는다. 남겨두면 소멸한
    // 버전이 인덱스로 참조를 계속 주장해 방금 등록한 후보를 전부 '보존됨'
    // 종결 상태로 닫아버린다. 가변 소스는 집행 직전 일일 리빌드가 테이블
    // 단위로 교체하므로 불변 소스인 survey_versions 만 여기서 거둔다.
    await deleteKeyRefsBySourceIds(tx, 'survey_versions', versionIds);
    await tx.delete(surveys).where(eq(surveys.id, surveyId));
  });
}

// 복제 시 질문 id 는 새로 발번되므로 JSONB 안의 질문 id 참조 — 표시조건의
// sourceQuestionId, expression 조건의 questionId(CellRef·question operand),
// 분기 goto 의 targetQuestionId/targetQuestionMap 값 — 를 새 id 로 치환한다.
// 맵에 없는 id(삭제된 질문 참조 등)는 그대로 둔다. 셀 id·LUT id 는 복제 시
// 값이 보존되므로 재매핑 대상이 아니다.
const QUESTION_REF_KEYS = new Set(['sourceQuestionId', 'questionId', 'targetQuestionId']);

function remapUnknownRefs(value: unknown, idMap: Map<string, string>): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value.map((item) => remapUnknownRefs(item, idMap));
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (QUESTION_REF_KEYS.has(key) && typeof v === 'string') {
      out[key] = idMap.get(v) ?? v;
    } else if (key === 'targetQuestionMap' && v && typeof v === 'object' && !Array.isArray(v)) {
      out[key] = Object.fromEntries(
        Object.entries(v as Record<string, string>).map(([label, qid]) => [
          label,
          idMap.get(qid) ?? qid,
        ]),
      );
    } else {
      out[key] = remapUnknownRefs(v, idMap);
    }
  }
  return out;
}

// 재귀 워커는 unknown 으로만 다루고, 타입 단언은 이 wrapper 한 곳에만 둔다.
// 재매핑은 키 치환만 하므로 입력 타입 구조가 보존된다.
function remapQuestionIdRefs<T>(value: T, idMap: Map<string, string>): T {
  return remapUnknownRefs(value, idMap) as T;
}

/**
 * 설문 복제가 옮기지 않는 설문 칸 — 사유별로. 나머지 칸은 전부 옮겨야 한다(아래 `CompleteSurveyCopy`).
 * surveys 에 새 칸이 생기면 복제의 values 가 컴파일 에러가 되어, 옮길지 여기 적을지 고르게 한다
 * (화면 너비 `forceWideLayout` 이 조용히 빠졌던 2026-11-09 사고).
 */
const _SURVEY_FIELDS_NOT_COPIED = [
  // 행 정체성·수명 — 복제본이 새로 갖는다
  'id',
  'slug',
  'privateToken',
  'previewToken',
  'testToken',
  'status',
  'currentVersionId',
  'testVersionId',
  'deletedAt',
  'createdAt',
  'updatedAt',
  // 운영 — 조사 대상 명단·실사 진행에 딸린 설정. 복제본은 명단 없이 새로 시작한다
  'contactColumns',
  'testContactColumns',
  'contactResultCodes',
  'progressColumns',
  'profileColumns',
  'requireInviteToken',
  'contactEmail',
  'quotaConfig',
  'isPaused',
  'pausedMessage',
  'testModeEnabled',
  // 쓰지 않는 컬럼(전체 완료 수의 목표는 쿼터 플랜의 「완료」 조건 — quotaConfig 와 함께 옮기지 않는다)
  'maxResponses',
  // 추적조사 — 이월 응답 임포트에 딸린 설정
  'priorWaveLabel',
  'changeConfirmEnabled',
  'priorAnswerImportConfig',
] as const satisfies readonly (keyof NewSurvey)[];

type CompleteSurveyCopy = Record<
  Exclude<keyof NewSurvey, (typeof _SURVEY_FIELDS_NOT_COPIED)[number]>,
  unknown
>;

/** 그룹 행은 칸을 전부 옮긴다(id·설문·부모·조건은 바꿔서) — 「그룹 이름 숨기기」가 빠졌던 2026-11-09 사고 */
type CompleteGroupCopy = Record<
  Exclude<keyof NewQuestionGroup, 'createdAt' | 'updatedAt'>,
  unknown
>;

// 설문 복제
export async function duplicateSurvey(
  input: SurveyIdInput,
): Promise<SurveyRow | null> {
  const { surveyId } = input;

  const original = await getSurveyById(surveyId);
  if (!original) return null;

  return await db.transaction(async (tx) => {
    const originalGroups = await tx.query.questionGroups.findMany({
      where: eq(questionGroups.surveyId, surveyId),
      orderBy: [questionGroups.order],
    });

    const originalQuestions = await tx.query.questions.findMany({
      where: eq(questions.surveyId, surveyId),
      orderBy: [questions.order],
    });

    const newSurveyRows = await tx
      .insert(surveys)
      .values({
        title: `${original.title} (복사본)`,
        // 카드 제목을 따로 지은 설문은 복제본도 카드에서 구별되게 같은 꼬리를 붙인다. 안 지었으면 설문 제목을 따라간다.
        listTitle: original.listTitle ? `${original.listTitle} (복사본)` : null,
        description: original.description,
        isPublic: original.isPublic,
        allowMultipleResponses: original.allowMultipleResponses,
        showProgressBar: original.showProgressBar,
        shuffleQuestions: original.shuffleQuestions,
        requireLogin: original.requireLogin,
        endDate: original.endDate,
        piiRetentionUntil: original.piiRetentionUntil,
        thankYouMessage: original.thankYouMessage,
        screenedOutMessage: original.screenedOutMessage,
        localizedMessages: original.localizedMessages ?? null,
        endRedirects: original.endRedirects ?? null,
        responseHeader: original.responseHeader ?? null,
        // LUT 사본은 질문(옵션 소스·조건)이 id 로 참조하므로 함께 복사해야 복제본이 깨지지 않는다.
        lookups: original.lookups ?? [],
        forceWideLayout: original.forceWideLayout,
      } satisfies CompleteSurveyCopy)
      .returning();
    const newSurvey = newSurveyRows[0];
    if (!newSurvey) throw new InternalFailure('copySurvey: 새 설문 생성 실패');

    // 질문 id 를 선발번해 JSONB 재매핑(그룹 표시조건 포함)에 쓸 맵을 먼저 완성한다
    const questionIdMap = new Map<string, string>();
    for (const question of originalQuestions) {
      questionIdMap.set(question.id, generateId());
    }

    // 그룹 정렬 (상위 그룹부터 하위 그룹 순으로)
    const sortedGroups: typeof originalGroups = [];
    if (originalGroups.length > 0) {
      const processedGroupIds = new Set<string>();
      const topLevelGroups = originalGroups
        .filter((g) => !g.parentGroupId)
        .sort((a, b) => a.order - b.order);
      sortedGroups.push(...topLevelGroups);
      topLevelGroups.forEach((g) => processedGroupIds.add(g.id));

      const addSubGroups = (parentId: string) => {
        const subGroups = originalGroups
          .filter((g) => g.parentGroupId === parentId && !processedGroupIds.has(g.id))
          .sort((a, b) => a.order - b.order);

        subGroups.forEach((g) => {
          sortedGroups.push(g);
          processedGroupIds.add(g.id);
          addSubGroups(g.id);
        });
      };

      topLevelGroups.forEach((group) => {
        addSubGroups(group.id);
      });
    }

    // 그룹 ID 매핑 및 데이터 준비
    const groupIdMap = new Map<string, string>();
    const newGroupsData = sortedGroups.map((group) => {
      const newGroupId = generateId();
      groupIdMap.set(group.id, newGroupId);
      return {
        id: newGroupId,
        surveyId: newSurvey.id,
        name: group.name,
        description: group.description,
        order: group.order,
        parentGroupId: group.parentGroupId ? groupIdMap.get(group.parentGroupId) : null,
        color: group.color,
        collapsed: group.collapsed,
        hideName: group.hideName,
        nameDesign: group.nameDesign as NewQuestionGroup['nameDesign'],
        displayCondition: remapQuestionIdRefs(
          group.displayCondition as NewQuestionGroup['displayCondition'],
          questionIdMap,
        ),
      } satisfies CompleteGroupCopy;
    });

    if (newGroupsData.length > 0) {
      await tx.insert(questionGroups).values(newGroupsData);
    }

    // 질문 데이터 준비 — id 는 선발번 맵에서 가져오고, 완성된 행 전체를 재귀 재매핑한다
    const newQuestionsData = originalQuestions.map((question) => {
      const newQuestionId = questionIdMap.get(question.id);
      if (!newQuestionId) throw new InternalFailure('duplicateSurvey: 질문 id 매핑 누락');
      const row = {
        id: newQuestionId,
        surveyId: newSurvey.id,
        groupId: question.groupId ? groupIdMap.get(question.groupId) : null,
        type: question.type,
        title: question.title,
        description: question.description,
        required: question.required,
        requiredMessage: question.requiredMessage,
        order: question.order,
        options: (question.options ? stripOptionCodes(question.options) : question.options) as NewQuestion['options'],
        selectLevels: question.selectLevels as NewQuestion['selectLevels'],
        tableTitle: question.tableTitle,
        tableColumns: question.tableColumns as NewQuestion['tableColumns'],
        tableRowsData: question.tableRowsData as NewQuestion['tableRowsData'],
        tableHeaderGrid: question.tableHeaderGrid as NewQuestion['tableHeaderGrid'],
        allowOtherOption: question.allowOtherOption,
        optionsColumns: question.optionsColumns,
        optionsAlign: question.optionsAlign,
        mobileOptionsColumns: question.mobileOptionsColumns,
        minSelections: question.minSelections,
        maxSelections: question.maxSelections,
        maxSelectionsSource: question.maxSelectionsSource as NewQuestion['maxSelectionsSource'],
        rankingConfig: question.rankingConfig as NewQuestion['rankingConfig'],
        choiceGroups: question.choiceGroups as NewQuestion['choiceGroups'],
        noticeContent: question.noticeContent,
        noticeBgColor: question.noticeBgColor,
        requiresAcknowledgment: question.requiresAcknowledgment,
        placeholder: question.placeholder,
        defaultValueTemplate: question.defaultValueTemplate,
        inputType: question.inputType,
        emptyDefault: question.emptyDefault,
        piiEncrypted: question.piiEncrypted,
        questionCode: question.questionCode,
        isCustomSpssVarName: question.isCustomSpssVarName,
        exportLabel: question.exportLabel,
        spssVarType: question.spssVarType,
        spssMeasure: question.spssMeasure,
        tableValidationRules: question.tableValidationRules as NewQuestion['tableValidationRules'],
        numberFormat: question.numberFormat as NewQuestion['numberFormat'],
        textValidation: question.textValidation as NewQuestion['textValidation'],
        inputRows: question.inputRows ?? null,
        inputAutoGrow: question.inputAutoGrow ?? null,
        titleHtml: question.titleHtml ?? null,
        collapseButtonLabel: question.collapseButtonLabel ?? null,
        collapseAttachToPrevious: question.collapseAttachToPrevious ?? false,
        distinctGroup: question.distinctGroup ?? null,
        scaleSlider: question.scaleSlider ?? null,
        scaleSliderInTable: question.scaleSliderInTable ?? false,
        sumConstraints: question.sumConstraints as NewQuestion['sumConstraints'],
        dynamicRowConfigs: question.dynamicRowConfigs as NewQuestion['dynamicRowConfigs'],
        rowRepeatConfig: question.rowRepeatConfig as NewQuestion['rowRepeatConfig'],
        stagedRowsConfig: question.stagedRowsConfig as NewQuestion['stagedRowsConfig'],
        hideColumnLabels: question.hideColumnLabels,
        stickyColumnCount: question.stickyColumnCount ?? null,
        fitTableToWidth: question.fitTableToWidth ?? false,
        scaleMeanEnabled: question.scaleMeanEnabled ?? false,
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
        pageBreakBefore: question.pageBreakBefore,
        displayCondition: question.displayCondition as NewQuestion['displayCondition'],
        priorAnswerCondition:
          question.priorAnswerCondition as NewQuestion['priorAnswerCondition'],
        priorAnswerDisabled:
          question.priorAnswerDisabled as NewQuestion['priorAnswerDisabled'],
        answerQuoteEnabled: question.answerQuoteEnabled,
        answerQuoteName: question.answerQuoteName,
        answerQuoteText: question.answerQuoteText,
      } satisfies CompleteQuestionCopy;
      return remapQuestionIdRefs(row, questionIdMap);
    });

    if (newQuestionsData.length > 0) {
      await tx.insert(questions).values(newQuestionsData);
    }

    return newSurvey;
  });
}
