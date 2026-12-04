import { ORPCError } from '@orpc/server';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { surveyResponses } from '@/db/schema';
import { findContactByInviteToken } from '@/server/read-models/invite-lookup';
import { getSurveyControlFlags, isValidTestToken } from '@/server/read-models/survey-control';
import { openResponseStatusValues } from '@/shared/contracts/survey-response';

import { ongoingResponseDenial } from '../domain/acceptance';
import type {
  RecordStepVisitInput,
  RecordStepVisitOutput,
  RecordVisibilitySegmentInput,
  ResumeOrCreateResponseInput,
  ResumeOrCreateResponseOutput,
} from '../domain/lifecycle';
import {
  RESUMABLE_ROW_COLUMNS,
  RESUME_POLICIES,
  resumeOpenResponse,
} from './open-response-resume';
import { SurveyNotAcceptingResponsesError } from './response-gate';
import { lockAndAssertResponseMutation } from './test-target-attempt';

// ========================
// 응답 라이프사이클 service (pub)
// ========================

// 아래 함수들은 설문 응답자용이므로 인증 체크하지 않음(pub 미들웨어):
// - recordStepVisit
// - recordVisibilitySegment
// - resumeOrCreateResponse

/**
 * 페이지 이동(스텝 전환) 기록.
 *
 * - 동일 stepId면 no-op (React 더블 이펙트, 네비게이션 레이스 방어)
 * - 열린 응답(진행 중·이탈)이고 지워지지 않은 행만 쓴다 — 지운 행·끝난 행에 늦게 온 이동은 아무것도 바꾸지 않는다
 * - 그 외 단일 UPDATE로 원자적 처리:
 *   - 이전 마지막 pageVisits 항목의 leftAt을 now()로 (NULL일 때만 — 뒤로갔다 앞으로 시 기존 leftAt 보존)
 *   - 새 항목을 pageVisits 끝에 append
 *   - currentStepId, lastActivityAt 갱신
 *
 * 부수적으로 중단(survey_paused) 판정을 함께 반환한다 — 스텝 전환은 이미 매번 이 경로를
 * 지나므로 별도 왕복 없이 세션 도중 중단을 응답자에게 알릴 수 있다. 기록 자체는 중단
 * 여부와 무관하게 그대로 수행한다.
 *
 * @throws 행이 없으면 에러 — 호출자(T5)는 catch & log하되 사용자 흐름은 막지 않는다
 */
export async function recordStepVisit(
  input: RecordStepVisitInput,
): Promise<Pick<RecordStepVisitOutput, 'denial' | 'pausedMessage'>> {
  const { responseId, nextStepId, visibleStepIndex, visibleStepTotal } = input;

  // 단일 UPDATE: WHERE 절에서 currentStepId !== nextStepId 조건으로 멱등성 보장
  // jsonb_set은 마지막 항목의 leftAt이 NULL일 때만 갱신, 그 후 || 로 새 항목 append.
  // visible step 진척은 step 이동과 함께 갱신 (동일 step no-op 시엔 미갱신 — 마지막 이동 시점 기준).
  const row = await db.transaction(async (tx) => {
    const response = await lockAndAssertResponseMutation(tx, {
      responseId,
      attemptId: input.attemptId,
      sessionId: input.sessionId,
    });
    if (!response) {
      throw new ORPCError('NOT_FOUND', { message: '응답을 찾을 수 없습니다.' });
    }
    await tx
      .update(surveyResponses)
      .set({
        currentStepId: nextStepId,
        visibleStepIndex: visibleStepIndex ?? null,
        visibleStepTotal: visibleStepTotal ?? null,
        lastActivityAt: new Date(),
        pageVisits: sql`(
        CASE
          WHEN jsonb_array_length(COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)) > 0
           AND (COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb) -> -1 ->> 'leftAt') IS NULL
          THEN jsonb_set(
                 COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb),
                 ARRAY[(jsonb_array_length(COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)) - 1)::text, 'leftAt'],
                 to_jsonb(now())
               )
          ELSE COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)
        END
      ) || jsonb_build_array(
        jsonb_build_object(
          'stepId', ${nextStepId}::text,
          'enteredAt', to_jsonb(now())
        )
      )`,
      })
      .where(
        and(
          eq(surveyResponses.id, responseId),
          // 동일 스텝이면 UPDATE 자체를 건너뛴다 (no-op idempotency)
          sql`COALESCE(${surveyResponses.currentStepId}, '') <> ${nextStepId}`,
          // 열린 응답(진행 중·이탈 — 중간 저장과 같은 술어)이고 지워지지 않은 행만 — 관리자가 지운 행이나 이미 끝난 행에
          // 늦게 온 페이지 이동이 페이지 기록·멈춘 쪽·활동 시각을 바꾸지 않게(이탈 판정·운영 현황이 흔들린다).
          inArray(surveyResponses.status, [...openResponseStatusValues]),
          isNull(surveyResponses.deletedAt),
        ),
      );
    return response;
  });

  // 중단 판정은 UPDATE 와 분리해 트랜잭션 밖에서 읽는다 — 기록은 중단 여부와 무관하게
  // 그대로 남기고(운영 콘솔 현황 유지), 판정만 호출자에게 실어 보낸다.
  // isTest 행은 flags 조회 자체를 skip 하고, flags 미조회(설문 삭제 등)는 fail-open —
  // assertSurveyNotPaused 와 동일한 규약이다. 판정 본체는 domain 이 진다.
  if (row.isTest) return { denial: null, pausedMessage: null };
  const flags = await getSurveyControlFlags(row.surveyId);
  const denial = flags ? ongoingResponseDenial(flags, { isTest: row.isTest }) : null;
  return { denial, pausedMessage: denial ? (flags?.pausedMessage ?? null) : null };
}

