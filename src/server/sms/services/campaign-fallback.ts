import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import 'server-only';

import { type DbTransaction, db } from '@/db';
import { contactTargets } from '@/db/schema/contacts';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { inngest } from '@/lib/inngest/client';
import { logger } from '@/lib/logger';
import { latestResultUnsubscribedSql } from '@/lib/operations/contacts-filter-sql.server';
import { retryOnTxConflict } from '@/lib/pg-error';
import { type SmsFallbackGate, decideSmsFallbackGate } from '@/lib/sms/fallback-gate';
import { pickFallbackNumber } from '@/lib/sms/fallback-number';
import { isSmsMessageTooLong } from '@/lib/sms/send-exclusion';
import { maskPhoneNumber } from '@/lib/sms/send-number';
import {
  buildNegativeCodeExists,
  getResultCodeStatuses,
} from '@/server/read-models/result-code-statuses';
import {
  decryptSendNumberCells,
  loadSendNumberMaterials,
  selectMobilePiiRows,
} from '@/server/read-models/sms-send-number';

import { SMS_CAMPAIGN_QUEUED_EVENT, type SmsCampaignBatchEventData } from '../domain/sms-campaign';
import { requireSmsLinkBaseUrl } from './link-base';
import { buildSmsRecipientMessage } from './recipient-message';
import { resolveSmsSendAvailability } from './send-availability';
import { InternalFailure } from '@/server/internal-failure';

/**
 * 다음 순위로 보내기(대체 발송) — 없는 번호로 확정된 수신자에게 문자 발송 순서의 다음 휴대폰 번호로
 * 한 통을 더 보낸다. 메일의 `server/mail/services/campaign-fallback` 과 같은 모양이다.
 *
 * 원래 회차(부모) 아래 `kind='fallback'` 회차를 하나 붙이고(없으면 만든다 — 부모의 발송 스냅샷 ·
 * 「다음 순위로 보내기」 · 가짜 발송 표식을 물려받는다) 그 회차의 수신자로 넣은 뒤, **요청 한 번마다
 * 발송 묶음 하나**를 만들어 `sms/campaign.queued` 를 낸다. 발송 · 결과 · 건수는 기존 장치를 그대로 탄다.
 * 대체 발송이 또 없는 번호가 되면 그 대체 회차의 자식 대체 회차로 이어진다(3순위 …) — 수신자 한 줄 =
 * (회차, 조사 대상) 유일 제약이라 같은 회차에는 쌓지 않는다.
 *
 * **부르는 자리는 조회 결과를 반영한 뒤뿐이다**(`campaign-reconcile`). 웹훅은 본문 서명이 없는 공유
 * 토큰이라, 웹훅만으로 정해진 「없는 번호」에는 처리 대기 표식(`fallback_pending_at`)만 남기고 문자를
 * 내지 않는다. 재조정(가짜 회차는 발송 잡의 조회, 그 밖에는 재조정 잡 · 스위퍼)의 조회가 같은 결과를
 * 확인하면 그때 이 함수를 부른다. 웹훅 처리에서 이 함수를 부르지 말 것.
 *
 * 보내지 않는 경우(표식은 지운다): 회차의 스위치가 꺼졌다 · 회차가 취소됐다 · 그사이 응답을 마쳤다 ·
 * 컨택 결과가 수신거부이거나 부정적 결과다 · 조사 대상이 지워졌다 · 번호가 파기됐다 · 다음 번호가 없다
 * (다음 순위 열이 없다 · 사슬에서 이미 보낸 번호 · 같은 번호 · 수신거부 번호 · 이 설문의 없는 번호) ·
 * 치환한 글자가 한도를 넘는다 · 발송 가능 판정이 「하지 않음」.
 * 보류하는 경우(표식을 남긴다 — 스위퍼가 다시 본다): 발송 가능 판정이 「보류」.
 *
 * 메일 수신거부(조사 대상 단위)는 보지 않는다 — 채널마다 따로다. 문자 수신거부 번호는 번호 판정의
 * 재료로 빠진다.
 *
 * 같은 수신자로 여러 번 불려도 한 번만 처리된다 — 표식이 없으면 아무것도 하지 않고, 대체 회차의
 * 유일 제약(회차, 조사 대상)이 두 줄을 받지 않는다. 도중에 실패하면 트랜잭션째 되돌려져 표식이 남는다.
 *
 * 잠금 순서: 부모 회차(`FOR UPDATE`) → 출처 수신자(`FOR UPDATE`, id 순) → 대체 회차(`FOR UPDATE`).
 * 전이(`recipient-transition`)의 회차 → 수신자와 같은 방향이고, 자식 회차를 쥔 채 부모 회차를 잡는
 * 길은 없다. 부모 회차 잠금이 같은 부모의 대체 회차를 동시에 둘 만들지 않게 한다(부분 유일 인덱스가
 * 한 번 더 막는다).
 *
 * 로그에는 회차 · 수신자 · 묶음 id 와 건수만 싣는다 — 번호 · 본문 · 링크는 싣지 않는다.
 */

