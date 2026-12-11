// 문자 경계 계약 — 템플릿 입력 · 목록 행 · 미리보기 샘플 · 문자 회차(만들기 입력 · 목록 · 상세 · 수신자) ·
// 단건 문자(번호 선택지 · 발송 입력 · 문자 기록) · 문자 수신거부 번호(목록 · 들여오기 결과).
// 서버와 UI 사이 경계를 건너는 모양만 둔다. client-safe — zod 밖 런타임 의존 없음.
import * as z from 'zod';

import type {
  SmsCampaignKind,
  SmsCampaignStatus,
  SmsDeliveryChannel,
  SmsFailureCategory,
  SmsLatestStatus,
  SmsRecipientStatus,
} from './sms';
import { smsOptoutSourceValues } from './sms';

// ─────────────────────────────────────────────────────────────────────────────
// 문자 템플릿
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 문자 템플릿 저장 입력. 여기 상한은 요청 크기를 막는 넉넉한 선이다 — 바이트 한도 · 보낼 수 없는
 * 글자 · 링크 토큰은 저장 검증(`lib/sms/template-validation`)이 사람이 읽는 문구로 막는다.
 */
export const smsTemplateInputSchema = z.object({
  name: z.string().max(200),
  title: z.string().max(200),
  body: z.string().max(5000),
  buttonLabel: z.string().max(100),
});
export type SmsTemplateInput = z.infer<typeof smsTemplateInputSchema>;

/** 템플릿 목록 · 편집 화면에 넘기는 행 — RSC 가 props 로 넘긴다. */
export interface SmsTemplateRow {
  id: string;
  name: string;
  title: string;
  body: string;
  buttonLabel: string;
  updatedAt: Date;
}

// ─────────────────────────────────────────────────────────────────────────────
// 미리보기 — 샘플 대상 1건
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 문자 미리보기용 샘플 대상 — 일반 명단 값과 개인 링크뿐이다. 번호 · 이메일 같은 개인정보 열은
 * 싣지 않는다(문자 본문 치환 재료가 아니다). inviteUrl 은 서버가 NEXT_PUBLIC_APP_URL 로 만든다.
 */
export const SmsPreviewSampleSchema = z.object({
  attrs: z.record(z.string(), z.string()),
  inviteUrl: z.string(),
  resid: z.number(),
});
export type SmsPreviewSample = z.infer<typeof SmsPreviewSampleSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 문자 회차 — 단체 발송 마법사 · 회차 목록 · 회차 상세
// ─────────────────────────────────────────────────────────────────────────────

/** 마법사에서 대상을 고른 조건 — 조사 대상 목록 주소와 같은 직렬화. 회차에 스냅샷으로 남는다. */
export const smsCampaignFilterSnapshotSchema = z
  .object({
    clauses: z
      .array(
        z.object({
          source: z.string().max(200),
          // 붙여넣기 ID 목록 인라인 상한(2,000개 ≈ 10KB)이 통과해야 한다.
          value: z.string().max(16_384),
          op: z.enum(['AND', 'OR']).nullable(),
        }),
      )
      .max(20)
      .optional(),
    headerClauses: z
      .array(
        z.object({
          source: z.string().max(200),
          mode: z.enum(['in', 'text', 'exact']),
          hv: z.string().max(2000),
        }),
      )
      .max(20)
      .optional(),
    unrespondedOnly: z.boolean().optional(),
  })
  .strict();

/** 한 문자 회차의 대상 상한 — 메시지 넣기 한 호출(10,000건) 안에 든다. */
export const SMS_CAMPAIGN_MAX_TARGETS = 10_000;

/** 단체 문자 회차 만들기 입력. */
export const createSmsCampaignInputSchema = z.object({
  surveyId: z.string().uuid(),
  smsTemplateId: z.string().uuid(),
  contactTargetIds: z
    .array(z.string().uuid())
    .min(1, '수신자를 1명 이상 선택하세요.')
    .max(SMS_CAMPAIGN_MAX_TARGETS, '한 번에 최대 10,000명까지 발송할 수 있습니다.'),
  filterSnapshot: smsCampaignFilterSnapshotSchema.optional(),
  /** 다음 순위로 보내기 — 빠지면 켜짐 */
  fallbackEnabled: z.boolean().optional(),
  /**
   * 만들기 요청의 식별자 — 화면이 발송 확인 창을 열 때 만든다. 같은 값으로 다시 오면(버튼 연타 ·
   * 끊긴 통신 뒤 재시도) 새 회차를 만들지 않고 먼저 만든 회차를 돌려준다.
   */
  requestId: z.string().uuid(),
});
export type CreateSmsCampaignInput = z.infer<typeof createSmsCampaignInputSchema>;

