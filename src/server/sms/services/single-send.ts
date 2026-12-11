import 'server-only';

import { and, eq, sql } from 'drizzle-orm';

import { type DbOrTx, db } from '@/db';
import { contactTargets, surveys } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { latestResultUnsubscribedSql } from '@/lib/operations/contacts-filter-sql.server';
import { piiKeyOf } from '@/lib/operations/contacts-format';
import { isUniqueViolation } from '@/lib/pg-error';
import { smsSendBlockMessage } from '@/lib/sms/send-availability';
import { isSmsMessageTooLong } from '@/lib/sms/send-exclusion';
import { type SendNumberCell, maskPhoneNumber } from '@/lib/sms/send-number';
import {
  SINGLE_SMS_REJECT_MESSAGE,
  type SingleSmsContactResult,
  decideSingleSmsNumber,
  listSingleSmsNumberOptions,
  resolveSingleSmsContactResult,
} from '@/lib/sms/single-send';
import { buildInviteUrl } from '@/lib/survey-url';
import { loadOperationsDataScope, lockWriteScope, testFlagForScope } from '@/server/data-scope';
import { buildNegativeCodeExists, getResultCodeStatuses } from '@/server/read-models/result-code-statuses';
import {
  type SendNumberMaterials,
  decryptSendNumberCells,
  loadSendNumberMaterials,
  selectMobilePiiRows,
} from '@/server/read-models/sms-send-number';

import type {
  SendSingleSmsInput,
  SendSingleSmsResult,
  SingleSmsOptionsInput,
  SingleSmsOptionsResult,
} from '../domain/sms-single';
import {
  type CreatedCampaign,
  SmsCampaignInputError,
  assertSmsSendAllowed,
  findCampaignByRequest,
  loadSendTemplate,
  queueCreatedSmsCampaign,
} from './campaigns';
import { requireSmsLinkBaseUrl } from './link-base';
import { buildSmsRecipientMessage } from './recipient-message';
import { SMS_NO_SENDER_MESSAGE, resolveSurveySmsSender } from './sender-numbers';
import {
  type SmsSendAvailabilityDeps,
  type SmsSendFundsLookup,
  preloadSmsActiveSenders,
  preloadSmsSendFunds,
  resolveSmsSendAvailability,
} from './send-availability';
import { InternalFailure } from '@/server/internal-failure';

/**
 * 단건 문자 — 조사 대상 한 명에게 문자 한 통.
 *
 * 수신자 한 명짜리 문자 회차(`kind='single'`, 번호 1000001~)로 저장하고 단체 발송과 **같은 길**로
 * 보낸다 — 같은 발송 가능 판정(`resolveSmsSendAvailability`), 같은 한 통의 모양
 * (`buildSmsRecipientMessage`), 같은 발송 잡(`sms/campaign.queued`), 같은 전이. 단건만의 것은 둘이다.
 *
 *  1. **번호는 담당자가 고른 열의 것을 그대로 쓴다**(`lib/sms/single-send`). 창이 미리 골라 주는 것은
 *     번호 판정의 결과지만, 담당자가 바꾸면 이 설문에서 「없는 번호」여도 보낸다. 수신거부 번호만 막는다.
 *     그래서 단체 전용인 수신자 계획(`planSmsRecipients`)을 타지 않는다.
 *  2. **컨택 결과(수신거부 · 부정적 결과)로 빼지 않는다** — 담당자가 한 명을 직접 고른 것이다(메일
 *     단건과 같다).
 *
 * 조사 대상의 연락 방법 · 결과 코드 · 회차는 건드리지 않는다. 결과는 문자 수신자 기록에만 남는다.
 */

const TARGET_NOT_FOUND_MESSAGE =
  '조사 대상을 찾을 수 없습니다. 운영 모드가 바뀌었으면 화면을 새로고침한 뒤 다시 시도하세요.';
const TOO_LONG_MESSAGE =
  '명단 값을 넣은 글자가 한도(제목 40byte · 본문 2,000byte)를 넘어 보낼 수 없습니다. 템플릿을 줄이거나 다른 템플릿을 고르세요.';

interface SingleTarget {
  id: string;
  resid: number;
  attrs: Record<string, string>;
  inviteCode: string;
  inviteToken: string;
}

