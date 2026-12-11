import 'server-only';

import { ORPCError } from '@orpc/server';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { type DbOrTx, db } from '@/db';
import { smsCampaigns, smsRecipients, smsSendBatches, smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { inngest } from '@/lib/inngest/client';
import { isUniqueViolation } from '@/lib/pg-error';
import {
  SMS_SEND_BLOCK_MESSAGE,
  type SmsSendAvailability,
  type SmsSendBlockReason,
  smsSendBlockMessage,
} from '@/lib/sms/send-availability';
import { splitSmsLatestStatusHeader } from '@/lib/sms/latest-status-filter';
import { maskPhoneNumber } from '@/lib/sms/send-number';
import { loadOperationsDataScope, lockWriteScope, testFlagForScope } from '@/server/data-scope';
import {
  loadContactFilterContext,
  resolveContactFilter,
} from '@/server/read-models/contact-filter-resolution';
import type { SmsCampaignFilterSnapshot, SmsLatestStatus } from '@/shared/contracts/sms';
import { SMS_CAMPAIGN_MAX_TARGETS } from '@/shared/contracts/sms-io';

import {
  type CreateSmsCampaignInput,
  type CreateSmsCampaignResult,
  type FetchSmsCandidateIdsInput,
  type FetchSmsCandidateIdsResult,
  type PreflightSmsCampaignInput,
  type PreflightSmsCampaignResult,
  type ResendSmsCampaignInput,
  SMS_CAMPAIGN_QUEUED_EVENT,
  type SmsCampaignBatchEventData,
} from '../domain/sms-campaign';
import { requireSmsLinkBaseUrl } from './link-base';
import { SMS_NO_SENDER_MESSAGE, resolveSurveySmsSender } from './sender-numbers';
import { planSmsRecipients } from './recipient-plan';
import {
  type SmsSendAvailabilityDeps,
  type SmsSendFundsLookup,
  preloadSmsActiveSenders,
  preloadSmsSendFunds,
  resolveSmsSendAvailability,
  toSmsSendCheck,
} from './send-availability';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { InternalFailure } from '@/server/internal-failure';

/**
 * 발송 가능 판정이 막았다 — 이유마다 문구가 정해져 있다. 숫자가 드는 이유(한도 · 잔액)는
 * 판정이 만든 문구(「오늘은 N건까지」 · 「N원이 더 필요합니다」)를 같이 넘긴다.
 */
export class SmsSendBlockedError extends Error {
  readonly reason: SmsSendBlockReason;

  constructor(reason: SmsSendBlockReason, message: string = SMS_SEND_BLOCK_MESSAGE[reason]) {
    super(message);
    this.name = 'SmsSendBlockedError';
    this.reason = reason;
  }
}

/**
 * 판정이 보내도 된다고 했는가 — 아니면 `SmsSendBlockedError` 를 던진다. 회차 만들기 · 단건 · 다시
 * 보내기가 같이 쓴다. 통과하면 회차에 적을 것(가짜 표식 · 예상 비용)을 돌려준다.
 * 가짜 회차에는 비용을 적지 않는다.
 */
export function assertSmsSendAllowed(availability: SmsSendAvailability): {
  simulated: boolean;
  estimatedCost: number | null;
} {
  if (availability.kind === 'blocked') {
    throw new SmsSendBlockedError(availability.reason, smsSendBlockMessage(availability));
  }
  if (availability.kind === 'simulated') return { simulated: true, estimatedCost: null };
  return { simulated: false, estimatedCost: availability.quote?.estimatedCost ?? null };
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
 * 조건에서 「최근 문자」 머리글 조건을 떼어 읽는다(`lib/sms/latest-status-filter`) — 조사 대상 필터 해석이 아는
 * 열이 아니라 해석 앞에서 뗀다. 읽지 못한 값이 있으면 거부한다: 쓰기(전체 선택 · 발송)에서 버리면 화면이
 * 보여 준 명단보다 넓은 대상을 고른 셈이 된다(write 해석과 같은 규칙).
 */
function splitLatestSmsStatusFilter(filter: SmsCampaignFilterSnapshot): {
  contactFilter: SmsCampaignFilterSnapshot;
  latestSmsStatuses: SmsLatestStatus[] | null;
} {
  const split = splitSmsLatestStatusHeader(filter.headerClauses);
  if (split.unknownCount > 0) {
    throw new ORPCError('BAD_REQUEST', {
      message: '「최근 문자」 조건에 알 수 없는 값이 있습니다. 조건을 다시 걸어 주세요.',
    });
  }
  return {
    contactFilter: { ...filter, headerClauses: split.contactHeaderClauses },
    latestSmsStatuses: split.statuses,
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
  const { contactFilter } = splitLatestSmsStatusFilter(filterSnapshot);
  const hasClauses =
    (contactFilter.clauses?.length ?? 0) > 0 || (contactFilter.headerClauses?.length ?? 0) > 0;
  if (!hasClauses) return;
  const scope = await loadOperationsDataScope(surveyId);
  const ctx = await loadContactFilterContext(surveyId, scope, {
    isExternal: false,
    surface: 'contacts',
    // 문자는 내부 계정 전용이라 담당 범위가 없다(설문 전체).
    share: FIELDWORK_SHARE_ALL,
  });
  await resolveContactFilter(ctx, contactFilter, { mode: 'write' });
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

/** 새 단체 회차의 재료 — 마법사의 만들기와 「같은 대상으로 다시 보내기」가 같은 길로 만든다. */
interface BulkCampaignDraft {
  surveyId: string;
  requestId: string;
  /** 고른 조사 대상 id — 중복 없이 */
  targetIds: string[];
  filterSnapshot: SmsCampaignFilterSnapshot;
  fallbackEnabled: boolean;
  /** 보낼 글자 — 템플릿을 그때 읽거나, 이미 고정된 글자(다시 보내기 — 앞 회차의 스냅샷)를 쓴다 */
  template:
    | { kind: 'template'; smsTemplateId: string }
    | {
        kind: 'snapshot';
        smsTemplateId: string | null;
        title: string;
        body: string;
        buttonLabel: string;
      };
  /** 이 파티션의 회차여야 한다 — 다르면 운영 모드가 바뀐 것이라 거부한다(다시 보내기) */
  expectIsTest?: boolean;
}

async function insertCampaign(
  draft: BulkCampaignDraft,
  userId: string,
  funds: SmsSendFundsLookup,
  activeSenders: ReadonlySet<string> | null,
  deps: SmsSendAvailabilityDeps,
): Promise<CreatedCampaign> {
  const linkBaseUrl = requireSmsLinkBaseUrl();

  return db.transaction(async (tx) => {
    // a. 쓰기 파티션 잠금 — 테스트 모드 전환과 회차 만들기를 직렬화하고 클라이언트 값은 믿지 않는다.
    //    문자 표면은 내부 계정 전용이라(authed) 외부 주체 여부는 늘 false 다.
    const locked = await lockWriteScope(tx, draft.surveyId, false, { lock: 'share' });
    if (!locked) throw new SmsCampaignInputError('설문을 찾을 수 없습니다.');
    const { isTest } = locked;
    if (draft.expectIsTest !== undefined && draft.expectIsTest !== isTest) {
      throw new SmsCampaignInputError(SCOPE_CHANGED_MESSAGE);
    }

    // b. 회차 번호 — 설문+파티션 advisory lock 이라 같은 설문의 회차 만들기가 한 줄로 선다.
    const runRows = await tx.execute<{ next_id: number }>(
      sql`SELECT next_sms_campaign_run_number(${draft.surveyId}, ${isTest}, 'bulk') AS next_id`,
    );
    const runNumber = Number(runRows[0]?.next_id ?? 0);
    if (!runNumber) throw new InternalFailure('문자 회차 번호 발급에 실패했습니다.');

    // c. 같은 요청이 먼저 만든 회차가 있으면 그것을 돌려준다(버튼 연타 · 재시도). 번호 잠금을 쥔
    //    뒤라 먼저 온 요청은 이미 커밋돼 보인다. 발송 가능 판정보다 먼저 본다 — 이미 만든 회차를
    //    그사이 바뀐 사정(야간이 됨 · 한도가 줄어듦)으로 막지 않는다.
    const existing = await findCampaignByRequest(
      tx,
      draft.surveyId,
      draft.requestId,
      draft.targetIds.length,
    );
    if (existing) return existing;

    // d. 발송 가능 판정(인원 모름) — 연결 전 운영의 실 파티션 · 보관기한 지남 · 야간은 번호를 읽기
    //    전에 여기서 막힌다.
    assertSmsSendAllowed(
      await resolveSmsSendAvailability(
        tx,
        { surveyId: draft.surveyId, isTest, recipientCount: null, funds: null },
        deps,
      ),
    );

    // e. 보낼 글자 — 실제 · 테스트 회차가 같은 템플릿을 쓴다.
    const template =
      draft.template.kind === 'template'
        ? await loadSendTemplate(tx, draft.surveyId, draft.template.smsTemplateId)
        : {
            id: draft.template.smsTemplateId,
            title: draft.template.title,
            body: draft.template.body,
            buttonLabel: draft.template.buttonLabel,
          };

    // f. 수신자 계획 — 누가 들어가고 누가 왜 빠지는가(컨택 결과 · 번호 판정 · 길이 한도). 발송 확인
    //    창의 사전 점검과 같은 함수다. 스코프 잠금을 쥔 트랜잭션으로 읽어 컬럼 설정(문자 발송 순서)이
    //    도중에 바뀌지 않는다.
    const plan = await planSmsRecipients(tx, {
      surveyId: draft.surveyId,
      isTest,
      contactTargetIds: draft.targetIds,
      template,
      linkBaseUrl,
    });
    // g. 고른 대상이 이 설문 · 이 파티션의 것인가 — 화면을 연 뒤 모드가 바뀌었으면 강등하지 않는다.
    if (plan.notFoundCount > 0) throw new SmsCampaignInputError(SCOPE_CHANGED_MESSAGE);
    const sendable = plan.recipients;
    if (sendable.length === 0) throw new SmsCampaignInputError(NO_RECIPIENT_MESSAGE);

    // h. 발송 가능 판정(실제로 나갈 인원) — 오늘 남은 한도 · 잔액. 한도 · 잔액 · 단가는 트랜잭션을
    //    열기 전에 읽어 온 값이다(잠금을 쥔 채 서비스를 기다리지 않는다). 넘으면 아무것도 쓰지 않고
    //    막는다 — 나눠 보내지 않는다.
    const { simulated, estimatedCost } = assertSmsSendAllowed(
      await resolveSmsSendAvailability(
        tx,
        { surveyId: draft.surveyId, isTest, recipientCount: sendable.length, funds },
        deps,
      ),
    );

    // h2. 발신번호 — 설문의 지금 팀의 번호 → 대표 발신번호. 발송 가능 판정이 먼저 막는다(그 사유가 먼저 보인다).
    //     솔라피 ACTIVE 목록은 트랜잭션 전에 읽어 온 값이다. 가짜 발송도 판정은 한다(실제와 같은 흐름).
    const sender = await resolveSurveySmsSender(tx, draft.surveyId, activeSenders);
    if (sender.kind === 'blocked') throw new SmsCampaignInputError(SMS_NO_SENDER_MESSAGE);

    // i. 회차 · 묶음 · 수신자 — 한 트랜잭션. 스냅샷은 필드를 하나씩 적는다(spread 금지).
    const titleSnapshot = template.title;
    const [campaign] = await tx
      .insert(smsCampaigns)
      .values({
        surveyId: draft.surveyId,
        smsTemplateId: template.id,
        runNumber,
        isTest,
        kind: 'bulk',
        clientRequestId: draft.requestId,
        titleSnapshot,
        bodySnapshot: template.body,
        buttonLabelSnapshot: template.buttonLabel,
        senderNumberSnapshot: simulated ? '' : sender.number,
        filterSnapshot: draft.filterSnapshot,
        createdBy: userId,
        fallbackEnabled: draft.fallbackEnabled,
        simulated,
        status: 'queued',
        recipientCount: sendable.length,
        // 예상 비용 = 발송 직전 인원 × 단가. 가짜 회차는 비용이 없다(NULL).
        estimatedCost,
      })
      .returning({ id: smsCampaigns.id });
    if (!campaign) throw new InternalFailure('문자 회차 생성에 실패했습니다.');

    const [batch] = await tx
      .insert(smsSendBatches)
      .values({ campaignId: campaign.id, stage: 'created' })
      .returning({ id: smsSendBatches.id });
    if (!batch) throw new InternalFailure('발송 묶음 생성에 실패했습니다.');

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
      excludedCount: draft.targetIds.length - sendable.length,
      simulated,
      batchId: batch.id,
      needsQueue: true,
    };
  });
}

/** 회차를 만들고(동시에 들어온 같은 요청은 이긴 쪽 회차로) 발송 큐에 올린다. */
async function createBulkCampaign(
  draft: BulkCampaignDraft,
  userId: string,
  deps: SmsSendAvailabilityDeps,
): Promise<CreateSmsCampaignResult> {
  // 판정 시각은 한 번 정해 끝까지 쓴다 — 야간 경계를 걸친 요청이 앞뒤 판정에서 갈리지 않는다.
  const at: SmsSendAvailabilityDeps = { ...deps, now: deps.now ?? new Date() };
  // 한도 · 잔액 · 단가는 트랜잭션 밖에서 읽는다 — 외부 호출을 잠금 아래에 두지 않는다.
  const funds = await preloadSmsSendFunds(at);
  // 솔라피에서 쓸 수 있는 발신번호도 같은 자리에서 — 조회 실패면 null(저장된 번호를 확인 없이 쓴다).
  const activeSenders = await preloadSmsActiveSenders(at);

  let created: CreatedCampaign;
  try {
    created = await insertCampaign(draft, userId, funds, activeSenders, at);
  } catch (err) {
    // 동시에 들어온 같은 요청 — 유일 제약이 진 쪽을 막았다. 이긴 쪽 회차를 돌려준다.
    if (!isUniqueViolation(err)) throw err;
    const winner = await findCampaignByRequest(
      db,
      draft.surveyId,
      draft.requestId,
      draft.targetIds.length,
    );
    if (!winner) throw err;
    created = winner;
  }

  await queueCreatedSmsCampaign(created, draft.surveyId);

  return {
    campaignId: created.campaignId,
    recipientCount: created.recipientCount,
    excludedCount: created.excludedCount,
    simulated: created.simulated,
  };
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
 * 한 트랜잭션에서 발송 가능 판정(연결 · 보관기한 · 야간 → 수신자 계획 뒤 한도 · 잔액) → 수신자 계획
 * (컨택 결과 · 번호 판정 · 길이 한도) → 회차(예상 비용) · 발송 묶음 · 수신자(번호 암호문 · 보낸 본문
 * 고정)를 쓰고, 커밋된 뒤 `sms/campaign.queued` 를 낸다. 같은 `requestId` 로 다시 오면 새 회차를
 * 만들지 않는다 — 앱의 확인(번호 잠금 아래)과 DB 유일 제약이 둘 다 막는다. 큐에 올리지 못한 회차는
 * 「대기」로 남고, 같은 요청으로 다시 하면 이어서 올린다(발송 잡은 다시 불려도 한 번만 보낸다).
 */
export async function createSmsCampaign(
  input: CreateSmsCampaignInput,
  userId: string,
  deps: SmsSendAvailabilityDeps = {},
): Promise<CreateSmsCampaignResult> {
  const filterSnapshot = toFilterSnapshot(input.filterSnapshot);
  await assertFilterResolves(input.surveyId, filterSnapshot);
  return createBulkCampaign(
    {
      surveyId: input.surveyId,
      requestId: input.requestId,
      targetIds: Array.from(new Set(input.contactTargetIds)),
      filterSnapshot,
      fallbackEnabled: input.fallbackEnabled ?? true,
      template: { kind: 'template', smsTemplateId: input.smsTemplateId },
    },
    userId,
    deps,
  );
}

const NOT_RESENDABLE_MESSAGE =
  '다시 보낼 수 있는 문자 회차가 아닙니다. 접수 실패한 단체 문자 회차만 다시 보낼 수 있습니다.';
const NO_RESEND_TARGET_MESSAGE = '다시 보낼 조사 대상이 남아 있지 않습니다.';

/**
 * 접수 실패한 회차의 「같은 대상으로 다시 보내기」 — 같은 대상 · 같은 글자로 **새 단체 회차**를 만든다.
 *
 * 접수 실패한 회차는 그대로 남고(수신자 전원 「우리 쪽 문제」 실패), 새 회차가 마법사의 만들기와 같은
 * 길을 처음부터 다시 탄다 — 발송 가능 판정(야간 · 한도 · 잔액) · 수신자 계획(그사이 수신거부 번호가
 * 됐거나 컨택 결과가 바뀐 대상은 빠진다) · 번호 판정. 글자는 템플릿이 아니라 접수 실패한 회차의
 * 스냅샷이다(그사이 템플릿을 고쳤어도 보내려던 글자가 나간다). 조사 대상이 지워진 수신자는 빠진다.
 * 「다음 순위로 보내기」 스위치 · 대상을 고른 조건도 물려받는다.
 *
 * 같은 `requestId` 로 다시 오면 새 회차를 또 만들지 않는다(회차 만들기와 같은 장치).
 */
export async function resendSmsCampaign(
  input: ResendSmsCampaignInput,
  userId: string,
  deps: SmsSendAvailabilityDeps = {},
): Promise<CreateSmsCampaignResult> {
  const [source] = await db
    .select({
      id: smsCampaigns.id,
      isTest: smsCampaigns.isTest,
      kind: smsCampaigns.kind,
      status: smsCampaigns.status,
      smsTemplateId: smsCampaigns.smsTemplateId,
      titleSnapshot: smsCampaigns.titleSnapshot,
      bodySnapshot: smsCampaigns.bodySnapshot,
      buttonLabelSnapshot: smsCampaigns.buttonLabelSnapshot,
      filterSnapshot: smsCampaigns.filterSnapshot,
      fallbackEnabled: smsCampaigns.fallbackEnabled,
    })
    .from(smsCampaigns)
    .where(and(eq(smsCampaigns.id, input.campaignId), eq(smsCampaigns.surveyId, input.surveyId)))
    .limit(1);
  if (!source || source.kind !== 'bulk' || source.status !== 'rejected') {
    throw new SmsCampaignInputError(NOT_RESENDABLE_MESSAGE);
  }

  const recipients = await db
    .select({ contactTargetId: smsRecipients.contactTargetId })
    .from(smsRecipients)
    .where(eq(smsRecipients.campaignId, source.id));
  const targetIds = recipients
    .map((r) => r.contactTargetId)
    .filter((id): id is string => id !== null);
  if (targetIds.length === 0) throw new SmsCampaignInputError(NO_RESEND_TARGET_MESSAGE);

  return createBulkCampaign(
    {
      surveyId: input.surveyId,
      requestId: input.requestId,
      targetIds: Array.from(new Set(targetIds)),
      filterSnapshot: source.filterSnapshot,
      fallbackEnabled: source.fallbackEnabled,
      template: {
        kind: 'snapshot',
        smsTemplateId: source.smsTemplateId,
        title: source.titleSnapshot,
        body: source.bodySnapshot,
        buttonLabel: source.buttonLabelSnapshot,
      },
      expectIsTest: source.isTest,
    },
    userId,
    deps,
  );
}

/**
 * 발송 확인 창의 사전 점검 — 지금 보내면 몇 명에게 나가고 몇 명이 왜 빠지는가. 아무것도 쓰지 않는다.
 *
 * 회차 만들기와 **같은 수신자 계획**(`planSmsRecipients`) · **같은 발송 가능 판정**을 부른다 —
 * 실제로 나갈 인원으로 예상 비용 · 잔액 · 오늘 남은 한도와 막힘(야간 · 한도 · 잔액)을 같이 돌려준다.
 * 파티션은 콘솔이 보는 쪽이다 — 문자 표면은 게스트에게 닫혀 있어 회차 만들기의 쓰기 파티션과 같다.
 */
export async function preflightSmsCampaign(
  input: PreflightSmsCampaignInput,
  deps: SmsSendAvailabilityDeps = {},
): Promise<PreflightSmsCampaignResult> {
  const uniqueTargetIds = Array.from(new Set(input.contactTargetIds));
  const linkBaseUrl = requireSmsLinkBaseUrl();
  const scope = await loadOperationsDataScope(input.surveyId);
  const isTest = testFlagForScope(scope);
  const template = await loadSendTemplate(db, input.surveyId, input.smsTemplateId);
  const plan = await planSmsRecipients(db, {
    surveyId: input.surveyId,
    isTest,
    contactTargetIds: uniqueTargetIds,
    template,
    linkBaseUrl,
  });
  if (plan.notFoundCount > 0) throw new SmsCampaignInputError(SCOPE_CHANGED_MESSAGE);
  // 발송 가능 판정 — 회차 만들기와 같은 함수, 같은 인원(실제로 나갈 수). 막혀도 점검은 실패하지
  // 않는다: 확인 창이 막힌 이유와 숫자를 보여야 한다.
  const availability = await resolveSmsSendAvailability(
    db,
    { surveyId: input.surveyId, isTest, recipientCount: plan.recipients.length },
    deps,
  );
  // 어느 번호로 나가는가 — 회차 만들기와 같은 판정. 막혀도 점검은 실패하지 않는다(창이 막힘을 보인다).
  const sender = await resolveSurveySmsSender(db, input.surveyId, await preloadSmsActiveSenders(deps));
  return {
    selectedCount: uniqueTargetIds.length,
    sendCount: plan.recipients.length,
    excluded: plan.excluded,
    isTest,
    send: toSmsSendCheck(availability),
    sender,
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
  const { contactFilter, latestSmsStatuses } = splitLatestSmsStatusFilter(toFilterSnapshot(input.filter));
  const scope = await loadOperationsDataScope(input.surveyId);
  const ctx = await loadContactFilterContext(input.surveyId, scope, {
    isExternal: false,
    surface: 'contacts',
    share: FIELDWORK_SHARE_ALL,
  });
  const filter = await resolveContactFilter(ctx, contactFilter, { mode: 'write' });
  const ids = await listSmsCandidateIds({
    surveyId: input.surveyId,
    scope,
    filter,
    unrespondedOnly: input.filter.unrespondedOnly ?? false,
    latestSmsStatuses,
    limit: SMS_CAMPAIGN_MAX_TARGETS + 1,
  });
  if (ids.length > SMS_CAMPAIGN_MAX_TARGETS) {
    throw new ORPCError('BAD_REQUEST', {
      message: `조건에 해당하는 대상이 ${SMS_CAMPAIGN_MAX_TARGETS.toLocaleString('ko-KR')}명을 넘습니다. 한 문자 회차는 최대 ${SMS_CAMPAIGN_MAX_TARGETS.toLocaleString('ko-KR')}명 — 조건을 좁혀 주세요.`,
    });
  }
  return { ids, total: ids.length };
}
