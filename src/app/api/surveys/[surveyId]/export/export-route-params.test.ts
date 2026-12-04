import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// export·split-preview 라우트가 includeNonRespondents 파라미터를 로더에 그대로 넘기는지,
// 그리고 .sav 경로는 그 파라미터를 읽지 않는지 본다. 로더 자체는 raw-export-load.test.ts 몫.

const {
  authState,
  surveyFindFirstMock,
  loadRawExportRowsMock,
  countRawExportPopulationMock,
  getContactColumnSchemeMock,
  loadFieldCompletedCodesMock,
  loadResponseListTableMock,
} = vi.hoisted(() => ({
  loadResponseListTableMock: vi.fn(),
  authState: { user: { id: 'admin' } as null | { id: string } },
  surveyFindFirstMock: vi.fn(),
  loadRawExportRowsMock: vi.fn(),
  countRawExportPopulationMock: vi.fn(),
  getContactColumnSchemeMock: vi.fn(),
  // 기본은 실사완료 코드 없음 — 옵션 모양이 도입 전과 같다. 실사완료 케이스만 값을 준다.
  loadFieldCompletedCodesMock: vi.fn(async (): Promise<string[]> => []),
}));

vi.mock('@/lib/auth', () => ({
  requireAuth: vi.fn(async () => {
    if (!authState.user) throw new Error('인증이 필요합니다.');
    return {
      id: authState.user.id,
      email: 'a@b.com',
      name: '테스트',
      status: 'active',
      isSuperadmin: false,
      userType: 'internal',
    };
  }),
}));

// 설문 관문은 통과로 둔다 — 이 파일의 관심사는 파라미터 전달이다. 관문 자체는 route-auth.test.ts 가 본다.
vi.mock('@/server/rest-survey-access', () => ({
  checkScopedSurveyCapabilityRest: vi.fn(async () => null),
}));

vi.mock('@/server/data-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/data-scope')>();
  return { ...actual, loadOperationsDataScope: vi.fn(async () => 'real' as const) };
});

vi.mock('@/server/operations/services/contact-stats', () => ({
  getSurveyContactStats: vi.fn(async () => ({ hasContacts: true })),
}));

// 컬럼 스킴 조회만 가짜로 — Raw Data 계열에서만 불려야 한다 (명단 열은 응답 내역 컬럼 설정 기준).
vi.mock('@/server/read-models/contacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/read-models/contacts')>();
  return { ...actual, getContactColumnScheme: getContactColumnSchemeMock };
});

vi.mock('@/db', () => ({
  db: {
    query: {
      surveys: { findFirst: surveyFindFirstMock },
      surveyResponses: { findMany: vi.fn(async () => []) },
    },
    select: vi.fn(() => {
      const chain = {
        from: () => chain,
        where: () => Promise.resolve([{ total: 0 }]),
      };
      return chain;
    }),
  },
}));

vi.mock('./raw-export-load', () => ({
  MAX_EXPORT_RESPONSES: 10000,
  loadRawExportRows: loadRawExportRowsMock,
  countRawExportPopulation: countRawExportPopulationMock,
  rawResponseWhere: vi.fn(() => undefined),
  // 모듈에 있는 export 를 빠뜨리면 그 경로를 건드리는 순간 "mock 에 없는 export" 로 엉뚱하게 깨진다.
  loadExportVariableFacts: vi.fn(async () => ({ groups: [], changeConfirmQuestionIds: new Set<string>() })),
  loadFieldCompletedCodes: loadFieldCompletedCodesMock,
  buildRawExportContext: vi.fn(async () => ({
    appUrl: '',
    stepLabels: new Map(),
    hasContacts: true,
    questionMeta: new Map(),
  })),
}));

// 응답 내역 목록의 재료 조립은 response-list-load.test.ts 몫 — 여기서는 권한과 부르는 모양만 본다.
vi.mock('./response-list-load', () => ({ loadResponseListTable: loadResponseListTableMock }));

vi.mock('@/lib/analytics/raw-workbook', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/raw-workbook')>();
  return {
    ...actual,
    generateRawDataWorkbook: vi.fn(() => ({
      xlsx: { writeBuffer: vi.fn(async () => new ArrayBuffer(0)) },
    })),
  };
});

vi.mock('@/lib/analytics/split-workbook', () => ({
  buildSplitWorkbook: vi.fn(() => ({
    xlsx: { writeBuffer: vi.fn(async () => new ArrayBuffer(0)) },
  })),
}));

