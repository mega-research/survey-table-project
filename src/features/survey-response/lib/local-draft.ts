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

/** 보낸 순번을 이만큼만 기억한다 — 연결이 끊긴 동안의 재시도·이탈 저장을 덮고도 남는다. */
const MAX_SENT_SEQS = 100;

/**
 * 다음 저장 순번 — 1 이 아니라 1~1000 을 무작위로 건너뛴다.
 *
 * 서버는 순번을 쓰기 전에 선점해(`claimDraftSeq`) 실패한 요청에도 오른다. 그래서 다시 들어왔을 때 「서버의 마지막 순번이
 * 이 기기가 보낸 순번인가」로 사본이 최신인지 가른다. 두 기기가 같은 서버 순번에서 출발해 1씩 올리면 같은 숫자를 내서 서로를
 * 자기 것으로 착각한다(초대 링크를 두 기기에서 연 경우) — 무작위로 건너뛰면 겹칠 확률이 1/1000 로 준다. 서버는 「더 큰가」만 본다.
 */
export function nextDraftSeq(current: number): number {
  return current + 1 + Math.floor(Math.random() * 1000);
}

/** 보낸 순번 목록에 하나를 더한다(최근 것만 남긴다). */
export function appendSentSeq(sent: readonly number[], seq: number): number[] {
  const next = [...sent, seq];
  return next.length > MAX_SENT_SEQS ? next.slice(next.length - MAX_SENT_SEQS) : next;
}

/**
 * 이 세션이 로컬 초안을 쓰는가 — 쓰기(`useResponseLifecycle`)와 읽기·지우기(`useSessionRecovery`)가 함께 묻는 판정 하나.
 *
 * 실응답만 쓴다. 관리자 수정·미리보기·테스트 링크·테스트 대상자는 사본을 쓰지도, 읽어 되살리지도, 지우지도 않는다 —
 * 테스트 링크는 공개 링크와 세션 키·사본 키를 같이 써 실응답의 사본과 섞인다.
 * 화면에서는 테스트 대상자가 늘 유효 테스트 세션이기도 하지만(같은 control 에서 같은 렌더에 나온다), 두 훅이 값을 따로 받으므로
 * 둘 다 본다. 쓰기와 읽기가 다른 변수로 가르면 한쪽만 고쳐질 때 테스트 세션이 실응답 사본을 읽거나 지운다(아키텍처 리뷰 C5).
 */
export function usesLocalDraft(session: {
  isAdminEdit: boolean;
  isPreview: boolean;
  isTestSession: boolean;
  isTargetTestSession: boolean;
  testToken: string | null | undefined;
}): boolean {
  return (
    !session.isAdminEdit &&
    !session.isPreview &&
    !session.isTestSession &&
    !session.isTargetTestSession &&
    session.testToken == null
  );
}

/** 세션 키(`sessionStorageKey`)와 같은 범위 — 공개 링크는 설문당 하나, 초대 링크는 토큰마다(실사 PC 의 대상자끼리 섞이지 않게). */
export function localDraftKey(surveyId: string, inviteToken?: string | null): string {
  return inviteToken ? `${KEY_PREFIX}${surveyId}:invite:${inviteToken}` : `${KEY_PREFIX}${surveyId}`;
}

export interface LocalDraft {
  v: 1;
  /** 이 응답의 세션 값 — 응답 시작이 실패했어도 다시 열면 같은 세션으로 이어 간다. */
  sessionId: string;
  versionId: string | null;
  /** 서버와 마지막으로 맞춘 순번 — 재개·응답 시작이 알려 준 순번, 또는 적용된 중간 저장의 순번. */
  baseSeq: number;
  /** 그 뒤 이 기기가 보낸 순번(성공 여부 모름 — 서버는 쓰기 전에 선점하므로 실패해도 서버 순번이 이 값일 수 있다). */
  sentSeqs: number[];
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
  const pendingIds = new Set<string>();
  for (const [key, value] of Object.entries(pending)) {
    if (key === OPT_TEXTS_KEY) {
      const stripped = stripOptTexts(value, byId, pendingIds);
      if (stripped !== undefined) answers[key] = stripped;
      continue;
    }
    if (key.startsWith('__')) {
      if (isPersistedRootSidecarKey(key)) answers[key] = value;
      continue;
    }
    const question = byId.get(key);
    if (question?.piiEncrypted) {
      pendingIds.add(key);
      continue;
    }
    const cells = piiCellsOf(question);
    if (cells.size > 0 && isPlainObject(value)) {
      const { kept, dropped } = withoutKeys(value, cells);
      if (dropped) pendingIds.add(key);
      answers[key] = kept;
      continue;
    }
    answers[key] = value;
  }
  piiPending.push(...pendingIds);
  return { answers, piiPending };
}

const OPT_TEXTS_KEY = '__optTexts__';

/** 서버 암호화와 같은 규칙 — 유형과 무관하게 표 입력 칸을 본다(보기형 표 radio·checkbox 도 입력 칸을 가진다). */
function piiCellsOf(question: Question | undefined): Set<string> {
  return new Set(collectPiiCellIds(question?.tableRowsData));
}

function withoutKeys(
  value: Record<string, unknown>,
  keys: ReadonlySet<string>,
): { kept: Record<string, unknown>; dropped: boolean } {
  const kept: Record<string, unknown> = {};
  let dropped = false;
  for (const [k, v] of Object.entries(value)) {
    if (keys.has(k)) dropped = true;
    else kept[k] = v;
  }
  return { kept, dropped };
}