export const createSmsCampaignResultSchema = z.object({
  campaignId: z.string(),
  /** 수신자로 들어간 인원 */
  recipientCount: z.number(),
  /** 고른 대상 중 수신자로 들어가지 못하고 빠진 인원(번호 사정 · 컨택 결과 · 길이 초과) */
  excludedCount: z.number(),
  /** 가짜 발송으로 만들어졌는가 */
  simulated: z.boolean(),
});
export type CreateSmsCampaignResult = z.infer<typeof createSmsCampaignResultSchema>;

// ── 사전 점검 — 발송 확인 창 ──

/**
 * 고른 대상이 수신자에서 빠지는 이유. 하나만 붙는다 — 순서와 글자는 `lib/sms/send-exclusion`.
 * - contact_refused 컨택 결과 수신거부 · negative_code 부정적 컨택 결과
 * - missing 번호 없음 · not_mobile 휴대폰 번호 아님 · opted_out 수신거부 번호 · dead 없는 번호뿐
 * - too_long 치환 뒤 길이 초과
 */
export const smsExclusionCountsSchema = z.object({
  contact_refused: z.number(),
  negative_code: z.number(),
  missing: z.number(),
  not_mobile: z.number(),
  opted_out: z.number(),
  dead: z.number(),
  too_long: z.number(),
});
export type SmsExclusionCounts = z.infer<typeof smsExclusionCountsSchema>;
export type SmsExclusionReason = keyof SmsExclusionCounts;

/** 사전 점검 입력 — 회차 만들기와 같은 대상 · 같은 템플릿을 넘긴다. */
export const preflightSmsCampaignInputSchema = z.object({
  surveyId: z.string().uuid(),
  smsTemplateId: z.string().uuid(),
  contactTargetIds: z
    .array(z.string().uuid())
    .min(1, '수신자를 1명 이상 선택하세요.')
    .max(SMS_CAMPAIGN_MAX_TARGETS, '한 번에 최대 10,000명까지 발송할 수 있습니다.'),
});
export type PreflightSmsCampaignInput = z.infer<typeof preflightSmsCampaignInputSchema>;

/**
 * 발송을 막는 이유 — 순서와 문구는 `lib/sms/send-availability`.
 * - not_configured 문자 발송 서비스 연결 전 · retention_expired 개인정보 보관기한 지남
 * - night 밤 9시 ~ 아침 8시 · gateway_unavailable 한도 · 잔액을 조회하지 못함
 * - quota_exceeded 인원이 오늘 남은 한도를 넘음 · insufficient_balance 예상 비용이 잔액을 넘음
 */
export const smsSendBlockReasonValues = [
  'not_configured',
  'retention_expired',
  'night',
  'gateway_unavailable',
  'quota_exceeded',
  'insufficient_balance',
] as const;
export type SmsSendBlockReason = (typeof smsSendBlockReasonValues)[number];

/** 이번 발송의 계산 — 인원 × 단가와, 문자 발송 서비스에서 읽은 잔액 · 오늘 남은 한도. 금액은 원. */
export const smsSendQuoteSchema = z.object({
  recipientCount: z.number(),
  unitPrice: z.number(),
  /** 예상 비용 = 인원 × 단가 */
  estimatedCost: z.number(),
  balance: z.number(),
  quotaRemaining: z.number(),
  quotaLimit: z.number(),
});
export type SmsSendQuote = z.infer<typeof smsSendQuoteSchema>;

/**
 * 이번 문자가 어느 번호로 나가는가 — 회차를 만들 때와 같은 판정(`lib/sms/sender-number`의 `resolveSmsSender`):
 * 설문의 지금 팀의 번호 → 대표 발신번호. `teamNumberUnusable` 은 있던 팀 번호를 솔라피에서 쓸 수 없어 대표로
 * 넘어갔을 때만(노란 안내 재료). 쓸 번호가 없으면 막힘 — 발송 버튼이 꺼진다. 출처(팀 / 대표)는 화면에
 * 보이지 않는다(D19) — 번호 한 줄과 예외 안내뿐이다.
 */
export const smsSenderCheckSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ok'),
    /** 숫자만 */
    number: z.string(),
    teamNumberUnusable: z.object({ teamName: z.string(), teamNumber: z.string() }).nullable(),
  }),
  z.object({ kind: z.literal('blocked'), reason: z.literal('no_sender') }),
]);
export type SmsSenderCheck = z.infer<typeof smsSenderCheckSchema>;