// .sps 변수 사전이 toSavVariable 을 그대로 부르므로 나머지는 실물로 둔다 — .sav 생성만 바꿔 끼운다
vi.mock('@/lib/spss/sav-builder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/spss/sav-builder')>()),
  generateSavBuffer: vi.fn(async () => Buffer.alloc(0)),
}));

import { GET as exportGet } from '@/app/api/surveys/[surveyId]/export/route';
import { GET as splitPreviewGet } from '@/app/api/surveys/[surveyId]/export/split-preview/route';
import { buildRawExportContext, loadExportVariableFacts } from './raw-export-load';
import { normalizeContactColumnScheme } from '@/lib/operations/contacts-format';
import { checkScopedSurveyCapabilityRest } from '@/server/rest-survey-access';
import { expandRepeatRows } from '@/lib/question/row-repeat';
import { planExportVariables } from '@/lib/analytics/export-variable-plan';
import type { RowRepeatConfig, TableRow } from '@/types/survey';

const surveyId = 'survey-params';
const params = { params: Promise.resolve({ surveyId }) };

const ROSTER_SCHEME = normalizeContactColumnScheme({
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 0 },
    { key: '기수', label: '기수', source: 'attrs.기수', order: 1 },
    { key: '성명', label: '성명', source: 'pii.성명', order: 2, hidden: true, piiType: 'name' },
  ],
});

/** 로더에 넘어간 options (3번째 인자) */
function loaderOptions(): Record<string, unknown> {
  return loadRawExportRowsMock.mock.calls[0]![2] as Record<string, unknown>;
}

function exportRequest(query: string) {
  return new NextRequest(`http://localhost/api/surveys/${surveyId}/export?${query}`);
}

function previewRequest(query: string) {
  return new NextRequest(
    `http://localhost/api/surveys/${surveyId}/export/split-preview${query ? `?${query}` : ''}`,
  );
}

beforeEach(() => {
  delete process.env['ADMIN_USER_IDS'];
  authState.user = { id: 'admin' };
  loadRawExportRowsMock.mockReset();
  loadRawExportRowsMock.mockResolvedValue({
    kind: 'ok',
    rows: [],
    responseCount: 0,
    nonRespondentCount: 0,
  });
  loadFieldCompletedCodesMock.mockClear();
  countRawExportPopulationMock.mockReset();
  countRawExportPopulationMock.mockResolvedValue({ responseCount: 3, nonRespondentCount: 2 });
  getContactColumnSchemeMock.mockReset();
  getContactColumnSchemeMock.mockResolvedValue(ROSTER_SCHEME);
  vi.mocked(buildRawExportContext).mockClear();
  surveyFindFirstMock.mockReset();
  surveyFindFirstMock.mockResolvedValue(SURVEY_FIXTURE);
});

const SURVEY_FIXTURE = {
  id: surveyId,
  title: '파라미터 설문',
  requireInviteToken: false,
  profileColumns: null,
  questions: [
    {
      id: 'basis',
      surveyId,
      type: 'radio',
      title: '분류',
      required: false,
      order: 0,
      options: [{ id: 'option-1', value: 'option-1', label: '옵션 1' }],
    },
  ],
};

/** 응답 내역 컬럼 설정 — 기수·성명 표시, 2025_상태 숨김 */
const PROFILE_SCHEME = {
  version: 1,
  columns: [
    { key: 'sys.resid', label: 'UID', order: 0 },
    { key: 'sys.idx', label: '순번', order: 1 },
    { key: 'attrs.기수', label: '기수', order: 2 },
    { key: 'pii.성명', label: '성명', order: 3 },
    { key: 'sys.status', label: '상태', order: 4 },
  ],
};

const ATTRS_ONLY_PROFILE_SCHEME = {
  version: 1,
  columns: [
    { key: 'attrs.기수', label: '기수', order: 0 },
    { key: 'pii.성명', label: '성명', order: 1, hidden: true },
  ],
};