/** 이 설문 · 이 파티션의 조사 대상 한 명. 다른 설문 · 다른 파티션이면 없는 것으로 본다. */
async function loadSingleTarget(
  executor: DbOrTx,
  surveyId: string,
  isTest: boolean,
  contactTargetId: string,
): Promise<SingleTarget | null> {
  const [row] = await executor
    .select({
      id: contactTargets.id,
      resid: contactTargets.resid,
      attrs: contactTargets.attrs,
      inviteCode: contactTargets.inviteCode,
      inviteToken: contactTargets.inviteToken,
    })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.id, contactTargetId),
        eq(contactTargets.surveyId, surveyId),
        eq(contactTargets.isTest, isTest),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * 이 대상의 번호 후보 칸 — 번호 판정 모듈이 읽는 것과 같은 칸 · 같은 순서(문자 발송 순서).
 * 평문은 이 함수가 돌려준 메모리에만 있다.
 */
async function loadTargetNumberCells(
  executor: DbOrTx,
  contactTargetId: string,
  materials: SendNumberMaterials,
): Promise<SendNumberCell[]> {
  const rows = await selectMobilePiiRows(executor, [contactTargetId], materials.order);
  return decryptSendNumberCells(rows).get(contactTargetId) ?? [];
}

/** 휴대폰 열 키 → 컬럼 설정의 열 이름. 설정에 없는 열은 키를 그대로 쓴다. */
async function loadPiiColumnLabels(
  executor: DbOrTx,
  surveyId: string,
  isTest: boolean,
): Promise<Map<string, string>> {
  const [row] = await executor
    .select({ real: surveys.contactColumns, test: surveys.testContactColumns })
    .from(surveys)
    .where(eq(surveys.id, surveyId))
    .limit(1);
  const columns = (isTest ? row?.test : row?.real)?.columns;
  const labels = new Map<string, string>();
  if (!Array.isArray(columns)) return labels;
  for (const column of columns) {
    const key = piiKeyOf(column.source);
    if (key && column.label) labels.set(key, column.label);
  }
  return labels;
}

/**
 * 단체 발송이면 컨택 결과로 빠지는 대상인가 — 수신자 계획(`planSmsRecipients`)과 **같은 두 식**으로 읽는다
 * (최근 결과코드가 「수신거부」 · 부정적 결과코드를 받은 적이 있음). 단건은 이 결과로 막지 않고 창이
 * 경고 한 줄만 보인다.
 */
async function loadTargetContactResult(
  executor: DbOrTx,
  surveyId: string,
  contactTargetId: string,
): Promise<SingleSmsContactResult | null> {
  const { negative: negativeCodes } = await getResultCodeStatuses(surveyId);
  const [row] = await executor
    .select({
      contactRefused: sql<boolean>`(${latestResultUnsubscribedSql})`.as('contact_refused'),
      negativeCode: sql<boolean>`${buildNegativeCodeExists(
        negativeCodes,
        sql`"contact_targets"."id"`,
      )}`.as('negative_code'),
    })
    .from(contactTargets)
    .where(eq(contactTargets.id, contactTargetId))
    .limit(1);
  return row ? resolveSingleSmsContactResult(row) : null;
}

/**
 * 단건 창을 열 때 읽는 것 — 번호 선택지(열 이름 + 가린 번호) · 기본 선택 · 미리보기 재료 · 발송 모드.
 * 아무것도 쓰지 않는다. 파티션은 콘솔이 보는 쪽이다(문자 표면은 게스트에게 닫혀 있어 쓰기 파티션과 같다).
 */