/**
 * 지금 보내면 어떻게 되는가 — 발송 확인 창이 그대로 그린다.
 * real 실제로 나감 · simulated 가짜 발송 · blocked 막힘(이유와 문구가 같이 온다).
 * `quote` 는 한도 · 잔액을 읽었을 때만 있다(가짜 발송 · 야간에는 없다).
 */
export const smsSendCheckSchema = z.object({
  kind: z.enum(['real', 'simulated', 'blocked']),
  blockReason: z.enum(smsSendBlockReasonValues).nullable(),
  blockMessage: z.string().nullable(),
  quote: smsSendQuoteSchema.nullable(),
});
export type SmsSendCheck = z.infer<typeof smsSendCheckSchema>;

export const preflightSmsCampaignResultSchema = z.object({
  /** 고른 대상 수(중복 제거) */
  selectedCount: z.number(),
  /** 지금 보내면 수신자로 들어갈 인원 */
  sendCount: z.number(),
  /** 빠지는 인원 — 이유별 */
  excluded: smsExclusionCountsSchema,
  /** 테스트 파티션의 회차가 되는가 — 실제로 나가면 확인 창이 「요금이 나갑니다」를 붙인다 */
  isTest: z.boolean(),
  /** 발송 가능 판정 — 야간 · 한도 · 잔액과 예상 비용 */
  send: smsSendCheckSchema,
  /** 어느 번호로 나가는가 */
  sender: smsSenderCheckSchema,
});
export type PreflightSmsCampaignResult = z.infer<typeof preflightSmsCampaignResultSchema>;

/** 접수 실패한 회차의 「같은 대상으로 다시 보내기」 입력 — 결과는 회차 만들기와 같다. */
export const resendSmsCampaignInputSchema = z.object({
  surveyId: z.string().uuid(),
  /** 접수 실패한 단체 문자 회차 */
  campaignId: z.string().uuid(),
  /** 만들기 요청의 식별자 — 확인 창을 열 때 만든다(연타 · 재시도에도 새 회차는 하나) */
  requestId: z.string().uuid(),
});
export type ResendSmsCampaignInput = z.infer<typeof resendSmsCampaignInputSchema>;

/** 마법사 「필터 결과 전체 선택」 입력 · 결과. */
export const fetchSmsCandidateIdsInputSchema = z.object({
  surveyId: z.string().uuid(),
  filter: smsCampaignFilterSnapshotSchema,
});
export type FetchSmsCandidateIdsInput = z.infer<typeof fetchSmsCandidateIdsInputSchema>;

export const fetchSmsCandidateIdsResultSchema = z.object({
  ids: z.array(z.string()),
  total: z.number(),
});
export type FetchSmsCandidateIdsResult = z.infer<typeof fetchSmsCandidateIdsResultSchema>;

/** 마법사 대상 표의 한 줄 — 번호는 가린 표시(명단의 마스킹 힌트)만 싣는다. */
export interface SmsCandidateRow {
  id: string;
  resid: number;
  attrs: Record<string, string>;
  /** 문자 발송 순서상 첫 휴대폰 열의 마스킹 힌트. 후보 열에 값이 없으면 빈 글자 */
  phoneMasked: string;
  /**
   * 「발송 표 표시」를 켠 개인정보 열의 가린 값(column_key → 가린 값) — 조사 대상 목록과 같은 힌트이고
   * 평문은 싣지 않는다. 켠 열이 없거나 값이 없는 칸은 빠진다.
   */
  piiMasks?: Record<string, string>;
  /** 지금 맡겨진 컨택원 이름 — 컨택원 열을 켜지 않았거나(외부 주체 화면 포함) 배정이 없으면 null */
  assignmentName?: string | null;
  respondedAt: Date | null;
  responseStatus: string | null;
  progressPct: number | null;
  latestResultCode: string | null;
  /**
   * 최근 문자 상태(CONTEXT.md 「최근 문자 상태」) — 서버는 늘 채운다. 선택으로 둔 것은 필드 없이 만든 기존 화면
   * 테스트의 행을 고치지 않기 위해서다(02 의 표시 열 필드와 같은 이유).
   */
  latestSmsStatus?: SmsLatestStatus;
  /** 최근 한 통을 받은 방식 — 최근 한 통이 받음일 때만, 그 밖은 null */
  latestSmsChannel?: SmsDeliveryChannel | null;
}