/** 대체 발송 사슬을 거슬러 올라가는 깊이 상한 — 휴대폰 열 수보다 넉넉하게. */
const MAX_CHAIN_DEPTH = 20;

export interface SmsFallbackRequestResult {
  /** 대체 회차에 넣은 수신자 수 */
  queued: number;
  /** 보류한 수신자 수 — 표식이 남아 있다 */
  held: number;
  /** 보내지 않기로 한 수신자 수 — 표식을 지웠다 */
  dropped: number;
  /** 이번 요청이 만든 발송 묶음 */
  batchIds: string[];
}

interface GroupOutcome {
  queued: number;
  held: number;
  dropped: number;
  event: SmsCampaignBatchEventData | null;
}

const NOTHING: GroupOutcome = { queued: 0, held: 0, dropped: 0, event: null };

/**
 * 대체 발송을 지금 내는가 — **발송 가능 판정을 부르는 자리는 여기 하나다.**
 * 판정 자체(연결 · 야간 · 하루 한도 · 잔액 …)는 `resolveSmsSendAvailability` 가 하고, 그 결과를
 * 대체 발송의 말(낸다 · 보류 · 하지 않음)로 옮기는 것은 `lib/sms/fallback-gate` 다.
 * `count` 는 이번에 내려는 인원이다 — 인원을 보는 판정(하루 한도 · 잔액)이 생기면 여기서 넘긴다.
 */
export async function resolveSmsFallbackGate(parent: {
  surveyId: string;
  isTest: boolean;
  simulated: boolean;
  count: number;
}): Promise<SmsFallbackGate> {
  // 가짜 회차의 대체 발송도 판정을 거친다 — 가짜 발송기로만 돌아 야간 · 한도 · 잔액은 보지 않지만
  // (판정이 `simulated` 를 낸다), 보관기한이 지난 설문이면 하지 않는다.
  return decideSmsFallbackGate({
    parentSimulated: parent.simulated,
    availability: await resolveSmsSendAvailability(db, {
      surveyId: parent.surveyId,
      isTest: parent.isTest,
      recipientCount: parent.count,
      purpose: 'fallback',
      inheritedSimulated: parent.simulated,
    }),
  });
}

type FallbackSource = {
  id: string;
  contactTargetId: string | null;
  status: string;
  failureCategory: string | null;
  phoneBlindIndex: string | null;
  phoneColumnKey: string;
  sourceRecipientId: string | null;
};

interface PlannedFallback {
  sourceRecipientId: string;
  contactTargetId: string;
  inviteToken: string;
  number: string;
  columnKey: string;
  title: string;
  body: string;
}

