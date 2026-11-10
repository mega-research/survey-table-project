import 'server-only';

import { and, eq, inArray, sql } from 'drizzle-orm';

import type { DbOrTx } from '@/db';
import { contactTargets } from '@/db/schema/contacts';
import { latestResultUnsubscribedSql } from '@/lib/operations/contacts-filter-sql.server';
import {
  type SmsExclusionCounts,
  decideSmsRecipient,
  emptySmsExclusionCounts,
} from '@/lib/sms/send-exclusion';
import { buildNegativeCodeExists, getResultCodeStatuses } from '@/server/read-models/result-code-statuses';
import { loadSendNumberMaterials, resolveSendNumbers } from '@/server/read-models/sms-send-number';

import { buildSmsRecipientMessage } from './recipient-message';

/**
 * 수신자 계획 — 고른 조사 대상 가운데 누가 수신자로 들어가고 누가 왜 빠지는가.
 *
 * **발송 확인 창의 사전 점검과 회차 만들기가 이 함수 하나를 부른다.** 같은 대상 · 같은 템플릿이면
 * 같은 결과가 나온다 — 확인 창의 건수와 실제로 만들어진 수신자가 갈리지 않는다. 회차 만들기는 쓰기
 * 스코프 잠금을 쥔 트랜잭션으로, 사전 점검은 잠금 없이 부른다(둘 사이에 명단 · 컬럼 설정 · 컨택 결과가
 * 바뀌면 숫자가 달라질 수 있고, 그때는 만들기 결과가 맞다).
 *
 * 한 명의 판정은 `lib/sms/send-exclusion` 의 `decideSmsRecipient`, 번호는 번호 판정 모듈
 * (`server/read-models/sms-send-number`), 글자는 `buildSmsRecipientMessage` — 여기서는 재료를 읽어
 * 넘기기만 한다. 길이 한도는 **`buildSmsRecipientMessage` 가 돌려준 글자 그대로** 잰다(테스트 회차의
 * 제목 머리처럼 그 함수가 붙이는 것까지 들어간다 — 여기서 따로 더하지 않는다).
 */

export interface SmsRecipientPlanInput {
  surveyId: string;
  /** 대상 · 문자 발송 순서를 읽을 파티션 — 테스트 회차의 제목 머리(`[TEST]`)도 이 값으로 붙는다 */
  isTest: boolean;
  /** 고른 조사 대상 id — 중복 없이 */
  contactTargetIds: readonly string[];
  template: { title: string; body: string; buttonLabel: string };
  linkBaseUrl: string;
}

/** 수신자로 들어갈 한 명 — 번호 평문은 암호화해 넣기 직전까지 메모리에만 있다. */
export interface PlannedSmsRecipient {
  contactTargetId: string;
  inviteToken: string;
  /** 보낼 번호(숫자만) */
  number: string;
  /** 그 번호를 꺼낸 명단 열 */
  columnKey: string;
  title: string;
  body: string;
}

export interface SmsRecipientPlan {
  recipients: PlannedSmsRecipient[];
  /** 빠지는 인원 — 이유별. 합계 + recipients.length + notFoundCount = 고른 대상 수 */
  excluded: SmsExclusionCounts;
  /** 이 설문 · 이 파티션에 없는 id 수 — 0 이 아니면 호출부가 거부한다(화면을 연 뒤 모드가 바뀜) */
  notFoundCount: number;
}

export async function planSmsRecipients(
  executor: DbOrTx,
  input: SmsRecipientPlanInput,
): Promise<SmsRecipientPlan> {
  const ids = [...input.contactTargetIds];
  const excluded = emptySmsExclusionCounts();
  if (ids.length === 0) return { recipients: [], excluded, notFoundCount: 0 };

  // 컨택 결과로 빠지는 대상 — 메일 발송과 같은 조건이다. 최근 결과코드가 「수신거부」이거나(코드의
  // 상태와 무관) 부정적 결과코드를 한 번이라도 받은 대상. 전화로 밝힌 거부는 채널을 가리지 않는다.
  const { negative: negativeCodes } = await getResultCodeStatuses(input.surveyId);
  const targets = await executor
    .select({
      id: contactTargets.id,
      attrs: contactTargets.attrs,
      inviteCode: contactTargets.inviteCode,
      inviteToken: contactTargets.inviteToken,
      contactRefused: sql<boolean>`(${latestResultUnsubscribedSql})`.as('contact_refused'),
      negativeCode: sql<boolean>`${buildNegativeCodeExists(
        negativeCodes,
        sql`"contact_targets"."id"`,
      )}`.as('negative_code'),
    })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.surveyId, input.surveyId),
        eq(contactTargets.isTest, input.isTest),
        inArray(contactTargets.id, ids),
      ),
    );
  const notFoundCount = ids.length - targets.length;

  // 번호 판정 — 컨택 결과로 이미 빠진 대상은 번호를 읽지 않는다(복호화하지 않는다).
  const numberCandidateIds = targets
    .filter((t) => !t.contactRefused && !t.negativeCode)
    .map((t) => t.id);
  const materials = await loadSendNumberMaterials(executor, input.surveyId, input.isTest);
  const numbers = await resolveSendNumbers(executor, numberCandidateIds, materials);

  const recipients: PlannedSmsRecipient[] = [];
  for (const target of targets) {
    const decision = decideSmsRecipient({
      contactRefused: target.contactRefused,
      negativeCode: target.negativeCode,
      number: numbers.get(target.id) ?? { kind: 'missing' },
      buildMessage: () =>
        buildSmsRecipientMessage({
          titleSnapshot: input.template.title,
          bodySnapshot: input.template.body,
          buttonLabelSnapshot: input.template.buttonLabel,
          attrs: target.attrs,
          inviteCode: target.inviteCode,
          linkBaseUrl: input.linkBaseUrl,
          isTest: input.isTest,
        }),
    });
    if (decision.kind === 'excluded') {
      excluded[decision.reason] += 1;
      continue;
    }
    recipients.push({
      contactTargetId: target.id,
      inviteToken: target.inviteToken,
      number: decision.number,
      columnKey: decision.columnKey,
      title: decision.title,
      body: decision.body,
    });
  }

  return { recipients, excluded, notFoundCount };
}