/** 문자 회차 목록의 한 줄. */
export interface SmsCampaignListRow {
  id: string;
  runNumber: number;
  /** 발송 시점 제목 스냅샷(템플릿 글자 그대로 — 토큰은 치환 전) */
  title: string;
  status: SmsCampaignStatus;
  simulated: boolean;
  isTest: boolean;
  recipientCount: number;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  skippedUnsubscribedCount: number;
  estimatedCost: number | null;
  actualCost: number | null;
  costConfirmedAt: Date | null;
  createdAt: Date;
  completedAt: Date | null;
  /** 회차에 적힌 발신번호(숫자만) — 가짜 발송 회차는 빈 글자. 출처(팀 / 대표)는 싣지 않는다(D19) */
  senderNumber: string;
}

/** 문자 회차 상세 머리. */
export interface SmsCampaignDetail extends SmsCampaignListRow {
  kind: SmsCampaignKind;
  parentCampaignId: string | null;
  titleSnapshot: string;
  bodySnapshot: string;
  buttonLabelSnapshot: string;
  fallbackEnabled: boolean;
  rejectReason: string | null;
  deliveredRcsCount: number;
  deliveredLmsCount: number;
  startedAt: Date | null;
  /** 대체 회차면 원래(부모) 회차 — 부모가 지워졌으면 null */
  parent: { id: string; runNumber: number; kind: SmsCampaignKind } | null;
  /** 이 회차 아래 붙은 대체 회차(없는 번호 → 다음 순위 번호) — 아직 없으면 null */
  fallbackCampaign: { id: string; recipientCount: number } | null;
}

/** 수신자 줄에 붙는 다른 수신자의 번호 — 가린 표시와 열 이름만. */
export interface SmsRecipientNumberRef {
  /** 가린 표시(파기됐으면 파기 표식 — 화면은 `smsPhoneDisplay` 로 푼다) */
  phoneMask: string;
  phoneColumnKey: string;
}

/** 회차 상세 수신자 표의 한 줄 — 번호는 가린 표시와 열 이름만. */
export interface SmsRecipientRow {
  id: string;
  /** 조사 대상이 지워졌으면 null */
  contactTargetId: string | null;
  resid: number | null;
  attrs: Record<string, string>;
  /** 「발송 표 표시」를 켠 개인정보 열의 가린 값 — 대상 표(`SmsCandidateRow.piiMasks`)와 같다. 대상이 지워졌으면 빈 값 */
  piiMasks?: Record<string, string>;
  /** 지금 맡겨진 컨택원 이름 — 대상 표와 같다. 대상이 지워졌으면 null */
  assignmentName?: string | null;
  /**
   * 응답 — 대상 표와 같은 응답 매칭(조사 대상 목록의 응답 칸과 같다). 응답이 없거나 대상이 지워졌으면 null.
   * 지금 상태라 회차를 보낸 뒤에 시작 · 완료한 응답도 보인다.
   */
  responseStatus?: string | null;
  progressPct?: number | null;
  /** 가린 표시. 보관기한이 지나 파기된 번호면 파기 표식 — 화면은 `smsPhoneDisplay` 로 푼다 */
  phoneMask: string;
  phoneColumnKey: string;
  status: SmsRecipientStatus;
  statusCode: string | null;
  failureCategory: SmsFailureCategory | null;
  deliveryChannel: SmsDeliveryChannel | null;
  errorReason: string | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  failedAt: Date | null;
  /** 대체 회차의 수신자면 원래 수신자(없는 번호로 확정된 줄)의 번호 */
  source?: SmsRecipientNumberRef | null;
  /** 이 수신자가 없는 번호라 다음 순위로 한 통 더 나갔으면 그 번호 */
  fallback?: SmsRecipientNumberRef | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 단건 문자 — 조사 대상 상세의 단건 발송 창과 문자 기록
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 단건 창 번호 선택지의 상태 — 규칙과 글자는 `lib/sms/single-send`.
 * ok 보낼 수 있다 · dead 이 설문에서 없는 번호(고를 수는 있다) · opted_out 문자 수신거부 번호(고를 수
 * 없다) · not_mobile 휴대폰 번호 모양이 아니다(고를 수 없다)
 */
export const singleSmsNumberStateValues = ['ok', 'dead', 'opted_out', 'not_mobile'] as const;
export type SingleSmsNumberState = (typeof singleSmsNumberStateValues)[number];

/**
 * 단건 창의 컨택 결과 경고 — 단체 발송이면 컨택 결과로 빠지는 대상이다(이유는 제외 이유와 같은 두 값).
 * 단건은 담당자가 한 명을 직접 고른 것이라 **막지 않고 알리기만 한다**. 글자는 `lib/sms/single-send`.
 */
export const singleSmsContactResultValues = ['contact_refused', 'negative_code'] as const;
export type SingleSmsContactResult = (typeof singleSmsContactResultValues)[number];

/** 단건 창을 열 때 읽는 것 — 이 대상의 번호 선택지 · 미리보기 재료 · 지금 보내면 어떻게 되는가. */
export const singleSmsOptionsInputSchema = z.object({
  surveyId: z.string().uuid(),
  contactTargetId: z.string().uuid(),
});
export type SingleSmsOptionsInput = z.infer<typeof singleSmsOptionsInputSchema>;

/** 번호 선택지 하나 — **열 이름과 가린 번호뿐이다.** 번호 평문은 경계를 건너지 않는다. */
export const singleSmsNumberOptionSchema = z.object({
  /** 명단 휴대폰 열(contact_pii.column_key) — 발송 요청에 그대로 돌려보낸다 */
  columnKey: z.string(),
  /** 컬럼 설정의 열 이름 */
  label: z.string(),
  /** `010-****-5678`. 휴대폰 번호 모양이 아닌 칸은 빈 글자 */
  phoneMask: z.string(),
  state: z.enum(singleSmsNumberStateValues),
  selectable: z.boolean(),
});
export type SingleSmsNumberOptionRow = z.infer<typeof singleSmsNumberOptionSchema>;

export const singleSmsOptionsResultSchema = z.object({
  /** 문자 발송 순서대로 */
  numbers: z.array(singleSmsNumberOptionSchema),
  /** 번호 판정이 고른 열 — 보낼 번호가 없으면 null(담당자가 직접 고른다) */
  defaultColumnKey: z.string().nullable(),
  /** 컨택 결과가 수신거부 · 부정적 결과인 대상인가 — 창이 경고 한 줄을 보인다. 해당 없으면 null */
  contactResult: z.enum(singleSmsContactResultValues).nullable(),
  /** 이 대상의 일반 명단 값과 개인 링크 — 미리보기 치환 재료 */
  sample: SmsPreviewSampleSchema,
  /** 테스트 파티션의 대상인가 — 「실제로 발송됩니다」 안내 */
  isTest: z.boolean(),
  /** 지금 보내면 어떻게 되는가 — 단체 발송과 같은 발송 가능 판정 */
  sendMode: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('real') }),
    z.object({ kind: z.literal('simulated') }),
    z.object({ kind: z.literal('blocked'), message: z.string() }),
  ]),
  /** 어느 번호로 나가는가 — 단체와 같은 판정 */
  sender: smsSenderCheckSchema,
});
export type SingleSmsOptionsResult = z.infer<typeof singleSmsOptionsResultSchema>;

