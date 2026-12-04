import * as z from 'zod';

import { HEADER_FILTER_VALUE_MAX_LENGTH } from '@/lib/operations/filter-shared';
import type { CampaignFilterSnapshot } from '@/shared/contracts/mail';
import { BillingForecastSchema } from '@/shared/contracts/mail-io';

export type { CampaignFilterSnapshot };

/**
 * mail_campaigns.filter_snapshot — 마법사 ②단계 필터 조건 보존 스키마.
 * .strict() + clauses max20 + legacy 필드 포함은 원본 campaign-actions.ts 와 동일.
 * z.infer 가 contracts/mail 의 CampaignFilterSnapshot 와 호환되도록 모델링하되,
 * service 내부에서 as CampaignFilterSnapshot 캐스팅(원본 패턴 보존).
 */
export const FilterSnapshotSchema = z
  .object({
    clauses: z
      .array(
        z.object({
          source: z.string().max(200),
          // 붙여넣기 ID 목록 인라인 상한(2,000개 ≈ 10KB)이 통과해야 한다 — 요청 헤더 한계(16KB)와 동일.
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
          // 위저드 깔때기가 같은 상수로 적용 전에 막는다 — 화면이 건 조건을 스냅샷이 거부하지 않게.
          hv: z.string().max(HEADER_FILTER_VALUE_MAX_LENGTH),
        }),
      )
      .max(20)
      .optional(),
    unrespondedOnly: z.boolean().optional(),
    unopenedFromCampaignId: z.string().uuid().optional(),
    unopenedAfterDays: z.number().int().min(0).max(365).optional(),
    // legacy (기존 저장 단체 메일 읽기 호환)
    qfield: z.enum(['all', 'resid', 'email', 'group', 'biz']).optional(),
    q: z.string().optional(),
    resultCodes: z.array(z.string()).optional(),
    groupValues: z.array(z.string()).optional(),
  })
  .strict();
export type FilterSnapshot = z.infer<typeof FilterSnapshotSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// createCampaign
// ─────────────────────────────────────────────────────────────────────────────

export const CreateCampaignInput = z.object({
  surveyId: z.string().uuid(),
  mailTemplateId: z.string().uuid(),
  title: z.string().min(1, '메일 제목을 입력하세요.').max(200),
  contactTargetIds: z
    .array(z.string().uuid())
    .min(1, '수신자를 1명 이상 선택하세요.')
    .max(10_000, '한 번에 최대 10,000명까지 발송 가능합니다.'),
  filterSnapshot: FilterSnapshotSchema.optional(),
  /**
   * 다음 순위로 보내기 — 반송·거부되면 발송 주소 순서의 다음 이메일로 한 통 더 보낼지.
   * 빠지면 켜짐으로 본다(배포 전에 열어 둔 화면의 요청 = 지금까지의 동작).
   */
  fallbackEnabled: z.boolean().optional(),
});
export type CreateCampaignInput = z.infer<typeof CreateCampaignInput>;

export const CreateCampaignResult = z.object({
  campaignId: z.string(),
  queuedCount: z.number(),
  skippedCount: z.number(),
});
export type CreateCampaignResult = z.infer<typeof CreateCampaignResult>;

// ─────────────────────────────────────────────────────────────────────────────
// cancelCampaign
// ─────────────────────────────────────────────────────────────────────────────

export const CancelCampaignInput = z.object({
  surveyId: z.string().uuid(),
  campaignId: z.string().uuid(),
});
export type CancelCampaignInput = z.infer<typeof CancelCampaignInput>;

// ─────────────────────────────────────────────────────────────────────────────
// resyncCampaign
// ─────────────────────────────────────────────────────────────────────────────

export const ResyncCampaignInput = z.object({
  surveyId: z.string().uuid(),
  campaignId: z.string().uuid(),
});
export type ResyncCampaignInput = z.infer<typeof ResyncCampaignInput>;

export const ResyncCampaignResult = z.object({
  /** Resend 에 상태를 되물은 수신자 수 (message id 보유 + 미종결 상태) */
  checked: z.number(),
  /** 실제로 상태가 전이된 수신자 수 */
  updated: z.number(),
});
export type ResyncCampaignResult = z.infer<typeof ResyncCampaignResult>;

// ─────────────────────────────────────────────────────────────────────────────
// fetchCandidateIds
// ─────────────────────────────────────────────────────────────────────────────

export const FetchCandidateIdsInput = z.object({
  surveyId: z.string().uuid(),
  filter: FilterSnapshotSchema,
});
export type FetchCandidateIdsInput = z.infer<typeof FetchCandidateIdsInput>;

export const FetchCandidateIdsResult = z.object({
  ids: z.array(z.string()),
  total: z.number(),
  truncated: z.boolean(),
});
export type FetchCandidateIdsResult = z.infer<typeof FetchCandidateIdsResult>;

// ─────────────────────────────────────────────────────────────────────────────
// previewPreflight
// ─────────────────────────────────────────────────────────────────────────────

export const PreviewPreflightInput = z.object({
  surveyId: z.string().uuid(),
  selectedContactIds: z.array(z.string().uuid()).max(10_000),
});
export type PreviewPreflightInput = z.infer<typeof PreviewPreflightInput>;

export const PreviewPreflightResult = z.object({
  validCount: z.number(),
  unsubscribedCount: z.number(),
  excludedByCodeCount: z.number(),
  emailMissingCount: z.number(),
  bouncedCount: z.number(),
  notFoundCount: z.number(),
  /** 이번 주기 정산 예측 — 관리자에게만 채운다(게스트·예측 실패는 null). 발송을 막지 않는다 */
  billingForecast: BillingForecastSchema.nullable(),
});
export type PreviewPreflightResult = z.infer<typeof PreviewPreflightResult>;

// ─────────────────────────────────────────────────────────────────────────────
// 단건 발송
// ─────────────────────────────────────────────────────────────────────────────

export const SendSingleCampaignInput = z.object({
  surveyId: z.string().uuid(),
  contactTargetId: z.string().uuid(),
  mailTemplateId: z.string().uuid(),
  /** 다음 순위로 보내기 — 빠지면 켜짐(CreateCampaignInput 과 같은 뜻). */
  fallbackEnabled: z.boolean().optional(),
});
export type SendSingleCampaignInput = z.infer<typeof SendSingleCampaignInput>;
