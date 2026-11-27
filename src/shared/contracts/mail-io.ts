// 메일 경계 계약 — 미리보기 샘플과 메일 콘솔 read model 행.
// 같은 폴더의 mail.ts — DB 에 저장되는 JSONB 문서 어휘. 이 파일 — 서버와 UI 사이 경계를 건너는 모양.
// client-safe — zod 밖 런타임 의존 없음(server-only·Node·DB 없음).
import * as z from 'zod';

import type {
  MailCampaignKind,
  MailCampaignStatus,
  MailLinkKind,
  MailRecipientStatus,
} from '@/shared/contracts/mail';

// ─────────────────────────────────────────────────────────────────────────────
// 템플릿 미리보기 — 해당 설문의 컨택 1건 샘플
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 메일 템플릿 미리보기용 — 해당 설문의 첫 컨택 1건 샘플.
 * inviteUrl 은 서버에서 NEXT_PUBLIC_APP_URL 기준으로 빌드된 값.
 */
export const MailPreviewSampleSchema = z.object({
  attrs: z.record(z.string(), z.string()),
  inviteUrl: z.string(),
  email: z.string().nullable(),
  resid: z.number(),
  /** 샘플이 테스트 조사 대상자다 — 초대 링크가 눌러서 열리는 테스트 링크다(테스트 모드가 켜진 설문) */
  isTest: z.boolean().optional(),
});
export type MailPreviewSample = z.infer<typeof MailPreviewSampleSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 단체 메일 콘솔 read model 행 — RSC 가 SQL 로 뽑아 클라이언트 표에 props 로 넘기는 모양.
// 조회 자체는 server/mail/services 소관이고 여기는 모양만 둔다.
// ─────────────────────────────────────────────────────────────────────────────

export interface CampaignRow {
  id: string;
  runNumber: number;
  /** 'fallback' 이면 대체 발송 회차 — 회차 번호 대신 「대체」로 보인다 */
  kind: MailCampaignKind;
  isTest: boolean;
  title: string;
  status: MailCampaignStatus;
  mailTemplateId: string | null;
  templateName: string | null;
  recipientCount: number;
  queuedCount: number;
  sentCount: number;
  deliveredCount: number;
  openedCount: number;
  /**
   * 이 회차에서 메일의 설문 링크를 누른 수신자 수(사람 수, 보관된 수신자 제외) — CONTEXT.md 「링크 클릭」.
   * 집계 열이 아니라 조회할 때 센다. 눌렀다는 것이지 응답했다는 것이 아니다.
   */
  clickedCount: number;
  bouncedCount: number;
  complainedCount: number;
  failedCount: number;
  skippedUnsubscribedCount: number;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  createdBy: string | null;
}

/**
 * 조사 대상 한 명의 링크 클릭 상태 — 저장하는 값이 아니라 읽을 때 계산하는 값이다(CONTEXT.md 「링크 클릭」).
 * 'clicked' 는 어느 발송 회차에서든 설문 링크를 한 번이라도 눌렀다, 'not_clicked' 는 발송 이력은 있는데 누르지
 * 않았다. 발송 이력이 없으면 null 이다. 조사 대상 목록·엑셀·단체 메일 위저드의 행이 싣는다.
 */
export type LinkClickState = 'clicked' | 'not_clicked';

/**
 * 수신자가 누른 링크 한 줄 — 링크 종류마다(그 밖의 링크는 주소마다) 하나이고 시각은 처음 누른 때다
 * (CONTEXT.md 「링크 클릭」). 설문·수신거부 링크는 주소를 싣지 않는다.
 */
export interface RecipientLinkClick {
  kind: MailLinkKind;
  url: string | null;
  firstClickedAt: Date;
}

// 단체 메일 detail 의 recipients 목록 (status 필터 + email 검색 + 페이지네이션)
export interface CampaignRecipientRow {
  id: string;
  contactTargetId: string | null;
  contactResid: number | null;
  /** 조사 대상 attrs 전체 — 컬럼 스킴의 showInMail 열을 표에 띄우기 위해 실어 보낸다 */
  contactAttrs: Record<string, string>;
  /** 메일 표시를 켠 개인정보 열의 마스킹 힌트 (column_key → 힌트). 켠 열이 없으면 빈 객체 */
  contactPiiMasks: Record<string, string>;
  /** 대상이 지금 맡겨진 컨택원 이름 — 메일 표시를 켠 비게스트 화면에서만 싣는다. 배정 없음이면 null */
  contactAssignmentName: string | null;
  emailMasked: string;
  status: MailRecipientStatus;
  /** contact_targets.unsubscribed_at — 발송 status 와 별도. 수신거부 후 badge 표시용. */
  unsubscribedAt: Date | null;
  resendMessageId: string | null;
  errorReason: string | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  openedAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;
  /** 컨택 최신 회차의 result_code — 조사 대상 목록의 컨택결과 컬럼과 같은 값. */
  latestResultCode: string | null;
  /** 이 회차의 메일에서 누른 링크 — 설문 링크 · 수신거부 · 그 밖의 링크 순. 누른 것이 없으면 빈 배열. */
  linkClicks: RecipientLinkClick[];
}

