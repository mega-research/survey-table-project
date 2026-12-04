/**
 * 열린 응답 이어가기 — 진입점 × 상황 표 (실DB, `.scratch/resume-open-response/PRD.md` 첫 티켓).
 *
 * 재개 진입 서비스(`resumeOrCreateResponse`)는 진입점 셋(테스트 대상자 · 실제 초대 · 세션)이 각자 한 순서를
 * 적고 있다. 그 순서를 한 module 로 모으기 **전에** 지금 동작을 이 표로 못박는다 — 모은 뒤에도 이 파일을
 * 고치지 않은 채 초록이어야 동작 무변경이다. 칸마다 「돌아온 것」과 「남은 행」(상태 · 버전 · 활동 시각이
 * 올랐는가 · 저장된 답 · 이관 출처 표식) · 이관 이력 줄 수를 본다.
 *
 * 이미 다른 실DB 스위트가 덮는 것은 여기서 다시 쓰지 않는다 — 쿼터 마감 다시 열기(목표가 찬 경우 ·
 * `quota-closed-reopen`), 동시 재개의 이관 이력 한 줄(`response-migration-history`), 지운 응답 제외
 * (`resume-soft-delete-exclusion`), 테스트 버전 재발행 뒤 재개(`test-target-attempt-ownership` · `test-version-response`).
 * 제어 플래그를 못 읽는 경우는 실DB 로 만들기 어려워 큐 모킹 스위트(`resume-version-migration`)에 있다.
 *
 * 실행: `pnpm db:isolated <이름>` 으로 만든 전용 DB 에서
 *   RUN_REALDB=1 DATABASE_URL=<URL> pnpm exec vitest run tests/integration/resume-open-response.realdb.test.ts
 */
import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  contactTargets,
  responseMigrationHistory,
  surveyResponses,
  surveys,
  surveyVersions,
} from '@/db/schema';
import { generateInviteCode } from '@/lib/survey-url';
import type { SurveyVersionSnapshot } from '@/shared/contracts/survey';
import { resumeOrCreateResponse } from '@/server/survey-response/services/lifecycle';

const run = process.env['RUN_REALDB'] === '1' ? describe : describe.skip;

/** 진입점 — 재개 진입 서비스의 입력으로 갈린다. */
type Entry = 'testTarget' | 'invite' | 'sessionPublic' | 'sessionTest';
const ENTRIES: Entry[] = ['testTarget', 'invite', 'sessionPublic', 'sessionTest'];
/** 행이 테스트 응답인 진입점 */
const TEST_ROW: Record<Entry, boolean> = {
  testTarget: true,
  invite: false,
  sessionPublic: false,
  sessionTest: true,
};

const STEP = 'page:2';
/** v1 에서 고른 보기 「둘」은 v2 에서 지웠다 — 이관하면 q-radio 답이 빠지고 영향 문항이 된다. */
const ANSWERS = { 'q-radio': '2', 'q-text': '남긴 답' };
const MIGRATED_ANSWERS = { 'q-text': '남긴 답' };
const OLD_ACTIVITY = new Date('2026-01-01T00:00:00.000Z');

function snapshot(options: string[]): SurveyVersionSnapshot {
  return {
    title: '열린 응답 이어가기',
    description: '',
    groups: [],
    settings: {
      isPublic: true,
      allowMultipleResponses: false,
      showProgressBar: false,
      shuffleQuestions: false,
      requireLogin: false,
      thankYouMessage: '',
    },
    questions: [
      {
        id: 'q-radio',
        type: 'radio',
        title: '보기',
        required: false,
        order: 0,
        options: options.map((v) => ({ id: `o${v}`, label: v, value: v })),
      },
      { id: 'q-text', type: 'text', title: '단답', required: false, order: 1 },
    ],
  } as SurveyVersionSnapshot;
}

const createdSurveyIds: string[] = [];

