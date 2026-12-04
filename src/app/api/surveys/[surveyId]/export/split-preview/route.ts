import { NextRequest, NextResponse } from 'next/server';

import { eq } from 'drizzle-orm';

import { db } from '@/db';
import { surveys } from '@/db/schema';
import { loadOperationsDataScope, type OperationsDataScope } from '@/server/data-scope';
import { decryptQuestionResponses } from '@/lib/crypto/response-pii';
import { requireAuth } from '@/lib/auth';
import { checkScopedSurveyCapabilityRest } from '@/server/rest-survey-access';
import { withRouteLogging, type RouteLogContext } from '@/lib/logger';
import {
  detectSplitCandidates,
  planSplit,
  SPLIT_SOFT_LIMIT,
  SPLIT_EXCEL_LIMIT,
} from '@/lib/analytics/split-export';
import {
  planExportVariables,
  prepareExportQuestions,
  type ColumnUsageFacts,
  type PreparedExportQuestions,
} from '@/lib/analytics/export-variable-plan';
import { repeatQuestionIds } from '@/lib/analytics/row-repeat-usage';
import { omittableColumnQuestionIds } from '@/lib/analytics/unused-column-usage';
import {
  countRawExportPopulation,
  loadExportVariableFacts,
  loadFieldCompletedCodes,
  loadRawExportRows,
  rawResponseWhere,
} from '../raw-export-load';
import { getSurveyContactStats } from '@/server/operations/services/contact-stats';
import { getContactColumnScheme } from '@/server/read-models/contacts';
import { buildRawMetaHeaders } from '@/lib/analytics/raw-workbook';
import { selectRawExportContactColumns } from '@/lib/operations/profile-columns-format';
import { normalizePassParamNames } from '@/lib/survey/end-redirect';

export const maxDuration = 30;

/** 줄일 열이 없을 때의 판정 — 행 반복도 「안 쓰면 뺀다」도 없으면 행을 읽어도 줄일 것이 없다 */
const NOTHING_TO_REDUCE: ColumnUsageFacts = {
  kind: 'judged',
  usedRepeatCounts: new Map(),
  unusedColumnIds: new Map(),
};

/**
 * 조사 대상 유무와 분할 시트마다 붙는 메타 열 수 — 내려받기 라우트와 같은 재료(명단 열 = 응답 내역 컬럼 설정의 표시 열 ·
 * 이어 넘길 값 · 조사 대상 유무)로 워크북과 같은 활성 메타 열(`buildRawMetaHeaders`)을 센다. 「분할 불가」 · 후보 안내에만 쓴다.
 * 컬럼 설정이 없으면 명단 열이 없어 스킴을 읽지 않는다.
 */
async function loadSheetMeta(
  surveyId: string,
  scope: OperationsDataScope,
  survey: {
    profileColumns: Parameters<typeof selectRawExportContactColumns>[1] | null;
    endRedirects: { passParams?: unknown } | null;
  },
): Promise<{ hasContacts: boolean; metaColumnCount: number }> {
  const [{ hasContacts }, scheme] = await Promise.all([
    getSurveyContactStats(surveyId, scope),
    survey.profileColumns ? getContactColumnScheme(surveyId, scope) : Promise.resolve(null),
  ]);
  const metaColumnCount = buildRawMetaHeaders({
    appUrl: '',
    stepLabels: new Map(),
    questionMeta: new Map(),
    hasContacts,
    contactColumns: selectRawExportContactColumns(scheme, survey.profileColumns ?? null),
    entryParamNames: normalizePassParamNames(survey.endRedirects?.passParams),
  }).length;
  return { hasContacts, metaColumnCount };
}

