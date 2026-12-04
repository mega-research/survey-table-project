import { ORPCError } from '@orpc/server';
import { and, eq, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { contactTargets } from '@/db/schema/contacts';
import { type FieldworkShare, shareTargetCondition } from '@/server/fieldwork-share-scope';
import { latestResultUnsubscribedSql } from '@/lib/operations/contacts-filter-sql.server';
import { loadMailEmailOrder, resolveSendAddresses } from '@/server/read-models/send-address';
import {
  buildNegativeCodeExists,
  getResultCodeStatuses,
} from '@/server/read-models/result-code-statuses';

import type { CreateCampaignResult, SendSingleCampaignInput } from '../domain/mail-campaign';
import { createCampaign } from './campaigns';
import type { ActorAttribution } from '@/server/survey-access';
import { getMailTemplate } from './templates';

/**
 * 컨택 1명에게 템플릿 메일 발송 — kind='single' 캠페인 생성 후 기존 파이프라인 재사용.
 *
 * 가드는 createCampaign 내부(수신거부/이메일/부정 결과코드 제외)에도 있지만,
 * 단건은 "왜 안 되는지"를 사용자에게 정확히 알려야 하므로 여기서 선검증한다 (fail-closed).
 *
 * **담당 범위 밖 대상은 없는 대상과 같은 문구로 거부한다** (fieldwork-multi-company 티켓 05) — 첫 조회의
 * 조건이라 수신거부·연락금지·주소 같은 다음 사유는 범위 밖 대상에 대해 묻지도 않는다(그 사유가 대상의
 * 상태를 드러내므로).
 *
 * 거부는 코드 있는 ORPCError 로 던진다 — 일반 Error 는 oRPC 가 운영에서 'Internal server error' 로
 * 갈아 끼워 사유가 화면에 닿지 않고, Sentry 에는 장애로 쌓인다(2026-11-11 실제 발생).
 */
export async function sendSingleCampaign(
  input: SendSingleCampaignInput,
  creator: ActorAttribution,
  isExternal: boolean,
  /** 주체의 담당 범위(`resolveFieldworkShare`) — 외주 링크에 열린 표면이라 필수다. */
  share: FieldworkShare,
): Promise<CreateCampaignResult> {
  const [contact] = await db
    .select({
      id: contactTargets.id,
      surveyId: contactTargets.surveyId,
      isTest: contactTargets.isTest,
      unsubscribedAt: contactTargets.unsubscribedAt,
    })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.id, input.contactTargetId),
        eq(contactTargets.surveyId, input.surveyId),
        shareTargetCondition(share),
      ),
    )
    .limit(1);
  if (!contact) {
    throw new ORPCError('NOT_FOUND', { message: '조사 대상을 찾을 수 없습니다.' });
  }
  if (contact.unsubscribedAt) {
    throw new ORPCError('BAD_REQUEST', {
      message: '수신거부된 조사 대상에게는 메일을 보낼 수 없습니다.',
    });
  }

  // 최근 결과코드 수신거부 — status(negative) 무관하게 발송 금지 (수신거부 3축).
  const [resultUnsubscribed] = await db
    .select({ id: contactTargets.id })
    .from(contactTargets)
    .where(
      and(eq(contactTargets.id, input.contactTargetId), latestResultUnsubscribedSql),
    )
    .limit(1);
  if (resultUnsubscribed) {
    throw new ORPCError('BAD_REQUEST', {
      message: '수신거부 결과코드가 기록된 조사 대상에게는 메일을 보낼 수 없습니다.',
    });
  }

  const { negative: negativeCodes } = await getResultCodeStatuses(input.surveyId);
  const [negativeCodeContact] = await db
    .select({ id: contactTargets.id })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.id, input.contactTargetId),
        buildNegativeCodeExists(negativeCodes, sql`"contact_targets"."id"`),
      ),
    )
    .limit(1);
  if (negativeCodeContact) {
    throw new ORPCError('BAD_REQUEST', {
      message: '연락금지 결과코드가 기록된 조사 대상에게는 메일을 보낼 수 없습니다.',
    });
  }

  // 보낼 주소가 있는가 — 발송(createCampaign)과 같은 발송 주소 규칙. 단건은 반송을 보지 않는다
  // (관리자가 지목한 의도적 발송, 2026-08-13 결정).
  const emailOrder = await loadMailEmailOrder(contact.surveyId, contact.isTest);
  const address = (await resolveSendAddresses(db, [input.contactTargetId], emailOrder)).get(
    input.contactTargetId,
  );
  if (address?.kind !== 'send') {
    throw new ORPCError('BAD_REQUEST', { message: '이메일 정보가 없는 조사 대상입니다.' });
  }

  const template = await getMailTemplate(input.surveyId, input.mailTemplateId);
  if (!template) {
    throw new ORPCError('NOT_FOUND', { message: '선택한 메일 템플릿을 찾을 수 없습니다.' });
  }

  return createCampaign(
    {
      surveyId: input.surveyId,
      mailTemplateId: input.mailTemplateId,
      title: `단건: ${template.name}`,
      contactTargetIds: [input.contactTargetId],
      // 다음 순위로 보내기 — 단건 창의 체크박스 값. 없으면 createCampaign 이 켜짐으로 본다.
      ...(input.fallbackEnabled !== undefined ? { fallbackEnabled: input.fallbackEnabled } : {}),
    },
    creator,
    isExternal,
    // 위 사전 확인은 잠금 밖이다 — 캠페인 생성이 설문 행 잠금 아래에서 범위를 다시 본다.
    { kind: 'single', share },
  );
}