describe('GET /export — includeNonRespondents 파라미터', () => {
  it('raw 에 includeNonRespondents=1 이면 로더에 true 로 넘긴다', async () => {
    const res = await exportGet(exportRequest('type=raw&includeNonRespondents=1'), params);
    expect(res.status).toBe(200);
    expect(loadRawExportRowsMock).toHaveBeenCalledWith(surveyId, 'real', {
      includeNonRespondents: true,
      includePriorAnswers: false,
      contactColumns: [],
      questions: expect.any(Array),
    });
  });

  it('raw 에 includePriorAnswers=1 이면 로더에 true 로 넘긴다', async () => {
    const res = await exportGet(exportRequest('type=raw&includePriorAnswers=1'), params);
    expect(res.status).toBe(200);
    expect(loadRawExportRowsMock).toHaveBeenCalledWith(surveyId, 'real', {
      includeNonRespondents: false,
      includePriorAnswers: true,
      contactColumns: [],
      questions: expect.any(Array),
    });
  });

  it('sps 는 Raw 와 같은 옵션으로 같은 행을 읽는다 — 변수 사전이 Raw 3행과 같은 변수 집합이어야 한다', async () => {
    surveyFindFirstMock.mockResolvedValueOnce({
      ...SURVEY_FIXTURE,
      questions: [{ ...SURVEY_FIXTURE.questions[0], questionCode: 'Q1' }],
    });
    const res = await exportGet(
      exportRequest('type=sps&includeNonRespondents=1&includePriorAnswers=1'),
      params,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toContain('.sps');
    expect(loadRawExportRowsMock).toHaveBeenCalledWith(surveyId, 'real', {
      includeNonRespondents: true,
      includePriorAnswers: true,
      contactColumns: [],
      questions: expect.any(Array),
    });
    // 열은 같은 행으로 세운 변수 계획(쓰임 sps = raw)이 낸다 — 메타 열 컨텍스트는 .sps 에 필요 없다.
  });

  it('파라미터가 없으면 false 다', async () => {
    const res = await exportGet(exportRequest('type=raw'), params);
    expect(res.status).toBe(200);
    expect(loadRawExportRowsMock).toHaveBeenCalledWith(surveyId, 'real', {
      includeNonRespondents: false,
      includePriorAnswers: false,
      contactColumns: [],
      questions: expect.any(Array),
    });
  });

  it('미응답자 포함이 꺼져 있으면 실사완료 코드를 읽어 로더에 넘긴다 — 켜면 읽지 않는다', async () => {
    loadFieldCompletedCodesMock.mockResolvedValueOnce(['1.조사완료']);
    const off = await exportGet(exportRequest('type=raw'), params);
    expect(off.status).toBe(200);
    expect(loadFieldCompletedCodesMock).toHaveBeenCalledWith(surveyId);
    expect(loadRawExportRowsMock).toHaveBeenLastCalledWith(
      surveyId,
      'real',
      expect.objectContaining({ includeNonRespondents: false, fieldCompletedCodes: ['1.조사완료'] }),
    );

    loadFieldCompletedCodesMock.mockClear();
    const on = await exportGet(exportRequest('type=raw&includeNonRespondents=1'), params);
    expect(on.status).toBe(200);
    expect(loadFieldCompletedCodesMock).not.toHaveBeenCalled();
    expect(loadRawExportRowsMock.mock.lastCall?.[2]).not.toHaveProperty('fieldCompletedCodes');
  });

  it('raw-split 도 같은 파라미터를 로더에 넘긴다', async () => {
    const res = await exportGet(
      exportRequest('type=raw-split&basis=basis&includeNonRespondents=1'),
      params,
    );
    expect(res.status).toBe(200);
    expect(loadRawExportRowsMock).toHaveBeenCalledWith(surveyId, 'real', {
      includeNonRespondents: true,
      includePriorAnswers: false,
      contactColumns: [],
      questions: expect.any(Array),
    });
  });

  it('sav 는 파라미터를 무시하고 로더를 부르지 않는다', async () => {
    const res = await exportGet(exportRequest('type=sav&includeNonRespondents=1'), params);
    expect(res.status).toBe(200);
    expect(loadRawExportRowsMock).not.toHaveBeenCalled();
  });

  it('로더가 too_many 를 주면 413 이고 켜짐 메시지에 두 수치가 들어간다', async () => {
    loadRawExportRowsMock.mockResolvedValue({
      kind: 'too_many',
      responseCount: 9999,
      nonRespondentCount: 5,
    });
    const res = await exportGet(exportRequest('type=raw&includeNonRespondents=1'), params);
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain(`응답 ${(9999).toLocaleString()}건`);
    expect(body.error).toContain('미응답 조사 대상 5명');
  });

  it('행 수가 한도를 넘으면 변수 계획의 사실(변동 확인 대상 집계)을 읽기 전에 413 이다', async () => {
    vi.mocked(loadExportVariableFacts).mockClear();
    loadRawExportRowsMock.mockResolvedValue({ kind: 'too_many', responseCount: 10001, nonRespondentCount: 0 });
    for (const type of ['raw', 'raw-split&basis=basis', 'sps']) {
      const res = await exportGet(exportRequest(`type=${type}`), params);
      expect(res.status).toBe(413);
    }
    expect(loadExportVariableFacts).not.toHaveBeenCalled();
  });

  it('꺼진 경로의 too_many 메시지는 기존 문구 그대로다', async () => {
    loadRawExportRowsMock.mockResolvedValue({
      kind: 'too_many',
      responseCount: 10001,
      nonRespondentCount: 0,
    });
    const res = await exportGet(exportRequest('type=raw'), params);
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe(
      `응답이 ${(10000).toLocaleString()}건을 초과하여 내보내기할 수 없습니다.`,
    );
  });
});

describe('GET /export/split-preview — includeNonRespondents 파라미터', () => {
  it('basis + includeNonRespondents=1 이면 totalRows·nonRespondentRows 를 싣는다', async () => {
    const res = await splitPreviewGet(previewRequest('basis=basis&includeNonRespondents=1'), params);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['plan']).toBeDefined();
    expect(body['totalRows']).toBe(5);
    expect(body['nonRespondentRows']).toBe(2);
    expect(countRawExportPopulationMock).toHaveBeenCalledWith(surveyId, 'real', {
      includeNonRespondents: true,
    });
  });

  it('파라미터가 없으면 두 키가 없고 모수 count 를 부르지 않는다', async () => {
    const res = await splitPreviewGet(previewRequest('basis=basis'), params);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['plan']).toBeDefined();
    expect('totalRows' in body).toBe(false);
    expect('nonRespondentRows' in body).toBe(false);
    expect(countRawExportPopulationMock).not.toHaveBeenCalled();
  });

  it('basis 없는 요약에 hasContacts 가 있다', async () => {
    const res = await splitPreviewGet(previewRequest(''), params);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['hasContacts']).toBe(true);
    expect(body['totalVars']).toBeTypeOf('number');
  });
});

