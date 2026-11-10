import 'server-only';

import { ORPCError } from '@orpc/server';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { type DbOrTx, db } from '@/db';
import { smsCampaigns, smsRecipients, smsSendBatches, smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { inngest } from '@/lib/inngest/client';
import { isUniqueViolation } from '@/lib/pg-error';
import { withSmsTestPrefix } from '@/lib/sms/message';
import { SMS_SEND_BLOCK_MESSAGE, type SmsSendBlockReason } from '@/lib/sms/send-availability';
import { maskPhoneNumber } from '@/lib/sms/send-number';
import { loadOperationsDataScope, lockWriteScope, testFlagForScope } from '@/server/data-scope';
import {
  loadContactFilterContext,
  resolveContactFilter,
} from '@/server/read-models/contact-filter-resolution';
import type { SmsCampaignFilterSnapshot } from '@/shared/contracts/sms';
import { SMS_CAMPAIGN_MAX_TARGETS } from '@/shared/contracts/sms-io';

import {
  type CreateSmsCampaignInput,
  type CreateSmsCampaignResult,
  type FetchSmsCandidateIdsInput,
  type FetchSmsCandidateIdsResult,
  type PreflightSmsCampaignInput,
  type PreflightSmsCampaignResult,
  SMS_CAMPAIGN_QUEUED_EVENT,
  type SmsCampaignBatchEventData,
} from '../domain/sms-campaign';
import { resolveSmsSendAvailability } from './gateway';
import { requireSmsLinkBaseUrl } from './link-base';
import { planSmsRecipients } from './recipient-plan';

/** 발송 가능 판정이 막았다 — 이유마다 문구가 정해져 있다. */
export class SmsSendBlockedError extends Error {
  readonly reason: SmsSendBlockReason;

  constructor(reason: SmsSendBlockReason) {
    super(SMS_SEND_BLOCK_MESSAGE[reason]);
    this.name = 'SmsSendBlockedError';
    this.reason = reason;
  }
}

/** 담당자가 고쳐서 다시 할 수 있는 입력 문제 — 문구를 그대로 보인다. */
export class SmsCampaignInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SmsCampaignInputError';
  }
}

/** 회차는 저장됐지만 발송 큐에 올리지 못했다 — 같은 요청으로 다시 하면 이어서 올린다. */
export class SmsCampaignQueueError extends Error {
  constructor() {
    super('문자 회차는 저장됐지만 발송을 시작하지 못했습니다. 잠시 뒤 다시 시도하세요.');
    this.name = 'SmsCampaignQueueError';
  }
}

const RECIPIENT_INSERT_CHUNK = 2_000;

/** 만들어진(또는 같은 요청으로 이미 만들어져 있던) 회차 — 단체 · 단건 만들기가 같이 쓴다. */
export interface CreatedCampaign extends CreateSmsCampaignResult {
  batchId: string | null;
  /** 아직 발송 잡이 집어 가지 않은 회차인가 — 큐에 (다시) 올려야 한다 */
  needsQueue: boolean;
}

/** 같은 만들기 요청으로 이미 만든 회차 — 있으면 그 결과를 그대로 돌려준다. */
export async function findCampaignByRequest(
  executor: DbOrTx,
  surveyId: string,
  requestId: string,
  selectedCount: number,
): Promise<CreatedCampaign | null> {
  const [existing] = await executor
    .select({
      id: smsCampaigns.id,
      recipientCount: smsCampaigns.recipientCount,
      simulated: smsCampaigns.simulated,
      status: smsCampaigns.status,
    })
    .from(smsCampaigns)
    .where(and(eq(smsCampaigns.surveyId, surveyId), eq(smsCampaigns.clientRequestId, requestId)))
    .limit(1);
  if (!existing) return null;
  const [batch] = await executor
    .select({ id: smsSendBatches.id })
    .from(smsSendBatches)
    .where(eq(smsSendBatches.campaignId, existing.id))
    .limit(1);
  return {
    campaignId: existing.id,
    recipientCount: existing.recipientCount,
    excludedCount: Math.max(0, selectedCount - existing.recipientCount),
    simulated: existing.simulated,
    batchId: batch?.id ?? null,
    needsQueue: existing.status === 'queued',
  };
}

/** 입력의 조건을 저장 모양으로 — 빠진 필드는 키째 싣지 않는다. */
function toFilterSnapshot(
  filter: CreateSmsCampaignInput['filterSnapshot'],
): SmsCampaignFilterSnapshot {
  if (!filter) return {};
  return {
    ...(filter.clauses ? { clauses: filter.clauses } : {}),
    ...(filter.headerClauses ? { headerClauses: filter.headerClauses } : {}),
    ...(filter.unrespondedOnly !== undefined ? { unrespondedOnly: filter.unrespondedOnly } : {}),
  };
}

