/**
 * 발송 묶음에 무엇을 넣을지 — 그룹에 이미 든 메시지와 우리 수신자를 맞춰 본다(순수).
 *
 * 메시지 넣기는 멱등 키가 없다. 넣은 뒤 응답이 끊기면 서비스에는 들어갔는데 우리 표에는 메시지 id 가
 * 없는 틈이 생긴다. 그래서 넣기 전에 늘 그룹을 조회해 **아직 없는 수신자만** 넣고, 이미 든 수신자는
 * 그 메시지 id 를 받아 적는다. 이 판정이 틀리면 같은 문자가 두 번 나간다.
 */

export interface DispatchPlanRecipient {
  id: string;
  /** 우리 표에 저장된 솔라피 메시지 id — 아직 없으면 null */
  solapiMessageId: string | null;
}

export interface DispatchPlanGroupMessage {
  messageId: string;
  recipientId: string | null;
}

export interface DispatchPlan {
  /** 그룹에 아직 없는 수신자 — 이번에 넣는다 */
  toAdd: string[];
  /** 그룹에는 이미 들었는데 우리 표에 메시지 id 가 없거나 다른 수신자 — 그룹의 id 로 맞춘다 */
  toAdopt: { recipientId: string; messageId: string }[];
}

export function planBatchMessages(
  recipients: readonly DispatchPlanRecipient[],
  groupMessages: readonly DispatchPlanGroupMessage[],
): DispatchPlan {
  // 같은 수신자가 그룹에 두 번 든 경우(있어서는 안 된다)에도 먼저 든 메시지를 정본으로 삼는다.
  const inGroup = new Map<string, string>();
  for (const message of groupMessages) {
    if (message.recipientId === null) continue;
    if (!inGroup.has(message.recipientId)) inGroup.set(message.recipientId, message.messageId);
  }

  const plan: DispatchPlan = { toAdd: [], toAdopt: [] };
  for (const recipient of recipients) {
    const messageId = inGroup.get(recipient.id);
    if (messageId === undefined) {
      plan.toAdd.push(recipient.id);
    } else if (recipient.solapiMessageId !== messageId) {
      plan.toAdopt.push({ recipientId: recipient.id, messageId });
    }
  }
  return plan;
}
