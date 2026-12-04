import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactTargets, surveys } from '@/db/schema';
import { prepareContactInsertScope } from '@/server/contacts/services/contact-insert-scope';
import {
  recordStepVisit,
  recordVisibilitySegment,
  resumeOrCreateResponse,
} from '@/server/survey-response/services/lifecycle';
import { completeResponse } from '@/server/survey-response/services/response-completion';
import { saveTestTargetFirstAnswer } from '@/server/survey-response/services/response-entry';
import {
  acquireTestTargetResponse,
  assertAnonymousTestSession,
  assertTestTargetAttemptOwner,
} from '@/server/survey-response/services/test-target-attempt';
import { ensureTestVersion } from '@/server/workflows/test-version';

import { backendPid, waitForLockWaitersBehind } from '../helpers/lock-waiters';

// 이 브라우저가 「테스트 데이터 보기」를 켠 상태 — 전역 테스트 모드가 켜지면 콘솔이 테스트 파티션을 본다.
// (쿠키가 없으면 전역 플래그가 켜져 있어도 실데이터다 — server/data-scope)
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name.startsWith('ops-test-view-') ? { name, value: '1' } : undefined),
  }),
}));

const run = process.env['RUN_REALDB'] === '1' ? describe : describe.skip;

run('조사대상자 테스트 모드 DB 제약', () => {
  const surveyId = randomUUID();
  const targetId = randomUUID();
  const responseId = randomUUID();
  const inviteCode = randomUUID();

  beforeAll(async () => {
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'test',true)`,
    );
    await db.execute(
      sql`INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code) VALUES (${targetId},${surveyId},1,true,${inviteCode})`,
    );
    await db.execute(
      sql`INSERT INTO survey_responses (id,survey_id,question_responses,is_test,contact_target_id,session_id) VALUES (${responseId},${surveyId},'{}',true,${targetId},${randomUUID()})`,
    );
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
  });

  it('같은 응답에는 active attempt 하나만 허용한다', async () => {
    await db.execute(
      sql`INSERT INTO test_response_attempts (id,response_id,session_id,status) VALUES (${randomUUID()},${responseId},'s1','active')`,
    );
    await expect(
      db.execute(
        sql`INSERT INTO test_response_attempts (id,response_id,session_id,status) VALUES (${randomUUID()},${responseId},'s2','active')`,
      ),
    ).rejects.toThrow();
  });

  it('실제와 테스트 resid는 각각 1부터 발번한다', async () => {
    const real = await db.execute<{ next_id: number }>(
      sql`SELECT next_contact_resid(${surveyId},false) AS next_id`,
    );
    const test = await db.execute<{ next_id: number }>(
      sql`SELECT next_contact_resid(${surveyId},true) AS next_id`,
    );
    expect(Number(real[0]?.next_id)).toBe(1);
    expect(Number(test[0]?.next_id)).toBe(2);
  });

  it('같은 테스트 대상자의 미삭제 응답은 하나만 허용하고 삭제 후 재생성을 허용한다', async () => {
    const replacementResponseId = randomUUID();
    const insertReplacement = () =>
      db.execute(
        sql`INSERT INTO survey_responses (id,survey_id,question_responses,is_test,contact_target_id,session_id) VALUES (${replacementResponseId},${surveyId},'{}',true,${targetId},${randomUUID()})`,
      );

    await expect(insertReplacement()).rejects.toThrow();

    await db.execute(sql`UPDATE survey_responses SET deleted_at=now() WHERE id=${responseId}`);
    await expect(insertReplacement()).resolves.toBeDefined();
  });
});

run('익명 테스트 저장과 첫 대상자 생성 경쟁', () => {
  it('익명 저장이 잡은 survey SHARE lock 뒤에 첫 대상자 생성이 직렬화되어 익명 응답이 남지 않는다', async () => {
    const surveyId = randomUUID();
    const targetId = randomUUID();
    const responseId = randomUUID();
    const testToken = randomUUID();
    await db.execute(sql`
      INSERT INTO surveys (id,title,test_mode_enabled,test_token)
      VALUES (${surveyId},'anonymous-race',true,${testToken})
    `);

    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let releaseAnonymous!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseAnonymous = resolve;
    });

    try {
      const anonymousSave = db.transaction(async (tx) => {
        await assertAnonymousTestSession(tx, { surveyId, testToken });
        markLocked();
        await released;
        await tx.execute(sql`
          INSERT INTO survey_responses (
            id,survey_id,question_responses,is_test,contact_target_id,session_id
          ) VALUES (${responseId},${surveyId},'{}'::jsonb,true,null,'anonymous-race-session')
        `);
      });

      await locked;
      const targetCreate = db.transaction(async (tx) => {
        await prepareContactInsertScope(tx, {
          surveyId,
          requestedCount: 1,
          requireEmptyTestScope: false,
          isExternal: false,
        });
        await tx.execute(sql`
          INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code)
          VALUES (${targetId},${surveyId},1,true,${randomUUID()})
        `);
      });

      await new Promise((resolve) => setTimeout(resolve, 20));
      releaseAnonymous();
      await Promise.all([anonymousSave, targetCreate]);

      const counts = await db.execute<{ anonymous_responses: number; targets: number }>(sql`
        SELECT
          (SELECT count(*)::int FROM survey_responses
            WHERE survey_id=${surveyId} AND is_test=true AND contact_target_id IS NULL) AS anonymous_responses,
          (SELECT count(*)::int FROM contact_targets
            WHERE survey_id=${surveyId} AND is_test=true) AS targets
      `);
      expect(counts[0]).toEqual({ anonymous_responses: 0, targets: 1 });
    } finally {
      releaseAnonymous();
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });
});

run('기존 attempt 재사용 식별자 검증', () => {
  it('같은 attemptId라도 sessionId가 다르면 어떤 응답·컨택 쓰기 전 거부한다', async () => {
    const surveyId = randomUUID();
    const targetId = randomUUID();
    const responseId = randomUUID();
    const attemptId = randomUUID();
    const originalRespondedAt = new Date('2026-07-20T00:00:00.000Z');
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'attempt-identity',true)`,
    );
    await db.execute(sql`
      INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code,responded_at)
      VALUES (${targetId},${surveyId},1,true,${randomUUID()},${originalRespondedAt.toISOString()}::timestamptz)
    `);

    try {
      await db.execute(sql`
        INSERT INTO survey_responses (
          id,survey_id,question_responses,is_test,contact_target_id,session_id
        ) VALUES (${responseId},${surveyId},'{}'::jsonb,true,${targetId},'original-session')
      `);
      await db.execute(
        sql`UPDATE contact_targets SET response_id=${responseId} WHERE id=${targetId}`,
      );
      await db.execute(sql`
        INSERT INTO test_response_attempts (id,response_id,session_id,status)
        VALUES (${attemptId},${responseId},'original-session','active')
      `);

      await expect(
        db.transaction((tx) =>
          acquireTestTargetResponse(tx, {
            surveyId,
            contactTargetId: targetId,
            sessionId: 'forged-session',
            attemptId,
            currentStepId: 'forged-step',
          }),
        ),
      ).rejects.toThrow('테스트 세션이 다른 화면에서 시작되었습니다');

      const state = await db.execute<{
        session_id: string | null;
        current_step_id: string | null;
        response_id: string | null;
        responded_at: Date | null;
      }>(sql`
        SELECT sr.session_id, sr.current_step_id, ct.response_id, ct.responded_at
        FROM survey_responses sr
        JOIN contact_targets ct ON ct.id=sr.contact_target_id
        WHERE sr.id=${responseId}
      `);
      expect(state[0]).toMatchObject({
        session_id: 'original-session',
        current_step_id: null,
        response_id: responseId,
      });
      expect(new Date(String(state[0]?.responded_at)).toISOString()).toBe(
        originalRespondedAt.toISOString(),
      );
    } finally {
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });
});