/** 단건 문자 발송 입력 — 번호는 값이 아니라 **열**로 고른다(평문이 경계를 건너지 않는다). */
export const sendSingleSmsInputSchema = z.object({
  surveyId: z.string().uuid(),
  contactTargetId: z.string().uuid(),
  smsTemplateId: z.string().uuid(),
  columnKey: z.string().min(1).max(200),
  /** 다음 순위로 보내기 — 빠지면 켜짐 */
  fallbackEnabled: z.boolean().optional(),
  /** 발송 요청의 식별자 — 창을 열 때 만든다. 같은 값으로 다시 오면 새 회차를 만들지 않는다 */
  requestId: z.string().uuid(),
});
export type SendSingleSmsInput = z.infer<typeof sendSingleSmsInputSchema>;

export const sendSingleSmsResultSchema = z.object({
  campaignId: z.string(),
  /** 가짜 발송으로 만들어졌는가 */
  simulated: z.boolean(),
});
export type SendSingleSmsResult = z.infer<typeof sendSingleSmsResultSchema>;

/** 조사 대상 상세 「문자 발송 현황」의 한 줄 — 이 대상에게 나간 문자 한 통과 그 결과. */
export interface SmsHistoryRow {
  /** sms_recipients.id */
  id: string;
  campaignId: string;
  kind: SmsCampaignKind;
  runNumber: number;
  /** 이 대상에게 나간 제목(치환 뒤) */
  title: string;
  /** 가짜 발송 회차인가 — 실제로 나가지 않았다 */
  simulated: boolean;
  /** 가린 표시. 보관기한이 지나 파기된 번호면 파기 표식 — 화면은 `smsPhoneDisplay` 로 푼다 */
  phoneMask: string;
  /** 번호를 꺼낸 명단 휴대폰 열 */
  phoneColumnKey: string;
  status: SmsRecipientStatus;
  failureCategory: SmsFailureCategory | null;
  deliveryChannel: SmsDeliveryChannel | null;
  errorReason: string | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  failedAt: Date | null;
  createdAt: Date;
}