/** 사슬에서 이미 보낸 번호의 blind index — 출처 수신자와 그 조상들. */
async function loadChainBlindIndexes(
  tx: DbTransaction,
  source: FallbackSource,
): Promise<Set<string>> {
  const tried = new Set<string>();
  if (source.phoneBlindIndex) tried.add(source.phoneBlindIndex);
  let ancestorId = source.sourceRecipientId;
  for (let depth = 0; ancestorId && depth < MAX_CHAIN_DEPTH; depth += 1) {
    const [ancestor] = await tx
      .select({
        phoneBlindIndex: smsRecipients.phoneBlindIndex,
        sourceRecipientId: smsRecipients.sourceRecipientId,
      })
      .from(smsRecipients)
      .where(eq(smsRecipients.id, ancestorId));
    if (!ancestor) break;
    if (ancestor.phoneBlindIndex) tried.add(ancestor.phoneBlindIndex);
    ancestorId = ancestor.sourceRecipientId;
  }
  return tried;
}

/** 누구에게 어느 번호로 한 통 더 보내는가 — 보내지 않는 출처는 결과에 없다. */
async function planFallbackRecipients(
  tx: DbTransaction,
  parent: typeof smsCampaigns.$inferSelect,
  sources: readonly FallbackSource[],
): Promise<PlannedFallback[]> {
  if (parent.status === 'cancelled') return [];
  // 다음 순위로 보내기를 끈 회차 — 전이가 표식을 남기지 않으므로 보통 여기까지 오지 않는다.
  if (!parent.fallbackEnabled) return [];

  // 없는 번호로 끝난 수신자만. 번호가 파기됐으면(blind index 없음) 「같은 번호」를 가릴 수 없어 보내지 않는다.
  const eligible = sources.filter(
    (s): s is FallbackSource & { contactTargetId: string } =>
      s.status === 'failed' &&
      s.failureCategory === 'dead_number' &&
      s.contactTargetId !== null &&
      s.phoneBlindIndex !== null,
  );
  if (eligible.length === 0) return [];

  const linkBaseUrl = requireSmsLinkBaseUrl();
  // 응답을 끝낸 대상 · 컨택 결과가 수신거부이거나 부정적 결과인 대상은 뺀다(메일 대체 발송과 같은 조건).
  const { negative: negativeCodes } = await getResultCodeStatuses(parent.surveyId);
  const contacts = await tx
    .select({
      id: contactTargets.id,
      attrs: contactTargets.attrs,
      inviteCode: contactTargets.inviteCode,
      inviteToken: contactTargets.inviteToken,
      respondedAt: contactTargets.respondedAt,
      contactRefused: sql<boolean>`(${latestResultUnsubscribedSql})`.as('contact_refused'),
      negativeCode: sql<boolean>`${buildNegativeCodeExists(
        negativeCodes,
        sql`"contact_targets"."id"`,
      )}`.as('negative_code'),
    })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.surveyId, parent.surveyId),
        eq(contactTargets.isTest, parent.isTest),
        inArray(
          contactTargets.id,
          eligible.map((s) => s.contactTargetId),
        ),
      ),
    );
  const sendable = new Map(
    contacts
      .filter((c) => c.respondedAt === null && !c.contactRefused && !c.negativeCode)
      .map((c) => [c.id, c]),
  );
  if (sendable.size === 0) return [];

  // 다음 번호 — 단체 발송과 같은 순서 · 같은 후보 칸 · 같은 재료(수신거부 번호 · 이 설문의 없는 번호).
  // 방금 없는 번호가 된 출처의 번호도 이미 커밋돼 있어 재료에 들어 있다.
  const materials = await loadSendNumberMaterials(tx, parent.surveyId, parent.isTest);
  const cells = decryptSendNumberCells(
    await selectMobilePiiRows(tx, [...sendable.keys()], materials.order),
  );

  const planned: PlannedFallback[] = [];
  for (const source of eligible) {
    const contact = sendable.get(source.contactTargetId);
    if (!contact) continue;
    const tried = await loadChainBlindIndexes(tx, source);
    const next = pickFallbackNumber({
      cells: cells.get(contact.id) ?? [],
      usedColumnKey: source.phoneColumnKey,
      isTried: (number) => tried.has(blindIndex('mobile', number)),
      exclusions: materials.exclusions,
    });
    if (!next) continue;
    // 글자는 부모 회차의 스냅샷으로 다시 만든다 — 단체 발송과 같은 한도로 잰다.
    const message = buildSmsRecipientMessage({
      titleSnapshot: parent.titleSnapshot,
      bodySnapshot: parent.bodySnapshot,
      buttonLabelSnapshot: parent.buttonLabelSnapshot,
      attrs: contact.attrs,
      inviteCode: contact.inviteCode,
      linkBaseUrl,
      isTest: parent.isTest,
    });
    if (isSmsMessageTooLong(message)) continue;
    planned.push({
      sourceRecipientId: source.id,
      contactTargetId: contact.id,
      inviteToken: contact.inviteToken,
      number: next.number,
      columnKey: next.columnKey,
      title: message.title,
      body: message.body,
    });
  }
  return planned;
}

