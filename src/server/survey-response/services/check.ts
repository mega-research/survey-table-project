import { and, eq, isNull, isNotNull, or, sql } from 'drizzle-orm';

import { db } from '@/db';
import { surveyResponses, surveys } from '@/db/schema/surveys';
import { notDeletedResponse, notTestResponse } from '@/server/response-filters';
import { findContactByInviteToken } from '@/server/read-models/invite-lookup';
import type { CheckResult, ServerSignals } from '@/lib/duplicate-detection/types';

import { isInviteSpent } from '../domain/duplicate';

export async function checkTrackA(
  surveyId: string,
  inviteToken: string,
): Promise<CheckResult> {
  const lookup = await findContactByInviteToken(surveyId, inviteToken);
  // invalid = 토큰 자체가 없거나 형식 오류 → 무효 토큰 카드
  // 수신거부·부정 결과코드는 링크 응답을 막지 않는다 (invite-lookup 주석 참조).
  if (lookup.kind === 'invalid') {
    return { blocked: true, reason: 'invalid_token' };
  }
  if (lookup.kind === 'invalid_test') {
    return { blocked: true, reason: 'invalid_test_token' };
  }
  if (
    !lookup.isTest &&
    lookup.respondedAt &&
    isInviteSpent(await loadInviteMarkerResponses(surveyId, lookup.contactTargetId))
  ) {
    return { blocked: true, reason: 'token_already_used' };
  }
  return {
    blocked: false,
    contactTargetId: lookup.contactTargetId,
    ...(lookup.isTest ? { isTestTarget: true } : {}),
  };
}

/**
 * 완료 표식을 남겼을 수 있는 대상의 응답 행 — 휴지통에 간 것까지. 표식이 찍힌 대상만 읽으므로(재진입) 첫 진입에는 왕복이 늘지 않는다.
 * 정방향(`survey_responses.contact_target_id`)과 역방향(`contact_targets.response_id` — 옛 행은 이쪽만 있다)을 함께 본다.
 */
async function loadInviteMarkerResponses(surveyId: string, contactTargetId: string) {
  const rows = await db.query.surveyResponses.findMany({
    where: and(
      eq(surveyResponses.surveyId, surveyId),
      or(
        eq(surveyResponses.contactTargetId, contactTargetId),
        // 하위 조회는 별칭을 직접 쓴다 — 관계 질의(findMany)는 안쪽 열까지 바깥 표 별칭으로 고쳐 써서 열 객체를 넣으면 깨진다(실DB 로 확인).
        sql`${surveyResponses.id} IN (SELECT ct.response_id FROM contact_targets ct WHERE ct.id = ${contactTargetId} AND ct.survey_id = ${surveyId})`,
      ),
    ),
    columns: { status: true, deletedAt: true },
  });
  return rows.map((r) => ({ status: r.status, deleted: r.deletedAt != null }));
}

/**
 * 중복 응답 허용 설문인지 — 켜져 있으면 초대 토큰 없는 응답에 Track B 를 걸지 않는다.
 * 지금 설문 행에서 읽는 라이브 값이다. 설문이 없으면 false(종전대로 검사).
 */
export async function allowsMultipleResponses(surveyId: string): Promise<boolean> {
  const row = await db.query.surveys.findFirst({
    where: and(eq(surveys.id, surveyId), isNull(surveys.deletedAt)),
    columns: { allowMultipleResponses: true },
  });
  return row?.allowMultipleResponses === true;
}

export async function checkTrackB(params: {
  surveyId: string;
  signals: ServerSignals;
}): Promise<CheckResult> {
  const { surveyId, signals } = params;

  // 조건 1: deviceId 단독 일치 (둘 다 NULL 아님)
  const cond1 = signals.deviceId
    ? eq(surveyResponses.deviceId, signals.deviceId)
    : sql`false`;

  // signals.deviceId == null 이면 row 측 deviceId 무관 (sql`true`)
  // signals.deviceId 값이 있으면 row.deviceId가 NULL이거나 같은 값일 때만 매칭
  const deviceConstraint = signals.deviceId == null
    ? sql`true`
    : or(
        isNull(surveyResponses.deviceId),
        eq(surveyResponses.deviceId, signals.deviceId),
      );

  // 조건 2: fp + ip 둘 다 일치 + deviceConstraint
  const cond2 = and(
    signals.fpHash ? eq(surveyResponses.fpHash, signals.fpHash) : sql`false`,
    signals.ipHash ? eq(surveyResponses.ipHash, signals.ipHash) : sql`false`,
    deviceConstraint,
  );

  const existing = await db.query.surveyResponses.findFirst({
    where: and(
      eq(surveyResponses.surveyId, surveyId),
      notDeletedResponse,
      notTestResponse,
      isNotNull(surveyResponses.completedAt),
      or(cond1, cond2),
    ),
    columns: { id: true },
  });

  if (existing) {
    return { blocked: true, reason: 'device_already_responded' };
  }
  return { blocked: false };
}