/**
 * 사용 벌 · 안 쓴 열 — 분할 내려받기가 워크북에 싣는 행과 **같은 행**으로 판정한다(Q12). 그래서 내려받기
 * 라우트와 같은 로더를 행 모양을 정하는 옵션 그대로(미응답자 · 실사완료 코드 대상 · 이월 응답 · 「이월값 불러오기」
 * 끈 문항) 부른다. 명단 열 · 이어 넘길 값 · 가리기는 답의 유무를 바꾸지 않아 싣지 않는다.
 *
 * 줄일 열이 없는 설문(지금까지의 거의 전부)은 아무것도 읽지 않는다. 응답이 내려받기 상한을 넘으면 판정을
 * 포기하고 전 열로 센다 — 지금 숫자와 같고, 실제 워크북도 그 설문에서는 413 이다.
 */
async function loadPreviewColumnUsage(
  surveyId: string,
  scope: OperationsDataScope,
  questions: PreparedExportQuestions,
  options: { includeNonRespondents: boolean; includePriorAnswers: boolean },
  ctx: RouteLogContext,
): Promise<ColumnUsageFacts> {
  if (repeatQuestionIds(questions).length === 0 && omittableColumnQuestionIds(questions).length === 0) {
    return NOTHING_TO_REDUCE;
  }
  const fieldCompletedCodes = options.includeNonRespondents ? [] : await loadFieldCompletedCodes(surveyId);
  const loaded = await loadRawExportRows(surveyId, scope, {
    includeNonRespondents: options.includeNonRespondents,
    includePriorAnswers: options.includePriorAnswers,
    ...(fieldCompletedCodes.length > 0 ? { fieldCompletedCodes } : {}),
    questions,
  });
  if (loaded.kind === 'too_many') {
    ctx.bind({ columnUsage: 'gaveUp', responseCount: loaded.responseCount });
    return { kind: 'gaveUp' };
  }
  ctx.bind({ columnUsage: 'rows' });
  return { kind: 'rows', rows: loaded.rows };
}