/**
 * 고른 조건이 지금도 해석되는지 확인한다 — 해석되지 않는 조건(지워진 컨택원 등)을 버리면 화면이
 * 보여 준 명단보다 넓은 대상을 고른 셈이 된다. write 해석은 그런 조건을 거부한다.
 */
async function assertFilterResolves(
  surveyId: string,
  filterSnapshot: SmsCampaignFilterSnapshot,
): Promise<void> {
  const hasClauses =
    (filterSnapshot.clauses?.length ?? 0) > 0 || (filterSnapshot.headerClauses?.length ?? 0) > 0;
  if (!hasClauses) return;
  const scope = await loadOperationsDataScope(surveyId);
  const ctx = await loadContactFilterContext(surveyId, scope, { isGuest: false, surface: 'contacts' });
  await resolveContactFilter(ctx, filterSnapshot, { mode: 'write' });
}

const SCOPE_CHANGED_MESSAGE = '운영 모드가 변경되었습니다. 화면을 새로고침한 뒤 다시 시도하세요.';
const NO_RECIPIENT_MESSAGE =
  '발송할 수 있는 수신자가 없습니다. 고른 대상의 휴대폰 번호와 컨택 결과를 확인하세요.';

/** 보낼 템플릿 — 이 설문의 것이고 지워지지 않은 것만. */
export async function loadSendTemplate(executor: DbOrTx, surveyId: string, smsTemplateId: string) {
  const [template] = await executor
    .select({
      id: smsTemplates.id,
      title: smsTemplates.title,
      body: smsTemplates.body,
      buttonLabel: smsTemplates.buttonLabel,
    })
    .from(smsTemplates)
    .where(
      and(
        eq(smsTemplates.id, smsTemplateId),
        eq(smsTemplates.surveyId, surveyId),
        isNull(smsTemplates.deletedAt),
      ),
    )
    .limit(1);
  if (!template) throw new SmsCampaignInputError('선택한 문자 템플릿을 찾을 수 없습니다.');
  return template;
}

