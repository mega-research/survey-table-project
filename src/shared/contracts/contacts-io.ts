// 컨택 경계 계약 — 업로드 마법사 RPC 입출력과 컨택 콘솔 read model 행.
// 같은 폴더의 contacts.ts — DB 에 저장되는 JSONB 문서 어휘. 이 파일 — 서버와 UI 사이 경계를 건너는 모양.
// client-safe — zod 밖 런타임 의존 없음(server-only·Node·DB 없음).
import * as z from 'zod';

import { PII_FIELD_TYPES, type PiiFieldType } from '@/lib/crypto/pii-fields';
import type { ContactsSortDir, ContactsSortKey } from '@/lib/operations/contacts-format';
import type { ClientFilterClause, ColumnCandidateWithPii } from '@/lib/operations/filter-shared';
import type {
  ContactColumnScheme,
  ContactResultCode,
  ContactTargetEditAction,
  ContactTargetEditChange,
  ContactUploadMode,
} from '@/shared/contracts/contacts';
import type { MailCampaignKind, MailRecipientStatus } from '@/shared/contracts/mail';
import type { LinkClickState } from '@/shared/contracts/mail-io';
import type { SmsLatestStatus } from '@/shared/contracts/sms';
import type { ResponseEditChange } from '@/shared/contracts/survey-response';

// ─────────────────────────────────────────────────────────────────────────────
// 컨택 상세 편집 — PII 변경분
// ─────────────────────────────────────────────────────────────────────────────

/**
 * PII 컬럼 1건 변경분. service 가 contact_pii 에 재암호화 upsert.
 * plain 이 빈 문자열이면 기존 PII row 삭제.
 */
export const PiiUpdateSchema = z.object({
  /** ContactColumnDef.source 가 'pii.<columnKey>' 인 컬럼의 columnKey */
  columnKey: z.string(),
  // z.custom 은 런타임 검증이 없어 오탈자(예: 'e-mail') 가 통과 → normalizePii 의 switch 가
  // default 없이 undefined 반환 → blindIndex 빈 문자열 → upsertPiiValue 가 기존 PII 행을
  // 삭제하는 사고로 이어짐. PII_FIELD_TYPES enum 으로 경계에서 차단.
  fieldType: z.enum(PII_FIELD_TYPES),
  /** 평문값. 빈 문자열이면 기존 PII row 삭제. */
  plain: z.string(),
});
export type PiiUpdate = z.infer<typeof PiiUpdateSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 엑셀 업로드 마법사 — 각 단계의 결과 모양 (미리보기 / 대조 / 반영)
// ─────────────────────────────────────────────────────────────────────────────

export const ParseExcelPreviewResultSchema = z.object({
  sheetNames: z.array(z.string()),
  headers: z.array(z.string()),
  rows: z.array(z.record(z.string(), z.string())),
  /** 값이 있는 데이터 행 수 — 숨겨진 행 포함 */
  totalRows: z.number(),
  /** 숨겨진 행을 뺀 첫 5행 — 숨겨진 행을 빼고 적재할 때 보일 미리보기 */
  visibleRows: z.array(z.record(z.string(), z.string())),
  /** 엑셀에서 숨겨진(필터로 걸러졌거나 손으로 숨긴) 데이터 행 수. totalRows 에 포함된다 */
  hiddenRows: z.number(),
  /** 엑셀에서 숨겨진 열의 헤더 키. headers·rows 에는 숨겨진 열도 들어 있다 */
  hiddenHeaders: z.array(z.string()),
});
export type ParseExcelPreviewResult = z.infer<typeof ParseExcelPreviewResultSchema>;

export const IngestContactUploadResultSchema = z.object({
  uploadId: z.string(),
  uploadedRows: z.number(),
  mergedRows: z.number(),
  errorRows: z.number(),
  skippedRows: z.number(),
  /** 제외 사유별 세부 (DB 미저장 — 결과 화면 표시용) */
  skippedBreakdown: z.object({
    policy: z.number(),
    fileDuplicates: z.number(),
    multiMatches: z.number(),
    emptyKeys: z.number(),
  }),
  /** 엑셀에서 숨겨져 있어 읽지 않은 행 수 — skippedRows 와 별개 (DB 미저장) */
  hiddenRowsExcluded: z.number(),
  /** 엑셀에서 숨겨져 있어 읽지 않은 열 수 (DB 미저장) */
  hiddenColumnsExcluded: z.number(),
});
export type IngestContactUploadResult = z.infer<typeof IngestContactUploadResultSchema>;