interface SeedInput {
  entry: Entry;
  status: string;
  isCompleted?: boolean;
  /** 행이 고정된 버전 — v1 구버전 · v2 현재 · null 미연결(레거시) */
  version: 'v1' | 'v2' | null;
  metadata?: Record<string, unknown>;
  paused?: boolean;
  /** 현재 버전 스냅샷의 문항을 배열이 아닌 값으로 둔다(훼손) */
  brokenCurrent?: boolean;
  /**
   * 배포본과 다른 테스트 버전을 함께 둔다 — 테스트 버전은 보기 「둘」을 남겨 두어, 테스트 응답은 q-radio 답을 지키고
   * 실응답(배포본)은 잃는다. 어느 진입점이 어느 버전으로 옮기는지 갈라 보기 위해.
   */
  withTestVersion?: boolean;
}

async function seedCase(input: SeedInput) {
  const testToken = randomUUID();
  const [survey] = await db
    .insert(surveys)
    .values({
      title: '열린 응답 이어가기',
      status: 'published',
      testModeEnabled: true,
      testToken,
      isPaused: input.paused ?? false,
    })
    .returning({ id: surveys.id });
  if (!survey) throw new Error('설문 시드 실패');
  createdSurveyIds.push(survey.id);

  const current = input.brokenCurrent
    ? ({ ...snapshot(['1']), questions: 'broken' } as unknown as SurveyVersionSnapshot)
    : snapshot(['1']);
  const [v1, v2] = await db
    .insert(surveyVersions)
    .values([
      { surveyId: survey.id, versionNumber: 1, status: 'superseded', snapshot: snapshot(['1', '2']) },
      { surveyId: survey.id, versionNumber: 2, status: 'published', snapshot: current },
    ])
    .returning({ id: surveyVersions.id });
  if (!v1 || !v2) throw new Error('버전 시드 실패');
  let vTest: string | null = null;
  if (input.withTestVersion) {
    const [row] = await db
      .insert(surveyVersions)
      .values({ surveyId: survey.id, versionNumber: -1, status: 'test', snapshot: snapshot(['1', '2']) })
      .returning({ id: surveyVersions.id });
    if (!row) throw new Error('테스트 버전 시드 실패');
    vTest = row.id;
  }
  await db
    .update(surveys)
    .set({ currentVersionId: v2.id, testVersionId: vTest })
    .where(eq(surveys.id, survey.id));

  const inviteToken = randomUUID();
  let contactTargetId: string | null = null;
  if (input.entry === 'testTarget' || input.entry === 'invite') {
    const [contact] = await db
      .insert(contactTargets)
      .values({
        surveyId: survey.id,
        resid: 1,
        isTest: input.entry === 'testTarget',
        inviteToken,
        inviteCode: generateInviteCode(),
      })
      .returning({ id: contactTargets.id });
    if (!contact) throw new Error('조사 대상 시드 실패');
    contactTargetId = contact.id;
  }

  const sessionId = `resume-${randomUUID()}`;
  const versionId = input.version === 'v1' ? v1.id : input.version === 'v2' ? v2.id : null;
  const [response] = await db
    .insert(surveyResponses)
    .values({
      surveyId: survey.id,
      versionId,
      sessionId,
      contactTargetId,
      isTest: TEST_ROW[input.entry],
      status: input.status as 'in_progress',
      isCompleted: input.isCompleted ?? false,
      currentStepId: STEP,
      questionResponses: ANSWERS,
      metadata: input.metadata ?? {},
      lastActivityAt: OLD_ACTIVITY,
    })
    .returning({ id: surveyResponses.id });
  if (!response) throw new Error('응답 시드 실패');

  const call = () => {
    switch (input.entry) {
      case 'testTarget':
      case 'invite':
        // 초대 링크 소지 = 이어가기 권한 — 다른 기기(다른 세션 키)에서 연다.
        return resumeOrCreateResponse({ surveyId: survey.id, sessionId: 'other-device', inviteToken });
      case 'sessionPublic':
        return resumeOrCreateResponse({ surveyId: survey.id, sessionId });
      case 'sessionTest':
        return resumeOrCreateResponse({ surveyId: survey.id, sessionId, testToken });
    }
  };

  return { surveyId: survey.id, responseId: response.id, v1: v1.id, v2: v2.id, vTest, call };
}

type Seeded = Awaited<ReturnType<typeof seedCase>>;

