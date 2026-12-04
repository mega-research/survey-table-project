/**
 * 표 안 슬라이더(`questions.scale_slider_in_table`, 0176) — 실 DB 왕복.
 *
 * 값이 빌더 저장 → DB → 빌더 로드 → 발행 스냅샷 → 복제 → 보관함을 도는 동안 한 곳이라도 빠지면 아무 오류
 * 없이 설정이 꺼진다. 단위 테스트는 매퍼·스냅샷·스키마를 따로 보므로, 여기서 procedure → service →
 * PostgreSQL 을 실제로 왕복시켜 이음매를 본다. NOT NULL · 기본값(직접 INSERT 에 값이 없어도 false)도
 * 실 DB 에서만 확인된다.
 *
 * 실행: 전용 DB 에서만 — `pnpm db:isolated <이름>` 이 출력한 URL 로
 *   RUN_REALDB=1 DATABASE_URL=<URL> pnpm exec vitest run tests/integration/question-scale-slider-in-table.realdb.test.ts
 *
 * R2 회피: 이미지·첨부가 없는 평문 문항만 쓴다.
 */

import { createRouterClient } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  questions as questionsTable,
  savedQuestions as savedQuestionsTable,
  surveyVersions as surveyVersionsTable,
  surveys as surveysTable,
  teamMembers as teamMembersTable,
  teams as teamsTable,
  users as usersTable,
} from '@/db/schema';
import type { ORPCContext } from '@/server/context';
import { savedQuestions } from '@/server/library/procedures/saved-questions';
import { publish } from '@/server/survey-builder/procedures/publish';
import { questions } from '@/server/survey-builder/procedures/questions';
import { read } from '@/server/survey-builder/procedures/read';
import { save } from '@/server/survey-builder/procedures/save';
import { surveys } from '@/server/survey-builder/procedures/surveys';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');

// 역할 모델 v2: 생성은 팀 범위를, 저장·발행은 capability 를 요구하므로 실사용자·팀·멤버십 픽스처가 있어야 한다.
const ACTOR_ID = crypto.randomUUID();
const TEAM_ID = crypto.randomUUID();
const ACTOR_EMAIL = `slider-in-table-${ACTOR_ID}@example.com`;

function authedContext(): ORPCContext {
  return {
    db,
    user: {
      id: ACTOR_ID,
      email: ACTOR_EMAIL,
      name: '테스트관리자',
      status: 'active',
      isSuperadmin: false,
      userType: 'internal',
    },
  };
}

/** 슬라이더 그룹이 있는 표 문항 — 설정이 뜻을 갖는 모양(서버는 유형과 무관하게 저장한다) */
function tableQuestion(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: 'table',
    title: '시설 만족도',
    required: true,
    order: 1,
    choiceGroups: [
      { id: 'g-sat', groupKey: 'sat', type: 'radio', label: '만족도', scaleSlider: 'positive-right' },
    ],
    tableColumns: [
      { id: 'item', label: '구분' },
      { id: 's1', label: '불만족' },
      { id: 's2', label: '보통' },
      { id: 's3', label: '만족' },
    ],
    tableRowsData: [
      {
        id: 'r1',
        label: '주차',
        cells: [
          { id: 'r1-item', type: 'text', content: '주차' },
          { id: 'r1-s1', type: 'choice_opt', content: '①', choiceGroupId: 'g-sat' },
          { id: 'r1-s2', type: 'choice_opt', content: '②', choiceGroupId: 'g-sat' },
          { id: 'r1-s3', type: 'choice_opt', content: '③', choiceGroupId: 'g-sat' },
        ],
      },
    ],
    ...extra,
  };
}

const ON = { scaleSliderInTable: true };