/**
 * Page Visibility 세그먼트 기록 (sendBeacon 대상).
 *
 * - hide: 마지막 visit의 leftAt이 NULL이면 now()로 닫는다. lastActivityAt은 건드리지 않는다
 *   (떠난 시점 기준으로 3h sweep 타이머가 돌도록).
 * - show: 마지막 visit이 닫혀 있으면(또는 빈 배열) currentStepId로 새 visit을 append.
 *   lastActivityAt을 갱신한다(복귀 = 활동).
 * - 둘 다 단일 UPDATE문 — 동시 hide/show 경합 시 PG 행 잠금으로 직렬화(lost update 방지).
 * - status='in_progress' + 미삭제 가드 — 공개 엔드포인트 IDOR 영향 제한 + 완료·삭제 후 늦은 beacon no-op.
 */
export async function recordVisibilitySegment(input: RecordVisibilitySegmentInput): Promise<void> {
  const { responseId, action } = input;

  await db.transaction(async (tx) => {
    await lockAndAssertResponseMutation(tx, {
      responseId,
      attemptId: input.attemptId,
      sessionId: input.sessionId,
    });

    if (action === 'hide') {
      await tx
        .update(surveyResponses)
        .set({
          pageVisits: sql`jsonb_set(
          COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb),
          ARRAY[(jsonb_array_length(COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)) - 1)::text, 'leftAt'],
          to_jsonb(now())
        )`,
        })
        .where(
          and(
            eq(surveyResponses.id, responseId),
            eq(surveyResponses.status, 'in_progress'),
            // 지운 행은 진행 중이어도 건드리지 않는다(관리자 삭제 뒤 늦게 온 이탈·복귀 신호).
            isNull(surveyResponses.deletedAt),
            sql`jsonb_array_length(COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)) > 0`,
            sql`(${surveyResponses.pageVisits} -> -1 ->> 'leftAt') IS NULL`,
          ),
        );
      return;
    }

    // action === 'show'
    await tx
      .update(surveyResponses)
      .set({
        lastActivityAt: new Date(),
        pageVisits: sql`COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object('stepId', ${surveyResponses.currentStepId}, 'enteredAt', to_jsonb(now()))
      )`,
      })
      .where(
        and(
          eq(surveyResponses.id, responseId),
          eq(surveyResponses.status, 'in_progress'),
          isNull(surveyResponses.deletedAt),
          sql`${surveyResponses.currentStepId} IS NOT NULL`,
          sql`(
          jsonb_array_length(COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)) = 0
          OR (${surveyResponses.pageVisits} -> -1 ->> 'leftAt') IS NOT NULL
        )`,
        ),
      );
  });
}

