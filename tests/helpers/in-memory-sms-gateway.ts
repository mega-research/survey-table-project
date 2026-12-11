/**
 * 메모리 문자 게이트웨이 — 테스트용 `SmsGateway` 구현. 호출 기록과 그룹 상태를 메모리에 둔다.
 *
 * 운영의 가짜 발송기(`server/sms/services/gateway-fake`)는 자기 상태가 없어(우리 표를 읽는다)
 * 「서비스에는 들어갔는데 우리 표에는 저장되지 않은」 틈을 흉내 낼 수 없다. 이 구현은 솔라피 그룹의
 * 성질을 그대로 가진다 — 발송 전 그룹에만 넣을 수 있고, 발송은 한 번만 되며 두 번째는 `already_sent` 다.
 * 그래서 발송 잡의 단계를 중간에서 다시 돌리는 시나리오를 호출 기록으로 검증할 수 있다.
 *
 * 결과는 기본으로 번호 끝자리 규칙(`lib/sms/fake-result`)이고 `setResult` 로 수신자마다 바꿀 수 있다.
 *
 * 그룹 · 메시지 id 는 인스턴스마다 다른 머리를 단다 — 실DB 테스트에서 여러 인스턴스의 id 가
 * 유일 제약(솔라피 그룹 id · 메시지 id)에 겹치지 않게.
 */
import { randomUUID } from 'node:crypto';

import { fakeSmsResultForNumber } from '@/lib/sms/fake-result';
import {
  type SmsGateway,
  type SmsGatewayAddResult,
  SmsGatewayError,
  type SmsGatewayMessage,
  type SmsGatewayMessageState,
  type SmsGatewayOptoutEntry,
  type SmsSenderNumberInfo,
} from '@/server/sms/domain/sms-gateway';
import type { SmsDeliveryChannel } from '@/shared/contracts/sms';

export type InMemorySmsGatewayCall =
  | { method: 'createGroup'; campaignId: string; batchId: string }
  | { method: 'addMessages'; groupId: string; recipientIds: string[] }
  | { method: 'sendGroup'; groupId: string }
  | { method: 'listGroupMessages'; groupId: string }
  | { method: 'getGroup'; groupId: string }
  | { method: 'getDailyQuota' }
  | { method: 'getBalance' }
  | { method: 'getUnitPrice' }
  | { method: 'listOptoutNumbers'; senderNumber: string }
  | { method: 'listSenderNumbers' };

interface StoredMessage {
  messageId: string;
  message: SmsGatewayMessage;
}

interface StoredGroup {
  sent: boolean;
  /** 넣은 순서대로 — 같은 수신자가 두 번 들어오면 두 줄이 된다(중복 넣기를 들키게) */
  messages: StoredMessage[];
}

export interface InMemorySmsGateway extends SmsGateway {
  /** 호출 기록 — 부른 순서대로 */
  readonly calls: InMemorySmsGatewayCall[];
  /** 그룹에 든 메시지(넣은 순서) */
  messagesIn(groupId: string): SmsGatewayMessage[];
  /** 그룹에 두 번 이상 들어간 수신자 id — 비어 있어야 정상이다 */
  duplicateRecipientIds(groupId: string): string[];
  /** 만들어진 그룹 id 전부 */
  groupIds(): string[];
  isSent(groupId: string): boolean;
  /** 그룹을 서비스에서 지운다 — 발송 요청 없이 24시간이 지나 스스로 지워진 그룹 */
  forgetGroup(groupId: string): void;
  /** 수신자의 결과를 끝자리 규칙 대신 지정한다 */
  setResult(recipientId: string, result: { statusCode: string; channel: SmsDeliveryChannel | null }): void;
  /** 다음 메시지 넣기에서 이 수신자들을 거부한다(상태코드와 함께) */
  rejectOnAdd(recipientId: string, statusCode: string): void;
  /** 다음 `method` 호출 한 번을 이 오류로 실패시킨다 */
  failNext(method: InMemorySmsGatewayCall['method'], error: Error): void;
  /** 메시지 넣기는 서비스에 반영하되 응답은 잃어버린 것으로 한다(한 번) — 응답 유실 뒤 재시도 시나리오 */
  loseNextAddResponse(): void;
  setDailyQuota(remaining: number, limit?: number): void;
  setBalance(balance: number): void;
  setUnitPrice(lms: number, rcsLms?: number | null): void;
  /** 발신번호 하나의 080 거부 목록 — 기본은 `IN_MEMORY_DEFAULT_SENDER` 의 것 */
  setOptoutEntries(entries: SmsGatewayOptoutEntry[], senderNumber?: string): void;
  /** 솔라피에 등록된 발신번호 — 기본은 `IN_MEMORY_DEFAULT_SENDER` 하나(ACTIVE) */
  setSenderNumbers(entries: SmsSenderNumberInfo[]): void;
}