run('대상자 테스트 재발행 뒤 이어하기 (2026-10-20)', () => {
  it('재발행 뒤 다시 들어오면 답을 이관해 복원하고, 첫 입력도 초기화하지 않는다', async () => {
    const surveyId = randomUUID();
    const targetId = randomUUID();
    const responseId = randomUUID();
    const oldVersionId = randomUUID();
    const currentVersionId = randomUUID();
    const inviteToken = randomUUID();
    const qText = randomUUID();
    const qRadio = randomUUID();
    const snapshot = (options: string[]) => ({
      questions: [
        { id: qText, type: 'text', title: '단답', required: false, order: 0 },
        {
          id: qRadio, type: 'radio', title: '보기', required: false, order: 1,
          options: options.map((v) => ({ id: `o${v}`, label: v, value: v })),
        },
      ],
    });
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'republish-resume',true)`,
    );
    try {
      // 재발행: 보기 「3」을 더했다 — 기존 답은 그대로 살아야 한다
      await db.execute(sql`
        INSERT INTO survey_versions (id,survey_id,version_number,status,snapshot)
        VALUES (${oldVersionId},${surveyId},1,'superseded',${JSON.stringify(snapshot(['1', '2']))}::jsonb),
               (${currentVersionId},${surveyId},2,'published',${JSON.stringify(snapshot(['1', '2', '3']))}::jsonb)
      `);
      await db.execute(sql`UPDATE surveys SET current_version_id=${currentVersionId} WHERE id=${surveyId}`);
      await db.execute(sql`
        INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_token,invite_code)
        VALUES (${targetId},${surveyId},1,true,${inviteToken},${randomUUID()})
      `);
      const answers = { [qText]: '이어서 할 답', [qRadio]: '2' };
      await db.execute(sql`
        INSERT INTO survey_responses (
          id,survey_id,question_responses,is_test,contact_target_id,session_id,
          version_id,is_completed,status,current_step_id
        ) VALUES (
          ${responseId},${surveyId},${JSON.stringify(answers)}::jsonb,true,${targetId},'before-republish',
          ${oldVersionId},false,'drop','page:2'
        )
      `);

      const resumed = await resumeOrCreateResponse({ surveyId, sessionId: 'after-republish', inviteToken });
      expect(resumed).toMatchObject({
        id: responseId, status: 'in_progress', resumed: true,
        questionResponses: answers, currentStepId: 'page:2',
      });
      expect(resumed).not.toHaveProperty('affectedQuestionIds');

      const acquired = await db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId, contactTargetId: targetId, sessionId: 'after-republish',
          attemptId: randomUUID(), currentStepId: 'page:2',
        }),
      );
      expect(acquired.reset).toBe(false);
      const rows = await db.execute<{ version_id: string; status: string; question_responses: unknown; metadata: Record<string, unknown> }>(
        sql`SELECT version_id, status, question_responses, metadata FROM survey_responses WHERE id=${responseId}`,
      );
      expect(rows[0]).toMatchObject({
        version_id: currentVersionId, status: 'in_progress', question_responses: answers,
        metadata: { migratedFromVersionId: oldVersionId },
      });
    } finally {
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });
});

run('대상자 테스트 응답의 서버 현재 버전 고정', () => {
  it('caller가 null이나 이전 버전을 보내도 survey currentVersionId로 reset하고 유지한다', async () => {
    const surveyId = randomUUID();
    const targetId = randomUUID();
    const responseId = randomUUID();
    const oldVersionId = randomUUID();
    const currentVersionId = randomUUID();
    const firstAttemptId = randomUUID();
    const secondAttemptId = randomUUID();
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'fixed-version',true)`,
    );

    try {
      await db.execute(sql`
        INSERT INTO survey_versions (id,survey_id,version_number,status,snapshot)
        VALUES (${oldVersionId},${surveyId},1,'superseded','{"questions":[]}'::jsonb),
               (${currentVersionId},${surveyId},2,'published','{"questions":[]}'::jsonb)
      `);
      await db.execute(
        sql`UPDATE surveys SET current_version_id=${currentVersionId} WHERE id=${surveyId}`,
      );
      await db.execute(sql`
        INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code)
        VALUES (${targetId},${surveyId},1,true,${randomUUID()})
      `);
      await db.execute(sql`
        INSERT INTO survey_responses (
          id,survey_id,question_responses,is_test,contact_target_id,session_id,
          version_id,is_completed,status,completed_at
        ) VALUES (
          ${responseId},${surveyId},'{}'::jsonb,true,${targetId},'old-session',
          ${oldVersionId},true,'completed',now()
        )
      `);

      await db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId,
          contactTargetId: targetId,
          sessionId: 'null-version-session',
          attemptId: firstAttemptId,
          currentStepId: 'first-step',
        }),
      );
      let versionRows = await db.execute<{ version_id: string | null }>(
        sql`SELECT version_id FROM survey_responses WHERE id=${responseId}`,
      );
      expect(versionRows[0]?.version_id).toBe(currentVersionId);

      const acquired = await db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId,
          contactTargetId: targetId,
          sessionId: 'old-version-session',
          attemptId: secondAttemptId,
          currentStepId: 'second-step',
        }),
      );
      versionRows = await db.execute<{ version_id: string | null }>(
        sql`SELECT version_id FROM survey_responses WHERE id=${responseId}`,
      );
      expect(versionRows[0]?.version_id).toBe(currentVersionId);
      // 반환값이 행과 같아야 클라이언트가 재핀을 감지한다. 예전에는 입력을 그대로
      // 돌려주어 이 lane 에서만 무중단 갈아타기 재핀 감지가 죽어 있었다.
      expect(acquired.versionId).toBe(currentVersionId);
    } finally {
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });

  it('검증 중 publish가 끝나면 새 current 버전의 문항·PII·reset을 한 트랜잭션에서 사용한다', async () => {
    const surveyId = randomUUID();
    const targetId = randomUUID();
    const responseId = randomUUID();
    const oldVersionId = randomUUID();
    const newVersionId = randomUUID();
    const oldQuestionId = randomUUID();
    const newPiiQuestionId = randomUUID();
    const attemptId = randomUUID();
    const inviteToken = randomUUID();
    await db.execute(sql`
      INSERT INTO surveys (id,title,test_mode_enabled,status)
      VALUES (${surveyId},'publish-race',true,'published')
    `);

    let releasePublish!: () => void;
    const publishRelease = new Promise<void>((resolve) => {
      releasePublish = resolve;
    });
    let markPublishLocked!: (pid: number) => void;
    const publishLocked = new Promise<number>((resolve) => {
      markPublishLocked = resolve;
    });

    try {
      await db.execute(sql`
        INSERT INTO survey_versions (id,survey_id,version_number,status,snapshot)
        VALUES (
          ${oldVersionId},${surveyId},1,'superseded',
          ${JSON.stringify({ questions: [{ id: oldQuestionId, piiEncrypted: false }] })}::jsonb
        ),(
          ${newVersionId},${surveyId},2,'published',
          ${JSON.stringify({ questions: [{ id: newPiiQuestionId, piiEncrypted: true }] })}::jsonb
        )
      `);
      await db.execute(
        sql`UPDATE surveys SET current_version_id=${oldVersionId} WHERE id=${surveyId}`,
      );
      await db.execute(sql`
        INSERT INTO contact_targets (
          id,survey_id,resid,is_test,invite_token,invite_code,responded_at
        ) VALUES (${targetId},${surveyId},1,true,${inviteToken},${randomUUID()},now())
      `);
      await db.execute(sql`
        INSERT INTO survey_responses (
          id,survey_id,question_responses,is_test,contact_target_id,session_id,
          version_id,is_completed,status,completed_at
        ) VALUES (
          ${responseId},${surveyId},'{}'::jsonb,true,${targetId},'old-session',
          ${oldVersionId},true,'completed',now()
        )
      `);
      await db.execute(
        sql`UPDATE contact_targets SET response_id=${responseId} WHERE id=${targetId}`,
      );

      const publish = db.transaction(async (tx) => {
        await tx
          .update(surveys)
          .set({ currentVersionId: newVersionId })
          .where(eq(surveys.id, surveyId));
        markPublishLocked(await backendPid(tx));
        await publishRelease;
      });
      const publishHolder = await publishLocked;

      const create = saveTestTargetFirstAnswer({
        surveyId,
        contactTargetId: targetId,
        sessionId: 'new-current-session',
        questionId: newPiiQuestionId,
        value: '암호화할 답변',
        currentStepId: 'new-current-step',
        attemptId,
      });
      await waitForLockWaitersBehind(publishHolder, 1, '첫 답 저장이 설문 잠금 뒤에 줄 서지 않았습니다');
      releasePublish();

      await expect(create).resolves.toMatchObject({ responseId });
      await publish;
      const rows = await db.execute<{
        version_id: string | null;
        question_responses: Record<string, unknown>;
        session_id: string | null;
      }>(sql`
        SELECT version_id,question_responses,session_id
        FROM survey_responses WHERE id=${responseId}
      `);
      expect(rows[0]).toMatchObject({
        version_id: newVersionId,
        session_id: 'new-current-session',
      });
      expect(String(rows[0]?.question_responses[newPiiQuestionId])).toMatch(/^v1:/);
    } finally {
      releasePublish();
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });
});

