import ExcelJS from 'exceljs';
import { NextRequest, NextResponse } from 'next/server';

import { and, count, eq } from 'drizzle-orm';

import { db } from '@/db';
import { surveyResponses, surveys } from '@/db/schema';
import { completedResponse, notDeletedResponse } from '@/server/response-filters';
import {
  loadOperationsDataScope,
  responseScopeCondition,
} from '@/server/data-scope';
import { decryptQuestionResponses } from '@/lib/crypto/response-pii';
import { normalizePassParamNames } from '@/lib/survey/end-redirect';
import { requireAuth } from '@/lib/auth';
import { checkScopedSurveyCapabilityRest } from '@/server/rest-survey-access';
import {
  collectPiiAnswerFormats,
  maskContactPiiValues,
  maskPiiAnswers,
} from '@/lib/crypto/export-pii-mask';
import type { PiiFieldType } from '@/lib/crypto/pii-fields';
import { withRouteLogging, type RouteLogContext } from '@/lib/logger';
import {
  autoFitRawColumns,
  buildRawMetaHeaders,
  generateRawDataWorkbook,
  styleHeaderRows,
} from '@/lib/analytics/raw-workbook';
import {
  MAX_EXPORT_RESPONSES,
  buildRawExportContext,
  loadExportVariableFacts,
  loadFieldCompletedCodes,
  loadRawExportRows,
  type RawExportLoadOptions,
  type RawExportLoadResult,
} from './raw-export-load';
import { loadResponseListTable } from './response-list-load';
import { selectRawExportContactColumns } from '@/lib/operations/profile-columns-format';
import { getContactColumnScheme } from '@/server/read-models/contacts';
import { buildSplitWorkbook } from '@/lib/analytics/split-workbook';
import { planSplit } from '@/lib/analytics/split-export';
import { planExportVariables, prepareExportQuestions } from '@/lib/analytics/export-variable-plan';
import { isSpssVarNameError } from '@/lib/spss/variable-name-guard';
import { SurveySubmission } from '@/types/survey';

// Vercel serverless 최대 실행시간 30초 (기본 10초)
export const maxDuration = 30;

const ALLOWED_EXPORT_TYPES = ['sav', 'raw', 'raw-split', 'sps', 'response-list'] as const;
type ExportType = (typeof ALLOWED_EXPORT_TYPES)[number];

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * raw/raw-split 한도 초과 응답 — 토글이 켜졌으면 응답 수와 미응답 조사 대상 수를 따로 보여
 * 어느 쪽을 줄여야 하는지 알 수 있게 한다. 꺼진 경로의 문구는 도입 전 그대로다.
 */
function tooManyRowsResponse(
  result: Extract<RawExportLoadResult, { kind: 'too_many' }>,
  includeNonRespondents: boolean,
) {
  const limit = MAX_EXPORT_RESPONSES.toLocaleString();
  const error = includeNonRespondents
    ? `응답 ${result.responseCount.toLocaleString()}건과 미응답 조사 대상 ${result.nonRespondentCount.toLocaleString()}명을 합쳐 ${limit}행을 초과하여 내보내기할 수 없습니다.`
    : `응답이 ${limit}건을 초과하여 내보내기할 수 없습니다.`;
  return NextResponse.json({ error }, { status: 413 });
}

