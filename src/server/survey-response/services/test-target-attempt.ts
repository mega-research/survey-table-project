import { ORPCError } from '@orpc/server';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import 'server-only';

import type { DbTransaction } from '@/db';
import { contactTargets, surveyResponses, surveys, testResponseAttempts } from '@/db/schema';
import { pinnedVersionId } from '@/shared/contracts/survey';
import { resetTestResponseRow } from './reset-test-response';
import { responseResetError } from './response-reset';
import { type PageVisit, isOpenResponseStatus } from '@/shared/contracts/survey-response';
import type { TestAttemptIdentity } from '@/shared/types/test-attempt';
import { InternalFailure } from '@/server/internal-failure';

export interface AcquireTestTargetResponseInput {
  surveyId: string;
  contactTargetId: string;
  sessionId: string;
  attemptId: string;
  currentStepId: string;
  visibleStepIndex?: number | null | undefined;
  visibleStepTotal?: number | null | undefined;
  userAgent?: string | null;
  ipHash?: string | null;
  fpHash?: string | null;
  deviceId?: string | null;
  platform?: string | null;
  browser?: string | null;
}

export async function assertAnonymousTestSession(
  tx: DbTransaction,
  input: { surveyId: string; testToken: string },
): Promise<void> {
  const [survey] = await tx
    .select({ id: surveys.id })
    .from(surveys)
    .where(
      and(
        eq(surveys.id, input.surveyId),
        eq(surveys.testModeEnabled, true),
        eq(surveys.testToken, input.testToken),
      ),
    )
    .for('share')
    .limit(1);
  if (!survey) {
    throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
  }

  const [count] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(contactTargets)
    .where(and(eq(contactTargets.surveyId, input.surveyId), eq(contactTargets.isTest, true)));
  if ((count?.total ?? 0) > 0) {
    throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
  }
}

/**
 * 이어하기가 가능한 status — 종결이 아닌 상태의 화이트리스트.
 *
 * `drop` 은 종결이 아니다. `sweep_stale_sessions()` 가 3시간 유휴 행을 `drop` 으로 바꾸면서
 * `is_completed` 는 false 로 남기므로, `drop` 을 종결로 보면 잠시 자리를 비운 테스터의 답이
 * 첫 입력 시점에 통째로 지워진다. 되살리기(status → in_progress)로 처리한다.
 *
 * 목록 밖의 값(completed·screened_out·bad·quotaful_out, 그리고 알 수 없는 값)은 초기화 대상이다 —
 * 모르는 상태를 이어하기로 흘리면 쓰기 가드에서 예기치 않은 실패가 된다.
 *
 * 진입 시점(resumeOrCreateResponse 의 isTestTarget 분기)이 이 함수를 그대로 쓴다.
 * 두 지점이 갈리면 진입에서 복원한 답을 첫 입력이 지우거나 그 반대가 되므로 분기하지 말 것.
 * 값 집합 자체는 contracts 의 열림 상태(isOpenResponseStatus)가 SSOT 이고, 이 이름은
 * "테스트 대상 이어하기" 라는 호출 맥락을 남기기 위한 얇은 위임이다.
 */
export function isResumableTestStatus(status: string): boolean {
  return isOpenResponseStatus(status);
}

async function resetTestTargetResponse(
  tx: DbTransaction,
  responseId: string,
  input: AcquireTestTargetResponseInput,
  fixedVersionId: string | null,
): Promise<void> {
  // 초기화 컬럼 집합은 resetTestResponseRow 가 SSOT — 익명 테스트 재시작과 공유한다.
  await resetTestResponseRow(tx, responseId, {
    sessionId: input.sessionId,
    versionId: fixedVersionId,
    currentStepId: input.currentStepId,
    pageVisits: [],
    visibleStepIndex: input.visibleStepIndex,
    visibleStepTotal: input.visibleStepTotal,
    userAgent: input.userAgent,
    ipHash: input.ipHash,
    fpHash: input.fpHash,
    deviceId: input.deviceId,
    platform: input.platform,
    browser: input.browser,
  });
}