async function handleSplitPreview(
  request: NextRequest,
  ctx: RouteLogContext,
  { params }: { params: Promise<{ surveyId: string }> },
) {
  try {
    // 인증 + 설문 관문(export/route.ts 와 동일 정책, 티켓 11). 설문 구조·응답 집계를
    // 노출하므로 env grant 게스트는 grant 일치로, 내부 계정은 capability(export.download)로
    // 판정한다.
    const user = await requireAuth();
    const { surveyId } = await params;
    ctx.bind({
      userId: user.id,
      role: 'admin',
      surveyId,
    });
    const denied = await checkScopedSurveyCapabilityRest(user, surveyId, 'export.download');
    if (denied) return denied;
    const basis = request.nextUrl.searchParams.get('basis');
    if (basis) ctx.bind({ basis });
    // 「조사 대상 중 미응답자 포함」 — export 라우트와 같은 파라미터. 켜졌을 때만 모수 count 를 더한다.
    const includeNonRespondents =
      request.nextUrl.searchParams.get('includeNonRespondents') === '1';
    if (includeNonRespondents) ctx.bind({ includeNonRespondents });
    // 「이월 응답 포함」 — 이월 값이 빈 문항을 채워 안 쓴 열을 살릴 수 있어 변수 수 판정에 들어간다(Q12).
    const includePriorAnswers = request.nextUrl.searchParams.get('includePriorAnswers') === '1';
    if (includePriorAnswers) ctx.bind({ includePriorAnswers });

    // questions 는 order 오름차순으로 읽는다 — 내려받기 라우트와 같은 입력(order 가 같은 문항의 순서까지)이어야 한다.
    const surveyData = await db.query.surveys.findFirst({
      where: eq(surveys.id, surveyId),
      with: { questions: { orderBy: (q, { asc }) => [asc(q.order)] } },
    });
    if (!surveyData) return NextResponse.json({ error: 'Survey not found' }, { status: 404 });

    // 내보내기 변수 계획의 준비 사슬(정규화 → 코드 채우기 → 일회성 행 제외 → order 정렬) — 내려받기와 같다.
    const questions = prepareExportQuestions('splitPreview', surveyId, surveyData.questions);

    // 운영 콘솔·export 와 같은 파티션 규칙 — 응답 모수와 변동 확인 변수가 같은 스코프를 본다.
    const scope = await loadOperationsDataScope(surveyId);

    // 미리보기의 숫자와 「분할 불가」 판정은 실제 분할 워크북과 같은 집합이어야 한다 — 같은 계획(쓰임 splitPreview)으로 센다.
    const [variableFacts, columnUsage] = await Promise.all([
      loadExportVariableFacts(surveyId, scope),
      loadPreviewColumnUsage(surveyId, scope, questions, { includeNonRespondents, includePriorAnswers }, ctx),
    ]);
    const variablePlan = planExportVariables({
      use: 'splitPreview',
      prepared: questions,
      groups: variableFacts.groups,
      facts: { changeConfirmQuestionIds: variableFacts.changeConfirmQuestionIds, columnUsage },
    });

    if (!basis) {
      // 다이얼로그가 「조사 대상 중 미응답자 포함」 영역을 그릴지 정하는 근거 —
      // 조사 대상이 없는 설문(hasContacts=false)에서는 영역 자체가 없다.
      const { hasContacts, metaColumnCount } = await loadSheetMeta(surveyId, scope, surveyData);
      return NextResponse.json({
        totalVars: variablePlan.columns.length,
        softLimit: SPLIT_SOFT_LIMIT,
        excelLimit: SPLIT_EXCEL_LIMIT,
        candidates: detectSplitCandidates(variablePlan.questions, variablePlan.options, metaColumnCount),
        hasContacts,
        // 내려받기 옵션(미응답자 · 이월 응답)이 변수 수를 바꿀 수 있는가 — 줄일 열이 없는 설문은 옵션을 바꿔도 다시 세지 않는다.
        varsDependOnRows: columnUsage !== NOTHING_TO_REDUCE,
      });
    }

    // resp 집계: 분할 파일의 시트에 들어가는 행과 같은 모수(raw 로더의 술어 그대로 — 진행중·이탈 포함)
    const rawResponses = await db.query.surveyResponses.findMany({
      where: rawResponseWhere(surveyId, scope),
      columns: { id: true, questionResponses: true },
    });
    const responses = rawResponses.map((r) => ({
      ...r,
      questionResponses: decryptQuestionResponses(
        (r.questionResponses ?? {}) as Record<string, unknown>,
        { responseId: r.id },
      ),
    }));
    const respCounts: Record<string, number> = {};
    for (const r of responses) {
      const ans = (r.questionResponses as Record<string, unknown> | null)?.[basis];
      const vals = Array.isArray(ans) ? ans : ans != null ? [ans] : [];
      for (const v of new Set(vals.map((x) => String(x)))) {
        respCounts[v] = (respCounts[v] ?? 0) + 1;
      }
    }

    const plan = planSplit(
      variablePlan.questions,
      basis,
      respCounts,
      variablePlan.options,
      (await loadSheetMeta(surveyId, scope, surveyData)).metaColumnCount,
    );
    if (!includeNonRespondents) return NextResponse.json({ plan });

    // 켜졌을 때만 모수 count 를 더한다 — 꺼진 경로의 쿼리 수를 늘리지 않기 위해서다.
    // respCounts 는 손대지 않는다: 미응답 행은 기준 문항 값이 없어 어느 버킷에도 안 들어간다.
    const { responseCount, nonRespondentCount } = await countRawExportPopulation(
      surveyId,
      scope,
      { includeNonRespondents: true },
    );
    return NextResponse.json({
      plan,
      totalRows: responseCount + nonRespondentCount,
      nonRespondentRows: nonRespondentCount,
    });
  } catch (error) {
    if (error instanceof Error && error.message === '인증이 필요합니다.') {
      return NextResponse.json({ error: '권한 없음' }, { status: 401 });
    }
    // 그 외 예기치 못한 에러는 로깅 래퍼가 err 기록 + 500 응답으로 처리한다.
    throw error;
  }
}

export const GET = withRouteLogging(
  '/api/surveys/[surveyId]/export/split-preview',
  handleSplitPreview,
  { errorMessage: '미리보기 생성 중 오류가 발생했습니다.' },
);
