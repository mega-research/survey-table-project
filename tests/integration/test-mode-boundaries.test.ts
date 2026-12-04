import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  authState,
  surveyFindFirstMock,
  responseFindManyMock,
  responseWhereArgs,
  selectWhereArgs,
  scopeState,
} = vi.hoisted(() => ({
  authState: { user: { id: 'admin' } as null | { id: string } },
  surveyFindFirstMock: vi.fn(),
  responseFindManyMock: vi.fn(),
  responseWhereArgs: [] as unknown[],
  selectWhereArgs: [] as unknown[],
  scopeState: { value: 'real' as 'real' | 'test' },
}));

// export 라우트가 운영 콘솔과 같은 스코프 결정을 타는지 검증한다 — 결정 자체(테스트 모드
// 토글·게스트 판정)는 이 파일의 관심사가 아니라 스코프 값만 주입한다. 조건 헬퍼는 실물 유지.
vi.mock('@/server/data-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/data-scope')>();
  return { ...actual, loadOperationsDataScope: vi.fn(async () => scopeState.value) };
});

// 조사 대상 명단 열은 raw 경로가 항상 컬럼 스킴을 읽는다 — 이 파일은 응답 조건의 스코프가 관심사라
// 스킴은 없는 것으로 둔다 (열 0개). 스코프 인자 자체는 route-params 테스트가 본다.
// 결과코드도 없는 것으로 둔다 — 실사완료 코드가 없으면 미응답 대상을 조회하지 않아 이 파일이 보는
// 응답 쿼리 모양이 그대로다(실사완료 대상 조회는 raw-export-load 테스트 몫).
vi.mock('@/server/read-models/contacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/read-models/contacts')>();
  return {
    ...actual,
    getContactColumnScheme: vi.fn(async () => null),
    getContactResultCodes: vi.fn(async () => []),
  };
});

vi.mock('@/lib/auth', () => ({
  requireAuth: vi.fn(async () => {
    if (!authState.user) throw new Error('인증이 필요합니다.');
    return {
      id: authState.user.id,
      email: 'a@b.com',
      name: '테스트',
      status: 'active',
      isSuperadmin: false,
    };
  }),
}));

// 설문 관문(티켓 11)은 통과로 둔다 — 이 파일의 관심사가 아니다. 관문 자체는
// src/server/rest-survey-access.test.ts 와 export-route-auth.test.ts 가 본다.
vi.mock('@/server/rest-survey-access', () => ({
  checkScopedSurveyCapabilityRest: vi.fn(async () => null),
}));

vi.mock('@/db', () => ({
  db: {
    query: {
      surveys: { findFirst: surveyFindFirstMock },
      surveyResponses: {
        findMany: responseFindManyMock,
      },
      // raw export가 buildRawExportContext → getQuestionGroupsBySurvey 로 그룹을 조회한다.
      questionGroups: { findMany: vi.fn(async () => []) },
    },
    select: vi.fn(() => {
      const chain = {
        from: () => chain,
        where: (where: unknown) => {
          selectWhereArgs.push(where);
          return Promise.resolve([{ total: 0 }]);
        },
      };
      return chain;
    }),
  },
}));

vi.mock('@/lib/analytics/raw-workbook', async (importOriginal) => ({
  // 로더가 결과코드 번호 규칙(buildResultCodeNumbers)을 쓴다 — 워크북 생성만 가짜로 둔다
  ...(await importOriginal<typeof import('@/lib/analytics/raw-workbook')>()),
  generateRawDataWorkbook: vi.fn(() => ({
    xlsx: { writeBuffer: vi.fn(async () => new ArrayBuffer(0)) },
  })),
}));

vi.mock('@/lib/analytics/split-workbook', () => ({
  buildSplitWorkbook: vi.fn(() => ({
    xlsx: { writeBuffer: vi.fn(async () => new ArrayBuffer(0)) },
  })),
}));

vi.mock('@/lib/spss/sav-builder', () => ({
  generateSavBuffer: vi.fn(async () => Buffer.alloc(0)),
}));

import { db } from '@/db';
import { GET as exportGet } from '@/app/api/surveys/[surveyId]/export/route';
import { GET as splitPreviewGet } from '@/app/api/surveys/[surveyId]/export/split-preview/route';
import { getCompletedResponses } from '@/server/survey-builder/services/response-read';
import { getResponseSummary } from '@/server/analytics/services/analytics';
import {
  campaignScopeCondition,
  responseScopeCondition,
  targetScopeCondition,
} from '@/server/data-scope';

const dialect = new PgDialect();
const surveyId = 'survey-boundary';

function expectRealOnly(where: unknown) {
  const query = dialect.sqlToQuery(where as never);
  expect(query.sql).toContain('is_test');
  expect(query.params).toContain(false);
}

function expectTestOnly(where: unknown) {
  const query = dialect.sqlToQuery(where as never);
  expect(query.sql).toContain('is_test');
  expect(query.params).toContain(true);
  expect(query.params).not.toContain(false);
}

beforeEach(() => {
  authState.user = { id: 'admin' };
  scopeState.value = 'real';
  responseWhereArgs.length = 0;
  selectWhereArgs.length = 0;
  responseFindManyMock.mockReset();
  responseFindManyMock.mockImplementation(async (options?: { where?: unknown }) => {
    if (options?.where) responseWhereArgs.push(options.where);
    return [];
  });
  surveyFindFirstMock.mockReset();
  surveyFindFirstMock.mockResolvedValue({
    id: surveyId,
    title: '경계 설문',
    requireInviteToken: false,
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
  });
});