async function loadRow(responseId: string) {
  const [row] = await db
    .select({
      status: surveyResponses.status,
      versionId: surveyResponses.versionId,
      questionResponses: surveyResponses.questionResponses,
      metadata: surveyResponses.metadata,
      lastActivityAt: surveyResponses.lastActivityAt,
    })
    .from(surveyResponses)
    .where(eq(surveyResponses.id, responseId));
  if (!row) throw new Error('응답 행이 없다');
  const history = await db
    .select({ id: responseMigrationHistory.id })
    .from(responseMigrationHistory)
    .where(eq(responseMigrationHistory.responseId, responseId));
  return {
    status: row.status,
    versionId: row.versionId,
    questionResponses: row.questionResponses,
    migratedFrom: (row.metadata as Record<string, unknown> | null)?.['migratedFromVersionId'] ?? null,
    activityRaised: (row.lastActivityAt?.getTime() ?? 0) > OLD_ACTIVITY.getTime(),
    historyRows: history.length,
  };
}

/** 행을 하나도 쓰지 않았다 */
async function expectUntouched(s: Seeded, status: string, versionId: string | null) {
  expect(await loadRow(s.responseId)).toEqual({
    status,
    versionId,
    questionResponses: ANSWERS,
    migratedFrom: null,
    activityRaised: false,
    historyRows: 0,
  });
}

