/**
 * 문자 미리보기 샘플 대상 실 DB 확인 — 콘솔이 보는 파티션의 첫 조사 대상(resid 최소)과 개인 링크.
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL.
 */

import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// loadOperationsDataScope → isExternalViewer 는 요청 세션을 요구한다. 실DB 테스트에는 요청 스코프가
// 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

import { db } from '@/db';
import { contactTargets, surveys as surveysTable } from '@/db/schema';
import { getSmsPreviewSample } from '@/server/sms/services/preview';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

run('getSmsPreviewSample (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  async function newSurvey(): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-미리보기-샘플-테스트-설문' })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      await db.delete(contactTargets).where(eq(contactTargets.surveyId, id));
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  it('조사 대상이 없으면 null', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://survey.example.kr');
    expect(await getSmsPreviewSample(await newSurvey())).toBeNull();
  });

  it('실데이터 파티션에서 resid 가 가장 작은 대상의 명단 값과 짧은 개인 링크를 준다', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://survey.example.kr/');
    const surveyId = await newSurvey();
    const firstCode = `c${randomUUID().slice(0, 9)}`;
    await db.insert(contactTargets).values([
      { surveyId, resid: 2, inviteCode: randomUUID(), attrs: { 업체명: '둘째상사' } },
      { surveyId, resid: 1, inviteCode: firstCode, attrs: { 업체명: '첫째상사' } },
      // 테스트 파티션의 대상은 실데이터를 보는 콘솔의 샘플이 되지 않는다
      { surveyId, resid: 0, isTest: true, inviteCode: randomUUID(), attrs: { 업체명: '테스트' } },
    ]);

    expect(await getSmsPreviewSample(surveyId)).toEqual({
      attrs: { 업체명: '첫째상사' },
      inviteUrl: `https://survey.example.kr/i/${firstCode}`,
      resid: 1,
    });
  });

  it('개인 링크 주소가 설정되지 않았으면 모르는 채 넘어가지 않고 멈춘다', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    const surveyId = await newSurvey();
    await db.insert(contactTargets).values({ surveyId, resid: 1, inviteCode: randomUUID() });
    await expect(getSmsPreviewSample(surveyId)).rejects.toThrow('NEXT_PUBLIC_APP_URL');
  });
});