export interface CampaignCandidateRow {
  id: string;
  resid: number;
  email: string;
  emailMasked: string;
  attrs: Record<string, string>;
  /** 메일 표시를 켠 개인정보 열의 마스킹 힌트 (column_key → 힌트). 켠 열이 없으면 빈 객체 */
  piiMasks: Record<string, string>;
  /** 대상이 지금 맡겨진 컨택원 이름 — 메일 표시를 켠 비게스트 화면에서만 싣는다. 배정 없음이면 null */
  assignmentName: string | null;
  respondedAt: Date | null;
  /**
   * 매칭 응답의 status — 표시와 필터가 같은 축을 보게 하는 값.
   * respondedAt 은 완료 시각만 담아 진행중·이탈을 미응답과 구분하지 못한다.
   */
  responseStatus: string | null;
  /** 미완료 응답의 진척률 — 상태 pill 의 부속 표시 (조사 대상 목록과 같은 규칙). */
  progressPct: number | null;
  latestResultCode: string | null;
  /** 가장 최근 단체 메일에서의 수신 status. 발송 이력 없으면 null — 재전송 명단 대조용. */
  latestMailStatus: MailRecipientStatus | null;
  /**
   * 링크 클릭 상태 — 조사 대상 목록의 「링크 클릭」 열과 같은 값·같은 식(CONTEXT.md 「링크 클릭」).
   * 발송 이력이 없으면 null. 독촉 대상 고르기에 쓴다.
   */
  linkClick: LinkClickState | null;
}

/** 미리보기 정렬 — 번호 / 응답여부 / 수신 상황 / 최근 결과코드. 이메일은 암호문이라 정렬이 없다. */
export type CampaignSortKey = 'resid' | 'responded' | 'mailStatus' | 'resultCode';

/**
 * 미리보기 표의 실제 정렬 — 위 넷에 더해 컬럼 설정의 기본 정렬 열(`attrs.<key>`) 하나.
 * 주소에 정렬이 없으면 그 열 오름차순으로 열린다(`lib/contacts/default-sort`).
 */
export type CampaignListSortKey = CampaignSortKey | `attrs.${string}`;

export type CampaignSortDir = 'asc' | 'desc';

export interface CampaignExclusionCounts {
  /** unsubscribed_at IS NOT NULL */
  unsubscribed: number;
  /** 부정 결과코드 마킹 (수신거부 아님) */
  negativeCode: number;
  /** email PII 부재 (위 둘 아님) */
  emailMissing: number;
  /** 반송 이력 — 현재 이메일이 반송 당시 주소와 동일 (위 셋 아님) */
  bounced: number;
}