async function insertCampaign(
  input: CreateSmsCampaignInput,
  userId: string,
  uniqueTargetIds: string[],
): Promise<CreatedCampaign> {
  const linkBaseUrl = requireSmsLinkBaseUrl();
  const filterSnapshot = toFilterSnapshot(input.filterSnapshot);

  return db.transaction(async (tx) => {
    // a. 쓰기 파티션 잠금 — 테스트 모드 전환과 회차 만들기를 직렬화하고 클라이언트 값은 믿지 않는다.
    //    문자 표면은 게스트에게 닫혀 있어 isGuest 는 늘 false 다(procedure 가 먼저 거부한다).
    const locked = await lockWriteScope(tx, input.surveyId, false, { lock: 'share' });
    if (!locked) throw new SmsCampaignInputError('설문을 찾을 수 없습니다.');
    const { isTest } = locked;

    // b. 발송 가능 판정 — 연결 전 운영의 실 파티션은 여기서 막힌다.
    const availability = resolveSmsSendAvailability(isTest);
    if (availability.kind === 'blocked') throw new SmsSendBlockedError(availability.reason);
    const simulated = availability.kind === 'simulated';

    // c. 회차 번호 — 설문+파티션 advisory lock 이라 같은 설문의 회차 만들기가 한 줄로 선다.
    const runRows = await tx.execute<{ next_id: number }>(
      sql`SELECT next_sms_campaign_run_number(${input.surveyId}, ${isTest}, 'bulk') AS next_id`,
    );
    const runNumber = Number(runRows[0]?.next_id ?? 0);
    if (!runNumber) throw new Error('문자 회차 번호 발급에 실패했습니다.');

    // d. 같은 요청이 먼저 만든 회차가 있으면 그것을 돌려준다(버튼 연타 · 재시도). 번호 잠금을 쥔
    //    뒤라 먼저 온 요청은 이미 커밋돼 보인다.
    const existing = await findCampaignByRequest(
      tx,
      input.surveyId,
      input.requestId,
      uniqueTargetIds.length,
    );
    if (existing) return existing;

    // e. 템플릿 — 실제 · 테스트 회차가 같은 템플릿을 쓴다.
    const template = await loadSendTemplate(tx, input.surveyId, input.smsTemplateId);

    // f. 수신자 계획 — 누가 들어가고 누가 왜 빠지는가(컨택 결과 · 번호 판정 · 길이 한도). 발송 확인
    //    창의 사전 점검과 같은 함수다. 스코프 잠금을 쥔 트랜잭션으로 읽어 컬럼 설정(문자 발송 순서)이
    //    도중에 바뀌지 않는다.
    const plan = await planSmsRecipients(tx, {
      surveyId: input.surveyId,
      isTest,
      contactTargetIds: uniqueTargetIds,
      template,
      linkBaseUrl,
    });
    // g. 고른 대상이 이 설문 · 이 파티션의 것인가 — 화면을 연 뒤 모드가 바뀌었으면 강등하지 않는다.
    if (plan.notFoundCount > 0) throw new SmsCampaignInputError(SCOPE_CHANGED_MESSAGE);
    const sendable = plan.recipients;
    if (sendable.length === 0) throw new SmsCampaignInputError(NO_RECIPIENT_MESSAGE);

    // h. 회차 · 묶음 · 수신자 — 한 트랜잭션. 스냅샷은 필드를 하나씩 적는다(spread 금지).
    //    테스트 회차의 제목은 `[TEST]` 로 시작한다 — 목록 · 상세가 보이는 제목 스냅샷에도 붙여 둔다.
    //    수신자별 제목의 머리는 `buildSmsRecipientMessage` 가 붙인다(스냅샷의 머리와 겹치지 않는다).
    const titleSnapshot = withSmsTestPrefix(template.title, isTest);
    const [campaign] = await tx
      .insert(smsCampaigns)
      .values({
        surveyId: input.surveyId,
        smsTemplateId: template.id,
        runNumber,
        isTest,
        kind: 'bulk',
        clientRequestId: input.requestId,
        titleSnapshot,
        bodySnapshot: template.body,
        buttonLabelSnapshot: template.buttonLabel,
        senderNumberSnapshot: simulated ? '' : (process.env['SOLAPI_SENDER_NUMBER'] ?? ''),
        filterSnapshot,
        createdBy: userId,
        fallbackEnabled: input.fallbackEnabled ?? true,
        simulated,
        status: 'queued',
        recipientCount: sendable.length,
      })
      .returning({ id: smsCampaigns.id });
    if (!campaign) throw new Error('문자 회차 생성에 실패했습니다.');

    const [batch] = await tx
      .insert(smsSendBatches)
      .values({ campaignId: campaign.id, stage: 'created' })
      .returning({ id: smsSendBatches.id });
    if (!batch) throw new Error('발송 묶음 생성에 실패했습니다.');

    const recipientRows = sendable.map((recipient) => ({
      campaignId: campaign.id,
      batchId: batch.id,
      contactTargetId: recipient.contactTargetId,
      inviteTokenSnapshot: recipient.inviteToken,
      phoneCipher: encryptPii(recipient.number),
      phoneBlindIndex: blindIndex('mobile', recipient.number) || null,
      phoneMask: maskPhoneNumber(recipient.number),
      phoneColumnKey: recipient.columnKey,
      sentTitle: recipient.title,
      sentBody: recipient.body,
      status: 'queued' as const,
    }));
    for (let i = 0; i < recipientRows.length; i += RECIPIENT_INSERT_CHUNK) {
      await tx.insert(smsRecipients).values(recipientRows.slice(i, i + RECIPIENT_INSERT_CHUNK));
    }

    return {
      campaignId: campaign.id,
      recipientCount: sendable.length,
      excludedCount: uniqueTargetIds.length - sendable.length,
      simulated,
      batchId: batch.id,
      needsQueue: true,
    };
  });
}

/**
 * 커밋된 회차를 발송 큐에 올린다(`sms/campaign.queued`) — 단체 · 단건 만들기가 같이 쓴다.
 * 이미 발송 잡이 집어 간 회차(같은 요청의 재시도)는 다시 올리지 않는다. 올리지 못하면 회차는 「대기」로
 * 남고 `SmsCampaignQueueError` 를 낸다 — 같은 요청으로 다시 하면 이어서 올린다.
 */
export async function queueCreatedSmsCampaign(
  created: CreatedCampaign,
  surveyId: string,
): Promise<void> {
  if (!created.needsQueue || !created.batchId) return;
  const data: SmsCampaignBatchEventData = {
    campaignId: created.campaignId,
    surveyId,
    batchId: created.batchId,
  };
  try {
    await inngest.send({ name: SMS_CAMPAIGN_QUEUED_EVENT, data });
  } catch {
    throw new SmsCampaignQueueError();
  }
}