/** 부모의 대체 회차(없으면 만든다)에 수신자를 넣고 발송 묶음 하나를 만든다. 넣은 것이 없으면 null. */
async function insertFallbackBatch(
  tx: DbTransaction,
  parent: typeof smsCampaigns.$inferSelect,
  planned: readonly PlannedFallback[],
): Promise<{ event: SmsCampaignBatchEventData; inserted: number } | null> {
  let [fallback] = await tx
    .select({ id: smsCampaigns.id, status: smsCampaigns.status })
    .from(smsCampaigns)
    .where(and(eq(smsCampaigns.parentCampaignId, parent.id), eq(smsCampaigns.kind, 'fallback')))
    .for('update');
  if (!fallback) {
    const runRows = await tx.execute<{ next_id: number }>(
      sql`SELECT next_sms_campaign_run_number(${parent.surveyId}, ${parent.isTest}, 'fallback') AS next_id`,
    );
    const runNumber = Number(runRows[0]?.next_id ?? 0);
    if (!runNumber) throw new InternalFailure('문자 대체 회차 번호 발급에 실패했습니다.');
    // 내용은 부모 회차의 발송 스냅샷 그대로. 「다음 순위로 보내기」 · 가짜 발송 표식도 물려받는다 —
    // 대체 발송이 또 없는 번호가 되면 사슬을 이을지, 실제로 나가는지가 부모와 같다.
    [fallback] = await tx
      .insert(smsCampaigns)
      .values({
        surveyId: parent.surveyId,
        smsTemplateId: parent.smsTemplateId,
        runNumber,
        isTest: parent.isTest,
        kind: 'fallback',
        parentCampaignId: parent.id,
        titleSnapshot: parent.titleSnapshot,
        bodySnapshot: parent.bodySnapshot,
        buttonLabelSnapshot: parent.buttonLabelSnapshot,
        senderNumberSnapshot: parent.senderNumberSnapshot,
        filterSnapshot: {},
        createdBy: parent.createdBy,
        fallbackEnabled: parent.fallbackEnabled,
        simulated: parent.simulated,
        status: 'queued',
        recipientCount: 0,
      })
      .returning({ id: smsCampaigns.id, status: smsCampaigns.status });
    if (!fallback) throw new InternalFailure('문자 대체 회차 생성에 실패했습니다.');
  }
  // 닫힌 대체 회차(취소 · 접수 실패)에는 더 넣지 않는다 — 발송 잡이 그런 회차의 묶음을 보내지 않는다.
  if (fallback.status === 'cancelled' || fallback.status === 'rejected') return null;

  const [batch] = await tx
    .insert(smsSendBatches)
    .values({ campaignId: fallback.id, stage: 'created' })
    .returning({ id: smsSendBatches.id });
  if (!batch) throw new InternalFailure('문자 대체 발송 묶음 생성에 실패했습니다.');

  const inserted = await tx
    .insert(smsRecipients)
    .values(
      planned.map((p) => ({
        campaignId: fallback.id,
        batchId: batch.id,
        contactTargetId: p.contactTargetId,
        sourceRecipientId: p.sourceRecipientId,
        inviteTokenSnapshot: p.inviteToken,
        phoneCipher: encryptPii(p.number),
        phoneBlindIndex: blindIndex('mobile', p.number) || null,
        phoneMask: maskPhoneNumber(p.number),
        phoneColumnKey: p.columnKey,
        sentTitle: p.title,
        sentBody: p.body,
        status: 'queued' as const,
      })),
    )
    .onConflictDoNothing({ target: [smsRecipients.campaignId, smsRecipients.contactTargetId] })
    .returning({ id: smsRecipients.id });
  if (inserted.length === 0) {
    // 전원이 이미 이 대체 회차에 있다 — 빈 묶음을 남기지 않는다.
    await tx.delete(smsSendBatches).where(eq(smsSendBatches.id, batch.id));
    return null;
  }

  // 이미 끝난 대체 회차에 늦게 온 없는 번호면 다시 연다 — 완료 판정은 「발송 중」 회차만 닫는다.
  await tx
    .update(smsCampaigns)
    .set({
      recipientCount: sql`${smsCampaigns.recipientCount} + ${inserted.length}`,
      status: sql`CASE WHEN ${smsCampaigns.status} = 'completed' THEN 'queued' ELSE ${smsCampaigns.status} END`,
      completedAt: sql`CASE WHEN ${smsCampaigns.status} = 'completed' THEN NULL ELSE ${smsCampaigns.completedAt} END`,
      updatedAt: new Date(),
    })
    .where(eq(smsCampaigns.id, fallback.id));

  return {
    event: { campaignId: fallback.id, surveyId: parent.surveyId, batchId: batch.id },
    inserted: inserted.length,
  };
}