export async function acquireTestTargetResponse(
  tx: DbTransaction,
  input: AcquireTestTargetResponseInput,
): Promise<{ responseId: string; reset: boolean; versionId: string | null }> {
  const [survey] = await tx
    .select({
      id: surveys.id,
      currentVersionId: surveys.currentVersionId,
      testVersionId: surveys.testVersionId,
    })
    .from(surveys)
    .where(and(eq(surveys.id, input.surveyId), eq(surveys.testModeEnabled, true)))
    .for('share')
    .limit(1);
  if (!survey) {
    throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
  }
  // 테스트 대상자 응답의 고정 목적지 — 지금 테스트 버전(shared/contracts/survey 의 pinnedVersionId). 아직 없으면 배포본.
  const pinVersionId = pinnedVersionId(survey, true);
  const [liveTarget] = await tx
    .select({ id: contactTargets.id })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.id, input.contactTargetId),
        eq(contactTargets.surveyId, input.surveyId),
        eq(contactTargets.isTest, true),
      ),
    )
    .for('update')
    .limit(1);
  if (!liveTarget) {
    throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
  }

  let [response] = await tx
    .select()
    .from(surveyResponses)
    .where(
      and(
        eq(surveyResponses.contactTargetId, input.contactTargetId),
        eq(surveyResponses.isTest, true),
        isNull(surveyResponses.deletedAt),
      ),
    )
    .for('update')
    .limit(1);

  const [priorAttempt] = await tx
    .select()
    .from(testResponseAttempts)
    .where(eq(testResponseAttempts.id, input.attemptId))
    .limit(1);
  // 이 화면의 회차가 가리키던 응답이 휴지통으로 갔다(첫 답이 커밋된 뒤 응답을 못 받고 다시 보낸 사이) — 다른 화면의 회차가
  // 아니라 지운 자기 응답이다. 응답 초기화 신호로 돌려 처음 화면 안내로 잇는다(Codex 리뷰). 살아 있는 다른 회차와의 충돌은 아래 종전대로.
  // 같은 대상에 새 응답 B 가 이미 생겼어도(지운 A 뒤) 이 회차가 가리키는 것은 A 다 — 조회된 행과 다르면 A 의 상태를 본다(Codex 리뷰).
  if (
    priorAttempt &&
    priorAttempt.status === 'active' &&
    priorAttempt.sessionId === input.sessionId &&
    priorAttempt.responseId != null &&
    priorAttempt.responseId !== response?.id
  ) {
    const [own] = await tx
      .select({ deletedAt: surveyResponses.deletedAt })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, priorAttempt.responseId))
      .limit(1);
    if (!own || own.deletedAt != null) throw responseResetError();
  }
  if (
    priorAttempt &&
    (!response ||
      priorAttempt.status !== 'active' ||
      priorAttempt.responseId !== response.id ||
      priorAttempt.sessionId !== input.sessionId)
  ) {
    throw new ORPCError('CONFLICT', { message: '테스트 세션이 다른 화면에서 시작되었습니다' });
  }

  if (!response) {
    const firstVisit: PageVisit = {
      stepId: input.currentStepId,
      enteredAt: new Date().toISOString(),
    };
    const [inserted] = await tx
      .insert(surveyResponses)
      .values({
        surveyId: input.surveyId,
        contactTargetId: input.contactTargetId,
        sessionId: input.sessionId,
        versionId: pinVersionId,
        questionResponses: {},
        isCompleted: false,
        status: 'in_progress',
        isTest: true,
        currentStepId: input.currentStepId,
        visibleStepIndex: input.visibleStepIndex ?? null,
        visibleStepTotal: input.visibleStepTotal ?? null,
        pageVisits: [firstVisit],
        userAgent: input.userAgent ?? null,
        ipHash: input.ipHash ?? null,
        fpHash: input.fpHash ?? null,
        deviceId: input.deviceId ?? null,
        platform: input.platform ?? null,
        browser: input.browser ?? null,
      })
      .onConflictDoNothing()
      .returning();
    response = inserted;
    if (!response) {
      [response] = await tx
        .select()
        .from(surveyResponses)
        .where(
          and(
            eq(surveyResponses.contactTargetId, input.contactTargetId),
            eq(surveyResponses.isTest, true),
            isNull(surveyResponses.deletedAt),
          ),
        )
        .for('update')
        .limit(1);
    }
  }
  if (!response) throw new InternalFailure('테스트 응답을 시작할 수 없습니다');

  // 버전 불일치는 이탈 여부와 무관한 별개의 안전장치 — 재배포로 구조가 바뀐 구버전 답을
  // 주입하면 유령 답과 필수 검증 우회가 생기므로 status 와 무관하게 초기화한다.
  // 재발행 뒤 다시 들어온 테스터는 진입(resumeOrCreateResponse)이 먼저 현재 버전으로 이관해
  // 여기서는 버전이 같다. 여기 걸리는 것은 이관이 안 된 경우(스냅샷 훼손·경합)와 재발행 전에
  // 열어 둔 화면(priorAttempt — 초기화 대신 다시 열라고 거부한다)뿐이다.
  const reset =
    !isResumableTestStatus(response.status) || response.versionId !== pinVersionId;
  // 중도 이탈 행을 이어받는 경우 — 답은 그대로 두고 status 만 되살린다.
  const revive = !reset && response.status === 'drop';
  if (reset) {
    if (priorAttempt) {
      throw new ORPCError('CONFLICT', { message: '새로 연 테스트 화면에서 다시 입력해주세요' });
    }
    await resetTestTargetResponse(tx, response.id, input, pinVersionId);
  }

  const now = new Date();
  await tx
    .update(testResponseAttempts)
    .set({ status: 'superseded', supersededAt: now })
    .where(
      and(
        eq(testResponseAttempts.responseId, response.id),
        eq(testResponseAttempts.status, 'active'),
        ne(testResponseAttempts.id, input.attemptId),
      ),
    );
  if (!priorAttempt) {
    await tx.insert(testResponseAttempts).values({
      id: input.attemptId,
      responseId: response.id,
      sessionId: input.sessionId,
      status: 'active',
    });
  }
  await tx
    .update(surveyResponses)
    .set({
      sessionId: input.sessionId,
      // 되살리기는 답을 보존하므로 초기화와 달리 status·활동시각만 갱신한다.
      ...(revive ? { status: 'in_progress' as const, lastActivityAt: now } : {}),
    })
    .where(eq(surveyResponses.id, response.id));
  await tx
    .update(contactTargets)
    .set({
      responseId: response.id,
      ...(reset ? { respondedAt: null } : {}),
      updatedAt: now,
    })
    .where(eq(contactTargets.id, input.contactTargetId));

  // 행에 기록된 실제 versionId 를 함께 돌려준다. 이 lane 은 버전 게이트를 타지 않고
  // 언제나 테스트 버전(없으면 현재 배포본)에 핀하므로(신규 INSERT·reset 모두 같은 값, reset 이 아니면
  // 애초에 값이 같다) 클라이언트가 자기가 알던 버전과 비교해 재핀을 감지할 수 있다.
  return { responseId: response.id, reset, versionId: pinVersionId };
}

