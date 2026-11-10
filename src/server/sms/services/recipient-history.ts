import 'server-only';

import { and, desc, eq, sql } from 'drizzle-orm';

import { db } from '@/db';
import { contactTargets } from '@/db/schema/contacts';
import { smsCampaigns, smsRecipients } from '@/db/schema/sms';
import { type OperationsDataScope, targetScopeCondition } from '@/server/data-scope';

import type { SmsHistoryRow } from '../domain/sms-single';

/**
 * 조사 대상 한 명에게 나간 문자 기록 — 조사 대상 상세의 「문자 발송 현황」. 최신순.
 *
 * 단체 · 단건 · 대체 회차의 수신자 기록을 가리지 않고 싣는다. 메일 기록과는 따로 읽는다 — 표도 읽기도
 * 채널마다 한 벌이다(ADR-0037). 번호는 가린 표시와 열 키만 싣고 복호화하지 않는다. 보관기한이 지나
 * 파기된 번호는 표식 그대로 넘기고 화면이 `smsPhoneDisplay` 로 푼다.
 *
 * 파티션은 호출부가 넘긴 스코프로 가른다(콘솔이 보는 파티션). 회차의 파티션이 대상과 어긋난 행은
 * 싣지 않는다.
 */
export async function listSmsHistoryForTarget(
  contactTargetId: string,
  scope: OperationsDataScope,
): Promise<SmsHistoryRow[]> {
  return db
    .select({
      id: smsRecipients.id,
      campaignId: smsCampaigns.id,
      kind: smsCampaigns.kind,
      runNumber: smsCampaigns.runNumber,
      title: smsRecipients.sentTitle,
      simulated: smsCampaigns.simulated,
      phoneMask: smsRecipients.phoneMask,
      phoneColumnKey: smsRecipients.phoneColumnKey,
      status: smsRecipients.status,
      failureCategory: smsRecipients.failureCategory,
      deliveryChannel: smsRecipients.deliveryChannel,
      errorReason: smsRecipients.errorReason,
      sentAt: smsRecipients.sentAt,
      deliveredAt: smsRecipients.deliveredAt,
      failedAt: smsRecipients.failedAt,
      createdAt: smsRecipients.createdAt,
    })
    .from(smsRecipients)
    .innerJoin(smsCampaigns, eq(smsRecipients.campaignId, smsCampaigns.id))
    .innerJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
    .where(
      and(
        eq(smsRecipients.contactTargetId, contactTargetId),
        targetScopeCondition(scope),
        sql`${smsCampaigns.isTest} = ${contactTargets.isTest}`,
      ),
    )
    .orderBy(desc(smsRecipients.createdAt), desc(smsRecipients.id));
}