describe('테스트 모드 최종 읽기 경계', () => {
  it('SPSS·Excel·split preview는 모두 실제 응답 조건을 쿼리에 유지한다', async () => {
    const sav = await exportGet(
      new NextRequest(`http://localhost/api/surveys/${surveyId}/export?type=sav`),
      { params: Promise.resolve({ surveyId }) },
    );
    const raw = await exportGet(
      new NextRequest(`http://localhost/api/surveys/${surveyId}/export?type=raw`),
      { params: Promise.resolve({ surveyId }) },
    );
    const preview = await splitPreviewGet(
      new NextRequest(
        `http://localhost/api/surveys/${surveyId}/export/split-preview?basis=basis`,
      ),
      { params: Promise.resolve({ surveyId }) },
    );

    expect([sav.status, raw.status, preview.status]).toEqual([200, 200, 200]);
    expect(responseWhereArgs).toHaveLength(3);
    responseWhereArgs.forEach(expectRealOnly);
    // select 4건 = sav count 가드 + raw count 선가드 + 컨택 통계(raw 메타 열, real 스코프) + 컨택 통계(분할 미리보기의
    // 시트 메타 열 수 — 「분할 불가」 판정). 컨택 통계도 targetScopeCondition 으로 is_test 조건을 갖게 돼 전건 검증 가능.
    expect(selectWhereArgs).toHaveLength(4);
    selectWhereArgs.forEach(expectRealOnly);
  });

  it('테스트 모드 스코프면 SPSS·Excel·split preview 가 테스트 파티션만 읽는다', async () => {
    // 테스트 모드에서 내려받은 엑셀에 실 응답이 섞이면(또는 그 반대) 검수 결과를 오염시킨다.
    scopeState.value = 'test';
    const sav = await exportGet(
      new NextRequest(`http://localhost/api/surveys/${surveyId}/export?type=sav`),
      { params: Promise.resolve({ surveyId }) },
    );
    const raw = await exportGet(
      new NextRequest(`http://localhost/api/surveys/${surveyId}/export?type=raw`),
      { params: Promise.resolve({ surveyId }) },
    );
    const preview = await splitPreviewGet(
      new NextRequest(
        `http://localhost/api/surveys/${surveyId}/export/split-preview?basis=basis`,
      ),
      { params: Promise.resolve({ surveyId }) },
    );
    expect([sav.status, raw.status, preview.status]).toEqual([200, 200, 200]);
    expect(responseWhereArgs).toHaveLength(3);
    responseWhereArgs.forEach(expectTestOnly);
    expect(selectWhereArgs).toHaveLength(4);
    selectWhereArgs.forEach(expectTestOnly);
  });

  it('split preview 는 시트별 응답 수를 Raw 파일과 같은 모수로 센다', async () => {
    // 분할 파일의 시트에는 Raw 와 같은 행(진행중·이탈 포함)이 들어간다. 미리보기만 완료 응답을
    // 세면 다이얼로그의 시트별 수가 받은 파일과 어긋난다.
    const raw = await exportGet(
      new NextRequest(`http://localhost/api/surveys/${surveyId}/export?type=raw`),
      { params: Promise.resolve({ surveyId }) },
    );
    const preview = await splitPreviewGet(
      new NextRequest(
        `http://localhost/api/surveys/${surveyId}/export/split-preview?basis=basis`,
      ),
      { params: Promise.resolve({ surveyId }) },
    );
    expect([raw.status, preview.status]).toEqual([200, 200]);
    expect(responseWhereArgs).toHaveLength(2);
    const [rawWhere, previewWhere] = responseWhereArgs.map((w) => dialect.sqlToQuery(w as never));
    expect(previewWhere).toEqual(rawWhere);
  });

  it('raw export 는 한도 초과 시 응답 페이로드를 물화하지 않고 413 을 반환한다', async () => {
    // raw 경로의 첫 select(count 선가드)가 한도 초과를 보고하도록 1회 오버라이드.
    // JSONB 전체를 findMany 로 당기기 전에 차단되는지가 검증 대상이다.
    vi.mocked(db.select).mockImplementationOnce(() => {
      const chain = {
        from: () => chain,
        where: () => Promise.resolve([{ total: 10_001 }]),
      };
      return chain as never;
    });

    const res = await exportGet(
      new NextRequest(`http://localhost/api/surveys/${surveyId}/export?type=raw`),
      { params: Promise.resolve({ surveyId }) },
    );

    expect(res.status).toBe(413);
    expect(responseFindManyMock).not.toHaveBeenCalled();
  });

  it('analytics와 공용 완료 응답 조회는 mode와 무관하게 실제 응답만 읽는다', async () => {
    await getCompletedResponses(surveyId);
    await getResponseSummary(surveyId);

    expect(responseWhereArgs).toHaveLength(2);
    responseWhereArgs.forEach(expectRealOnly);
  });

  it.each([
    ['response', responseScopeCondition],
    ['target', targetScopeCondition],
    ['campaign', campaignScopeCondition],
  ] as const)('%s 운영 범위는 real=false, test=true로 닫힌다', (_name, condition) => {
    const real = dialect.sqlToQuery(condition('real'));
    const test = dialect.sqlToQuery(condition('test'));

    expect(real.params).toEqual([false]);
    expect(test.params).toEqual([true]);
  });
});