const MatchSampleSchema = z.object({
  /** 엑셀 실제 행 번호 (1-based, 헤더 행 이후) */
  excelRow: z.number(),
  /** 키 헤더명 → 셀 값 */
  keyValues: z.record(z.string(), z.string()),
});

export const MatchContactUploadResultSchema = z.object({
  matched: z.number(),
  unmatched: z.number(),
  fileDuplicates: z.number(),
  multiMatches: z.number(),
  emptyKeys: z.number(),
  /** 그룹별 최대 50건 절단 (카운트는 전체 기준) */
  unmatchedSamples: z.array(MatchSampleSchema),
  fileDuplicateSamples: z.array(MatchSampleSchema),
  multiMatchSamples: z.array(MatchSampleSchema),
  emptyKeySamples: z.array(MatchSampleSchema),
  /** 빈 값 덮어쓰기 경고 — 컬럼별 집계 */
  emptyOverwrites: z.array(
    z.object({ columnKey: z.string(), count: z.number(), isPii: z.boolean() }),
  ),
});
export type MatchContactUploadResult = z.infer<typeof MatchContactUploadResultSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 컨택 콘솔 read model 행 — RSC 가 SQL 로 뽑아 클라이언트 표에 props 로 넘기는 모양.
// 조회 자체는 server/read-models/contacts.server 소관이고 여기는 모양만 둔다.
// ─────────────────────────────────────────────────────────────────────────────

/** 컨택원 선택지 — 목록 열·상세 드롭다운·필터 선택지가 공유한다. 배열은 컨택원 순서대로. */
export const ContactAssignmentOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  order: z.number().int(),
});
export type ContactAssignmentOption = z.infer<typeof ContactAssignmentOptionSchema>;

/**
 * 컨택원 관리 목록의 인원 — 응답 상태는 조사 대상 목록의 응답 상태(web 열·필터)와 같은 식이라
 * 두 화면 숫자가 같다. 완료=completed · 진행 중=in_progress · 미접속=응답 없음. 그 밖의 상태
 * (이탈·자격 미달 등)는 배정 인원에만 들어간다.
 */
export interface ContactAssignmentStats {
  assigned: number;
  completed: number;
  inProgress: number;
  notStarted: number;
}

export interface ContactAssignmentListRow extends ContactAssignmentOption {
  stats: ContactAssignmentStats;
  lastAppliedAt: Date | null;
}

export interface ContactAssignmentListResult {
  rows: ContactAssignmentListRow[];
  /** 배정 없는 대상 인원 */
  unassigned: ContactAssignmentStats;
  /** 이 파티션의 조사 대상 전체 */
  total: number;
}

/** 컨택원 수정 화면 오른쪽 대상 목록 한 줄 — 개인정보 열은 목록 화면과 같은 마스킹 힌트만. */
export interface ContactAssignmentMatchRow {
  id: string;
  resid: number;
  attrs: Record<string, string>;
  piiMaskHints: Record<string, { fieldType: PiiFieldType; maskHint: string | null }>;
  assignment: { id: string; name: string } | null;
}