describe('GET /export — 조사 대상 명단 열 (응답 내역 컬럼 설정 기준, 토글 없음)', () => {
  it('raw 는 스코프 스킴을 1회 읽고 컬럼 설정에서 표시 중인 attrs·pii 열을 로더·컨텍스트에 넘기며 pii 가 있으면 no-store 다', async () => {
    surveyFindFirstMock.mockResolvedValue({ ...SURVEY_FIXTURE, profileColumns: PROFILE_SCHEME });
    const res = await exportGet(exportRequest('type=raw'), params);
    expect(res.status).toBe(200);
    expect(getContactColumnSchemeMock).toHaveBeenCalledTimes(1);
    expect(getContactColumnSchemeMock).toHaveBeenCalledWith(surveyId, 'real');

    const options = loaderOptions();
    expect(options['includeNonRespondents']).toBe(false);
    expect(options['contactColumns']).toEqual([
      { source: 'attrs.기수', label: '기수', kind: 'attrs', key: '기수' },
      { source: 'pii.성명', label: '성명', kind: 'pii', key: '성명' },
    ]);
    const ctxOptions = vi.mocked(buildRawExportContext).mock.calls[0]![3] as Record<string, unknown>;
    expect(ctxOptions['contactColumns']).toEqual(options['contactColumns']);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('pii 열이 컬럼 설정에서 숨김이면 attrs 열만 나가고 no-store 를 붙이지 않는다', async () => {
    surveyFindFirstMock.mockResolvedValue({
      ...SURVEY_FIXTURE,
      profileColumns: ATTRS_ONLY_PROFILE_SCHEME,
    });
    const res = await exportGet(exportRequest('type=raw'), params);
    expect(res.status).toBe(200);
    expect((loaderOptions()['contactColumns'] as unknown[]).length).toBe(1);
    expect(res.headers.get('Cache-Control')).toBeNull();
  });

  it('컬럼 설정이 없으면 명단 열 0개이고 헤더도 없다 — attrs·pii 는 기본 숨김', async () => {
    const res = await exportGet(exportRequest('type=raw'), params);
    expect(res.status).toBe(200);
    expect(loaderOptions()).toEqual({
      includeNonRespondents: false,
      includePriorAnswers: false,
      contactColumns: [],
      questions: expect.any(Array),
    });
    expect(res.headers.get('Cache-Control')).toBeNull();
  });

  it('옛 includeContactColumns 파라미터는 아무 효과가 없다', async () => {
    const res = await exportGet(exportRequest('type=raw&includeContactColumns=1'), params);
    expect(res.status).toBe(200);
    expect(loaderOptions()['contactColumns']).toEqual([]);
  });

  it('raw-split 도 같은 열을 로더에 넘긴다 — 미응답 토글과 독립', async () => {
    surveyFindFirstMock.mockResolvedValue({ ...SURVEY_FIXTURE, profileColumns: PROFILE_SCHEME });
    const res = await exportGet(
      exportRequest('type=raw-split&basis=basis&includeNonRespondents=1'),
      params,
    );
    expect(res.status).toBe(200);
    expect(getContactColumnSchemeMock).toHaveBeenCalledTimes(1);
    const options = loaderOptions();
    expect(options['includeNonRespondents']).toBe(true);
    expect((options['contactColumns'] as unknown[]).length).toBe(2);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('sav 는 스킴을 읽지 않는다', async () => {
    surveyFindFirstMock.mockResolvedValue({ ...SURVEY_FIXTURE, profileColumns: PROFILE_SCHEME });
    const res = await exportGet(exportRequest('type=sav'), params);
    expect(res.status).toBe(200);
    expect(getContactColumnSchemeMock).not.toHaveBeenCalled();
    expect(res.headers.get('Cache-Control')).toBeNull();
  });

  it('컨택 스킴이 없으면(명단 미업로드) 표시 열이 있어도 0개로 정상 진행한다 — 400 이 아니다', async () => {
    getContactColumnSchemeMock.mockResolvedValue(null);
    surveyFindFirstMock.mockResolvedValue({ ...SURVEY_FIXTURE, profileColumns: PROFILE_SCHEME });
    const res = await exportGet(exportRequest('type=raw'), params);
    expect(res.status).toBe(200);
    expect(loaderOptions()['contactColumns']).toEqual([]);
    expect(res.headers.get('Cache-Control')).toBeNull();
  });
});

/**
 * 응답 내역 목록(`type=response-list`) — 응답 내역 화면의 열 그대로 한 시트, 답은 없다.
 *
 * 운영(main)에서는 보기 전용 게스트 grant(`allowExport`)에게 여는 파일이다. 이 브랜치에는 그 grant 모델이
 * 없어 다른 형식과 같은 관문(`export.download` — 내부 계정)만 지난다. 그래서 개인정보 가리기는 켜지지
 * 않는다(외부 주체에게 열 때 라우트가 켠다).
 */
describe('GET /export — 응답 내역 목록', () => {
  const paramsOf = (id: string) => ({ params: Promise.resolve({ surveyId: id }) });
  const requestOf = (id: string, query: string) =>
    new NextRequest(`http://localhost/api/surveys/${id}/export?${query}`);
  const LIST_SURVEY_ID = '253534a5-913a-4891-a019-f9643ccea0a7';

  beforeEach(() => {
    authState.user = { id: 'admin' };
    surveyFindFirstMock.mockResolvedValue({ ...SURVEY_FIXTURE, id: LIST_SURVEY_ID });
    loadResponseListTableMock.mockReset();
    loadResponseListTableMock.mockResolvedValue({
      kind: 'ok',
      headers: ['순번', '유저ID'],
      rows: [[2, 'panel-77']],
    });
  });

  it('관문이 막으면 목록도 받지 못한다 — 다른 형식과 같은 문이다', async () => {
    vi.mocked(checkScopedSurveyCapabilityRest).mockResolvedValueOnce(
      NextResponse.json({ error: '권한이 없습니다.' }, { status: 403 }),
    );
    const res = await exportGet(
      requestOf(LIST_SURVEY_ID, 'type=response-list'),
      paramsOf(LIST_SURVEY_ID),
    );
    expect(res.status).toBe(403);
    expect(vi.mocked(checkScopedSurveyCapabilityRest).mock.lastCall?.slice(1)).toEqual([
      LIST_SURVEY_ID,
      'export.download',
    ]);
    expect(loadResponseListTableMock).not.toHaveBeenCalled();
  });

  it('목록 엑셀은 시트 하나이고 캐시에 남기지 않는다 — 내부 계정이라 가리지 않는다', async () => {
    const res = await exportGet(
      requestOf(LIST_SURVEY_ID, 'type=response-list'),
      paramsOf(LIST_SURVEY_ID),
    );
    expect(res.status).toBe(200);
    expect(loadResponseListTableMock).toHaveBeenCalledWith(LIST_SURVEY_ID, 'real', {
      maskPii: false,
      forClient: false,
    });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Content-Disposition')).toContain(encodeURIComponent('응답내역'));
    // 답이 든 로더는 부르지 않는다
    expect(loadRawExportRowsMock).not.toHaveBeenCalled();

    // 받은 파일은 시트 하나 — 머리 줄과 값 줄이 로더가 준 그대로다
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await res.arrayBuffer());
    expect(workbook.worksheets.map((w) => w.name)).toEqual(['응답 내역']);
    const sheet = workbook.worksheets[0]!;
    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual(['순번', '유저ID']);
    expect((sheet.getRow(2).values as unknown[]).slice(1)).toEqual([2, 'panel-77']);
  });

  it('내부 계정의 Raw 는 평문 그대로다 — 가리기 옵션을 싣지 않는다', async () => {
    const raw = await exportGet(requestOf(LIST_SURVEY_ID, 'type=raw'), paramsOf(LIST_SURVEY_ID));
    expect(raw.status).toBe(200);
    expect(loaderOptions()).not.toHaveProperty('maskAnswers');
  });

  it('목록이 한도를 넘으면 413 이다', async () => {
    loadResponseListTableMock.mockResolvedValue({ kind: 'too_many', total: 10001 });
    const res = await exportGet(
      requestOf(LIST_SURVEY_ID, 'type=response-list'),
      paramsOf(LIST_SURVEY_ID),
    );
    expect(res.status).toBe(413);
  });
});

// 분할 한계 판정(413)은 실제 분할 워크북과 같은 변수 집합으로 센다 (내보내기 변수 계획 Q12).
// 워크북은 읽어 둔 행으로 행 반복의 안 쓴 뒤쪽 벌을 빼는데, 판정이 그것을 빼지 않고 세면
// 실제로는 들어가는 분할이 413 으로 막힌다.
describe('분할 한계 판정 — 실제 워크북과 같은 집합 (Q12)', () => {
  const COLUMN_COUNT = 700;
  const repeatConfig: RowRepeatConfig = { enabled: true, templateRowIds: ['tpl'], maxRepeats: 30 };
  let n = 0;
  const rows = expandRepeatRows(
    [
      {
        id: 'tpl',
        label: '벌',
        rowCode: 'P',
        cells: Array.from({ length: COLUMN_COUNT }, (_, i) => ({ id: `t${i}`, type: 'input', content: '' })),
      },
    ] as TableRow[],
    repeatConfig,
    () => `gen${++n}`,
  );
  const firstBundleCell = rows.find((r) => r.repeatIndex === 1)!.cells[0]!.id;
  const WIDE_SURVEY = {
    ...SURVEY_FIXTURE,
    questions: [
      ...SURVEY_FIXTURE.questions,
      {
        id: 'wide',
        surveyId,
        type: 'table',
        title: '넓은 반복 표',
        required: false,
        order: 1,
        questionCode: 'W1',
        tableColumns: Array.from({ length: COLUMN_COUNT }, (_, i) => ({ id: `c${i}`, label: `열${i}`, columnCode: `c${i + 1}` })),
        tableRowsData: rows,
        rowRepeatConfig: repeatConfig,
      },
    ],
  };

  it('아무도 안 쓴 뒤쪽 벌을 빼면 한계 안인 분할은 413 이 아니다', async () => {
    surveyFindFirstMock.mockResolvedValue(WIDE_SURVEY);
    loadRawExportRowsMock.mockResolvedValue({
      kind: 'ok',
      rows: [{ id: 'r1', questionResponses: { basis: 'option-1', wide: { [firstBundleCell]: '값' } } }],
      responseCount: 1,
      nonRespondentCount: 0,
    });
    const res = await exportGet(exportRequest('type=raw-split&basis=basis'), params);
    expect(res.status).toBe(200);
  });

  it('모든 벌을 썼으면 그대로 413 이다', async () => {
    surveyFindFirstMock.mockResolvedValue(WIDE_SURVEY);
    const answer = Object.fromEntries(
      rows.filter((r) => r.repeatIndex !== undefined).map((r) => [r.cells[0]!.id, '값']),
    );
    loadRawExportRowsMock.mockResolvedValue({
      kind: 'ok',
      rows: [{ id: 'r1', questionResponses: { basis: 'option-1', wide: answer } }],
      responseCount: 1,
      nonRespondentCount: 0,
    });
    const res = await exportGet(exportRequest('type=raw-split&basis=basis'), params);
    expect(res.status).toBe(413);
  });
  /** 실제 Raw 워크북이 내는 문항 열 수 — 같은 행으로 세운 Raw 계획 */
  function rawColumnCount(rowsRead: ReadonlyArray<{ questionResponses: Record<string, unknown> }>) {
    return planExportVariables({
      use: 'raw',
      surveyId,
      questions: WIDE_SURVEY.questions,
      groups: [],
      facts: {
        changeConfirmQuestionIds: new Set<string>(),
        columnUsage: { kind: 'rows', rows: rowsRead },
      },
    }).columns.length;
  }
  const firstBundleOnly = [{ id: 'r1', questionResponses: { basis: 'option-1', wide: { [firstBundleCell]: '값' } } }];

  it('미리보기 총 변수 수 = 실제 Raw 워크북 문항 열 수 — 아무도 안 쓴 뒤쪽 벌은 세지 않는다', async () => {
    surveyFindFirstMock.mockResolvedValue(WIDE_SURVEY);
    loadRawExportRowsMock.mockResolvedValue({
      kind: 'ok',
      rows: firstBundleOnly,
      responseCount: 1,
      nonRespondentCount: 0,
    });
    const res = await splitPreviewGet(previewRequest(''), params);
    const body = (await res.json()) as { totalVars: number; varsDependOnRows: boolean };
    expect(body.totalVars).toBe(rawColumnCount(firstBundleOnly));
    expect(body.varsDependOnRows).toBe(true);
    expect(body.totalVars).toBeLessThan(rawColumnCount([]) + COLUMN_COUNT * 29);
  });

  it('기준별 미리보기도 줄인 집합으로 판정한다 — 한계 안인 분할을 「분할 불가」로 보이지 않는다', async () => {
    surveyFindFirstMock.mockResolvedValue(WIDE_SURVEY);
    loadRawExportRowsMock.mockResolvedValue({
      kind: 'ok',
      rows: firstBundleOnly,
      responseCount: 1,
      nonRespondentCount: 0,
    });
    const res = await splitPreviewGet(previewRequest('basis=basis'), params);
    const body = (await res.json()) as { plan: { exceedsExcelLimit: boolean } };
    expect(body.plan.exceedsExcelLimit).toBe(false);
  });

  it('응답이 한도를 넘어 행을 못 읽으면 판정을 포기하고 전 열로 센다 — 실제 워크북도 그때는 413 이다', async () => {
    surveyFindFirstMock.mockResolvedValue(WIDE_SURVEY);
    loadRawExportRowsMock.mockResolvedValue({ kind: 'too_many', responseCount: 10001, nonRespondentCount: 0 });
    const res = await splitPreviewGet(previewRequest(''), params);
    const body = (await res.json()) as { totalVars: number };
    expect(body.totalVars).toBe(
      planExportVariables({
        use: 'splitPreview',
        surveyId,
        questions: WIDE_SURVEY.questions,
        groups: [],
        facts: { changeConfirmQuestionIds: new Set<string>(), columnUsage: { kind: 'gaveUp' } },
      }).columns.length,
    );
  });

  it.each([
    ['미응답자 · 이월 응답 포함', 'includeNonRespondents=1&includePriorAnswers=1', []],
    ['이월 응답만 — 실사완료 코드 대상도 행이 된다', 'includePriorAnswers=1', ['01']],
    ['옵션 없음', '', ['01']],
  ])('미리보기는 분할 내려받기와 같은 옵션으로 행을 읽는다 — %s', async (_name, query, codes) => {
    surveyFindFirstMock.mockResolvedValue(WIDE_SURVEY);
    loadFieldCompletedCodesMock.mockResolvedValue(codes);
    const rowShaping = (o: Record<string, unknown> | undefined) => ({
      includeNonRespondents: o?.['includeNonRespondents'],
      includePriorAnswers: !!o?.['includePriorAnswers'],
      fieldCompletedCodes: o?.['fieldCompletedCodes'],
      questionIds: (o?.['questions'] as Array<{ id: string }> | undefined)?.map((q) => q.id),
    });
    await exportGet(exportRequest(`type=raw-split&basis=basis${query ? `&${query}` : ''}`), params);
    const exportOptions = rowShaping(loadRawExportRowsMock.mock.lastCall?.[2]);
    loadRawExportRowsMock.mockClear();
    await splitPreviewGet(previewRequest(query), params);
    expect(loadRawExportRowsMock).toHaveBeenCalledTimes(1);
    expect(rowShaping(loadRawExportRowsMock.mock.lastCall?.[2])).toEqual(exportOptions);
    loadRawExportRowsMock.mockClear();
    await splitPreviewGet(previewRequest(`basis=basis${query ? `&${query}` : ''}`), params);
    expect(rowShaping(loadRawExportRowsMock.mock.lastCall?.[2])).toEqual(exportOptions);
    loadFieldCompletedCodesMock.mockResolvedValue([]);
  });

  // 시트 폭 = 문항 변수 + 메타 열(고정 열 · 명단 열 · 이어 넘길 값). 메타 열을 1개로 세면 한계 바로 아래의 분할이
  // 판정을 통과한 뒤 워크북 생성에서 깨진다(Codex 1차 high).
  const NEAR_LIMIT_SURVEY = {
    ...SURVEY_FIXTURE,
    questions: [
      ...SURVEY_FIXTURE.questions,
      {
        id: 'flat',
        surveyId,
        type: 'table',
        title: '한계 바로 아래 표',
        required: false,
        order: 1,
        questionCode: 'F1',
        tableColumns: Array.from({ length: 16379 }, (_, i) => ({ id: `fc${i}`, label: `열${i}`, columnCode: `c${i + 1}` })),
        tableRowsData: [
          {
            id: 'frow',
            label: '행',
            rowCode: 'r1',
            cells: Array.from({ length: 16379 }, (_, i) => ({ id: `fx${i}`, type: 'input', content: '' })),
          },
        ],
      },
    ],
  };

  it('분할 한계는 메타 열까지 더한 시트 폭으로 판정한다 — 내려받기 413', async () => {
    surveyFindFirstMock.mockResolvedValue(NEAR_LIMIT_SURVEY);
    const res = await exportGet(exportRequest('type=raw-split&basis=basis'), params);
    expect(res.status).toBe(413);
  });

  it('분할 한계는 메타 열까지 더한 시트 폭으로 판정한다 — 기준별 미리보기', async () => {
    surveyFindFirstMock.mockResolvedValue(NEAR_LIMIT_SURVEY);
    const res = await splitPreviewGet(previewRequest('basis=basis'), params);
    const body = (await res.json()) as { plan: { maxVars: number; exceedsExcelLimit: boolean } };
    // 문항 변수만으로는 한계 안이다(식별자 열 하나를 더해도) — 메타 열까지 더해야 넘는다
    expect(body.plan.maxVars + 1).toBeLessThanOrEqual(16384);
    expect(body.plan.exceedsExcelLimit).toBe(true);
  });

  it('.sps 도 Raw 처럼 실사완료 코드 대상을 읽는다 — 그 대상의 이월값이 살린 열이 사전에서 빠지지 않게', async () => {
    loadFieldCompletedCodesMock.mockResolvedValue(['01']);
    await exportGet(exportRequest('type=sps&includePriorAnswers=1'), params);
    expect(loadRawExportRowsMock.mock.lastCall?.[2]).toMatchObject({ fieldCompletedCodes: ['01'] });
    loadFieldCompletedCodesMock.mockResolvedValue([]);
  });

  it('줄일 열이 없는 설문의 미리보기는 행을 더 읽지 않는다', async () => {
    const summaryBody = (await (await splitPreviewGet(previewRequest(''), params)).json()) as {
      varsDependOnRows: boolean;
    };
    // 다이얼로그는 이 값이 false 면 옵션을 바꿔도 다시 세지 않는다
    expect(summaryBody.varsDependOnRows).toBe(false);
    await splitPreviewGet(previewRequest('basis=basis&includePriorAnswers=1'), params);
    expect(loadRawExportRowsMock).not.toHaveBeenCalled();
    expect(loadFieldCompletedCodesMock).not.toHaveBeenCalled();
  });
});
