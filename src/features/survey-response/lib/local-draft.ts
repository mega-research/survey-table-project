import { isPersistedRootSidecarKey } from '@/lib/survey/response-sidecars';
import { collectPiiCellIds } from '@/lib/survey/pii-cells';
import { applyStructuralSurvival } from '@/lib/survey-response/structural-survival';
import type { Question } from '@/types/survey';

/**
 * 로컬 초안 — 응답 유실 방지 3단계(`.scratch/response-loss-guard/PRD-stage3.md`, CONTEXT.md 「로컬 초안」).
 *
 * 응답 화면의 **미저장 답 대기열**(서버가 받았다고 확인하지 않은 답)을 그 기기의 localStorage 에 함께 적어 두는 사본이다.
 * 답 전체가 아니라 미저장 답만 적는다 — 서버 중간 저장이 키 단위 합치기라 「서버 답 + 미저장 답」이 곧 그 저장들이 성공했을 때의
 * 서버 상태다. 다시 들어왔을 때 사본을 쓸지는 `decideLocalDraftRestore` 가 정한다.
 *
 * 개인정보는 적지 않는다 — 서버가 암호화하는 문항(piiEncrypted)·표의 개인정보 칸은 값을 빼고 문항 id 만 `piiPending` 에 남긴다
 * (공용 PC 에 평문을 두지 않는다. 다시 열 때 그 칸이 있는 페이지부터 보여 주는 데 쓴다).
 *
 * localStorage 를 못 쓰는 브라우저(시크릿·용량·접근 거부)에서는 모든 함수가 조용히 아무것도 하지 않는다 — 지금 동작으로 떨어진다.
 */

/** 사본을 버리는 기한 — 실사가 며칠 걸려 이어지는 경우를 덮는다(아이폰 사파리의 7일 정리와도 같다). */
export const LOCAL_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const KEY_PREFIX = 'survey-draft:';

/** 세션 키(`sessionStorageKey`)와 같은 범위 — 공개 링크는 설문당 하나, 초대 링크는 토큰마다(실사 PC 의 대상자끼리 섞이지 않게). */
export function localDraftKey(surveyId: string, inviteToken?: string | null): string {
  return inviteToken ? `${KEY_PREFIX}${surveyId}:invite:${inviteToken}` : `${KEY_PREFIX}${surveyId}`;
}

export interface LocalDraft {
  v: 1;
  /** 이 응답의 세션 값 — 응답 시작이 실패했어도 다시 열면 같은 세션으로 이어 간다. */
  sessionId: string;
  versionId: string | null;
  /** 이 기기가 아는 가장 큰 저장 순번(보낸 순번 — 성공 여부 무관 — 과 서버가 알려 준 순번 중 큰 것). */
  knownSeq: number;
  /** 마지막으로 보던 페이지 id. */
  stepId: string | null;
  /** 값을 빼서 적지 못한 개인정보 문항 id. */
  piiPending: string[];
  /** 적은 시각(ms). */
  savedAt: number;
  /** 미저장 답 — 개인정보 값과 등록 안 된 `__` 키는 빠져 있다. */
  answers: Record<string, unknown>;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // 일부 브라우저는 저장소가 막혀 있으면 접근 자체가 던진다.
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 대기열 값에서 개인정보를 뺀다 — 서버 암호화와 같은 규칙(문항 플래그 = 값 전체, 표 칸 플래그 = 그 칸만, `collectPiiCellIds`).
 * 화면이 아는 플래그(발행본)만 본다. 배포 뒤 켠 라이브 플래그는 화면이 몰라 남을 수 있다 — 감수(PRD-stage3).
 */
export function stripLocalDraftAnswers(
  pending: Record<string, unknown>,
  questions: readonly Question[],
): { answers: Record<string, unknown>; piiPending: string[] } {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const answers: Record<string, unknown> = {};
  const piiPending: string[] = [];
  for (const [key, value] of Object.entries(pending)) {
    if (key.startsWith('__')) {
      if (isPersistedRootSidecarKey(key)) answers[key] = value;
      continue;
    }
    const question = byId.get(key);
    if (question?.piiEncrypted) {
      piiPending.push(key);
      continue;
    }
    const piiCells = question?.type === 'table' ? collectPiiCellIds(question.tableRowsData) : [];
    if (piiCells.length > 0 && isPlainObject(value)) {
      const cells = new Set(piiCells);
      const kept: Record<string, unknown> = {};
      let dropped = false;
      for (const [cellId, cellValue] of Object.entries(value)) {
        if (cells.has(cellId)) dropped = true;
        else kept[cellId] = cellValue;
      }
      if (dropped) piiPending.push(key);
      answers[key] = kept;
      continue;
    }
    answers[key] = value;
  }
  return { answers, piiPending };
}

export interface WriteLocalDraftInput {
  sessionId: string;
  versionId: string | null;
  knownSeq: number;
  stepId: string | null;
  /** 미저장 답 대기열 그대로. */
  pending: Record<string, unknown>;
  questions: readonly Question[];
  /** 대기열에 응답자가 직접 적은 답이 있는가 — 미리 채운 값만이면 사본을 두지 않는다(그것만으로는 응답이 시작되지 않는다). */
  hasRespondentInput: boolean;
  now: number;
}

/** 사본을 대기열에 맞춘다 — 대기열이 비었거나 응답자 입력이 없으면 지운다. */
export function writeLocalDraft(key: string, input: WriteLocalDraftInput): void {
  const store = storage();
  if (!store) return;
  try {
    if (!input.hasRespondentInput || Object.keys(input.pending).length === 0) {
      store.removeItem(key);
      return;
    }
    const { answers, piiPending } = stripLocalDraftAnswers(input.pending, input.questions);
    const draft: LocalDraft = {
      v: 1,
      sessionId: input.sessionId,
      versionId: input.versionId,
      knownSeq: input.knownSeq,
      stepId: input.stepId,
      piiPending,
      savedAt: input.now,
      answers,
    };
    store.setItem(key, JSON.stringify(draft));
  } catch {
    // 용량 초과·접근 거부 — 사본 없이 지금 동작으로.
  }
}

function parseDraft(raw: string | null): LocalDraft | null {
  if (raw == null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isPlainObject(value) || value['v'] !== 1) return null;
    const { sessionId, versionId, knownSeq, stepId, piiPending, savedAt, answers } = value;
    if (typeof sessionId !== 'string' || sessionId === '') return null;
    if (versionId !== null && typeof versionId !== 'string') return null;
    if (typeof knownSeq !== 'number' || !Number.isFinite(knownSeq) || knownSeq < 0) return null;
    if (stepId !== null && typeof stepId !== 'string') return null;
    if (!Array.isArray(piiPending) || !piiPending.every((id) => typeof id === 'string')) return null;
    if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null;
    if (!isPlainObject(answers)) return null;
    return { v: 1, sessionId, versionId, knownSeq, stepId, piiPending, savedAt, answers };
  } catch {
    return null;
  }
}