async function handleExport(
  request: NextRequest,
  ctx: RouteLogContext,
  { params }: { params: Promise<{ surveyId: string }> },
) {
  try {
    // 인증 + 설문 관문. requireAuth 가 세션 + active + **내부 계정**을 보장하고, 관문이
    // capability(export.download)로 판정한다 — oRPC 표면과 같은 정책이라 이 REST 라우트가
    // 형제 우회 경로가 되지 않는다. 게스트·실사에게 export 는 항상 차단이다(스펙 §8):
    // 문 앞에서 유형으로 한 번, 들어와도 capability 로 한 번 (티켓 21).
    // role 이 상수인 것도 그 결과다 — 이 문을 지난 사람은 언제나 내부 계정이다.
    const user = await requireAuth();
    const { surveyId } = await params;
    // 다운로드 발생 사실 자체를 access 로그에 남긴다 — 법정 감사기록(접속기록)과는
    // 별개의 운영 기록. 로그에는 쿼리 파라미터·행수만 싣는다 (응답 본문 금지).
    ctx.bind({
      userId: user.id,
      role: 'admin',
      surveyId,
    });
    const denied = await checkScopedSurveyCapabilityRest(user, surveyId, 'export.download');
    if (denied) return denied;
    // 개인정보 가리기(lib/crypto/export-pii-mask)는 외부 주체가 받는 파일용 장치다. 이 문을 지나는 사람은
    // 언제나 내부 계정이라(위 주석) 지금은 켜지는 길이 없다 — 운영(main)에서는 보기 전용 게스트의 응답 내역
    // 목록이 이 장치로 가려져 나간다. 외부 주체(클라이언트 링크)에게 이 주소를 열게 되면 여기서 켠다.
    const maskPii = false as boolean;

    const type = request.nextUrl.searchParams.get('type') as ExportType | null;
    if (type) ctx.bind({ exportType: type });

    if (!type || !ALLOWED_EXPORT_TYPES.includes(type)) {
      return NextResponse.json({ error: '지원하지 않는 내보내기 형식입니다.' }, { status: 400 });
    }

    // 「조사 대상 중 미응답자 포함」 — Raw Data 계열(raw/raw-split)만 읽는다.
    // .sav/.sps 는 완료 전용 분석 모수라 이 파라미터와 무관하다.
    const includeNonRespondents =
      request.nextUrl.searchParams.get('includeNonRespondents') === '1';
    // 「이월 응답 포함」 — 역시 Raw Data 계열만. 이번 회차에 키가 없는 문항을 지난 회차 답으로
    // 채운다 (숨은 문항도 포함 — 다이얼로그 설명에 명시).
    const includePriorAnswers = request.nextUrl.searchParams.get('includePriorAnswers') === '1';
    ctx.bind({ includeNonRespondents, includePriorAnswers });

    // 1. 설문 데이터 조회
    // questions 는 반드시 order 오름차순으로 조회한다. orderBy 가 없으면 drizzle relational
    // query 가 ORDER BY 를 넣지 않아 Postgres 힙(물리) 순서를 따르고, 그 결과 SPSS/Raw
    // 변수 순서가 문항 순서와 어긋나며 편집할 때마다 흔들린다.
    const surveyData = await db.query.surveys.findFirst({
      where: eq(surveys.id, surveyId),
      with: { questions: { orderBy: (q, { asc }) => [asc(q.order)] } },
    });

    if (!surveyData) {
      return NextResponse.json({ error: 'Survey not found' }, { status: 404 });
    }

    // 운영 콘솔과 같은 파티션 규칙 — 테스트 모드면 테스트 응답만, 아니면 실 응답만 내려간다
    // (게스트는 항상 실). 테스트 검수용 다운로드에 실 응답이 섞이는 것과 그 반대를 함께 막는다.
    const scope = await loadOperationsDataScope(surveyId);
    ctx.bind({ scope });

    // 0. 응답 내역 목록 xlsx — 응답 내역 화면의 열 그대로 한 시트. 답은 싣지 않는다(response-list-load).
    if (type === 'response-list') {
      const loaded = await loadResponseListTable(surveyId, scope, {
        maskPii,
        // 고객 계정(시작일시·소요시간을 감추는 열람 주체)은 이 주소를 지나지 않는다 — export.download 는 내부 계정의 칸이다.
        forClient: false,
      });
      if (loaded.kind === 'too_many') {
        return NextResponse.json(
          { error: `응답이 ${MAX_EXPORT_RESPONSES.toLocaleString()}건을 초과하여 내보내기할 수 없습니다. (현재 ${loaded.total.toLocaleString()}건)` },
          { status: 413 },
        );
      }
      ctx.bind({ rowCount: loaded.rows.length, columnCount: loaded.headers.length });
      const workbook = new ExcelJS.Workbook();
      const ws = workbook.addWorksheet('응답 내역');
      ws.addRow(loaded.headers);
      for (const row of loaded.rows) ws.addRow(row);
      styleHeaderRows(ws, [1], loaded.headers.length);
      autoFitRawColumns(ws, loaded.headers.length);
      const buffer = await workbook.xlsx.writeBuffer();
      const listDate = new Date().toISOString().slice(0, 10);
      const listFilename = `${encodeURIComponent(surveyData.title)}_${encodeURIComponent('응답내역')}_${listDate}.xlsx`;
      return new NextResponse(buffer as ArrayBuffer, {
        headers: {
          'Content-Disposition': `attachment; filename="${listFilename}"`,
          'Content-Type': XLSX_MIME,
          // 화면의 열 설정에 명단 값이 들어갈 수 있다 — 캐시에 남기지 않는다.
          'Cache-Control': 'no-store',
        },
      });
    }

    // 조사 대상 명단 열 — Raw Data 계열(raw/raw-split)에 항상 붙는다. 열은 응답 내역 컬럼 설정에서
    // 표시 중인 attrs·pii 열이라 토글이 없고, 설정이 없거나 명단 미업로드면 열 0개로 정상 진행한다.
    // 조사 대상 명단 열은 PII 평문이 나가는 경로다: 인증·관문은 contacts/export 와 같고
    // (requireAuth + export.download 관문, 위), 복호화도 같은 decryptPiiForExport 를 로더가 탄다.
    // 로그에는 열 수만 싣는다 — 라벨·값·컨택 id 금지.
    const isRawExport = type === 'raw' || type === 'raw-split';
    const contactScheme = isRawExport ? await getContactColumnScheme(surveyId, scope) : null;
    const contactColumns = isRawExport
      ? selectRawExportContactColumns(contactScheme, surveyData.profileColumns ?? null)
      : [];
    // 가릴 명단 열 — 내보내는 개인정보 열과 그 종류(스킴의 piiType). 종류가 없으면 마지막 글자 가리기.
    const piiTypeBySource = new Map<string, PiiFieldType | undefined>(
      contactColumns
        .filter((c) => c.kind === 'pii')
        .map((c) => [
          c.source,
          contactScheme?.columns.find((col) => col.source === c.source)?.piiType,
        ]),
    );
    const piiColumnCount = contactColumns.filter((c) => c.kind === 'pii').length;
    ctx.bind({ contactColumnCount: contactColumns.length, piiColumnCount });
    // PII 평문 응답 캐시 방지 — 조사 대상 엑셀과 같은 이유. pii 열이 없으면 기존 헤더 그대로.
    const piiHeaders = piiColumnCount > 0 ? { 'Cache-Control': 'no-store' } : {};

    // 내보내기 변수 계획의 준비 사슬(정규화 → 보기·칸 코드 채우기 → 일회성 행 제외 → order 정렬) — 행을 읽기 전에
    // 필요하므로(이월값 판정 · 개인정보 가리기 재료) 먼저 한 번 돌리고, 계획은 행을 읽은 뒤 이 문항으로 세운다.
    // 모든 형식(raw · raw-split · sps · sav)의 쓰임이 같은 행 제외를 건다.
    const hydratedQuestions = prepareExportQuestions('raw', surveyId, surveyData.questions);

    // 게스트용 가리기 재료 — 개인정보 표시가 붙은 문항·표 입력 칸(현재 빌더 구조 기준).
    const piiAnswerFormats = collectPiiAnswerFormats(hydratedQuestions);
    // Raw 행의 명단 값을 가린다. 답은 로더가 가린다(`maskAnswers` — 저장된 모양을 아는 자리가 거기다).
    const maskRawRows = <T extends { contactValues?: Readonly<Record<string, string>> }>(
      rows: T[],
    ): T[] =>
      maskPii
        ? rows.map((row) =>
            row.contactValues
              ? { ...row, contactValues: maskContactPiiValues(row.contactValues, piiTypeBySource) }
              : row,
          )
        : rows;

    // 변수 계획의 사실 — 문항 그룹(언어 묶음 · 공유 변수명 ADR 0034)과 변동 확인 대상(모수와 같은 스코프 파티션).
    // 형식마다 행 수 검사를 통과한 **뒤에** 한 번 읽는다 — 변동 확인 집계는 이월 응답을 펼쳐 세므로 413 으로 끝날 요청에 쓰지 않는다.
    let variableFactsLoad: ReturnType<typeof loadExportVariableFacts> | null = null;
    // 이 쓰임의 변수 계획 — 사용 벌 · 안 쓴 열은 그 형식이 파일에 싣는 행으로 판정한다(형식마다 모수가 다르다).
    const planVariables = async (
      use: 'raw' | 'rawSplit' | 'sps' | 'sav',
      rows: ReadonlyArray<{ questionResponses: Record<string, unknown> }>,
    ) => {
      variableFactsLoad ??= loadExportVariableFacts(surveyId, scope);
      const variableFacts = await variableFactsLoad;
      return planExportVariables({
        use,
        prepared: hydratedQuestions,
        groups: variableFacts.groups,
        facts: {
          changeConfirmQuestionIds: variableFacts.changeConfirmQuestionIds,
          columnUsage: { kind: 'rows', rows },
        },
      });
    };

    // 패널 회원 ID 등 이어 넘길 값 열 — 현재 설정 기준(설정에서 지우면 열도 빠진다, 값은 DB 에 남는다).
    // 설정이 없는 설문은 키 자체를 싣지 않아 옵션 모양이 도입 전과 같다.
    const entryParamNames = normalizePassParamNames(surveyData.endRedirects?.passParams);
    // 실사완료 코드 — 「미응답자 포함」을 꺼도 컨택결과코드 1 인 대상은 넣는다. 켜면 어차피 전부라 읽지 않는다.
    // .sps 도 Raw 와 같은 행을 읽는다 — 실사완료 대상의 이월값이 살린 열이 사전에서 빠지지 않게(쓰임 sps = raw).
    const readsRawRows = isRawExport || type === 'sps';
    const fieldCompletedCodes =
      readsRawRows && !includeNonRespondents ? await loadFieldCompletedCodes(surveyId) : [];
    const rawOptions: RawExportLoadOptions = {
      includeNonRespondents,
      includePriorAnswers,
      ...(fieldCompletedCodes.length > 0 ? { fieldCompletedCodes } : {}),
      contactColumns,
      // 「이월값 불러오기」를 끈 문항 판정 — 현재 빌더 설정 기준
      questions: hydratedQuestions,
      ...(entryParamNames.length > 0 ? { entryParamNames } : {}),
      // 게스트만 — 관리자는 키 자체가 없어 옵션 모양이 도입 전과 같다.
      ...(maskPii
        ? {
            maskAnswers: (plain: Record<string, unknown>, stored: Record<string, unknown> | null) =>
              maskPiiAnswers(plain, piiAnswerFormats, stored),
          }
        : {}),
    };

    // 2. 응답 데이터 조회 (sav 전용 공용 블록)
    // raw/raw-split는 자체 모수와 가드를 별도로 가지므로 이 블록을 건너뛴다.
    let responses: typeof surveyResponses.$inferSelect[] = [];

    if (type !== 'raw' && type !== 'raw-split' && type !== 'sps') {
      const totalRows = await db
        .select({ total: count() })
        .from(surveyResponses)
        .where(
          and(
            eq(surveyResponses.surveyId, surveyId),
            notDeletedResponse,
            completedResponse,
            responseScopeCondition(scope),
          ),
        );
      const total = totalRows[0]?.total ?? 0;

      if (total > MAX_EXPORT_RESPONSES) {
        return NextResponse.json(
          { error: `응답이 ${MAX_EXPORT_RESPONSES.toLocaleString()}건을 초과하여 내보내기할 수 없습니다. (현재 ${total.toLocaleString()}건)` },
          { status: 413 },
        );
      }

      const rawFetched = await db.query.surveyResponses.findMany({
        where: and(
          eq(surveyResponses.surveyId, surveyId),
          notDeletedResponse,
          completedResponse,
          responseScopeCondition(scope),
        ),
        orderBy: (responses, { desc }) => [desc(responses.createdAt)],
      });
      responses = rawFetched.map((r) => {
        const plain = decryptQuestionResponses(
          (r.questionResponses ?? {}) as Record<string, unknown>,
          { responseId: r.id },
        );
        return {
          ...r,
          questionResponses: maskPii
            ? maskPiiAnswers(
                plain,
                piiAnswerFormats,
                (r.questionResponses ?? {}) as Record<string, unknown>,
              )
            : plain,
        };
      });
      ctx.bind({ rowCount: responses.length });
    }

    const dateSlice = new Date().toISOString().slice(0, 10);
    const safeTitle = encodeURIComponent(surveyData.title);

    // 3-0. SPSS 변수 사전 문법 .sps — 엑셀 Raw Data 를 SPSS 로 읽은 뒤 돌린다(라벨·결측·측정수준·형식·복수응답 세트)
    if (type === 'sps') {
      const { generateSpssSyntax } = await import('@/lib/spss/sps-syntax');
      // .sps 는 Raw 엑셀을 SPSS 로 읽은 데이터에 돌린다 — 변수 집합이 Raw 3행과 같아야 한다(쓰임 sps = raw).
      // 같은 옵션(미응답 행·이월 응답)으로 같은 행을 읽어 그 행으로 계획을 세운다. 완료 응답만 세면
      // 진행 중·이월 값으로만 채워진 벌·열이 Raw 에는 있고 사전에는 없다.
      const loaded = await loadRawExportRows(surveyId, scope, rawOptions);
      if (loaded.kind === 'too_many') return tooManyRowsResponse(loaded, includeNonRespondents);
      const variablePlan = await planVariables('sps', maskRawRows(loaded.rows));
      const syntax = generateSpssSyntax(variablePlan.columns, variablePlan.questions);
      if (syntax === null) {
        return NextResponse.json(
          {
            error:
              '내보낼 변수가 없어 .sps 문법을 만들 수 없습니다.',
          },
          { status: 400 },
        );
      }
      return new NextResponse(syntax, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${safeTitle}_SPSS_SYNTAX_${dateSlice}.sps"`,
        },
      });
    }

    // 3. Raw Data xlsx
    if (type === 'raw') {
      const loaded = await loadRawExportRows(surveyId, scope, rawOptions);
      if (loaded.kind === 'too_many') return tooManyRowsResponse(loaded, includeNonRespondents);
      const rows = maskRawRows(loaded.rows);
      ctx.bind({ rowCount: rows.length, nonRespondentCount: loaded.nonRespondentCount });
      const exportCtx = await buildRawExportContext(
        surveyId,
        scope,
        surveyData.questions,
        rawOptions,
      );
      const workbook = generateRawDataWorkbook(await planVariables('raw', rows), rows, exportCtx);
      // exceljs 워크북 — 셀 스타일(헤더 색상/병합) 지원을 위해 XLSX 대신 사용.
      const buffer = await workbook.xlsx.writeBuffer();
      const filename = `${safeTitle}_RawData_${dateSlice}.xlsx`;
      return new NextResponse(buffer as ArrayBuffer, {
        headers: {
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Type': XLSX_MIME,
          ...piiHeaders,
        },
      });
    }

    // 3-b. Raw Split Data xlsx
    if (type === 'raw-split') {
      const basis = request.nextUrl.searchParams.get('basis');
      if (!basis) {
        return NextResponse.json({ error: '분할 기준 문항이 필요합니다.' }, { status: 400 });
      }
      ctx.bind({ basis });

      const basisQuestion = hydratedQuestions.find((q) => q.id === basis);
      if (!basisQuestion) {
        return NextResponse.json({ error: '유효하지 않은 분할 기준 문항입니다.' }, { status: 400 });
      }

      const loaded = await loadRawExportRows(surveyId, scope, rawOptions);
      if (loaded.kind === 'too_many') return tooManyRowsResponse(loaded, includeNonRespondents);
      const rows = maskRawRows(loaded.rows);

      const exportCtx = await buildRawExportContext(
        surveyId,
        scope,
        surveyData.questions,
        rawOptions,
      );
      // 한계 판정과 워크북이 같은 변수 계획(워크북에 싣는 행으로 판정한 사용 벌 · 안 쓴 열)을 쓴다 — 실제로는
      // 들어가는 분할이 413 으로 막히지 않는다(Q12).
      const variablePlan = await planVariables('rawSplit', rows);
      // 시트 폭은 메타 열까지 — 워크북과 같은 활성 메타 열 수로 판정한다(메타 열을 1개로 세면 생성에서 깨진다).
      const plan = planSplit(
        variablePlan.questions,
        basis,
        {},
        variablePlan.options,
        buildRawMetaHeaders(exportCtx).length,
      );
      if (plan.exceedsExcelLimit) {
        return NextResponse.json(
          { error: '선택한 기준으로는 일부 시트가 Excel 열 한계를 초과합니다. 다른 기준을 선택해 주세요.' },
          { status: 413 },
        );
      }

      ctx.bind({ rowCount: rows.length, nonRespondentCount: loaded.nonRespondentCount });
      const workbook = buildSplitWorkbook(variablePlan, rows, basis, exportCtx);
      const buffer = await workbook.xlsx.writeBuffer();
      const basisCode = basisQuestion.questionCode ?? 'split';
      // Content-Disposition 헤더는 ByteString만 허용 → 한글 리터럴/코드는 퍼센트 인코딩.
      // (모달이 파일명을 decodeURIComponent로 복원하므로 다운로드 시 한글로 표시됨)
      const filename = `${safeTitle}_${encodeURIComponent('분할')}_${encodeURIComponent(basisCode)}_${dateSlice}.xlsx`;
      return new NextResponse(buffer as ArrayBuffer, {
        headers: {
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Type': XLSX_MIME,
          ...piiHeaders,
        },
      });
    }

    // 4. SPSS .sav는 별도 바이너리 응답
    if (type === 'sav') {
      const { generateSavBuffer } = await import('@/lib/spss/sav-builder');
      // 사용 벌 · 안 쓴 열은 .sav 가 담는 완료 응답으로 판정한다(쓰임 sav — Raw 와 범위가 다르다).
      const submissions = responses as unknown as SurveySubmission[];
      const savBuffer = await generateSavBuffer(await planVariables('sav', submissions), submissions);
      return new NextResponse(new Uint8Array(savBuffer), {
        headers: {
          'Content-Disposition': `attachment; filename="${safeTitle}_SPSS_${dateSlice}.sav"`,
          'Content-Type': 'application/octet-stream',
        },
      });
    }

    // 도달 불가: ALLOWED_EXPORT_TYPES(sav/raw/raw-split/sps)는 위에서 모두 처리됨
    return NextResponse.json({ error: '지원하지 않는 내보내기 형식입니다.' }, { status: 400 });
  } catch (error) {
    if (error instanceof Error && error.message === '인증이 필요합니다.') {
      return NextResponse.json({ error: '권한 없음' }, { status: 401 });
    }
    // instanceof 금지: sav-builder가 동적 import라 dev HMR/이중 그래프에서
    // 클래스 identity가 어긋나 분기를 놓치고 500으로 빠진다. 구조 판별 사용.
    if (isSpssVarNameError(error)) {
      return NextResponse.json(
        { error: error.message, issues: error.issues },
        { status: 400 },
      );
    }
    // 그 외 예기치 못한 에러는 로깅 래퍼가 err 기록 + 500 응답으로 처리한다.
    throw error;
  }
}

export const GET = withRouteLogging('/api/surveys/[surveyId]/export', handleExport, {
  errorMessage: '데이터 내보내기 중 오류가 발생했습니다.',
});