// ─────────────────────────────────────────────────────────────────────────────
// 문자 수신거부 번호 — 관리자 「문자 수신거부」 페이지(설문 밖, 전사 공통)
// ─────────────────────────────────────────────────────────────────────────────

/** 목록 한 쪽의 행 수 */
export const SMS_OPTOUT_PAGE_SIZE = 50;

/** 목록 조회 입력. `search` 는 번호 전체다 — 서버가 해시로 바꿔 대조한다(평문 비교 없음). */
export const listSmsOptoutInputSchema = z.object({
  page: z.number().int().min(1).max(100_000).default(1),
  search: z.string().max(40).optional(),
});
export type ListSmsOptoutInput = z.infer<typeof listSmsOptoutInputSchema>;

/** 목록 행 — 가린 번호 · 출처 · 등록일뿐이다. 번호 평문 · 암호문 · 해시는 경계를 건너지 않는다. */
export const smsOptoutRowSchema = z.object({
  id: z.string(),
  /** `010-****-5678` */
  phoneMask: z.string(),
  source: z.enum(smsOptoutSourceValues),
  registeredAt: z.date(),
});
export type SmsOptoutRow = z.infer<typeof smsOptoutRowSchema>;

export const smsOptoutListSchema = z.object({
  rows: z.array(smsOptoutRowSchema),
  /** 조건(찾기)에 맞는 전체 행 수 */
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  /** 찾는 값이 휴대폰 번호 모양이 아닐 때의 안내. 아니면 null */
  searchProblem: z.string().nullable(),
});
export type SmsOptoutList = z.infer<typeof smsOptoutListSchema>;

/** 들여오기 결과 — 「새로 N · 이미 있음 N · 번호 아님 N」 */
export const smsOptoutImportResultSchema = z.object({
  added: z.number(),
  existing: z.number(),
  invalid: z.number(),
});
export type SmsOptoutImportResult = z.infer<typeof smsOptoutImportResultSchema>;

export const removeSmsOptoutInputSchema = z.object({ id: z.string().uuid() });
export type RemoveSmsOptoutInput = z.infer<typeof removeSmsOptoutInputSchema>;

export const removeSmsOptoutResultSchema = z.object({ removed: z.boolean() });
export type RemoveSmsOptoutResult = z.infer<typeof removeSmsOptoutResultSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 문자 달 정산 — 비용 화면 「문자」 탭(ADR-0048 · CONTEXT.md 「문자 달 정산」)
// ─────────────────────────────────────────────────────────────────────────────

/** 지금 솔라피 단가 한 줄 — 보여 주기만 하고 계산에 쓰지 않는다. */
export type SmsUnitPriceLine =
  | { kind: 'ok'; lms: number; rcsLms: number | null }
  /** 솔라피 연결 전(env 가 비었다) — 가짜 발송만 도는 환경이라 단가가 없다 */
  | { kind: 'not_connected' }
  /** 조회 실패 — 화면은 계속 그린다 */
  | { kind: 'unavailable' };

/**
 * 한 줄(팀 · 미배정 · 합계)의 사용량. 통수는 실제로 나간 문자(`sent_at` 있는 수신자)만 센다.
 * 받음 RCS · 받음 LMS · 실패는 결과가 정해진 것만이라 셋의 합이 보낸 통수보다 작을 수 있다(결과 대기).
 */
export interface SmsUsageCounts {
  sent: number;
  deliveredRcs: number;
  deliveredLms: number;
  failed: number;
  /** 실패 중 솔라피가 환급하지 않는 것(스팸 3054) — 엑셀 설문별 시트에만 */
  chargedFailed: number;
  /** 보낸 통수 중 테스트 회차의 것 */
  testSent: number;
  /** 결과가 아직 없는 통수 = 보냄 − (받음 RCS + 받음 LMS + 실패) */
  resultPending: number;
  /** 실제 비용(원). 잠정 묶음은 「나간 통수 × 회차 예상 단가」를 묶음마다 반올림해 더한 값 */
  costKrw: number;
  /** 이 줄에 든 잠정 묶음 수(과금 미정 포함) — 0 보다 크면 금액에 「잠정 포함」 */
  provisionalBatches: number;
  /** 평균 단가(원, 소수) — 과금이 확정된 묶음만으로 센다. 확정 묶음이 없으면 null */
  averageUnitPriceKrw: number | null;
}