/**
 * 기타·상세 기재 사이드카(`__optTexts__` — 문항 id → 칸·보기 id → 글자)에서도 개인정보를 뺀다. 보기형 표의 입력 칸 값은
 * 표 답이 아니라 이 사이드카에 실린다 — 문항 단위로 복사하면 개인정보 칸 값이 평문으로 남는다.
 */
function stripOptTexts(
  value: unknown,
  byId: ReadonlyMap<string, Question>,
  pendingIds: Set<string>,
): unknown {
  if (!isPlainObject(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [questionId, texts] of Object.entries(value)) {
    const question = byId.get(questionId);
    if (question?.piiEncrypted) {
      pendingIds.add(questionId);
      continue;
    }
    const cells = piiCellsOf(question);
    if (cells.size > 0 && isPlainObject(texts)) {
      const { kept, dropped } = withoutKeys(texts, cells);
      if (dropped) pendingIds.add(questionId);
      out[questionId] = kept;
      continue;
    }
    out[questionId] = texts;
  }
  return out;
}

/**
 * 사본 답을 서버 답 위에 얹을 값 — 사본에서 뺀 개인정보(표의 개인정보 칸, 사이드카의 개인정보 항목)는 **서버 값을 지킨다**.
 * 서버 중간 저장은 문항 단위로 통째 바꾸므로, 개인정보 칸이 빠진 표를 그대로 보내면 서버에 있던 전화번호가 지워진다.
 * 돌려주는 것은 사본에 있던 키만 — 화면은 `{ ...서버, ...이것 }`, 미저장 답 대기열에는 이것을 넣는다.
 */
export function overlayLocalDraftAnswers(
  server: Record<string, unknown>,
  local: Record<string, unknown>,
  questions: readonly Question[],
): Record<string, unknown> {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(local)) {
    if (key === OPT_TEXTS_KEY) {
      out[key] = overlayOptTexts(server[key], value, byId);
      continue;
    }
    const cells = piiCellsOf(byId.get(key));
    const serverValue = server[key];
    if (cells.size > 0 && isPlainObject(value) && isPlainObject(serverValue)) {
      out[key] = { ...value, ...pick(serverValue, cells) };
      continue;
    }
    out[key] = value;
  }
  return out;
}

function pick(value: Record<string, unknown>, keys: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (keys.has(k)) out[k] = v;
  return out;
}

function overlayOptTexts(
  server: unknown,
  local: unknown,
  byId: ReadonlyMap<string, Question>,
): unknown {
  if (!isPlainObject(local)) return local;
  const out: Record<string, unknown> = { ...local };
  if (!isPlainObject(server)) return out;
  for (const [questionId, texts] of Object.entries(server)) {
    const question = byId.get(questionId);
    if (question?.piiEncrypted) {
      out[questionId] = texts;
      continue;
    }
    const cells = piiCellsOf(question);
    if (cells.size > 0 && isPlainObject(texts)) {
      const localTexts = isPlainObject(out[questionId]) ? out[questionId] : {};
      out[questionId] = { ...localTexts, ...pick(texts, cells) };
    }
  }
  return out;
}

export interface WriteLocalDraftInput {
  sessionId: string;
  versionId: string | null;
  baseSeq: number;
  sentSeqs: readonly number[];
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
      baseSeq: input.baseSeq,
      sentSeqs: [...input.sentSeqs],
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

function isSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** 사본이 아는 가장 큰 순번 — 사본을 쓰면 다음 순번을 이보다 크게 시작해, 지난 방문의 늦은 이탈 저장이 새 답을 덮지 못하게 한다. */
export function localDraftMaxSeq(draft: LocalDraft): number {
  return Math.max(draft.baseSeq, ...draft.sentSeqs);
}

function parseDraft(raw: string | null): LocalDraft | null {
  if (raw == null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isPlainObject(value) || value['v'] !== 1) return null;
    const { sessionId, versionId, baseSeq, sentSeqs, stepId, piiPending, savedAt, answers } = value;
    if (typeof sessionId !== 'string' || sessionId === '') return null;
    if (versionId !== null && typeof versionId !== 'string') return null;
    if (!isSeq(baseSeq)) return null;
    if (!Array.isArray(sentSeqs) || !sentSeqs.every(isSeq)) return null;
    if (stepId !== null && typeof stepId !== 'string') return null;
    if (!Array.isArray(piiPending) || !piiPending.every((id) => typeof id === 'string')) return null;
    if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null;
    if (!isPlainObject(answers)) return null;
    return { v: 1, sessionId, versionId, baseSeq, sentSeqs, stepId, piiPending, savedAt, answers };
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
  // 서버의 마지막 순번이 이 기기가 맞춘 순번이거나 이 기기가 보낸 순번이면 그 뒤 아무도 쓰지 않았다 — 사본이 최신이다.
  // 그 밖(다른 기기·탭이 더 저장함, 또는 알 수 없음)은 서버가 이긴다(병합하지 않는다).
  if (
    resume.kind === 'open' &&
    resume.draftSeq !== draft.baseSeq &&
    !draft.sentSeqs.includes(resume.draftSeq)
  ) {
    return { action: 'discard' };
  }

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