describe.skipIf(!isLocalDb)('표 안 슬라이더 — 실 DB 왕복', () => {
  const client = createRouterClient(
    { surveys, save, publish, questions, read, savedQuestions },
    { context: authedContext() },
  );
  const createdSurveyIds: string[] = [];
  const createdSavedIds: string[] = [];

  beforeAll(async () => {
    await db.insert(usersTable).values({
      id: ACTOR_ID,
      name: '테스트관리자',
      email: ACTOR_EMAIL,
      emailVerified: true,
      status: 'active',
      isSuperadmin: false,
      userType: 'internal',
    });
    await db.insert(teamsTable).values({ id: TEAM_ID, name: `표안슬라이더팀-${TEAM_ID.slice(0, 8)}` });
    await db.insert(teamMembersTable).values({ teamId: TEAM_ID, userId: ACTOR_ID, role: 'member' });
  });

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
    for (const id of createdSavedIds) {
      await db.delete(savedQuestionsTable).where(eq(savedQuestionsTable.id, id));
    }
    await db.delete(teamMembersTable).where(eq(teamMembersTable.userId, ACTOR_ID));
    await db.delete(teamsTable).where(eq(teamsTable.id, TEAM_ID));
    await db.delete(usersTable).where(eq(usersTable.id, ACTOR_ID));
  });

  async function newSurvey(title: string): Promise<string> {
    const created = await client.surveys.create({ title });
    createdSurveyIds.push(created.id);
    return created.id;
  }

  async function saveQuestion(surveyId: string, question: Record<string, unknown>) {
    await client.save.saveDiff({
      surveyId,
      questionChanges: { upserted: [question] as never, deleted: [] },
    });
  }

  async function stored(questionId: string) {
    const [row] = await db
      .select({ inTable: questionsTable.scaleSliderInTable })
      .from(questionsTable)
      .where(eq(questionsTable.id, questionId));
    return row?.inTable;
  }

  async function loadedQuestion(surveyId: string, questionId: string) {
    const loaded = await client.read.withDetails({ surveyId });
    const question = loaded?.questions.find((q) => q.id === questionId);
    if (!question) throw new Error('저장한 문항이 로드 결과에 없다');
    return question;
  }

  it('빌더 저장 → 로드: 켠 값이 컬럼에 들어가고 그대로 읽힌다', async () => {
    const surveyId = await newSurvey('표안슬라이더-왕복');
    const questionId = crypto.randomUUID();

    await saveQuestion(surveyId, tableQuestion(questionId, ON));

    expect(await stored(questionId)).toBe(true);
    expect((await loadedQuestion(surveyId, questionId)).scaleSliderInTable).toBe(true);
  });

  it('값이 없는 문항은 false 로 저장되고 로드 결과에 키가 없다', async () => {
    const surveyId = await newSurvey('표안슬라이더-없음');
    const questionId = crypto.randomUUID();

    await saveQuestion(surveyId, tableQuestion(questionId));

    expect(await stored(questionId)).toBe(false);
    expect('scaleSliderInTable' in (await loadedQuestion(surveyId, questionId))).toBe(false);
  });

  it('빌더 저장에서 끄면 꺼진다 — 싣지 않은 것과 false 둘 다', async () => {
    const surveyId = await newSurvey('표안슬라이더-끄기');
    const questionId = crypto.randomUUID();

    await saveQuestion(surveyId, tableQuestion(questionId, ON));
    await saveQuestion(surveyId, tableQuestion(questionId));
    expect(await stored(questionId)).toBe(false);

    await saveQuestion(surveyId, tableQuestion(questionId, ON));
    await saveQuestion(surveyId, tableQuestion(questionId, { scaleSliderInTable: false }));
    expect(await stored(questionId)).toBe(false);
  });

  it('문항 생성·수정: 값을 싣고, 다른 필드만 고치면 그대로 두고, false 로 끈다', async () => {
    const surveyId = await newSurvey('표안슬라이더-문항-수정');
    const questionId = crypto.randomUUID();

    await client.questions.create({
      surveyId,
      id: questionId,
      type: 'table',
      title: '시설 만족도',
      ...ON,
    });
    expect(await stored(questionId)).toBe(true);

    await client.questions.update({ questionId, surveyId, data: { title: '제목만 고침' } });
    expect(await stored(questionId)).toBe(true);

    await client.questions.update({ questionId, surveyId, data: { scaleSliderInTable: false } });
    expect(await stored(questionId)).toBe(false);

    await client.questions.update({ questionId, surveyId, data: { scaleSliderInTable: true } });
    expect(await stored(questionId)).toBe(true);
  });

  it('유형과 무관하게 저장한다 — 보통 라디오 문항에 실려 와도 컬럼에 남는다(읽는 쪽이 가른다)', async () => {
    const surveyId = await newSurvey('표안슬라이더-유형-무관');
    const questionId = crypto.randomUUID();

    await client.questions.create({
      surveyId,
      id: questionId,
      type: 'radio',
      title: '전반 만족도',
      ...ON,
    });
    expect(await stored(questionId)).toBe(true);
  });

  it('값 없이 직접 넣은 행은 DB 기본값 false 다 — 옛 앱의 INSERT 가 깨지지 않는다', async () => {
    const surveyId = await newSurvey('표안슬라이더-기본값');
    const questionId = crypto.randomUUID();

    await db
      .insert(questionsTable)
      .values({ id: questionId, surveyId, type: 'table', title: '기본값 확인', order: 1 });

    expect(await stored(questionId)).toBe(false);
  });

  it('발행 스냅샷: 켠 문항은 값이 얼고, 꺼진 문항에는 키가 없다', async () => {
    const surveyId = await newSurvey('표안슬라이더-발행');
    const onId = crypto.randomUUID();
    const offId = crypto.randomUUID();
    await client.save.saveDiff({
      surveyId,
      questionChanges: {
        upserted: [
          tableQuestion(onId, { ...ON, order: 1 }),
          tableQuestion(offId, { order: 2 }),
        ] as never,
        deleted: [],
      },
    });

    const version = await client.publish.publish({ surveyId, changeNote: '표 안 슬라이더' });
    const [row] = await db
      .select({ snapshot: surveyVersionsTable.snapshot })
      .from(surveyVersionsTable)
      .where(eq(surveyVersionsTable.id, version.id));
    const frozen = (row?.snapshot?.questions ?? []) as unknown as Record<string, unknown>[];

    expect(frozen.find((q) => q['id'] === onId)?.['scaleSliderInTable']).toBe(true);
    const off = frozen.find((q) => q['id'] === offId);
    expect(off).toBeDefined();
    expect('scaleSliderInTable' in off!).toBe(false);
  });

  it('설문 복제: 켠 값이 따라오고 꺼진 문항은 꺼진 채다', async () => {
    const surveyId = await newSurvey('표안슬라이더-복제-원본');
    await client.save.saveDiff({
      surveyId,
      questionChanges: {
        upserted: [
          tableQuestion(crypto.randomUUID(), { ...ON, order: 1 }),
          tableQuestion(crypto.randomUUID(), { order: 2 }),
        ] as never,
        deleted: [],
      },
    });

    const copy = await client.surveys.duplicate({ surveyId });
    if (!copy) throw new Error('duplicate 가 null 을 반환했다');
    createdSurveyIds.push(copy.id);

    const copied = await db
      .select({ order: questionsTable.order, inTable: questionsTable.scaleSliderInTable })
      .from(questionsTable)
      .where(eq(questionsTable.surveyId, copy.id));
    const byOrder = new Map(copied.map((q) => [q.order, q.inTable]));

    expect(byOrder.get(1)).toBe(true);
    expect(byOrder.get(2)).toBe(false);
  });

  it('보관함: 넣었다 꺼내도 값이 따라온다', async () => {
    const surveyId = await newSurvey('표안슬라이더-보관함');
    const questionId = crypto.randomUUID();
    await saveQuestion(surveyId, tableQuestion(questionId, ON));
    const question = await loadedQuestion(surveyId, questionId);

    const saved = await client.savedQuestions.create({
      question: question as never,
      metadata: { name: '표안슬라이더-보관함-왕복', category: '테스트' },
    });
    createdSavedIds.push(saved.id);
    const applied = await client.savedQuestions.apply({ id: saved.id });

    expect(applied?.scaleSliderInTable).toBe(true);
    expect(applied?.id).not.toBe(questionId);
  });
});
