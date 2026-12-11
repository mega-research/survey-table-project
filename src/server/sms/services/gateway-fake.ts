import 'server-only';

import { and, asc, eq, gt, isNotNull } from 'drizzle-orm';

import { db } from '@/db';
import { smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { decryptPii } from '@/lib/crypto/aes';
import { fakeSmsResultForNumber } from '@/lib/sms/fake-result';

import {
  SMS_GATEWAY_LIST_PAGE,
  type SmsGateway,
  type SmsGatewayAddResult,
  SmsGatewayError,
  type SmsGatewayMessage,
  type SmsGatewayMessagePage,
  type SmsGatewayMessageState,
} from '../domain/sms-gateway';

/**
 * 가짜 발송기 — 문자 발송 서비스가 연결되지 않은 동안 실제로 보내지 않고 결과만 흉내 낸다.
 *
 * 발송 잡은 단계마다 다른 서버 인스턴스에서 돌 수 있어 메모리에 상태를 둘 수 없다. 그래서 이
 * 구현은 **자기 상태가 없다** — 그룹 · 메시지 id 는 묶음 · 수신자 id 에서 정해지고(같은 입력이면
 * 늘 같은 id — 넣기를 다시 불러도 겹치지 않는다), 「그룹에 무엇이 들었고 발송됐는가」는 우리 표
 * (`sms_send_batches.stage` · `sms_recipients.solapi_message_id`)를 그대로 읽는다.
 *
 * 결과는 번호 끝자리 규칙(`lib/sms/fake-result`)이다 — 묶음이 발송되기 전에는 접수(2000),
 * 발송된 뒤에는 번호마다 정해진 결과를 조회 얼굴로 준다. 한도 · 잔액 · 비용은 세지 않는다.
 *
 * 단위 테스트에서 호출 기록 · 중복 넣기 · 「이미 발송됨」을 보려면 메모리 구현
 * (`tests/helpers/in-memory-sms-gateway`)을 쓴다.
 */

/**
 * 연습 값 — 문자 발송 서비스가 연결되기 전에 발송 확인 창의 네 경우(정상 · 한도 초과 · 잔액 부족 ·
 * 야간)를 눌러 보기 위한 env. 하나라도 주면 가짜 발송에도 야간 · 한도 · 잔액 판정이 걸리고
 * (`services/send-availability`), 가짜 발송기가 이 숫자를 돌려준다. 회차는 여전히 가짜 발송이고
 * 비용을 적지 않는다. **운영 배포에서는 읽는 쪽이 이 값을 보지 않는다.**
 *
 *   SMS_FAKE_QUOTA_REMAINING  오늘 남은 한도(건) — 기본 1,000
 *   SMS_FAKE_BALANCE          잔액(원) — 기본 1,000,000
 *   SMS_FAKE_UNIT_PRICE       한 통 단가(원) — 기본 45
 *   SMS_FAKE_NIGHT            1 이면 지금을 야간으로 본다
 */
export interface FakeSmsPractice {
  quotaRemaining: number;
  balance: number;
  unitPrice: number;
  night: boolean;
}

const FAKE_PRACTICE_QUOTA_LIMIT = 1000;

function readPracticeNumber(name: string): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** 연습 값이 하나라도 있으면 그 묶음(빠진 것은 기본값), 없으면 null. */
export function readFakeSmsPractice(): FakeSmsPractice | null {
  const quotaRemaining = readPracticeNumber('SMS_FAKE_QUOTA_REMAINING');
  const balance = readPracticeNumber('SMS_FAKE_BALANCE');
  const unitPrice = readPracticeNumber('SMS_FAKE_UNIT_PRICE');
  const night = process.env['SMS_FAKE_NIGHT'] === '1';
  if (quotaRemaining === null && balance === null && unitPrice === null && !night) return null;
  return {
    quotaRemaining: quotaRemaining ?? FAKE_PRACTICE_QUOTA_LIMIT,
    balance: balance ?? 1_000_000,
    unitPrice: unitPrice ?? 45,
    night,
  };
}

const GROUP_PREFIX = 'fake-group-';
const MESSAGE_PREFIX = 'fake-msg-';

export function fakeSmsGroupId(batchId: string): string {
  return `${GROUP_PREFIX}${batchId}`;
}

export function fakeSmsMessageId(recipientId: string): string {
  return `${MESSAGE_PREFIX}${recipientId}`;
}

async function loadBatchByGroup(groupId: string) {
  const [batch] = await db
    .select({ id: smsSendBatches.id, stage: smsSendBatches.stage })
    .from(smsSendBatches)
    .where(eq(smsSendBatches.solapiGroupId, groupId))
    .limit(1);
  return batch ?? null;
}

function stateFor(row: {
  recipientId: string;
  messageId: string;
  phoneCipher: string;
  sent: boolean;
}): SmsGatewayMessageState {
  if (!row.sent) {
    return { messageId: row.messageId, recipientId: row.recipientId, statusCode: '2000', channel: null };
  }
  let number = '';
  try {
    number = decryptPii(row.phoneCipher);
  } catch {
    // 번호를 읽지 못한 수신자(파기 · 키 불일치)는 받음으로 흉내 낸다 — 가짜 결과가 흐름을 막지 않게.
  }
  const result = fakeSmsResultForNumber(number);
  return {
    messageId: row.messageId,
    recipientId: row.recipientId,
    statusCode: result.statusCode,
    channel: result.channel,
  };
}

export const fakeSmsGateway: SmsGateway = {
  kind: 'fake',

  async createGroup({ batchId }) {
    return { groupId: fakeSmsGroupId(batchId) };
  },

  async addMessages(_groupId, messages: readonly SmsGatewayMessage[]): Promise<SmsGatewayAddResult> {
    return {
      accepted: messages.map((m) => ({
        recipientId: m.recipientId,
        messageId: fakeSmsMessageId(m.recipientId),
      })),
      rejected: [],
    };
  },

  async sendGroup(groupId) {
    const batch = await loadBatchByGroup(groupId);
    if (!batch) throw new SmsGatewayError('invalid_request', '가짜 발송 묶음을 찾을 수 없습니다');
    return { outcome: batch.stage === 'sent' ? 'already_sent' : 'sent' };
  },

  async listGroupMessages(groupId, opts): Promise<SmsGatewayMessagePage> {
    const batch = await loadBatchByGroup(groupId);
    if (!batch) return { messages: [], nextKey: null };
    const rows = await db
      .select({
        recipientId: smsRecipients.id,
        messageId: smsRecipients.solapiMessageId,
        phoneCipher: smsRecipients.phoneCipher,
      })
      .from(smsRecipients)
      .where(
        and(
          eq(smsRecipients.batchId, batch.id),
          isNotNull(smsRecipients.solapiMessageId),
          opts?.startKey ? gt(smsRecipients.id, opts.startKey) : undefined,
        ),
      )
      .orderBy(asc(smsRecipients.id))
      .limit(SMS_GATEWAY_LIST_PAGE);
    const sent = batch.stage === 'sent';
    const last = rows[rows.length - 1];
    return {
      messages: rows.map((r) =>
        stateFor({
          recipientId: r.recipientId,
          messageId: r.messageId ?? fakeSmsMessageId(r.recipientId),
          phoneCipher: r.phoneCipher,
          sent,
        }),
      ),
      nextKey: rows.length === SMS_GATEWAY_LIST_PAGE && last ? last.recipientId : null,
    };
  },

  async getGroup(groupId) {
    const batch = await loadBatchByGroup(groupId);
    return { groupId, sent: batch?.stage === 'sent', chargedAmount: null };
  },

  // 가짜 발송은 한도 · 잔액 · 비용을 보지 않는다 — 막히지 않을 만큼 넉넉한 값만 돌려준다.
  // 연습 값(`readFakeSmsPractice`)을 준 동안에는 그 값을 돌려준다(발송 확인 창의 네 경우를 눌러 보는 용도).
  async getDailyQuota() {
    const practice = readFakeSmsPractice();
    if (practice) return { remaining: practice.quotaRemaining, limit: FAKE_PRACTICE_QUOTA_LIMIT };
    return { remaining: 1_000_000, limit: 1_000_000 };
  },

  async getBalance() {
    const practice = readFakeSmsPractice();
    return { balance: practice ? practice.balance : 1_000_000_000 };
  },

  async getUnitPrice() {
    const practice = readFakeSmsPractice();
    return { lms: practice ? practice.unitPrice : 0, rcsLms: null };
  },

  async listOptoutNumbers() {
    return { entries: [], nextKey: null };
  },

  // 연결 전에는 솔라피에 물을 곳이 없다 — 빈 목록이다. 회차를 만들 때는 실제 게이트웨이가 없으면 솔라피
  // 확인을 하지 않고 저장된 번호를 그대로 쓰므로(`preloadSmsActiveSenders`) 이 목록을 읽지 않는다.
  async listSenderNumbers() {
    return [];
  },
};