/**
 * 단체 문자 회차 만들기 + 발송 큐에 올리기.
 *
 * 한 트랜잭션에서 발송 가능 판정 → 수신자 계획(컨택 결과 · 번호 판정 · 길이 한도) → 회차 · 발송
 * 묶음 · 수신자(번호 암호문 · 보낸 본문 고정)를 쓰고, 커밋된 뒤 `sms/campaign.queued` 를 낸다. 같은 `requestId` 로 다시 오면 새 회차를
 * 만들지 않는다 — 앱의 확인(번호 잠금 아래)과 DB 유일 제약이 둘 다 막는다. 큐에 올리지 못한 회차는
 * 「대기」로 남고, 같은 요청으로 다시 하면 이어서 올린다(발송 잡은 다시 불려도 한 번만 보낸다).
 */
export async function createSmsCampaign(
  input: CreateSmsCampaignInput,
  userId: string,
): Promise<CreateSmsCampaignResult> {
  const uniqueTargetIds = Array.from(new Set(input.contactTargetIds));
  await assertFilterResolves(input.surveyId, toFilterSnapshot(input.filterSnapshot));

  let created: CreatedCampaign;
  try {
    created = await insertCampaign(input, userId, uniqueTargetIds);
  } catch (err) {
    // 동시에 들어온 같은 요청 — 유일 제약이 진 쪽을 막았다. 이긴 쪽 회차를 돌려준다.
    if (!isUniqueViolation(err)) throw err;
    const winner = await findCampaignByRequest(
      db,
      input.surveyId,
      input.requestId,
      uniqueTargetIds.length,
    );
    if (!winner) throw err;
    created = winner;
  }

  await queueCreatedSmsCampaign(created, input.surveyId);

  return {
    campaignId: created.campaignId,
    recipientCount: created.recipientCount,
    excludedCount: created.excludedCount,
    simulated: created.simulated,
  };
}

/**
 * 발송 확인 창의 사전 점검 — 지금 보내면 몇 명에게 나가고 몇 명이 왜 빠지는가. 아무것도 쓰지 않는다.
 *
 * 회차 만들기와 **같은 수신자 계획**(`planSmsRecipients`)을 부른다. 파티션은 콘솔이 보는 쪽이다 —
 * 문자 표면은 게스트에게 닫혀 있어 회차 만들기의 쓰기 파티션과 같다.
 */
export async function preflightSmsCampaign(
  input: PreflightSmsCampaignInput,
): Promise<PreflightSmsCampaignResult> {
  const uniqueTargetIds = Array.from(new Set(input.contactTargetIds));
  const linkBaseUrl = requireSmsLinkBaseUrl();
  const scope = await loadOperationsDataScope(input.surveyId);
  const template = await loadSendTemplate(db, input.surveyId, input.smsTemplateId);
  const plan = await planSmsRecipients(db, {
    surveyId: input.surveyId,
    isTest: testFlagForScope(scope),
    contactTargetIds: uniqueTargetIds,
    template,
    linkBaseUrl,
  });
  if (plan.notFoundCount > 0) throw new SmsCampaignInputError(SCOPE_CHANGED_MESSAGE);
  return {
    selectedCount: uniqueTargetIds.length,
    sendCount: plan.recipients.length,
    excluded: plan.excluded,
  };
}

/**
 * 마법사 「필터 결과 전체 선택」 — 지금 조건에 해당하는 조사 대상 id 전부.
 * 화면과 같은 컨텍스트 · 같은 해석을 쓰고, 해석되지 않는 조건은 거부한다(write 해석).
 */
export async function fetchSmsCandidateIds(
  input: FetchSmsCandidateIdsInput,
): Promise<FetchSmsCandidateIdsResult> {
  const { listSmsCandidateIds } = await import('./campaigns-read');
  const scope = await loadOperationsDataScope(input.surveyId);
  const ctx = await loadContactFilterContext(input.surveyId, scope, {
    isGuest: false,
    surface: 'contacts',
  });
  const filter = await resolveContactFilter(ctx, input.filter, { mode: 'write' });
  const ids = await listSmsCandidateIds({
    surveyId: input.surveyId,
    scope,
    filter,
    unrespondedOnly: input.filter.unrespondedOnly ?? false,
    limit: SMS_CAMPAIGN_MAX_TARGETS + 1,
  });
  if (ids.length > SMS_CAMPAIGN_MAX_TARGETS) {
    throw new ORPCError('BAD_REQUEST', {
      message: `조건에 해당하는 대상이 ${SMS_CAMPAIGN_MAX_TARGETS.toLocaleString('ko-KR')}명을 넘습니다. 한 문자 회차는 최대 ${SMS_CAMPAIGN_MAX_TARGETS.toLocaleString('ko-KR')}명 — 조건을 좁혀 주세요.`,
    });
  }
  return { ids, total: ids.length };
}