export async function getSingleSmsOptions(
  input: SingleSmsOptionsInput,
  deps: SmsSendAvailabilityDeps = {},
): Promise<SingleSmsOptionsResult> {
  const linkBaseUrl = requireSmsLinkBaseUrl();
  const scope = await loadOperationsDataScope(input.surveyId);
  const isTest = testFlagForScope(scope);
  const target = await loadSingleTarget(db, input.surveyId, isTest, input.contactTargetId);
  if (!target) throw new SmsCampaignInputError(TARGET_NOT_FOUND_MESSAGE);

  const materials = await loadSendNumberMaterials(db, input.surveyId, isTest);
  const cells = await loadTargetNumberCells(db, target.id, materials);
  const { options, defaultColumnKey } = listSingleSmsNumberOptions(cells, materials.exclusions);
  const labels = await loadPiiColumnLabels(db, input.surveyId, isTest);
  const contactResult = await loadTargetContactResult(db, input.surveyId, target.id);
  // 한 통을 지금 보낼 수 있는가 — 단체 발송과 같은 판정(연결 · 보관기한 · 야간 · 한도 · 잔액).
  const availability = await resolveSmsSendAvailability(
    db,
    { surveyId: input.surveyId, isTest, recipientCount: 1 },
    deps,
  );
  // 어느 번호로 나가는가 — 단체와 같은 판정. 발송할 때 다시 판정한다(창을 연 뒤 바뀔 수 있다).
  const sender = await resolveSurveySmsSender(db, input.surveyId, await preloadSmsActiveSenders(deps));

  return {
    // 필드를 하나씩 적는다 — 번호 평문이 든 칸(cells)에서 새지 않게.
    numbers: options.map((option) => ({
      columnKey: option.columnKey,
      label: labels.get(option.columnKey) ?? option.columnKey,
      phoneMask: option.phoneMask,
      state: option.state,
      selectable: option.selectable,
    })),
    defaultColumnKey,
    contactResult,
    sample: {
      attrs: target.attrs,
      inviteUrl: buildInviteUrl(target.inviteCode, linkBaseUrl),
      resid: target.resid,
    },
    isTest,
    sendMode:
      availability.kind === 'blocked'
        ? { kind: 'blocked', message: smsSendBlockMessage(availability) }
        : { kind: availability.kind },
    sender,
  };
}

async function insertSingleCampaign(
  input: SendSingleSmsInput,
  userId: string,
  funds: SmsSendFundsLookup,
  activeSenders: ReadonlySet<string> | null,
  deps: SmsSendAvailabilityDeps,
): Promise<CreatedCampaign> {
  const linkBaseUrl = requireSmsLinkBaseUrl();

  return db.transaction(async (tx) => {
    // a. 쓰기 파티션 잠금 — 단체 회차 만들기와 같다(게스트는 procedure 가 먼저 거부한다).
    const locked = await lockWriteScope(tx, input.surveyId, false, { lock: 'share' });
    if (!locked) throw new SmsCampaignInputError('설문을 찾을 수 없습니다.');
    const { isTest } = locked;

    // b. 회차 번호 — 단건 대역(1000001~). 설문+파티션 advisory lock 이라 만들기가 한 줄로 선다.
    const runRows = await tx.execute<{ next_id: number }>(
      sql`SELECT next_sms_campaign_run_number(${input.surveyId}, ${isTest}, 'single') AS next_id`,
    );
    const runNumber = Number(runRows[0]?.next_id ?? 0);
    if (!runNumber) throw new InternalFailure('문자 회차 번호 발급에 실패했습니다.');

    // c. 같은 요청이 먼저 만든 회차가 있으면 그것을 돌려준다(버튼 연타 · 재시도). 발송 가능
    //    판정보다 먼저 본다 — 이미 만든 회차를 그사이 바뀐 사정으로 막지 않는다.
    const existing = await findCampaignByRequest(tx, input.surveyId, input.requestId, 1);
    if (existing) return existing;

    // d. 발송 가능 판정 — 단체 발송과 같은 함수다(연결 · 보관기한 · 야간 · 한도 · 잔액, 인원 1).
    //    한도 · 잔액 · 단가는 트랜잭션을 열기 전에 읽어 온 값이다.
    const { simulated, estimatedCost } = assertSmsSendAllowed(
      await resolveSmsSendAvailability(
        tx,
        { surveyId: input.surveyId, isTest, recipientCount: 1, funds },
        deps,
      ),
    );

    // e. 템플릿 · 대상 — 이 설문 · 이 파티션의 것만.
    const template = await loadSendTemplate(tx, input.surveyId, input.smsTemplateId);
    const target = await loadSingleTarget(tx, input.surveyId, isTest, input.contactTargetId);
    if (!target) throw new SmsCampaignInputError(TARGET_NOT_FOUND_MESSAGE);

    // f. 번호 — 담당자가 고른 열의 것. 후보 칸 · 수신거부 재료는 번호 판정 모듈이 읽는다.
    const materials = await loadSendNumberMaterials(tx, input.surveyId, isTest);
    const cells = await loadTargetNumberCells(tx, target.id, materials);
    const decision = decideSingleSmsNumber(cells, input.columnKey, materials.exclusions);
    if (decision.kind === 'rejected') {
      throw new SmsCampaignInputError(SINGLE_SMS_REJECT_MESSAGE[decision.reason]);
    }

    // g. 한 통의 글자 — 단체와 같은 함수, 같은 한도. 넘으면 잘라 보내지 않고 거부한다.
    const message = buildSmsRecipientMessage({
      titleSnapshot: template.title,
      bodySnapshot: template.body,
      buttonLabelSnapshot: template.buttonLabel,
      attrs: target.attrs,
      inviteCode: target.inviteCode,
      linkBaseUrl,
    });
    if (isSmsMessageTooLong(message)) throw new SmsCampaignInputError(TOO_LONG_MESSAGE);

    // g2. 발신번호 — 단체와 같은 판정(설문의 지금 팀의 번호 → 대표 발신번호). 창을 연 뒤 바뀌었을 수 있어
    //     창에 보인 번호가 아니라 지금 판정을 적는다(D14 와 같은 결).
    const sender = await resolveSurveySmsSender(tx, input.surveyId, activeSenders);
    if (sender.kind === 'blocked') throw new SmsCampaignInputError(SMS_NO_SENDER_MESSAGE);

    // h. 회차 · 묶음 · 수신자 — 한 트랜잭션. 스냅샷은 필드를 하나씩 적는다(spread 금지).
    const [campaign] = await tx
      .insert(smsCampaigns)
      .values({
        surveyId: input.surveyId,
        smsTemplateId: template.id,
        runNumber,
        isTest,
        kind: 'single',
        clientRequestId: input.requestId,
        titleSnapshot: template.title,
        bodySnapshot: template.body,
        buttonLabelSnapshot: template.buttonLabel,
        senderNumberSnapshot: simulated ? '' : sender.number,
        createdBy: userId,
        fallbackEnabled: input.fallbackEnabled ?? true,
        simulated,
        status: 'queued',
        recipientCount: 1,
        // 예상 비용 = 한 통의 단가. 가짜 회차는 비용이 없다(NULL).
        estimatedCost,
      })
      .returning({ id: smsCampaigns.id });
    if (!campaign) throw new InternalFailure('문자 회차 생성에 실패했습니다.');

    const [batch] = await tx
      .insert(smsSendBatches)
      .values({ campaignId: campaign.id, stage: 'created' })
      .returning({ id: smsSendBatches.id });
    if (!batch) throw new InternalFailure('발송 묶음 생성에 실패했습니다.');

    await tx.insert(smsRecipients).values({
      campaignId: campaign.id,
      batchId: batch.id,
      contactTargetId: target.id,
      inviteTokenSnapshot: target.inviteToken,
      phoneCipher: encryptPii(decision.number),
      phoneBlindIndex: blindIndex('mobile', decision.number) || null,
      phoneMask: maskPhoneNumber(decision.number),
      phoneColumnKey: decision.columnKey,
      sentTitle: message.title,
      sentBody: message.body,
      status: 'queued',
    });

    return {
      campaignId: campaign.id,
      recipientCount: 1,
      excludedCount: 0,
      simulated,
      batchId: batch.id,
      needsQueue: true,
    };
  });
}