/**
 * 한 부모 회차의 출처 수신자들을 한 트랜잭션에서 처리한다 — 대체 회차에 넣거나 보내지 않기로 하고,
 * 같은 트랜잭션에서 처리 대기 표식을 지운다.
 */
async function queueParentFallbacks(
  parentCampaignId: string,
  sourceIds: readonly string[],
  gate: Exclude<SmsFallbackGate, 'hold'>,
): Promise<GroupOutcome> {
  return db.transaction(async (tx) => {
    const [parent] = await tx
      .select()
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, parentCampaignId))
      .for('update');
    if (!parent) return NOTHING;

    // 표식이 남은 수신자만 — 이미 처리된 수신자는 건드리지 않는다(즉시 경로와 스위퍼가 겹쳐도 한 번).
    const sources = await tx
      .select({
        id: smsRecipients.id,
        contactTargetId: smsRecipients.contactTargetId,
        status: smsRecipients.status,
        failureCategory: smsRecipients.failureCategory,
        phoneBlindIndex: smsRecipients.phoneBlindIndex,
        phoneColumnKey: smsRecipients.phoneColumnKey,
        sourceRecipientId: smsRecipients.sourceRecipientId,
      })
      .from(smsRecipients)
      .where(
        and(
          inArray(smsRecipients.id, [...sourceIds]),
          eq(smsRecipients.campaignId, parentCampaignId),
          isNotNull(smsRecipients.fallbackPendingAt),
        ),
      )
      .orderBy(asc(smsRecipients.id))
      .for('update');
    if (sources.length === 0) return NOTHING;

    const planned = gate === 'drop' ? [] : await planFallbackRecipients(tx, parent, sources);
    const batch = planned.length > 0 ? await insertFallbackBatch(tx, parent, planned) : null;

    await tx
      .update(smsRecipients)
      .set({ fallbackPendingAt: null })
      .where(
        inArray(
          smsRecipients.id,
          sources.map((s) => s.id),
        ),
      );

    const queued = batch?.inserted ?? 0;
    return { queued, held: 0, dropped: sources.length - queued, event: batch?.event ?? null };
  });
}