run('열린 응답 이어가기 — 진입점 × 상황 (지금 동작)', () => {
  afterAll(async () => {
    if (createdSurveyIds.length === 0) return;
    // 조사 대상 · 응답 · 버전 · 이관 이력은 설문 FK cascade 로 정리된다.
    await db.delete(surveys).where(inArray(surveys.id, createdSurveyIds));
  });

  describe('진행중 + 버전 일치', () => {
    it.each(ENTRIES)('%s — 답 · 스텝을 그대로 돌려준다', async (entry) => {
      const s = await seedCase({ entry, status: 'in_progress', version: 'v2' });

      await expect(s.call()).resolves.toEqual({
        id: s.responseId,
        status: 'in_progress',
        resumed: false,
        questionResponses: ANSWERS,
        currentStepId: STEP,
      });
    });

    // 먼저 못박을 것 5 — 초대 · 세션은 활동 시각이 오르고, 테스트 대상자는 행이 그대로다.
    it('테스트 대상자는 행을 쓰지 않는다', async () => {
      const s = await seedCase({ entry: 'testTarget', status: 'in_progress', version: 'v2' });
      await s.call();
      await expectUntouched(s, 'in_progress', s.v2);
    });

    it.each(['invite', 'sessionPublic', 'sessionTest'] as const)(
      '%s — 활동 시각만 올린다',
      async (entry) => {
        const s = await seedCase({ entry, status: 'in_progress', version: 'v2' });
        await s.call();
        expect(await loadRow(s.responseId)).toEqual({
          status: 'in_progress',
          versionId: s.v2,
          questionResponses: ANSWERS,
          migratedFrom: null,
          activityRaised: true,
          historyRows: 0,
        });
      },
    );
  });

  describe('이탈 + 버전 일치', () => {
    it.each(ENTRIES)('%s — 진행중으로 되살리고 답을 돌려준다', async (entry) => {
      const s = await seedCase({ entry, status: 'drop', version: 'v2' });

      await expect(s.call()).resolves.toEqual({
        id: s.responseId,
        status: 'in_progress',
        resumed: true,
        questionResponses: ANSWERS,
        currentStepId: STEP,
      });
      expect(await loadRow(s.responseId)).toEqual({
        status: 'in_progress',
        versionId: s.v2,
        questionResponses: ANSWERS,
        migratedFrom: null,
        activityRaised: true,
        historyRows: 0,
      });
    });
  });

  describe.each([
    ['in_progress', false],
    ['drop', true],
  ] as const)('%s + 구버전(이관 가능)', (status, resumed) => {
    it.each(ENTRIES)('%s — 현재 버전으로 옮겨 남은 답 · 영향 문항을 돌려준다', async (entry) => {
      const s = await seedCase({ entry, status, version: 'v1' });

      await expect(s.call()).resolves.toEqual({
        id: s.responseId,
        status: 'in_progress',
        resumed,
        questionResponses: MIGRATED_ANSWERS,
        currentStepId: STEP,
        affectedQuestionIds: ['q-radio'],
      });
      // 이관 이력은 진입점이 아니라 행의 테스트 여부가 정한다 — 실응답만 한 줄.
      expect(await loadRow(s.responseId)).toEqual({
        status: 'in_progress',
        versionId: s.v2,
        questionResponses: MIGRATED_ANSWERS,
        migratedFrom: s.v1,
        activityRaised: true,
        historyRows: TEST_ROW[entry] ? 0 : 1,
      });
    });
  });

  describe.each([
    ['버전 미연결(레거시) 행', 'in_progress', { version: null }],
    ['버전 미연결(레거시) 행', 'drop', { version: null }],
    ['현재 버전 스냅샷 훼손', 'in_progress', { version: 'v1', brokenCurrent: true }],
    ['현재 버전 스냅샷 훼손', 'drop', { version: 'v1', brokenCurrent: true }],
  ] as const)('구버전 + 이관 불능 — %s · %s', (_label, status, seed) => {
    const rowVersion = (s: Seeded) => (seed.version === 'v1' ? s.v1 : null);
    const resumed = status === 'drop';
    /** 갱신 · 되살리되 버전 · 저장된 답은 그대로 */
    const touchedRow = (s: Seeded) => ({
      status: 'in_progress',
      versionId: rowVersion(s),
      questionResponses: ANSWERS,
      migratedFrom: null,
      activityRaised: true,
      historyRows: 0,
    });

    it('테스트 대상자 — 재개하지 않고 행을 쓰지 않는다(첫 입력이 제자리 초기화한다)', async () => {
      const s = await seedCase({ entry: 'testTarget', status, ...seed });
      await expect(s.call()).resolves.toBeNull();
      await expectUntouched(s, status, rowVersion(s));
    });

    it('실제 초대 — 행은 갱신 · 되살리되 답 · 스텝을 싣지 않는다(저장된 답은 남는다)', async () => {
      const s = await seedCase({ entry: 'invite', status, ...seed });
      await expect(s.call()).resolves.toEqual({ id: s.responseId, status: 'in_progress', resumed });
      expect(await loadRow(s.responseId)).toEqual(touchedRow(s));
    });

    it.each(['sessionPublic', 'sessionTest'] as const)(
      '%s — 행은 갱신 · 되살리고 옛 답을 그대로 싣는다',
      async (entry) => {
        const s = await seedCase({ entry, status, ...seed });
        await expect(s.call()).resolves.toEqual({
          id: s.responseId,
          status: 'in_progress',
          resumed,
          questionResponses: ANSWERS,
          currentStepId: STEP,
        });
        expect(await loadRow(s.responseId)).toEqual(touchedRow(s));
      },
    );
  });

  // 대상 버전 — 테스트 응답은 지금 테스트 버전, 실응답은 배포본(진입점 정책 「대상 버전」).
  describe('배포본과 다른 테스트 버전이 있을 때 · 구버전 진행중', () => {
    it.each(['testTarget', 'sessionTest'] as const)(
      '%s — 테스트 버전으로 옮긴다(테스트 버전에 남은 보기의 답은 지킨다)',
      async (entry) => {
        const s = await seedCase({ entry, status: 'in_progress', version: 'v1', withTestVersion: true });
        // 처음 버전(v1)에는 지문이 없어 바뀐 문항 목록이 비고, 구조 생존에서 잃은 답도 없다.
        await expect(s.call()).resolves.toEqual({
          id: s.responseId,
          status: 'in_progress',
          resumed: false,
          questionResponses: ANSWERS,
          currentStepId: STEP,
        });
        expect(await loadRow(s.responseId)).toEqual({
          status: 'in_progress',
          versionId: s.vTest,
          questionResponses: ANSWERS,
          migratedFrom: s.v1,
          activityRaised: true,
          historyRows: 0,
        });
      },
    );

    it.each(['invite', 'sessionPublic'] as const)(
      '%s — 배포본으로 옮긴다(배포본에서 지운 보기의 답은 잃는다)',
      async (entry) => {
        const s = await seedCase({ entry, status: 'in_progress', version: 'v1', withTestVersion: true });
        await expect(s.call()).resolves.toEqual({
          id: s.responseId,
          status: 'in_progress',
          resumed: false,
          questionResponses: MIGRATED_ANSWERS,
          currentStepId: STEP,
          affectedQuestionIds: ['q-radio'],
        });
        expect(await loadRow(s.responseId)).toEqual({
          status: 'in_progress',
          versionId: s.v2,
          questionResponses: MIGRATED_ANSWERS,
          migratedFrom: s.v1,
          activityRaised: true,
          historyRows: 1,
        });
      },
    );

    it.each(['testTarget', 'sessionTest'] as const)(
      '%s — 이미 테스트 버전이면 옮기지 않는다',
      async (entry) => {
        const s = await seedCase({ entry, status: 'in_progress', version: 'v1', withTestVersion: true });
        await s.call();
        await expect(s.call()).resolves.toMatchObject({ questionResponses: ANSWERS });
        expect((await loadRow(s.responseId)).versionId).toBe(s.vTest);
      },
    );
  });

  describe('종결 넷 (버전 일치)', () => {
    // 초대 · 테스트 대상자는 미완료 행만 찾는다 — 완료 · 불량(is_completed=true)은 행을 못 찾는다.
    const CONCLUDED = [
      ['completed', true],
      ['screened_out', false],
      ['quotaful_out', false],
      ['bad', true],
    ] as const;

    // 먼저 못박을 것 3 — 테스트 대상자의 쿼터 마감 행은 다시 열지 않고 재개하지 않는다.
    it.each(CONCLUDED)('테스트 대상자 · %s — 재개하지 않고 행을 쓰지 않는다', async (status, isCompleted) => {
      const s = await seedCase({ entry: 'testTarget', status, isCompleted, version: 'v2' });
      await expect(s.call()).resolves.toBeNull();
      await expectUntouched(s, status, s.v2);
    });

    // 먼저 못박을 것 1 — 초대의 미완료 행이 열림이 아니면(자격미달) 재개하지 않는다.
    it.each([CONCLUDED[0], CONCLUDED[1], CONCLUDED[3]])(
      '실제 초대 · %s — 재개하지 않고 행을 쓰지 않는다',
      async (status, isCompleted) => {
        const s = await seedCase({ entry: 'invite', status, isCompleted, version: 'v2' });
        await expect(s.call()).resolves.toBeNull();
        await expectUntouched(s, status, s.v2);
      },
    );

    it.each([CONCLUDED[0], CONCLUDED[1], CONCLUDED[3]])(
      '공개 세션 · %s — 답 없이 상태만 알린다',
      async (status, isCompleted) => {
        const s = await seedCase({ entry: 'sessionPublic', status, isCompleted, version: 'v2' });
        await expect(s.call()).resolves.toEqual({ id: s.responseId, status, resumed: false });
        await expectUntouched(s, status, s.v2);
      },
    );

    it.each(CONCLUDED)('익명 테스트 세션 · %s — 답 없이 상태만 알린다(테스트 행은 다시 열지 않는다)', async (status, isCompleted) => {
      const s = await seedCase({ entry: 'sessionTest', status, isCompleted, version: 'v2' });
      await expect(s.call()).resolves.toEqual({ id: s.responseId, status, resumed: false });
      await expectUntouched(s, status, s.v2);
    });

    // 쿼터 계획이 없으면 쿼터 마감 실응답은 다시 열려 이탈 되살리기로 잇는다(목표가 찬 경우는 quota-closed-reopen).
    it.each(['invite', 'sessionPublic'] as const)(
      '%s · quotaful_out(쿼터 계획 없음) — 다시 열어 진행중으로 이어 간다',
      async (entry) => {
        const s = await seedCase({ entry, status: 'quotaful_out', version: 'v2' });
        await expect(s.call()).resolves.toEqual({
          id: s.responseId,
          status: 'in_progress',
          resumed: true,
          questionResponses: ANSWERS,
          currentStepId: STEP,
        });
        expect(await loadRow(s.responseId)).toMatchObject({
          status: 'in_progress',
          versionId: s.v2,
          activityRaised: true,
        });
      },
    );
  });

  // 먼저 못박을 것 1 · 8 — 모르는 상태 값은 어느 진입점도 재개하지 않는다(로그 문구는 못박지 않는다).
  describe('모르는 상태 값', () => {
    it.each(ENTRIES)('%s — 재개하지 않고 행을 쓰지 않는다', async (entry) => {
      const s = await seedCase({ entry, status: 'mystery', version: 'v2' });
      await expect(s.call()).resolves.toBeNull();
      await expectUntouched(s, 'mystery', s.v2);
    });
  });

  // 먼저 못박을 것 2 — 테스트 대상자는 중단된 설문에서도 재개된다(진행중 · 이탈 둘 다).
  describe.each(['in_progress', 'drop'] as const)('중단된 설문 · %s', (status) => {
    it.each(['testTarget', 'sessionTest'] as const)('%s — 중단이어도 재개한다', async (entry) => {
      const s = await seedCase({ entry, status, version: 'v2', paused: true });
      await expect(s.call()).resolves.toEqual({
        id: s.responseId,
        status: 'in_progress',
        resumed: status === 'drop',
        questionResponses: ANSWERS,
        currentStepId: STEP,
      });
      expect((await loadRow(s.responseId)).status).toBe('in_progress');
    });

    it.each(['invite', 'sessionPublic'] as const)('%s — 중단 거부를 던지고 행을 쓰지 않는다', async (entry) => {
      const s = await seedCase({ entry, status, version: 'v2', paused: true });
      await expect(s.call()).rejects.toMatchObject({
        name: 'SurveyNotAcceptingResponsesError',
        reason: 'survey_paused',
      });
      await expectUntouched(s, status, s.v2);
    });
  });

  // 먼저 못박을 것 4 — 재응답 허용 표식은 초대만 안내를 싣는다.
  describe('재응답 허용 표식', () => {
    const metadata = { reeditPendingSince: '2026-11-01T00:00:00.000Z' };

    it('실제 초대 — 재응답 안내를 싣는다', async () => {
      const s = await seedCase({ entry: 'invite', status: 'in_progress', version: 'v2', metadata });
      await expect(s.call()).resolves.toEqual({
        id: s.responseId,
        status: 'in_progress',
        resumed: false,
        questionResponses: ANSWERS,
        currentStepId: STEP,
        reeditPending: true,
      });
    });

    it.each(['testTarget', 'sessionPublic', 'sessionTest'] as const)(
      '%s — 재응답 안내를 싣지 않는다',
      async (entry) => {
        const s = await seedCase({ entry, status: 'in_progress', version: 'v2', metadata });
        const result = await s.call();
        expect(result).toMatchObject({ id: s.responseId, status: 'in_progress' });
        expect(result).not.toHaveProperty('reeditPending');
      },
    );
  });

  // 먼저 못박을 것 7 — 초대 · 테스트 대상자 재개도 저장 순번을 돌려준다.
  describe('저장 순번이 있는 행', () => {
    it.each(ENTRIES)('%s — 저장된 순번을 돌려준다', async (entry) => {
      const s = await seedCase({ entry, status: 'in_progress', version: 'v2', metadata: { draftSeq: 4 } });
      await expect(s.call()).resolves.toMatchObject({ id: s.responseId, draftSeq: 4 });
    });

    it('이관 불능인 초대도 저장 순번은 돌려준다', async () => {
      const s = await seedCase({ entry: 'invite', status: 'in_progress', version: null, metadata: { draftSeq: 4 } });
      await expect(s.call()).resolves.toEqual({
        id: s.responseId,
        status: 'in_progress',
        resumed: false,
        draftSeq: 4,
      });
    });

    it.each(ENTRIES)('%s — 이관해도 저장 순번은 그대로 남는다', async (entry) => {
      const s = await seedCase({ entry, status: 'in_progress', version: 'v1', metadata: { draftSeq: 4 } });
      await expect(s.call()).resolves.toMatchObject({ draftSeq: 4 });
      const [row] = await db
        .select({ metadata: surveyResponses.metadata })
        .from(surveyResponses)
        .where(eq(surveyResponses.id, s.responseId));
      expect(row?.metadata).toEqual({ draftSeq: 4, migratedFromVersionId: s.v1 });
    });
  });
});