interface TestResponseWritableRow {
  surveyId: string;
  isTest: boolean;
  contactTargetId: string | null;
}

export async function lockAndAssertResponseMutation(
  tx: DbTransaction,
  input: TestAttemptIdentity & { responseId: string },
): Promise<(TestResponseWritableRow & { id: string }) | null> {
  const preflightRows = await tx
    .select({
      id: surveyResponses.id,
      surveyId: surveyResponses.surveyId,
      isTest: surveyResponses.isTest,
      contactTargetId: surveyResponses.contactTargetId,
    })
    .from(surveyResponses)
    .where(eq(surveyResponses.id, input.responseId))
    .limit(1);
  const preflight = Array.isArray(preflightRows) ? preflightRows[0] : undefined;

  // 소유권 검증은 테스트 응답에만 필요하다. 일반 응답은 기존 UPDATE WHERE 가드를
  // 그대로 사용해 불필요한 행 잠금과 쿼리를 피한다. 행이 없는 경우도 실제 mutation의
  // 0행 처리가 기존 에러/멱등 의미를 유지하도록 여기서 선제로 throw하지 않는다.
  if (!preflight?.isTest) {
    return preflight ?? null;
  }

  await assertTestSurveyEnabled(tx, preflight.surveyId);

  if (preflight.contactTargetId == null) {
    const [count] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(contactTargets)
      .where(and(eq(contactTargets.surveyId, preflight.surveyId), eq(contactTargets.isTest, true)));
    if ((count?.total ?? 0) > 0) {
      throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
    }
  } else {
    const [target] = await tx
      .select({ id: contactTargets.id })
      .from(contactTargets)
      .where(
        and(
          eq(contactTargets.id, preflight.contactTargetId),
          eq(contactTargets.surveyId, preflight.surveyId),
          eq(contactTargets.isTest, true),
        ),
      )
      .for('update')
      .limit(1);
    if (!target) {
      throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
    }
  }

  const [response] = await tx
    .select({
      id: surveyResponses.id,
      surveyId: surveyResponses.surveyId,
      isTest: surveyResponses.isTest,
      contactTargetId: surveyResponses.contactTargetId,
    })
    .from(surveyResponses)
    .where(eq(surveyResponses.id, input.responseId))
    .for('update')
    .limit(1);
  // 잠금 전 조회와 잠금 사이에 초기화(행 삭제)됐다 — 지운 응답의 응답 초기화 신호(행 쓰기의 첫 읽기와 같은 판정).
  if (!response) throw responseResetError();
  if (
    !response.isTest ||
    response.surveyId !== preflight.surveyId ||
    response.contactTargetId !== preflight.contactTargetId
  ) {
    throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
  }
  if (response.contactTargetId != null) {
    await assertTestTargetAttemptOwner(tx, input);
  }
  return response;
}