async function processParentGroup(
  parentCampaignId: string,
  sourceIds: readonly string[],
): Promise<GroupOutcome> {
  const [parent] = await db
    .select({
      surveyId: smsCampaigns.surveyId,
      isTest: smsCampaigns.isTest,
      simulated: smsCampaigns.simulated,
    })
    .from(smsCampaigns)
    .where(eq(smsCampaigns.id, parentCampaignId))
    .limit(1);
  if (!parent) return NOTHING;

  // 발송 가능 판정은 트랜잭션 밖에서 — 서비스 호출이 끼어도 행 잠금을 쥔 채 기다리지 않는다.
  const gate = await resolveSmsFallbackGate({ ...parent, count: sourceIds.length });
  if (gate === 'hold') {
    logger.warn(
      { campaignId: parentCampaignId, count: sourceIds.length },
      '[sms-fallback] 대체 발송 보류 — 지금은 보낼 수 없어 표식을 남겨 둔다',
    );
    return { ...NOTHING, held: sourceIds.length };
  }
  return retryOnTxConflict(() => queueParentFallbacks(parentCampaignId, sourceIds, gate));
}

/**
 * 없는 번호로 확정된 수신자들의 대체 발송을 건다 — **조회 결과를 반영한 뒤에** 부른다(파일 머리 주석).
 *
 * 대체 발송은 부가 동작이라 실패해도 호출부(재조정)를 깨지 않고 로그만 남긴다. 실패한 수신자는 처리
 * 대기 표식이 남아 스위퍼(`smsFallbackSweeper`)가 다시 부른다. 묶음을 커밋한 뒤 큐 발행이 실패하면
 * 그 묶음은 「만듦」 단계에 남고, 같은 스위퍼가 오래된 묶음을 다시 큐에 올린다.
 */
export async function requestSmsRecipientFallbacks(
  recipientIds: readonly string[],
): Promise<SmsFallbackRequestResult> {
  const result: SmsFallbackRequestResult = { queued: 0, held: 0, dropped: 0, batchIds: [] };
  const ids = [...new Set(recipientIds)];
  if (ids.length === 0) return result;

  // 표식이 남은 수신자만 부모 회차별로 묶는다 — 대부분의 호출은 처리할 것이 없어 여기서 끝난다.
  const pending = await db
    .select({ id: smsRecipients.id, campaignId: smsRecipients.campaignId })
    .from(smsRecipients)
    .where(and(inArray(smsRecipients.id, ids), isNotNull(smsRecipients.fallbackPendingAt)));
  const byParent = new Map<string, string[]>();
  for (const row of pending) {
    const list = byParent.get(row.campaignId);
    if (list) list.push(row.id);
    else byParent.set(row.campaignId, [row.id]);
  }

  const events: SmsCampaignBatchEventData[] = [];
  const collect = (outcome: GroupOutcome) => {
    result.queued += outcome.queued;
    result.held += outcome.held;
    result.dropped += outcome.dropped;
    if (outcome.event) events.push(outcome.event);
  };

  for (const [parentCampaignId, sourceIds] of byParent) {
    try {
      collect(await processParentGroup(parentCampaignId, sourceIds));
    } catch (err) {
      logger.error(
        { err, campaignId: parentCampaignId, count: sourceIds.length },
        '[sms-fallback] 대체 발송 등록 실패',
      );
      if (sourceIds.length === 1) continue;
      // 한 명 때문에 묶음 전체가 막히지 않게 한 명씩 다시 한다(각자 묶음 하나).
      for (const sourceId of sourceIds) {
        try {
          collect(await processParentGroup(parentCampaignId, [sourceId]));
        } catch (single) {
          logger.error(
            { err: single, campaignId: parentCampaignId, recipientId: sourceId },
            '[sms-fallback] 대체 발송 등록 실패',
          );
        }
      }
    }
  }

  for (const data of events) {
    result.batchIds.push(data.batchId);
    try {
      await inngest.send({ name: SMS_CAMPAIGN_QUEUED_EVENT, data });
    } catch (err) {
      // 묶음은 「만듦」 단계로 남는다 — 스위퍼가 오래된 묶음을 다시 큐에 올린다.
      logger.error(
        { err, campaignId: data.campaignId, batchId: data.batchId },
        '[sms-fallback] 대체 발송 큐 등록 실패',
      );
    }
  }
  if (result.queued > 0) {
    logger.info(
      { queued: result.queued, dropped: result.dropped, batchIds: result.batchIds },
      '[sms-fallback] 다음 순위 번호로 대체 발송 등록',
    );
  }
  return result;
}