run('대상자 테스트 완료와 새 attempt reset 경쟁', () => {
  it('새 attempt가 먼저 target lock을 기다리면 stale 완료가 respondedAt을 되살리지 못한다', async () => {
    const surveyId = randomUUID();
    const targetId = randomUUID();
    const responseId = randomUUID();
    const staleAttemptId = randomUUID();
    const nextAttemptId = randomUUID();
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'complete-race',true)`,
    );
    await db.execute(sql`
      INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code,response_id)
      VALUES (${targetId},${surveyId},1,true,${randomUUID()},null)
    `);

    let releaseTarget!: () => void;
    const targetRelease = new Promise<void>((resolve) => {
      releaseTarget = resolve;
    });
    let markTargetLocked!: (pid: number) => void;
    const targetLocked = new Promise<number>((resolve) => {
      markTargetLocked = resolve;
    });

    try {
      // 테스터가 들어올 때 이미 테스트 버전이 있다(진입이 맞춘다). 없이 시작하면 완료 요청이 저장 전
      // 테스트 버전 맞추기(ensureTestVersion)에서 surveys 행을 고치려다 — 새 attempt 가 survey → target
      // 순서로 이미 잡은 — 설문 행 잠금에 먼저 걸려, 이 테스트가 보려는 target 잠금 경쟁까지 오지 않는다.
      const testVersion = await ensureTestVersion(surveyId);
      if (!testVersion) throw new Error('테스트 버전을 만들지 못했습니다');
      await db.execute(sql`
        INSERT INTO survey_responses (
          id,survey_id,question_responses,is_test,contact_target_id,session_id,status,is_completed,version_id
        ) VALUES (
          ${responseId},${surveyId},'{}'::jsonb,true,${targetId},'stale-session','in_progress',false,${testVersion.versionId}
        )
      `);
      await db.execute(
        sql`UPDATE contact_targets SET response_id=${responseId} WHERE id=${targetId}`,
      );
      await db.execute(sql`
        INSERT INTO test_response_attempts (id,response_id,session_id,status)
        VALUES (${staleAttemptId},${responseId},'stale-session','active')
      `);

      const blocker = db.transaction(async (tx) => {
        await tx
          .select({ id: contactTargets.id })
          .from(contactTargets)
          .where(eq(contactTargets.id, targetId))
          .for('update');
        markTargetLocked(await backendPid(tx));
        await targetRelease;
      });
      const targetHolder = await targetLocked;

      const nextAcquire = db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId,
          contactTargetId: targetId,
          sessionId: 'next-session',
          attemptId: nextAttemptId,
          currentStepId: 'next-step',
        }),
      );
      await waitForLockWaitersBehind(targetHolder, 1, '새 attempt 가 대상 잠금 뒤에 줄 서지 않았습니다');
      const staleComplete = completeResponse({
        responseId,
        attemptId: staleAttemptId,
        sessionId: 'stale-session',
      });
      await waitForLockWaitersBehind(targetHolder, 2, '완료가 대상 잠금 뒤에 줄 서지 않았습니다');
      releaseTarget();

      const [acquireResult, completeResult] = await Promise.allSettled([
        nextAcquire,
        staleComplete,
      ]);
      await blocker;
      expect(acquireResult.status).toBe('fulfilled');
      expect(completeResult).toMatchObject({
        status: 'rejected',
        reason: expect.objectContaining({
          message: '테스트 세션이 다른 화면에서 시작되었습니다',
        }),
      });

      const state = await db.execute<{
        status: string;
        is_completed: boolean;
        session_id: string | null;
        response_id: string | null;
        responded_at: string | null;
      }>(sql`
        SELECT sr.status,sr.is_completed,sr.session_id,ct.response_id,ct.responded_at
        FROM survey_responses sr
        JOIN contact_targets ct ON ct.id=sr.contact_target_id
        WHERE sr.id=${responseId}
      `);
      expect(state[0]).toMatchObject({
        status: 'in_progress',
        is_completed: false,
        session_id: 'next-session',
        response_id: responseId,
        responded_at: null,
      });
    } finally {
      releaseTarget();
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });
});

run('대상자 테스트 중도 이탈 행의 이어하기', () => {
  const surveyId = randomUUID();
  const dropTargetId = randomUUID();
  const dropResponseId = randomUUID();
  const staleAttemptId = randomUUID();
  const revivedAttemptId = randomUUID();
  const sameTabTargetId = randomUUID();
  const sameTabResponseId = randomUUID();
  const sameTabAttemptId = randomUUID();
  const staleVersionTargetId = randomUUID();
  const staleVersionResponseId = randomUUID();
  const concludedTargetId = randomUUID();
  const concludedResponseId = randomUUID();

  async function insertTargetWithResponse(
    targetId: string,
    responseId: string,
    resid: number,
    status: string,
    versionId: string | null,
  ): Promise<void> {
    await db.execute(sql`
      INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code,response_id)
      VALUES (${targetId},${surveyId},${resid},true,${randomUUID()},null)
    `);
    await db.execute(sql`
      INSERT INTO survey_responses (
        id,survey_id,question_responses,is_test,contact_target_id,session_id,
        is_completed,status,version_id,current_step_id
      ) VALUES (
        ${responseId},${surveyId},${JSON.stringify({ q1: '이탈 전 답' })}::jsonb,true,${targetId},${`old-session-${resid}`},
        false,${status},${versionId},'step-2'
      )
    `);
    await db.execute(sql`UPDATE contact_targets SET response_id=${responseId} WHERE id=${targetId}`);
  }

  async function readRow(responseId: string) {
    const rows = await db.execute<{
      status: string;
      question_responses: Record<string, unknown>;
      current_step_id: string | null;
      session_id: string | null;
      version_id: string | null;
    }>(sql`
      SELECT r.status, r.question_responses, r.current_step_id, r.session_id, r.version_id
      FROM survey_responses r WHERE r.id=${responseId}
    `);
    return rows[0];
  }

  beforeAll(async () => {
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'drop-resume',true)`,
    );
    await insertTargetWithResponse(dropTargetId, dropResponseId, 1, 'drop', null);
    await insertTargetWithResponse(sameTabTargetId, sameTabResponseId, 2, 'drop', null);
    await insertTargetWithResponse(
      staleVersionTargetId,
      staleVersionResponseId,
      3,
      'drop',
      randomUUID(),
    );
    await insertTargetWithResponse(concludedTargetId, concludedResponseId, 4, 'bad', null);
    await db.execute(sql`
      INSERT INTO test_response_attempts (id,response_id,session_id,status)
      VALUES (${sameTabAttemptId},${sameTabResponseId},'same-tab-session','active'),
             (${staleAttemptId},${dropResponseId},'old-session-1','active')
    `);
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
  });

  it('sweep 이 drop 으로 바꾼 행은 초기화하지 않고 in_progress 로 되살린다', async () => {
    const acquired = await db.transaction((tx) =>
      acquireTestTargetResponse(tx, {
        surveyId,
        contactTargetId: dropTargetId,
        sessionId: 'resumed-session',
        attemptId: revivedAttemptId,
        currentStepId: 'step-3',
      }),
    );

    expect(acquired).toEqual({ responseId: dropResponseId, reset: false, versionId: null });
    expect(await readRow(dropResponseId)).toMatchObject({
      status: 'in_progress',
      question_responses: { q1: '이탈 전 답' },
      // 초기화가 아니므로 이전 스텝과 정규화 답변이 남는다
      current_step_id: 'step-2',
      session_id: 'resumed-session',
    });
  });

  it('되살린 행도 이전 attempt 를 superseded 로 내려 지연 beacon 을 막는다', async () => {
    const attempts = await db.execute<{ id: string; status: string }>(
      sql`SELECT id,status FROM test_response_attempts WHERE response_id=${dropResponseId}`,
    );
    expect(
      attempts.map((row) => [row.id, row.status]).sort((a, b) => a[0]!.localeCompare(b[0]!)),
    ).toEqual(
      [
        [staleAttemptId, 'superseded'],
        [revivedAttemptId, 'active'],
      ].sort((a, b) => a[0]!.localeCompare(b[0]!)),
    );

    await expect(
      db.transaction((tx) =>
        assertTestTargetAttemptOwner(tx, {
          responseId: dropResponseId,
          attemptId: staleAttemptId,
          sessionId: 'old-session-1',
        }),
      ),
    ).rejects.toThrow('테스트 세션이 다른 화면에서 시작되었습니다');
    await expect(
      db.transaction((tx) =>
        assertTestTargetAttemptOwner(tx, {
          responseId: dropResponseId,
          attemptId: revivedAttemptId,
          sessionId: 'resumed-session',
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('같은 탭이 sweep 이후 이어 입력해도 새 화면을 요구하지 않는다', async () => {
    const acquired = await db.transaction((tx) =>
      acquireTestTargetResponse(tx, {
        surveyId,
        contactTargetId: sameTabTargetId,
        sessionId: 'same-tab-session',
        attemptId: sameTabAttemptId,
        currentStepId: 'step-3',
      }),
    );

    expect(acquired).toEqual({ responseId: sameTabResponseId, reset: false, versionId: null });
    expect(await readRow(sameTabResponseId)).toMatchObject({
      status: 'in_progress',
      question_responses: { q1: '이탈 전 답' },
    });
  });

  it('drop 이라도 버전이 다르면 초기화한다 - 구버전 답 주입 차단', async () => {
    const acquired = await db.transaction((tx) =>
      acquireTestTargetResponse(tx, {
        surveyId,
        contactTargetId: staleVersionTargetId,
        sessionId: 'stale-version-session',
        attemptId: randomUUID(),
        currentStepId: 'step-3',
      }),
    );

    expect(acquired).toEqual({ responseId: staleVersionResponseId, reset: true, versionId: null });
    expect(await readRow(staleVersionResponseId)).toMatchObject({
      status: 'in_progress',
      question_responses: {},
      current_step_id: 'step-3',
      version_id: null,
    });
  });

  it('종결 상태는 기존대로 제자리 초기화한다', async () => {
    const acquired = await db.transaction((tx) =>
      acquireTestTargetResponse(tx, {
        surveyId,
        contactTargetId: concludedTargetId,
        sessionId: 'restart-session',
        attemptId: randomUUID(),
        currentStepId: 'step-3',
      }),
    );

    expect(acquired).toEqual({ responseId: concludedResponseId, reset: true, versionId: null });
    expect(await readRow(concludedResponseId)).toMatchObject({
      status: 'in_progress',
      question_responses: {},
      current_step_id: 'step-3',
    });
  });
});

run('대상자 테스트 응답 재사용과 attempt 소유권', () => {
  const surveyId = randomUUID();
  const targetId = randomUUID();
  const concurrentTargetId = randomUUID();
  const responseId = randomUUID();
  const firstAttemptId = randomUUID();
  const secondAttemptId = randomUUID();

  beforeAll(async () => {
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'attempt-test',true)`,
    );
    await db.execute(sql`
      INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code,response_id,responded_at)
      VALUES (${targetId},${surveyId},1,true,${randomUUID()},null,now()),
             (${concurrentTargetId},${surveyId},2,true,${randomUUID()},null,null)
    `);
    await db.execute(sql`
      INSERT INTO survey_responses (
        id,survey_id,question_responses,is_test,contact_target_id,session_id,
        is_completed,status,completed_at,current_step_id,page_visits,total_seconds,
        progress_pct,visible_step_index,visible_step_total,metadata,last_edited_at
      ) VALUES (
        ${responseId},${surveyId},${JSON.stringify({ q1: 'old' })}::jsonb,true,${targetId},'old-session',
        true,'completed',now(),'old-step','[{"stepId":"old-step","enteredAt":"2026-07-21T00:00:00.000Z"}]'::jsonb,
        30,100,2,2,'{"exposedQuestionIds":["q1"]}'::jsonb,now()
      )
    `);
    await db.execute(sql`
      INSERT INTO response_edit_logs (response_id,survey_id,changed_questions,changed_count)
      VALUES (${responseId},${surveyId},'[]'::jsonb,1)
    `);
    await db.execute(
      sql`UPDATE contact_targets SET response_id=${responseId} WHERE id=${targetId}`,
    );
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
  });

  it('terminal 응답의 첫 입력은 같은 행을 초기화하고 정규화 답변과 수정 로그를 제거한다', async () => {
    const acquired = await db.transaction((tx) =>
      acquireTestTargetResponse(tx, {
        surveyId,
        contactTargetId: targetId,
        sessionId: 'first-session',
        attemptId: firstAttemptId,
        currentStepId: 'new-step',
        userAgent: 'test-agent',
        platform: 'desktop',
        browser: 'Chrome',
      }),
    );

    expect(acquired).toEqual({ responseId, reset: true, versionId: null });
    const rows = await db.execute<{
      id: string;
      question_responses: Record<string, unknown>;
      is_completed: boolean;
      status: string;
      completed_at: Date | null;
      current_step_id: string | null;
      page_visits: unknown[];
      total_seconds: number | null;
      progress_pct: number | null;
      visible_step_index: number | null;
      visible_step_total: number | null;
      metadata: unknown;
      last_edited_at: Date | null;
      session_id: string | null;
    }>(sql`SELECT * FROM survey_responses WHERE id=${responseId}`);
    expect(rows[0]).toMatchObject({
      id: responseId,
      question_responses: {},
      is_completed: false,
      status: 'in_progress',
      completed_at: null,
      current_step_id: 'new-step',
      page_visits: [],
      total_seconds: null,
      progress_pct: null,
      visible_step_index: null,
      visible_step_total: null,
      metadata: null,
      last_edited_at: null,
      session_id: 'first-session',
    });
    const childCounts = await db.execute<{ logs: number }>(sql`
      SELECT
        (SELECT count(*)::int FROM response_edit_logs WHERE response_id=${responseId}) AS logs
    `);
    expect(childCounts[0]).toEqual({ logs: 0 });
  });

  it('더 늦게 입력을 시작한 attempt가 소유권을 인수하고 이전 attempt는 차단된다', async () => {
    await db.transaction((tx) =>
      acquireTestTargetResponse(tx, {
        surveyId,
        contactTargetId: targetId,
        sessionId: 'second-session',
        attemptId: secondAttemptId,
        currentStepId: 'new-step',
      }),
    );

    await expect(
      db.transaction((tx) =>
        assertTestTargetAttemptOwner(tx, {
          responseId,
          attemptId: firstAttemptId,
          sessionId: 'first-session',
        }),
      ),
    ).rejects.toThrow('테스트 세션이 다른 화면에서 시작되었습니다');
    await expect(
      db.transaction((tx) =>
        assertTestTargetAttemptOwner(tx, {
          responseId,
          attemptId: secondAttemptId,
          sessionId: 'second-session',
        }),
      ),
    ).resolves.toBeUndefined();

    await expect(
      recordStepVisit({
        responseId,
        nextStepId: 'stale-step',
        attemptId: firstAttemptId,
        sessionId: 'first-session',
      }),
    ).rejects.toThrow('테스트 세션이 다른 화면에서 시작되었습니다');
    await expect(
      recordVisibilitySegment({
        responseId,
        action: 'hide',
        attemptId: firstAttemptId,
        sessionId: 'first-session',
      }),
    ).rejects.toThrow('테스트 세션이 다른 화면에서 시작되었습니다');
    await expect(
      completeResponse({
        responseId,
        attemptId: firstAttemptId,
        sessionId: 'first-session',
      }),
    ).rejects.toThrow('테스트 세션이 다른 화면에서 시작되었습니다');

    await db.execute(sql`UPDATE surveys SET test_mode_enabled=false WHERE id=${surveyId}`);
    await expect(
      recordStepVisit({
        responseId,
        nextStepId: 'mode-off-step',
        attemptId: secondAttemptId,
        sessionId: 'second-session',
      }),
    ).rejects.toThrow('테스트 링크가 더 이상 유효하지 않습니다');
    await expect(
      completeResponse({
        responseId,
        attemptId: secondAttemptId,
        sessionId: 'second-session',
      }),
    ).rejects.toThrow('테스트 링크가 더 이상 유효하지 않습니다');
    await db.execute(sql`UPDATE surveys SET test_mode_enabled=true WHERE id=${surveyId}`);
  });

  it('응답이 없는 대상자의 동시 인수도 활성 응답 한 행과 active attempt 하나만 남긴다', async () => {
    const attemptA = randomUUID();
    const attemptB = randomUUID();
    await Promise.all([
      db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId,
          contactTargetId: concurrentTargetId,
          sessionId: 'concurrent-a',
          attemptId: attemptA,
          currentStepId: 'step-a',
        }),
      ),
      db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId,
          contactTargetId: concurrentTargetId,
          sessionId: 'concurrent-b',
          attemptId: attemptB,
          currentStepId: 'step-b',
        }),
      ),
    ]);

    const counts = await db.execute<{ responses: number; active_attempts: number }>(sql`
      SELECT
        (SELECT count(*)::int FROM survey_responses
          WHERE contact_target_id=${concurrentTargetId} AND is_test=true AND deleted_at IS NULL) AS responses,
        (SELECT count(*)::int FROM test_response_attempts tra
          JOIN survey_responses sr ON sr.id=tra.response_id
          WHERE sr.contact_target_id=${concurrentTargetId} AND tra.status='active') AS active_attempts
    `);
    expect(counts[0]).toEqual({ responses: 1, active_attempts: 1 });
  });
});

// 이 화면의 회차가 가리키던 응답이 휴지통으로 갔다 — 첫 답이 커밋된 뒤 응답을 못 받고 다시 보낸 사이. 다른 화면의 회차로 보지 않고
// 응답 초기화 신호(410)로 처음 화면 안내로 잇는다(Codex 리뷰 · 12/04 사용자 결정). 살아 있는 다른 회차와의 충돌은 종전대로 CONFLICT.
run('대상자 테스트 — 자기 회차의 응답이 휴지통에 있으면', () => {
  const surveyId = randomUUID();
  const targetId = randomUUID();
  const responseId = randomUUID();
  const attemptId = randomUUID();

  beforeAll(async () => {
    await db.execute(
      sql`INSERT INTO surveys (id,title,test_mode_enabled) VALUES (${surveyId},'trashed-attempt',true)`,
    );
    await db.execute(sql`
      INSERT INTO contact_targets (id,survey_id,resid,is_test,invite_code)
      VALUES (${targetId},${surveyId},1,true,${randomUUID()})
    `);
    await db.execute(sql`
      INSERT INTO survey_responses (id,survey_id,question_responses,is_test,contact_target_id,session_id,is_completed,status,deleted_at)
      VALUES (${responseId},${surveyId},${JSON.stringify({ q1: '지운 답' })}::jsonb,true,${targetId},'tab-session',false,'in_progress',now())
    `);
    await db.execute(sql`
      INSERT INTO test_response_attempts (id,response_id,session_id,status)
      VALUES (${attemptId},${responseId},'tab-session','active')
    `);
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
  });

  it('같은 회차 · 같은 세션의 재전송은 응답 초기화 신호이고 새 행을 만들지 않는다', async () => {
    await expect(
      db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId,
          contactTargetId: targetId,
          sessionId: 'tab-session',
          attemptId,
          currentStepId: 'step-1',
        }),
      ),
    ).rejects.toMatchObject({ code: 'RESPONSE_RESET', status: 410 });
    const rows = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM survey_responses WHERE contact_target_id=${targetId}`,
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('같은 대상에 새 응답 B 가 생겼어도 지운 A 를 가리키는 회차의 재전송은 응답 초기화 신호 — B 는 그대로', async () => {
    const bId = randomUUID();
    await db.execute(sql`
      INSERT INTO survey_responses (id,survey_id,question_responses,is_test,contact_target_id,session_id,is_completed,status)
      VALUES (${bId},${surveyId},${JSON.stringify({ q1: 'B 답' })}::jsonb,true,${targetId},'b-session',false,'in_progress')
    `);
    try {
      await expect(
        db.transaction((tx) =>
          acquireTestTargetResponse(tx, {
            surveyId,
            contactTargetId: targetId,
            sessionId: 'tab-session',
            attemptId,
            currentStepId: 'step-1',
          }),
        ),
      ).rejects.toMatchObject({ code: 'RESPONSE_RESET' });
      const rows = await db.execute<{ question_responses: Record<string, unknown>; session_id: string }>(
        sql`SELECT question_responses, session_id FROM survey_responses WHERE id=${bId}`,
      );
      expect(rows[0]).toEqual({ question_responses: { q1: 'B 답' }, session_id: 'b-session' });
    } finally {
      await db.execute(sql`DELETE FROM survey_responses WHERE id=${bId}`);
    }
  });

  it('다른 세션이 같은 회차 id 로 오면 종전대로 다른 화면 거부', async () => {
    await expect(
      db.transaction((tx) =>
        acquireTestTargetResponse(tx, {
          surveyId,
          contactTargetId: targetId,
          sessionId: 'other-session',
          attemptId,
          currentStepId: 'step-1',
        }),
      ),
    ).rejects.toThrow('테스트 세션이 다른 화면에서 시작되었습니다');
  });
});