async function assertTestSurveyEnabled(tx: DbTransaction, surveyId: string): Promise<void> {
  const [survey] = await tx
    .select({ enabled: surveys.testModeEnabled })
    .from(surveys)
    .where(eq(surveys.id, surveyId))
    .for('share')
    .limit(1);
  if (!survey?.enabled) {
    throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
  }
}

async function assertTestResponseTargetScope(
  tx: DbTransaction,
  response: Pick<TestResponseWritableRow, 'surveyId' | 'contactTargetId'>,
): Promise<void> {
  if (response.contactTargetId == null) {
    const [count] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(contactTargets)
      .where(and(eq(contactTargets.surveyId, response.surveyId), eq(contactTargets.isTest, true)));
    if ((count?.total ?? 0) > 0) {
      throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
    }
    return;
  }

  const [target] = await tx
    .select({ id: contactTargets.id })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.id, response.contactTargetId),
        eq(contactTargets.surveyId, response.surveyId),
        eq(contactTargets.isTest, true),
      ),
    )
    .limit(1);
  if (!target) {
    throw new ORPCError('CONFLICT', { message: '테스트 링크가 더 이상 유효하지 않습니다' });
  }
}

export async function assertTestResponseWritable(
  tx: DbTransaction,
  response: TestResponseWritableRow,
): Promise<void> {
  if (!response.isTest) return;
  await assertTestSurveyEnabled(tx, response.surveyId);
  await assertTestResponseTargetScope(tx, response);
}

export async function assertTestTargetAttemptOwner(
  tx: DbTransaction,
  input: TestAttemptIdentity & { responseId: string },
): Promise<void> {
  if (!input.attemptId || !input.sessionId) {
    throw new ORPCError('CONFLICT', { message: '테스트 세션이 다른 화면에서 시작되었습니다' });
  }

  const [active] = await tx
    .select({ id: testResponseAttempts.id })
    .from(testResponseAttempts)
    .where(
      and(
        eq(testResponseAttempts.id, input.attemptId),
        eq(testResponseAttempts.responseId, input.responseId),
        eq(testResponseAttempts.sessionId, input.sessionId),
        eq(testResponseAttempts.status, 'active'),
      ),
    )
    .limit(1);
  if (!active) {
    throw new ORPCError('CONFLICT', { message: '테스트 세션이 다른 화면에서 시작되었습니다' });
  }
}