export interface SmsTeamUsageRow extends SmsUsageCounts {
  teamId: string;
  name: string;
  /** 해산한 팀 — 쓴 것이 있을 때만 줄이 선다 */
  archived: boolean;
}

/** 팀 없는 설문의 발송(미배정 줄) — 알림이 설문 이름 · 통수를 보인다. */
export interface SmsUnassignedUsage extends SmsUsageCounts {
  surveys: { surveyId: string; title: string; sent: number }[];
}

/** 회차별 발송 표의 한 줄 — 그 달에 묶음이 있는 회차. */
export interface SmsMonthCampaignRow {
  campaignId: string;
  surveyId: string;
  surveyTitle: string;
  /** 설문을 지웠으면 회차 화면으로 잇지 않는다 */
  surveyDeleted: boolean;
  teamName: string | null;
  kind: SmsCampaignKind;
  runNumber: number;
  isTest: boolean;
  status: SmsCampaignStatus;
  /** 이 달의 첫 묶음 발송 시각 */
  firstSentAt: Date;
  /** 이 달 통수 */
  sent: number;
  /** 이 달 금액 */
  costKrw: number;
  /** 이 달 묶음 중 잠정이 있다 */
  provisional: boolean;
  /** 이 달 잠정 묶음 수(과금 미정 포함) */
  provisionalBatches: number;
}

/** 설문별 줄 — 확정 스냅샷 · 엑셀 「설문별 통수」 시트의 재료. 통수는 실제로 나간 문자. */
export interface SmsMonthSurveyRow {
  /**
   * 확정한 달에서 확정 뒤 설문을 지웠으면 null(제목은 확정 때 사본) — 행 삭제와 소프트 삭제 둘 다(읽을 때 `deleted_at` 을
   * 본다). 링크를 걸지 않는다. 지금 계산 달의 지운 설문은 회차 줄의 `surveyDeleted` 가 알린다.
   */
  surveyId: string | null;
  surveyTitle: string;
  teamId: string | null;
  teamName: string | null;
  bulkSent: number;
  singleSent: number;
  fallbackSent: number;
  testSent: number;
  failed: number;
  chargedFailed: number;
  sent: number;
  costKrw: number;
  provisional: boolean;
}

/**
 * 확정할 수 없는 이유 — 진행 중인 달 · 잠정(과금 미정 포함) 묶음이 남음 · 이미 확정한 달. 확정 procedure 의
 * 거부 사유(`ORPCError` 의 `data.reason`)도 같은 말이다.
 */
export type SmsMonthConfirmBlock = 'month_not_ended' | 'pending_batches' | 'already_confirmed';

/** 확정한 달의 확정 기록 — 이 칸이 있으면 요약의 숫자는 확정 때 고정된 숫자다. */
export interface SmsMonthSettlementRef {
  id: string;
  confirmedAt: Date;
  confirmedByEmail: string | null;
  /** 달 순서로 가장 늦은 살아 있는 확정인가 — 이것만 취소할 수 있다 */
  isLatestConfirmed: boolean;
}

/** 문자 달 정산 확정 입력 — 화면이 보던 달. 숫자는 서버가 트랜잭션 안에서 다시 센다. */
export const ConfirmSmsSettlementInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});
export type ConfirmSmsSettlementInput = z.infer<typeof ConfirmSmsSettlementInput>;

/** 문자 달 정산 확정 취소 입력. */
export const CancelSmsSettlementInput = z.object({
  settlementId: z.string().uuid(),
});
export type CancelSmsSettlementInput = z.infer<typeof CancelSmsSettlementInput>;

/** 한 달(한국 시간 1일 0시 ~ 다음 달 1일 0시)의 문자 사용량 요약. */
export interface SmsMonthSummary {
  /** `YYYY-MM` */
  monthKey: string;
  /** 한국 시간 그달 1일 0시 */
  monthStart: Date;
  /** 한국 시간 다음 달 1일 0시(이 시각은 들지 않는다) */
  monthEnd: Date;
  /** `2026-12-01` · `2026-12-31` */
  startLabel: string;
  endLabel: string;
  /** 지금 이 달이 진행 중이다 */
  isCurrent: boolean;
  teams: SmsTeamUsageRow[];
  unassigned: SmsUnassignedUsage;
  total: SmsUsageCounts;
  /** 잠정 묶음 수(과금 미정 포함) — 「잠정 N건」 */
  pendingBatches: number;
  /** 그중 보낸 지 14일이 넘은 것 — 「과금 미정 N건」(기준은 지금 시각) */
  overdueBatches: number;
  campaigns: SmsMonthCampaignRow[];
  surveys: SmsMonthSurveyRow[];
  /** 확정할 수 있는가(달이 끝났고 잠정 0 · 아직 확정 안 함) */
  canConfirm: boolean;
  confirmBlock: SmsMonthConfirmBlock | null;
  /**
   * 확정한 달이면 그 확정 기록 — 그때 teams · unassigned · total · surveys 는 확정 표의 고정 숫자이고 campaigns 는
   * 비어 있다(회차 표 대신 설문별 표). 없거나 null 이면 지금 계산이다.
   */
  settlement?: SmsMonthSettlementRef | null;
}