/** 사본을 읽는다 — 없거나·깨졌거나·7일 지났으면 null(지난 것·깨진 것은 지운다). */
export function readLocalDraft(key: string, now: number): LocalDraft | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    const draft = parseDraft(raw);
    if (raw != null && (draft == null || now - draft.savedAt > LOCAL_DRAFT_TTL_MS)) {
      store.removeItem(key);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

export function clearLocalDraft(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {
    // 무시
  }
}

/** 모든 설문의 사본 중 7일 지난 것·깨진 것을 지운다 — 응답 화면을 열 때 한 번. */
export function sweepLocalDrafts(now: number): void {
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key?.startsWith(KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) readLocalDraft(key, now);
  } catch {
    // 무시
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 복원 판정 — 다시 들어와 재개 결과를 화면에 깐 **뒤** 사본을 쓸지 정한다(PRD-stage3 「다시 들어왔을 때」).
// ─────────────────────────────────────────────────────────────────────────────

/** 재개가 알려 준 것 — RPC 모양에 묶지 않는다. 초대 재개는 완료된 응답도 `none` 으로 온다(진입 판정이 먼저 막는다). */
export type LocalDraftResume =
  | { kind: 'none' }
  | { kind: 'concluded' }
  | { kind: 'open'; draftSeq: number };

export type LocalDraftDecision =
  /** 지금 동작 그대로(사본 없음). */
  | { action: 'ignore' }
  /** 사본을 지우고 지금 동작 그대로. */
  | { action: 'discard' }
  /** 서버 답 위에 사본 답을 얹고 대기열에 넣는다. */
  | { action: 'overlay'; answers: Record<string, unknown>; stepId: string | null; piiPending: string[] }
  /** 서버에 응답이 없다 — 사본의 세션 값으로 이어 간다(행은 다음 실제 입력이 만든다). */
  | {
      action: 'continue_without_row';
      sessionId: string;
      answers: Record<string, unknown>;
      stepId: string | null;
      piiPending: string[];
    };

export function decideLocalDraftRestore(args: {
  draft: LocalDraft | null;
  resume: LocalDraftResume;
  /** 이 화면이 재개에 쓴 세션 값(공개 링크). 초대 링크는 대상으로 찾으므로 null — 비교하지 않는다. */
  expectedSessionId: string | null;
  /** 지금 화면의 문항 — 재배포로 없어진 문항의 답은 구조 생존 판정으로 거른다. */
  questions: Question[];
}): LocalDraftDecision {
  const { draft, resume } = args;
  if (draft == null) return { action: 'ignore' };
  if (resume.kind === 'concluded') return { action: 'discard' };
  // 다른 세션의 사본 — 이 응답의 것이 아니다.
  if (args.expectedSessionId != null && args.expectedSessionId !== draft.sessionId) {
    return { action: 'discard' };
  }
  // 그 사이 다른 기기·탭이 더 저장했다 — 서버가 이긴다(병합하지 않는다). 같은 순번은 이 기기의 요청뿐이라 동률은 사본 승.
  if (resume.kind === 'open' && resume.draftSeq > draft.knownSeq) return { action: 'discard' };

  const { survivingResponses } = applyStructuralSurvival(draft.answers, args.questions);
  const questionIds = new Set(args.questions.map((q) => q.id));
  const piiPending = draft.piiPending.filter((id) => questionIds.has(id));
  if (Object.keys(survivingResponses).length === 0 && piiPending.length === 0) {
    return { action: 'discard' };
  }
  if (resume.kind === 'open') {
    return { action: 'overlay', answers: survivingResponses, stepId: draft.stepId, piiPending };
  }
  return {
    action: 'continue_without_row',
    sessionId: draft.sessionId,
    answers: survivingResponses,
    stepId: draft.stepId,
    piiPending,
  };
}