export interface UnsubscribedContactRow {
  id: string;
  resid: number;
  emailMasked: string;
  attrs: Record<string, string>;
  /** 메일 표시를 켠 개인정보 열의 마스킹 힌트 (column_key → 힌트). 켠 열이 없으면 빈 객체 */
  piiMasks: Record<string, string>;
  /** 대상이 지금 맡겨진 컨택원 이름 — 메일 표시를 켠 비게스트 화면에서만 싣는다. 배정 없음이면 null */
  assignmentName: string | null;
  /** 링크 수신거부 시각. 결과코드 축으로만 수신거부면 null */
  unsubscribedAt: Date | null;
  /** 최근 결과코드가 수신거부인 회차의 시각. 그 축이 아니면 null */
  resultUnsubscribedAt: Date | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 단체 메일 발송 확인 창의 정산 예측 (PRD §7) — 관리자에게만 채운다
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 이번 단체 메일을 보내면 지금 주기가 어떻게 되는가. 메일 비용 화면과 같은 집계·같은 정산 규칙으로 계산한다.
 * 막지 않는다 — 보여 주기만 한다.
 */
export const BillingForecastSchema = z.object({
  /** 이번 발송 전 남은 포함 통수 — 0 에서 멈춘다 */
  remainingIncluded: z.number(),
  /** 이 설문의 정산 팀. 미배정 설문이면 null. `remainingShare` 가 음수면 그만큼 몫을 넘겼다 */
  team: z.object({ name: z.string(), remainingShare: z.number() }).nullable(),
  /** 이번 발송 뒤 주기 전체의 예상 초과 통수 */
  projectedOverage: z.number(),
  /** 그 초과의 1,000통 묶음 수(올림) */
  projectedOverageBundles: z.number(),
  /** 그 초과 비용(원) */
  projectedOverageCostKrw: z.number(),
  /** 몫의 출처 — `ShareStatus` 와 같은 어휘 */
  shareStatus: z.enum(['saved', 'provisional-equal', 'no-teams']),
});
export type BillingForecast = z.infer<typeof BillingForecastSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 메일 비용 정산 화면 행 (/admin/billing/mail-cost)
// ─────────────────────────────────────────────────────────────────────────────

/** 회차 한 줄 — 통수는 **그 주기 안에서 나간** 수신자 수다(경계를 넘긴 회차는 두 주기에 나뉜다). */
export interface CampaignCycleRow {
  campaignId: string;
  surveyId: string;
  surveyTitle: string;
  /** 설문이 붙은 정산 팀 이름. 미배정이면 null */
  teamName: string | null;
  runNumber: number;
  kind: MailCampaignKind;
  title: string;
  status: MailCampaignStatus;
  startedAt: Date;
  completedAt: Date | null;
  billableCount: number;
  isTest: boolean;
  archivedAt: Date | null;
}

/** 팀별 정산 한 줄 (CONTEXT.md 「팀별 정산」). */
export interface TeamSettlementRow {
  teamId: string;
  name: string;
  archived: boolean;
  /** 이 주기의 팀 몫(통) */
  share: number;
  /** 이 주기에 이 팀 설문이 보낸 통수 */
  sent: number;
  /** 몫을 넘긴 양 — 몫 안이면 0 */
  overShare: number;
  /** 부담 금액(원) */
  costKrw: number;
}

/** 미배정 — 팀 없는 설문의 발송 + 받은 메일 + 회신 전달. 통수·초과량에 들고 청구는 없다. */
export interface UnassignedUsage {
  /** 미배정 통수 합 */
  sent: number;
  /** 받은 메일 통수 */
  receivedCount: number;
  /** 회신 전달·답장 중계로 나간 통수 */
  forwardedCount: number;
  /** 이 주기에 보낸 팀 없는 설문 — 경고 목록 */
  surveys: Array<{ surveyId: string; title: string; count: number }>;
}

/**
 * 몫의 출처 — saved: 그 요금제 기간에 저장한 몫 · provisional-equal: 저장한 몫이 없어 활성 팀 균등으로
 * 임시 계산(확정 불가) · no-teams: 팀이 없어 전부 미배정.
 */
export type ShareStatus = 'saved' | 'provisional-equal' | 'no-teams';

/** 확정 때 굳힌 설문 한 줄 — 확정 주기의 회차 표 대신 이것을 그린다(설문을 지워도 남는다). */
export interface SettledSurveyRow {
  /** 확정 뒤 설문을 지웠으면 null */
  surveyId: string | null;
  /** 확정 때 설문 제목 */
  title: string;
  /** 확정 때 팀 이름. 미배정이면 null */
  teamName: string | null;
  bulkCount: number;
  singleCount: number;
  fallbackCount: number;
}

/** 확정된 주기의 확정 기록. */
export interface CycleSettlementRef {
  id: string;
  confirmedAt: Date;
  confirmedByEmail: string | null;
  /** 주기 순서로 가장 늦은 살아 있는 확정인가 — 이것만 취소할 수 있다 */
  isLatestConfirmed: boolean;
  /** 확정 때 굳힌 설문별 통수(받은 메일·회신 전달은 `unassigned` 의 두 수로 따로 남는다) */
  surveys: SettledSurveyRow[];
}

/**
 * 정산 확정 입력 — 화면이 보던 주기의 정산 지문(`CycleSummary.settlementFingerprint`)을 함께 보내 서버의 재계산과
 * 대조한다(PRD 결정 C). 총 통수만 보면 설문이 다른 팀으로 옮겨 팀별 부담액이 바뀌어도 굳는다(Codex 리뷰 2026-11-27).
 */
export const ConfirmSettlementInput = z.object({
  cycleKey: z.string().min(1).max(64),
  expectedFingerprint: z.string().min(1).max(128),
});
export type ConfirmSettlementInput = z.infer<typeof ConfirmSettlementInput>;

/** 정산 확정 취소 입력. */
export const CancelSettlementInput = z.object({
  settlementId: z.string().uuid(),
});
export type CancelSettlementInput = z.infer<typeof CancelSettlementInput>;

export interface CycleSummary {
  cycleKey: string;
  startedAt: Date;
  endsAt: Date;
  startLabel: string;
  endLabel: string;
  planLabel: string;
  billingDayOfMonth: number;
  includedEmails: number;
  overagePer1kKrw: number;
  isCurrent: boolean;
  totalBillable: number;
  overageCount: number;
  /** 1,000통 묶음 수(올림) */
  overageBundles: number;
  overageCostKrw: number;
  /** 몫을 넘긴 팀이 없어 아무 팀에도 매기지 못한 초과 비용(원) */
  commonOverageCostKrw: number;
  monthlyFeeKrw: number;
  totalCostKrw: number;
  teams: TeamSettlementRow[];
  unassigned: UnassignedUsage;
  shareStatus: ShareStatus;
  settlement: CycleSettlementRef | null;
  /** 끝난 주기 · 몫 저장됨 · 미확정 */
  canConfirm: boolean;
  /** 이 시각 뒤 확정을 권한다(끝난 뒤 24시간 — 늦은 발송 결과 대비). 막지는 않는다 */
  confirmRecommendedAfter: Date;
  /**
   * 정산 지문 — 주기 · 요금제 · 팀별 몫·통수·부담액 · 미배정 · 합계를 안정된 순서로 묶은 해시. 확정 창이 본 숫자와
   * 굳는 숫자가 같은지 서버가 대조하는 재료다. 화면에 보이지 않는다.
   */
  settlementFingerprint: string;
  campaigns: CampaignCycleRow[];
}

export interface BillingPeriodRow {
  id: string;
  startDate: string;
  billingDayOfMonth: number;
  planLabel: string;
  monthlyFeeKrw: number;
  includedEmails: number;
  overagePer1kKrw: number;
  note: string | null;
  createdAt: Date;
}

// ─────────────────────────────────────────────────────────────────────────────
// 메일 비용 화면 「팀 관리」 창 (CONTEXT.md 「팀 몫」·「팀별 정산」)
// ─────────────────────────────────────────────────────────────────────────────

/** 정산 팀 한 줄 — 보관된 팀도 싣는다(되살리기·지난 정산 표시용). */
export interface BillingTeamRow {
  id: string;
  name: string;
  sortOrder: number;
  /** 보관한 시각. 활성 팀이면 null */
  archivedAt: Date | null;
  /** 이 팀에 붙은 (삭제되지 않은) 설문 수 */
  surveyCount: number;
}

/** 팀 지정 대상 설문 한 줄 — 삭제되지 않은 설문 전부. */
export interface TeamManageSurveyRow {
  surveyId: string;
  title: string;
  createdAt: Date;
  /** 지정된 정산 팀. 미배정이면 null */
  teamId: string | null;
  /** 가장 최근 단체·단건·대체 회차를 시작한 시각. 보낸 적 없으면 null */
  lastSentAt: Date | null;
}

/** 한 팀의 몫(통). */
export interface TeamShareEntry {
  teamId: string;
  shareEmails: number;
}

/** 몫 탭이 고르는 요금제 기간 한 줄 — 몫은 요금제 기간마다 팀별로 정한다(합 = 포함 통수). */
export interface TeamSharePeriodRow {
  periodId: string;
  /** 요금제 시작일 "YYYY-MM-DD" */
  startDate: string;
  planLabel: string;
  includedEmails: number;
  /** 지금이 이 기간 안인가 — 몫 탭의 기본 선택 */
  isCurrent: boolean;
  /** 저장한 몫. 저장한 적 없으면 null(정산은 활성 팀 균등으로 임시 계산한다) */
  savedShares: TeamShareEntry[] | null;
  /** 지금 활성 팀의 균등 분할 — 「균등으로 채우기」 값이자 몫 미정 기간의 임시 계산 값 */
  equalShares: TeamShareEntry[];
  /** 이 기간 안에 살아 있는 정산 확정 주기가 있는가 */
  hasConfirmedCycle: boolean;
}

/** 「팀 관리」 창이 RSC 로 받는 데이터. */
export interface TeamManageOverview {
  teams: BillingTeamRow[];
  surveys: TeamManageSurveyRow[];
  /** 요금제 기간 — 최근 시작 순 */
  periods: TeamSharePeriodRow[];
}