export interface ContactAssignmentMatchesResult {
  rows: ContactAssignmentMatchRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 외주 담당 범위(fieldwork share) — 연구원 화면의 모양 (ADR-0035, fieldwork-multi-company 티켓 03).
 * 내부 표면(`survey.manageAccess`)만 받는다 — 이름표가 실려 있어 링크 세션이 여는 표면에는 나가지 않는다.
 */
export interface FieldworkShareLinkRow {
  linkId: string;
  /** 이름표 또는 「링크 N」(`fieldworkLinkName`). */
  name: string;
  /** 나눈 적 있음 — false 면 이 링크는 설문 전체를 본다. */
  divided: boolean;
  /** 지금 범위의 인원(나누지 않았으면 0). */
  count: number;
  /** 마지막으로 적용한 시각 — 나누지 않았으면 null. */
  appliedAt: Date | null;
}

export interface FieldworkShareListResult {
  links: FieldworkShareLinkRow[];
}

/**
 * 담당 범위 적용의 겹침 처리 — 조건 결과 중 **이 링크에 아직 없고 다른 열린 외주 링크에 있는** 대상을
 * 어떻게 할지(티켓 04). 적용 입력의 필수 값이다(기본값 없음).
 *
 * - `take` 가져오기 — 이쪽에 넣고 그 링크에서 뺀다
 * - `keep` 남겨 두기 — 이쪽에 넣지 않는다(나머지만 적용)
 * - `joint` 같이 맡기기 — 양쪽에 둔다(이름이 `share` 가 아닌 것은 담당 범위 `FieldworkShare` 와 헷갈리지 않게다.
 *   저장되지 않는 입력값이라 개명이 데이터에 남지 않는다 — `share_clauses` 는 조건만 담는다)
 *
 * 이미 이 링크와 다른 링크가 같이 맡고 있는 대상은 겹침이 아니다 — 무엇을 골라도 그대로 남는다.
 * 의미론은 `features/operations/contacts/shares/share-overlap` 의 `shareTargetOutcome`.
 */
export const FIELDWORK_SHARE_OVERLAPS = ['take', 'keep', 'joint'] as const;
export type FieldworkShareOverlap = (typeof FIELDWORK_SHARE_OVERLAPS)[number];

/** 나누기 미리보기·적용 결과 — 둘이 같은 모양이다(적용은 적용 시점에 조건을 다시 계산한 실제 결과). */
export interface FieldworkShareChangeSummary {
  /** 조건에 맞는 대상 */
  matched: number;
  /** 적용 전 이 링크의 범위 */
  current: number;
  /** 어느 열린 링크에도 없다가 새로 들어오는 대상 */
  incoming: number;
  /** 겹침 — 조건 결과 중 이 링크에 없고 다른 열린 외주 링크에 있는 대상(서로 다른 사람 수) */
  overlap: number;
  /** 겹침의 링크별 인원(이름은 이름표 또는 「링크 N」). 두 링크가 같이 맡은 대상은 양쪽에 센다 */
  fromOthers: Array<{ linkId: string; name: string; count: number }>;
  /** 조건 밖이라 이 링크에서 빠지는 대상 */
  leaving: number;
}

/** 적용 결과 — 고른 겹침 처리와 적용 뒤 이 링크의 실제 인원(트랜잭션 안에서 다시 센 값). */
export interface FieldworkShareApplyResult extends FieldworkShareChangeSummary {
  overlapChoice: FieldworkShareOverlap;
  after: number;
}

/** 담당 범위 수정 화면 오른쪽 대상 목록 한 줄 — 「현재 링크」 열은 그 대상이 지금 속한 열린 링크 이름들. */
export interface FieldworkShareMatchRow {
  id: string;
  resid: number;
  attrs: Record<string, string>;
  piiMaskHints: Record<string, { fieldType: PiiFieldType; maskHint: string | null }>;
  links: string[];
}

export interface FieldworkShareMatchesResult {
  rows: FieldworkShareMatchRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ContactsRow {
  id: string;
  resid: number;
  groupValue: string | null;
  /** attrs 통째 (비PII 만 포함됨 — PII 는 piiMaskHints·piiPlain 에) */
  attrs: Record<string, string>;
  /** PII 컬럼별 마스킹 힌트 (columnKey → { fieldType, maskHint }) */
  piiMaskHints: Record<string, { fieldType: PiiFieldType; maskHint: string | null }>;
  /**
   * PII 컬럼별 평문 (columnKey → 평문). **조사 대상 목록 화면만** 채운다 — 표시 중인 열, 이 쪽 행만 복호화한다
   * (2026-11-11 결정: 목록을 여는 계정은 상세에서 이미 평문을 본다). 필드가 없거나 그 열이 빠져 있으면
   * (복호화 실패 포함) 표는 마스킹 힌트로 그린다. 컨택원 수정 화면·메일 표는 싣지 않는다.
   */
  piiPlain?: Record<string, string>;
  /** 최신 attempt result_code (없으면 null) */
  latestResultCode: string | null;
  latestAttemptNo: number | null;
  respondedAt: Date | null;
  /** 응답 진행률 0~100. 응답 없거나 첫 답변 전 / soft-delete 면 null */
  progressPct: number | null;
  /** 매칭 응답의 status (completed/in_progress/drop 등). 응답 없으면 null */
  responseStatus: string | null;
  /**
   * 유효 메일 상태 — 수신거부 판정(unsubscribed_at 또는 최근 결과코드 수신거부)이면 발송 이력과
   * 무관하게 'skipped_unsubscribed', 아니면 최신(created_at DESC) 수신 상태. 발송 이력 없으면 null.
   * 필터·정렬과 같은 표현식(effectiveMailStatusExpr) 기준.
   */
  latestMailStatus: MailRecipientStatus | null;
  /**
   * 링크 클릭 상태 — 어느 발송 회차에서든 메일의 설문 링크를 눌렀으면 'clicked', 발송 이력은 있는데 누르지
   * 않았으면 'not_clicked', 발송 이력이 없으면 null. 필터와 같은 식(linkClickStateExpr).
   */
  linkClick: LinkClickState | null;
  /**
   * 최근 문자 상태(CONTEXT.md 「최근 문자 상태」) — 「문자」 열의 칸. 필터 · 정렬과 같은 식(`latestSmsStatusExpr`).
   * 메일을 볼 수 있는 주체의 조사 대상 목록만 싣는다 — 싣지 않은 행(메일을 못 보는 주체 · 게스트 · 실사 계정 목록)은
   * 필드가 없다. 보낸 적 없으면 'none'(칸은 「—」).
   */
  latestSmsStatus?: SmsLatestStatus;
  /**
   * 초대 토큰 — 그 사람의 응답 화면 주소다.
   *
   * **운영 콘솔의 표는 이 값을 쓰지 않는다.** 소비자는 옛 실사 콘솔의 투영
   * (`read-models/fieldwork-contacts`)뿐이고, 거기서 「대행해도 되는가」 판정에 따라
   * null 로 접힌다. 여기 남아 있는 것은 스펙의 「조사 대상 목록에 새 투영을 만들지 않는다」
   * (ADR-0026 §5)를 지킨 결과이고, 그래서 이 행을 받는 화면은 payload 에 토큰을 싣는다.
   *
   * **권한이 넓어지는 것은 아니다** — 이 행을 받는 주체는 전부 `contacts.view` 를 가졌고,
   * 단건 상세에서 같은 링크를 정식으로 본다(외주 실사 링크는 대리 응답 자격도 갖는다).
   * 게스트 콘솔처럼 그 자격이 **없는** 청중에게는 값을 지운 별도 투영이 따로 있다
   * (`read-models/guest-contacts`). 새 청중을 이 행에 붙일 때 그 구분을 먼저 볼 것.
   */
  inviteToken: string;
  createdAt: Date;
  /**
   * 지금 맡은 컨택원. 배정 없음이면 null. 외부 주체 목록은 컨택원을 싣지 않아 늘 null 이다
   * (내부 실사 운영 정보 — CONTEXT.md 「컨택원」).
   */
  assignment: { id: string; name: string } | null;
}

export interface ContactUploadRow {
  id: string;
  filename: string;
  uploadedRows: number;
  mergedRows: number;
  errorRows: number;
  mode: ContactUploadMode;
  skippedRows: number;
  createdAt: Date;
}

export interface ContactAttemptRow {
  id: string;
  attemptNo: number;
  resultCode: string;
  note: string | null;
  /**
   * 기록자 이메일 스냅샷 — 기록자 기능(0152) 전에 적힌 회차는 null(화면은 「-」). 외주 링크가 넣은
   * 회차는 「외주」이고, 내부 콘솔에서는 「외주 · <링크 이름>」으로 읽어 싣는다(티켓 02).
   */
  createdByEmail: string | null;
  createdAt: Date;
}

export interface MailHistoryRow {
  /** mail_recipients.id — React key 용 */
  id: string;
  campaignTitle: string;
  runNumber: number;
  /** 'single'이면 단건 발송 — 회차 대신 "단건" 표기. 'fallback'이면 대체 발송(제목에 표기) */
  kind: MailCampaignKind;
  status: MailRecipientStatus;
  sentAt: Date | null;
  deliveredAt: Date | null;
  openedAt: Date | null;
  bouncedAt: Date | null;
  errorReason: string | null;
  createdAt: Date;
}

export interface ResponseEditLogRow {
  id: string;
  action: 'edit' | 'reset' | 'reedit_allow';
  /**
   * 기록자 글자. 계정이면 이메일, 링크가 고친 행이면 **내부 콘솔에서만** 「외주 · <링크 이름>」을
   * 서버가 채운다(fieldwork-multi-company 티켓 02). 외주 콘솔은 전부 걷어 null 이다.
   */
  editorEmail: string | null;
  /** 외주 실사 링크가 고친 행인가 (0133, ADR-0027) — 계정이 없어 이메일 대신 「외주」로 읽는다. */
  byFieldworkLink: boolean;
  changedQuestions: ResponseEditChange[];
  changedCount: number;
  createdAt: Date;
}

/**
 * 「대상 정보 수정 현황」 한 줄 — 상세 화면이 RSC props 로 받는다.
 * changes 는 이 화면이 볼 변경만 담긴다(게스트면 컨택원 변경이 빠져 있다).
 */
export interface ContactTargetEditLogRow {
  id: string;
  action: ContactTargetEditAction;
  editorEmail: string | null;
  changes: ContactTargetEditChange[];
  createdAt: Date;
}

/* ── 이전 응답(추적조사) ─────────────────────────────── */

/**
 * inviteToken 으로 이월 응답을 조회하는 입력.
 *
 * inviteToken 에 uuid 를 강제하지 않는 이유는 attrs lookup 과 같다 —
 * 무효/malformed 토큰은 service 가 null 로 흡수해 익명 응답 폴백을 보존한다.
 */
export const LookupPriorAnswersInput = z.object({
  surveyId: z.string(),
  inviteToken: z.string(),
});
export type LookupPriorAnswersInput = z.infer<typeof LookupPriorAnswersInput>;

/**
 * 이월 응답 조회 결과. 이월 응답이 없거나 토큰이 무효면 null.
 * 값은 응답 저장 형태(questionResponses)와 동형이라 임의 JSON 이 들어온다.
 */
export const PriorAnswersOutput = z.custom<Record<string, unknown> | null>();
export type PriorAnswersOutput = z.infer<typeof PriorAnswersOutput>;

// ── 이월 응답 임포트 (추적조사) ──

/** 매핑 제안 요청 — 시트/헤더 행을 고른 뒤 컬럼과 문항을 잇는 제안을 받는다. */
export const SuggestPriorAnswerMappingInput = z.object({
  surveyId: z.string(),
  file: z.instanceof(File),
  sheetName: z.string().optional(),
  /** 헤더로 읽을 행 수. 3 이면 파트/문항코드/세부라벨 3단 병합 헤더. */
  headerRowCount: z.number().int().min(1).max(3).optional(),
});
export type SuggestPriorAnswerMappingInput = z.infer<typeof SuggestPriorAnswerMappingInput>;

export const SuggestPriorAnswerMappingResultSchema = z.object({
  sheetNames: z.array(z.string()),
  /**
   * 3행에 이 설문의 SPSS 변수명이 보이는가 — 우리 Raw 양식 자동 추측.
   * 추측일 뿐이고 확정은 사람이 한다.
   */
  looksLikeRawFormat: z.boolean(),
  /** 헤더 행 격자 — 컬럼 인덱스 순서 그대로, 병합 종속 칸은 빈 문자열. */
  headerRows: z.array(z.array(z.string())),
  /** 표본 데이터 행 — 컬럼 인덱스 순서 그대로. */
  rows: z.array(z.array(z.string())),
  totalRows: z.number(),
  /** 문항코드 행에서 잘라낸 컬럼 블록과 자동 제안. 배열 인덱스가 곧 블록 번호다. */
  blocks: z.array(
    z.object({
      code: z.string(),
      /** 문항 내용 대조에 쓴 텍스트 — 담당자가 판정 근거를 볼 수 있어야 한다. */
      label: z.string(),
      part: z.string(),
      columnIndexes: z.array(z.number()),
      detailLabels: z.array(z.string()),
      questionId: z.string().nullable(),
      /** value 는 블록 값이 이 문항의 보기와 맞아 제안된 것 — 코드·제목이 아니라 값으로 잇는다. */
      matchedBy: z.enum(['code', 'label', 'value']).nullable(),
      verdict: z.enum(['auto', 'code-conflict', 'value-conflict', 'label-candidate', 'unmapped']),
      /** code-conflict·value-conflict·value 후보일 때 코드가 가리킨 문항 */
      conflictQuestionId: z.string().nullable(),
      /** 값 적합도 판정의 근거("표본 180건 중 보기와 맞는 값 0건 …") — 화면이 배지 아래 그대로 찍는다. */
      verdictReason: z.string().nullable(),
      /** 확정 설정에서 되살린 매핑인가 — 화면이 "지난 확정" 으로 표시한다. */
      fromSavedConfig: z.boolean(),
      /** 블록 컬럼별 배정 결과. 표 위치 폴백의 조용한 오배정을 눈으로 확인하는 자리다. */
      slotLabels: z.array(z.string()),
      unmatchedSlots: z.number(),
    }),
  ),
  /** 보관된 값 대응 — 화면이 이 상태로 시작해야 지난 확정이 재사용된다. */
  savedValueAliases: z.record(z.string(), z.record(z.string(), z.string())),
  /** 화면의 수동 매핑 선택지. */
  questions: z.array(
    z.object({
      id: z.string(),
      questionCode: z.string().nullable(),
      title: z.string(),
      type: z.string(),
      /** 이 문항의 선택지 — 안 맞은 원본 값을 그 자리에서 이어줄 때 쓴다. */
      options: z.array(z.object({ value: z.string(), label: z.string() })),
    }),
  ),
});
export type SuggestPriorAnswerMappingResult = z.infer<typeof SuggestPriorAnswerMappingResultSchema>;

/**
 * 파일 양식. `raw` 는 우리 Raw Data 내보내기 양식 — 3행 SPSS 변수명으로 열을 잡고
 * 사람이 잇지 않는다. `mapped` 는 임의 엑셀 — 문항코드 블록을 사람이 이어준다.
 */
export const PriorAnswerSheetFormat = z.enum(['raw', 'mapped']);
export type PriorAnswerSheetFormat = z.infer<typeof PriorAnswerSheetFormat>;

export const ImportPriorAnswersInput = z.object({
  surveyId: z.string(),
  file: z.instanceof(File),
  sheetName: z.string(),
  /** 헤더로 읽을 행 수 (1~3). raw 양식은 항상 3 이다. */
  headerRowCount: z.number().int().min(1).max(3),
  /** 파일 양식. 미지정은 기존 경로(mapped). */
  format: PriorAnswerSheetFormat.optional(),
  /** 대조값이 들어 있는 엑셀 컬럼 인덱스 */
  matchColumnIndex: z.number().int().min(0),
  /**
   * 그 값을 맞출 조사 대상 명단의 attrs 키 (예: `UID`).
   * 시스템ID·pii 는 후보가 아니다 — 클라이언트 파일에는 우리 시스템ID 가 없고,
   * pii 는 암호문이라 대조에 쓰려면 blind index 경로를 타야 한다.
   */
  matchAttrsKey: z.string().min(1),
  /** 블록 번호(문자열) → 문항 id. raw 양식에서는 쓰지 않는다. */
  mapping: z.record(z.string(), z.string()),
  /**
   * 이번 화면에서 이어준 값 대응 — 문항 id → { 원본 값 → 선택지 저장값 }.
   * 요청에 실려 오므로 미리보기가 서버 설정을 건드리지 않고도 결과에 반영된다.
   */
  valueAliases: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  /** true 면 적재하지 않고 결과만 계산한다 (실행 전 미리보기). */
  dryRun: z.boolean().optional(),
});
export type ImportPriorAnswersInput = z.infer<typeof ImportPriorAnswersInput>;

export const ImportPriorAnswersResultSchema = z.object({
  /** 시트에서 값이 만들어진 조사 대상 수 */
  parsedTargets: z.number(),
  /** 그중 명단에서 찾아 이월 응답을 붙인 수 */
  matched: z.number(),
  /** 명단에서 찾지 못한 대조값 (최대 50건 절단) */
  unmatchedMatchValues: z.array(z.string()),
  unmatched: z.number(),
  /** 대조값이 비어 버린 행 수 */
  emptyMatchRows: z.number(),
  /** 올린 파일 안에서 두 번 이상 나와 통째로 뺀 대조값 (최대 50건 절단) */
  duplicateMatchValues: z.array(z.string()),
  /** 명단 쪽에 같은 값을 가진 조사 대상이 둘 이상이라 통째로 뺀 대조값 (최대 50건 절단) */
  ambiguousMatchValues: z.array(z.string()),
  /** 위 둘로 빠진 대조값 총수 (절단 전) */
  skippedAmbiguous: z.number(),
  /** 잇지 않은 블록의 문항코드 (mapped 양식 전용) */
  unmappedColumns: z.array(z.string()),
  /** raw 양식 — 이 설문의 변수명과 맞지 않아 건너뛴 열 (최대 50건 절단) */
  unknownVarNames: z.array(z.string()),
  /** raw 양식 — 규칙상 되읽지 않는 열(변동 확인·공지 동의) */
  skippedByRuleVarNames: z.array(z.string()),
  /** raw 양식 — 아직 되돌릴 수 없는 열 종류 */
  unsupportedVarNames: z.array(z.string()),
  /** 이월 값이 하나도 들어가지 않은 문항 id */
  questionsWithoutValues: z.array(z.string()),
  /** 이 경로가 다룰 수 없는 문항으로 매핑된 것 */
  unsupportedQuestionIds: z.array(z.string()),
  /** 문항별 선택지 변환 실패. 실패율 내림차순 — 경고 수십 줄에 묻히지 않게. */
  optionMismatches: z.array(
    z.object({
      questionId: z.string(),
      total: z.number(),
      unmatched: z.number(),
      /** unmatched / total (0~1) */
      rate: z.number(),
      values: z.array(z.object({ value: z.string(), count: z.number() })),
    }),
  ),
});
export type ImportPriorAnswersResult = z.infer<typeof ImportPriorAnswersResultSchema>;

/** 확정 매핑·값 대응 저장 — 다시 올릴 때 그대로 재사용된다. */
export const SavePriorAnswerImportConfigInput = z.object({
  surveyId: z.string(),
  /** 정규화된 문항코드 → 확정 문항 id + 그때의 문항 내용 */
  blockMappings: z.record(z.string(), z.object({ questionId: z.string(), label: z.string() })),
  /** 문항 id → { 원본 값 → 선택지 저장값 } */
  valueAliases: z.record(z.string(), z.record(z.string(), z.string())),
});
export type SavePriorAnswerImportConfigInput = z.infer<typeof SavePriorAnswerImportConfigInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 조사 대상 목록 화면의 재료 — 두 라우트 트리가 같은 화면을 렌더하기 위한 경계 모양
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 조사 대상 목록 한 페이지를 그리는 데 필요한 것 전부 (ADR-0026, 티켓 06).
 *
 * 내부 콘솔과 외주 실사 링크 트리(`/fw`)가 **같은 화면 정의**를 쓴다. 조립은 read-model
 * (`server/read-models/contacts-list-page`)이 하고 렌더는 UI
 * (`features/operations/contacts/contacts-list-view`)가 하는데, 둘은 서로를 import 할 수
 * 없으므로(서버↔UI 경계) 그 사이의 모양이 여기 산다 — 이 파일이 원래 하는 일이다.
 *
 * `basePath`·`capabilities` 는 여기 없다. **주체와 주소는 라우트가 아는 것**이고 조회 결과가
 * 아니다 — 한 덩어리로 묶으면 로더가 「어느 트리에서 불렸는가」를 알아야 한다.
 */
export interface ContactsListPageData {
  /**
   * 컬럼 스킴 — **null 이면 아직 명단이 없다**(업로드 전). 화면이 빈 상태로 갈라진다.
   */
  scheme: ContactColumnScheme | null;
  resultCodes: ContactResultCode[];
  columnCandidates: ColumnCandidateWithPii[];
  /** 「현재 컨택원」 필터·열 머리 선택지 (컨택원 순서). 컨택원을 싣지 않는 목록은 빈 배열. */
  assignmentOptions: ContactAssignmentOption[];
  /** 필터바가 되그릴 초기 절 — URL 에서 읽은 것 그대로. */
  initialClauses: ClientFilterClause[];
  rows: ContactsRow[];
  total: number;
  /** 서버가 범위로 자른 페이지 번호 — URL 값이 아니다. */
  page: number;
  pageSize: number;
  sort: ContactsSortKey;
  dir: ContactsSortDir;
  /** 필터가 걸려 있는가 — 빈 목록 문구가 갈린다. */
  hasFilter: boolean;
  /** 테스트 파티션을 보고 있는가 — 업로드가 막히는 유일한 사유다. */
  isTestScope: boolean;
}

/**
 * 명단 교체 업로드가 풀 담당 범위 한 줄 — 「풀릴 담당 범위: 프롬 N명 · 프라임 M명」(fieldwork-multi-company
 * 티켓 09). 열린 외주 링크 중 범위가 1명 이상인 것만, 발급 순. 이름은 내부 화면 이름이다.
 */
export interface FieldworkShareReleaseRow {
  linkId: string;
  name: string;
  count: number;
}