/** 달 고르기의 한 칸. */
export interface SmsMonthOption {
  monthKey: string;
  startLabel: string;
  endLabel: string;
  isCurrent: boolean;
  totalCostKrw: number;
  /** 이 달에 잠정 묶음이 있다 */
  provisional: boolean;
}

/** 문자 탭 화면 한 벌 — RSC 가 서비스를 직접 불러 props 로 넘긴다. */
export interface SmsMonthOverview {
  /** 문자를 보낸 달(최근순, 지금 달 포함). 지금 달만 있고 발송이 없으면 그 한 칸 */
  months: SmsMonthOption[];
  /** 고른 달의 요약 */
  summary: SmsMonthSummary;
  /** 문자를 실제로 보낸 적이 한 번도 없다(빈 상태 문구) */
  hasAnySms: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 문자 발신번호 — 대표 발신번호 · 팀 발신번호(CONTEXT.md 「문자 발신번호」, `sms.senders.*` 슈퍼어드민 전용)
// ─────────────────────────────────────────────────────────────────────────────

/** 솔라피에서의 상태 — 쓸 수 있음 · 쓸 수 없음(만료 · 심사 중 · 목록에 없음) · 모름(연결 전 · 조회 실패) */
export const smsSenderStatusValues = ['active', 'inactive', 'unknown'] as const;
export type SmsSenderStatus = (typeof smsSenderStatusValues)[number];

const smsSenderNumberViewSchema = z.object({
  /** 숫자만 — 화면은 `formatSenderNumber` 로 하이픈을 넣는다 */
  number: z.string(),
  status: z.enum(smsSenderStatusValues),
  /** 솔라피가 준 만료 시각(ISO) — 모르면 null */
  expiresAt: z.string().nullable(),
});
export type SmsSenderNumberView = z.infer<typeof smsSenderNumberViewSchema>;

export const smsSendersOverviewSchema = z.object({
  /** 대표 발신번호 — 등록돼 있지 않으면 null */
  defaultSender: smsSenderNumberViewSchema.nullable(),
  /** 번호를 등록한 팀만(해산한 팀 제외) */
  teams: z.array(smsSenderNumberViewSchema.extend({ teamId: z.string() })),
  /** 솔라피 목록을 받지 못했다 — 상태 · 만료 표시를 생략한다 */
  lookupFailed: z.boolean(),
});
export type SmsSendersOverview = z.infer<typeof smsSendersOverviewSchema>;

export const SetDefaultSmsSenderInput = z.object({ number: z.string().max(40) });
export type SetDefaultSmsSenderInput = z.infer<typeof SetDefaultSmsSenderInput>;

/** `number` 가 null(빈 칸)이면 팀 번호를 지운다 — 그 팀은 대표 발신번호로 */
export const SetTeamSmsSenderInput = z.object({
  teamId: z.string().uuid(),
  number: z.string().max(40).nullable(),
});
export type SetTeamSmsSenderInput = z.infer<typeof SetTeamSmsSenderInput>;

/** 번호 저장을 거부한 이유 — `ORPCError` 의 `data.reason` 으로 실린다 */
export const smsSenderSaveRejectReasons = [
  'invalid_format',
  'not_registered',
  'not_active',
  'lookup_failed',
] as const;
export type SmsSenderSaveRejectReason = (typeof smsSenderSaveRejectReasons)[number];

export const SMS_SENDER_SAVE_REJECT_MESSAGE: Record<SmsSenderSaveRejectReason, string> = {
  invalid_format: '전화번호 모양이 아닙니다.',
  not_registered: '솔라피에 등록되지 않은 번호입니다. 솔라피 콘솔에서 먼저 등록하세요.',
  not_active: '솔라피에서 쓸 수 없는 번호입니다(만료).',
  lookup_failed: '솔라피에 확인하지 못했습니다. 잠시 뒤 다시 저장하세요.',
};