/**
 * 단건 문자 발송 — 수신자 한 명짜리 회차를 만들고 발송 큐에 올린다.
 *
 * 같은 `requestId` 로 다시 오면 새 회차를 만들지 않는다(번호 잠금 아래의 확인 + DB 유일 제약).
 * 큐에 올리지 못한 회차는 「대기」로 남고 같은 요청으로 다시 하면 이어서 올린다.
 */
export async function sendSingleSms(
  input: SendSingleSmsInput,
  userId: string,
  deps: SmsSendAvailabilityDeps = {},
): Promise<SendSingleSmsResult> {
  // 판정 시각은 한 번 정해 끝까지 쓴다 — 야간 경계를 걸친 요청이 앞뒤 판정에서 갈리지 않는다.
  const at: SmsSendAvailabilityDeps = { ...deps, now: deps.now ?? new Date() };
  // 한도 · 잔액 · 단가는 트랜잭션 밖에서 읽는다 — 외부 호출을 잠금 아래에 두지 않는다.
  const funds = await preloadSmsSendFunds(at);
  const activeSenders = await preloadSmsActiveSenders(at);
  let created: CreatedCampaign;
  try {
    created = await insertSingleCampaign(input, userId, funds, activeSenders, at);
  } catch (err) {
    // 동시에 들어온 같은 요청 — 유일 제약이 진 쪽을 막았다. 이긴 쪽 회차를 돌려준다.
    if (!isUniqueViolation(err)) throw err;
    const winner = await findCampaignByRequest(db, input.surveyId, input.requestId, 1);
    if (!winner) throw err;
    created = winner;
  }

  await queueCreatedSmsCampaign(created, input.surveyId);

  return { campaignId: created.campaignId, simulated: created.simulated };
}