/**
 * 재개 진입 — 응답자가 다시 들어오면 이어 갈 열린 응답을 찾아 「열린 응답 이어가기」 한 순서
 * (`open-response-resume.ts` 의 `resumeOpenResponse`)에 넘긴다. 이 함수는 **어느 행을 찾는가**와 **진입점 정책**만 정한다.
 *
 * - 유효한 초대(테스트 대상자 · 실제 초대): 그 조사 대상의 미완료 · 미삭제 행 — 세션 키는 보지 않는다(초대 링크 소지 = 이어가기 권한)
 * - 그 밖(공개 링크 · 익명 테스트 링크 · 무효 초대의 폴백): 같은 (surveyId, sessionId) 의 미삭제 행 — 종결 포함
 *
 * 돌려주는 것: 이어 갈 응답 / null(첫 진입 — 호출자는 평소대로 createResponseWithFirstAnswer 흐름) /
 * 종결 상태 알림(세션만 — 호출자가 "이미 끝남" UX 처리). 중단이면 거부 오류를 던진다(테스트 행 · 테스트 대상자 면제).
 * 종결 상태 반환과 null 반환(첫 진입)은 중단 게이트 대상이 아니다 — 첫 진입은 create 경로가 별도로 게이트한다.
 */
export async function resumeOrCreateResponse(
  input: ResumeOrCreateResponseInput,
): Promise<ResumeOrCreateResponseOutput> {
  const { surveyId, sessionId, inviteToken, testToken } = input;

  if (inviteToken != null && testToken != null) {
    throw new SurveyNotAcceptingResponsesError('invalid_test_token');
  }

  // 중단 모드 게이트(스펙 5절)와 대상 버전에 쓰는 제어 플래그 — 진입부에서 1회만 조회해 어느 진입점이든 재사용한다.
  // isPaused=false 인 정상 케이스가 압도적으로 많으므로, 이 조회 자체가 추가 오버헤드지만 게이트 판정에 필수라
  // 트레이드오프로 감수한다.
  const flags = await getSurveyControlFlags(surveyId);
  const isTestSession = flags ? isValidTestToken(flags, testToken) : false;

  // 컨택 매칭 우선순위: 유효한 inviteToken 이 있으면 같은 컨택의 미완료 응답 우선 resume.
  // - 유효 토큰 + 미완료 행 존재 → 그 행 resume (sessionId 무시)
  // - 유효 토큰 + 미완료 행 없음 → null (호출자가 새 응답 생성)
  // - 무효 토큰 → silent fallback, 일반 sessionId 흐름 진행
  if (inviteToken) {
    const lookup = await findContactByInviteToken(surveyId, inviteToken);
    if (lookup.kind === 'invalid_test') {
      throw new SurveyNotAcceptingResponsesError('invalid_test_token');
    }
    // valid 외(invalid)는 null 로 fallback (anonymous sessionId 흐름으로 자연 처리).
    if (lookup.kind === 'valid') {
      const [existingByContact] = await db
        .select(RESUMABLE_ROW_COLUMNS)
        .from(surveyResponses)
        .where(
          and(
            eq(surveyResponses.contactTargetId, lookup.contactTargetId),
            eq(surveyResponses.isCompleted, false),
            // soft-delete 제외 — findActiveResponseByContact 와 동일 가드.
            // 관리자가 진행중 응답을 soft-delete 한 뒤 컨택이 재진입해도 삭제 행을 되살리지 않음.
            isNull(surveyResponses.deletedAt),
          ),
        )
        .limit(1);
      // 유효 토큰이지만 이어 갈 행이 없음(없거나 · 열림이 아님) → 새 응답 흐름
      if (!existingByContact) return null;
      return resumeOpenResponse({
        surveyId,
        row: existingByContact,
        flags,
        sessionIsTest: isTestSession,
        policy: lookup.isTest ? RESUME_POLICIES.testTarget : RESUME_POLICIES.invite,
      });
    }
    // 토큰 무효 → 일반 sessionId 흐름 fallback
  }

  const [existing] = await db
    .select(RESUMABLE_ROW_COLUMNS)
    .from(surveyResponses)
    .where(
      and(
        eq(surveyResponses.surveyId, surveyId),
        eq(surveyResponses.sessionId, sessionId),
        // soft-delete 제외 — 삭제된 응답을 sessionId 재진입으로 되살리지 않음.
        // (completed 등 종결 상태는 그대로 통과시켜야 하므로 isCompleted 필터는 두지 않음.)
        isNull(surveyResponses.deletedAt),
      ),
    )
    .limit(1);

  if (!existing) return null;
  return resumeOpenResponse({
    surveyId,
    row: existing,
    flags,
    sessionIsTest: isTestSession,
    policy: RESUME_POLICIES.session,
  });
}