/**
 * in-memory 게이트웨이가 기본으로 「등록됨(ACTIVE)」으로 답하는 발신번호 — 실DB 전역 준비
 * (`tests/realdb-global-setup.ts`)가 같은 번호를 대표 발신번호로 넣어 둔다.
 */
export const IN_MEMORY_DEFAULT_SENDER = '0200000000';

export function createInMemorySmsGateway(): InMemorySmsGateway {
  const calls: InMemorySmsGatewayCall[] = [];
  const groups = new Map<string, StoredGroup>();
  const results = new Map<string, { statusCode: string; channel: SmsDeliveryChannel | null }>();
  const addRejections = new Map<string, string>();
  const failures = new Map<InMemorySmsGatewayCall['method'], Error[]>();
  const instance = randomUUID().slice(0, 8);
  let loseAddResponse = false;
  let groupSeq = 0;
  let messageSeq = 0;
  let quota = { remaining: 1000, limit: 1000 };
  let balance = 1_000_000;
  let price: { lms: number; rcsLms: number | null } = { lms: 45, rcsLms: null };
  const optoutBySender = new Map<string, SmsGatewayOptoutEntry[]>();
  let senderNumbers: SmsSenderNumberInfo[] = [
    { number: IN_MEMORY_DEFAULT_SENDER, status: 'active', expiresAt: null },
  ];

  function takeFailure(method: InMemorySmsGatewayCall['method']): void {
    const queue = failures.get(method);
    const next = queue?.shift();
    if (next) throw next;
  }

  function requireGroup(groupId: string): StoredGroup {
    const group = groups.get(groupId);
    if (!group) throw new SmsGatewayError('not_found', '그룹을 찾을 수 없습니다', 'ResourceNotFound');
    return group;
  }

  function stateOf(group: StoredGroup, stored: StoredMessage): SmsGatewayMessageState {
    const { recipientId, to } = stored.message;
    if (!group.sent) {
      return { messageId: stored.messageId, recipientId, statusCode: '2000', channel: null };
    }
    const result = results.get(recipientId) ?? fakeSmsResultForNumber(to);
    return {
      messageId: stored.messageId,
      recipientId,
      statusCode: result.statusCode,
      channel: result.channel,
    };
  }

  return {
    kind: 'fake',
    calls,

    async createGroup({ campaignId, batchId }) {
      calls.push({ method: 'createGroup', campaignId, batchId });
      takeFailure('createGroup');
      groupSeq += 1;
      const groupId = `mem-group-${instance}-${groupSeq}`;
      groups.set(groupId, { sent: false, messages: [] });
      return { groupId };
    },

    async addMessages(groupId, messages): Promise<SmsGatewayAddResult> {
      calls.push({ method: 'addMessages', groupId, recipientIds: messages.map((m) => m.recipientId) });
      takeFailure('addMessages');
      const group = requireGroup(groupId);
      if (group.sent) {
        throw new SmsGatewayError('invalid_request', '발송된 그룹에는 넣을 수 없습니다', 'InvalidGroupStatus');
      }
      const result: SmsGatewayAddResult = { accepted: [], rejected: [] };
      for (const message of messages) {
        const rejection = addRejections.get(message.recipientId);
        if (rejection) {
          result.rejected.push({ recipientId: message.recipientId, statusCode: rejection });
          continue;
        }
        messageSeq += 1;
        const messageId = `mem-msg-${instance}-${messageSeq}`;
        group.messages.push({ messageId, message });
        result.accepted.push({ recipientId: message.recipientId, messageId });
      }
      if (loseAddResponse) {
        loseAddResponse = false;
        throw new SmsGatewayError('unavailable', '응답이 끊겼습니다');
      }
      return result;
    },

    async sendGroup(groupId) {
      calls.push({ method: 'sendGroup', groupId });
      takeFailure('sendGroup');
      const group = requireGroup(groupId);
      if (group.sent) return { outcome: 'already_sent' };
      group.sent = true;
      return { outcome: 'sent' };
    },

    async listGroupMessages(groupId) {
      calls.push({ method: 'listGroupMessages', groupId });
      takeFailure('listGroupMessages');
      const group = requireGroup(groupId);
      return { messages: group.messages.map((m) => stateOf(group, m)), nextKey: null };
    },

    async getGroup(groupId) {
      calls.push({ method: 'getGroup', groupId });
      takeFailure('getGroup');
      const group = requireGroup(groupId);
      return {
        groupId,
        sent: group.sent,
        chargedAmount: group.sent ? group.messages.length * price.lms : null,
      };
    },

    async getDailyQuota() {
      calls.push({ method: 'getDailyQuota' });
      takeFailure('getDailyQuota');
      return quota;
    },

    async getBalance() {
      calls.push({ method: 'getBalance' });
      takeFailure('getBalance');
      return { balance };
    },

    async getUnitPrice() {
      calls.push({ method: 'getUnitPrice' });
      takeFailure('getUnitPrice');
      return price;
    },

    async listOptoutNumbers(opts) {
      const senderNumber = opts.senderNumber.replace(/[^0-9]/g, '');
      calls.push({ method: 'listOptoutNumbers', senderNumber });
      takeFailure('listOptoutNumbers');
      return { entries: optoutBySender.get(senderNumber) ?? [], nextKey: null };
    },

    async listSenderNumbers() {
      calls.push({ method: 'listSenderNumbers' });
      takeFailure('listSenderNumbers');
      return senderNumbers.map((entry) => ({ ...entry }));
    },

    messagesIn(groupId) {
      return (groups.get(groupId)?.messages ?? []).map((m) => m.message);
    },

    duplicateRecipientIds(groupId) {
      const seen = new Set<string>();
      const dup = new Set<string>();
      for (const { message } of groups.get(groupId)?.messages ?? []) {
        if (seen.has(message.recipientId)) dup.add(message.recipientId);
        seen.add(message.recipientId);
      }
      return [...dup];
    },

    groupIds() {
      return [...groups.keys()];
    },

    isSent(groupId) {
      return groups.get(groupId)?.sent ?? false;
    },

    forgetGroup(groupId) {
      groups.delete(groupId);
    },

    setResult(recipientId, result) {
      results.set(recipientId, result);
    },

    rejectOnAdd(recipientId, statusCode) {
      addRejections.set(recipientId, statusCode);
    },

    failNext(method, error) {
      const queue = failures.get(method) ?? [];
      queue.push(error);
      failures.set(method, queue);
    },

    loseNextAddResponse() {
      loseAddResponse = true;
    },

    setDailyQuota(remaining, limit = remaining) {
      quota = { remaining, limit };
    },

    setBalance(next) {
      balance = next;
    },

    setUnitPrice(lms, rcsLms = null) {
      price = { lms, rcsLms };
    },

    setOptoutEntries(entries, senderNumber = IN_MEMORY_DEFAULT_SENDER) {
      optoutBySender.set(senderNumber.replace(/[^0-9]/g, ''), entries);
    },

    setSenderNumbers(entries) {
      senderNumbers = entries.map((entry) => ({ ...entry }));
    },
  };
}
