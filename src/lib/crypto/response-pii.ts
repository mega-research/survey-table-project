import 'server-only';

import * as Sentry from '@sentry/nextjs';

import { OPT_TEXTS_KEY } from '@/lib/option-text-read';

import { decryptPii, encryptPii } from './aes';

/**
 * 응답 PII 인라인 암호화 헬퍼 (ADR-0012)
 *
 * PII 문항(단답형·장문형, questions.pii_encrypted)의 응답값을 기존 컬럼 자리에
 * encryptPii 암호문("v1:...")으로 치환 저장한다. 값이 자기서술적이므로 읽기 경계는
 * 질문 메타데이터 없이 접두사만으로 복호화를 판단한다 — 수집 도중 토글이 바뀌어
 * 평문/암호문이 섞여도 값 단위로 안전하다.
 */

// encryptPii 출력의 키 버전 접두사 (v1:, v2: ...)
const CIPHERTEXT_PREFIX = /^v\d+:/;

/**
 * encryptPii 출력의 **전체 모양** — 키 버전 + base64(IV 12 + 태그 16 + 본문 ≥1 바이트 ⇒ 40자 이상).
 * 기타·상세 기재 사이드카는 응답자가 마음대로 적는 글이라 「v2: 기존 포장」처럼 접두사만 같은 평문이 흔하다 — 그 자리에서는
 * 접두사가 아니라 이 모양으로 암호문을 가른다(암호화 건너뛰기·이력 표식·복호화, 파기 스윕 0179 와 같은 규칙. Codex 리뷰 12/03).
 */
const CIPHERTEXT_FULL = /^v\d+:[A-Za-z0-9+/]{38,}={0,2}$/;

export function isServerCiphertext(value: unknown): value is string {
  return typeof value === 'string' && CIPHERTEXT_FULL.test(value);
}

export function isEncryptedAnswerValue(value: unknown): value is string {
  return typeof value === 'string' && CIPHERTEXT_PREFIX.test(value);
}

/** 표 답변처럼 셀 id 로 키가 잡힌 한 단계 객체 — 배열·null 은 제외. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 이관 이력에 담지 않은 개인정보 자리의 표식 — 「값이 있었다」만 남긴다. */
export const MIGRATION_HISTORY_PII_MARKER = '[개인정보 — 이력에 담지 않음]';

/**
 * 이관 이력에 담을 답 — 암호문을 표식으로 바꾼 사본. 깊이는 파기 스윕과 같다(최상위 값 + 표 칸 + 기타 기재 사이드카의 칸, 0179).
 * 이력은 사본이라 담아 두면 파기 경로가 하나 더 필요해지므로 처음부터 담지 않는다
 * (CONTEXT.md 「이관 이력」).
 */
export function withoutEncryptedAnswers(
  responses: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(responses)) {
    if (isEncryptedAnswerValue(value)) {
      out[key] = MIGRATION_HISTORY_PII_MARKER;
    } else if (key === OPT_TEXTS_KEY && isPlainObject(value)) {
      // 보기형 표의 개인정보 입력 칸은 사이드카 한 단계 아래에 암호문으로 있다.
      out[key] = Object.fromEntries(
        Object.entries(value).map(([questionId, texts]) => [
          questionId,
          isServerCiphertext(texts)
            ? MIGRATION_HISTORY_PII_MARKER
            : isPlainObject(texts)
              ? Object.fromEntries(
                  Object.entries(texts).map(([cellId, text]) => [
                    cellId,
                    isServerCiphertext(text) ? MIGRATION_HISTORY_PII_MARKER : text,
                  ]),
                )
              : texts,
        ]),
      );
    } else if (isPlainObject(value)) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([cellId, cellValue]) => [
          cellId,
          isEncryptedAnswerValue(cellValue) ? MIGRATION_HISTORY_PII_MARKER : cellValue,
        ]),
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * 암호화 대상 — 질문 단위(값 전체) + 표 input 셀 단위(questionId → cellId 집합).
 * 스냅샷 ∪ 라이브 플래그 합집합으로 만들어진다 (response.service loadPiiTargets).
 */
export interface PiiTargets {
  questionIds: ReadonlySet<string>;
  cellIds: ReadonlyMap<string, ReadonlySet<string>>;
}

export const EMPTY_PII_TARGETS: PiiTargets = { questionIds: new Set(), cellIds: new Map() };

export function hasPiiTargets(targets: PiiTargets): boolean {
  return targets.questionIds.size > 0 || targets.cellIds.size > 0;
}

/** 단건 저장 경로용 — 질문 하나의 플래그 (assertQuestionBelongsToResponse 반환). */
export interface QuestionPiiFlag {
  piiEncrypted: boolean;
  piiCellIds: readonly string[];
}

/** 비어있지 않은 string 만 암호화. 이미 암호문이면 통과(이중 암호화 방지). */
export function encryptAnswerValue(value: unknown): unknown {
  if (typeof value !== 'string' || value === '') return value;
  if (isEncryptedAnswerValue(value)) return value;
  return encryptPii(value);
}

/**
 * 표 답변 객체에서 지정한 셀의 string 값만 암호화한 새 객체를 반환한다 (원본 불변).
 * 객체가 아닌 값(단답 문자열·체크박스 배열 등)은 그대로 통과한다.
 */
export function encryptTableCellValues(value: unknown, cellIds: ReadonlySet<string>): unknown {
  if (!isPlainObject(value) || cellIds.size === 0) return value;
  const out: Record<string, unknown> = {};
  for (const [cellId, cellValue] of Object.entries(value)) {
    out[cellId] = cellIds.has(cellId) ? encryptAnswerValue(cellValue) : cellValue;
  }
  return out;
}

/** 질문 하나의 플래그에 따라 값 전체(질문 단위) 또는 지정 셀(셀 단위)만 암호화한다. */
export function encryptAnswerForQuestion(value: unknown, flag: QuestionPiiFlag): unknown {
  if (flag.piiEncrypted) return encryptAnswerValue(value);
  if (flag.piiCellIds.length > 0) return encryptTableCellValues(value, new Set(flag.piiCellIds));
  return value;
}

function decryptString(
  value: string,
  ctx?: { responseId?: string; questionId?: string },
): string {
  try {
    return decryptPii(value);
  } catch {
    Sentry.captureMessage('response-pii: 복호화 실패 — 원문 유지', {
      level: 'warning',
      extra: { responseId: ctx?.responseId, questionId: ctx?.questionId },
    });
    return value;
  }
}

/**
 * 접두사가 있으면 복호화 시도, 실패하면 원문 반환.
 * 표 답변 객체(셀 id → 값)는 한 단계 내려가 암호문 셀만 푼다 — 읽기 경계는 질문 메타데이터
 * 없이 접두사만 본다는 ADR-0012 원칙 그대로. 배열·중첩 객체는 손대지 않는다.
 * export/분석이 죽지 않는 것이 우선 — 값 자체는 절대 로깅하지 않는다(좌표만).
 */
export function decryptAnswerValue(
  value: unknown,
  ctx?: { responseId?: string; questionId?: string },
): unknown {
  if (isEncryptedAnswerValue(value)) return decryptString(value, ctx);
  if (isPlainObject(value)) {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [cellId, cellValue] of Object.entries(value)) {
      if (isEncryptedAnswerValue(cellValue)) {
        out[cellId] = decryptString(cellValue, ctx);
        changed = true;
      } else {
        out[cellId] = cellValue;
      }
    }
    return changed ? out : value;
  }
  return value;
}

/**
 * 암호화 대상(질문 단위 + 표 셀 단위)에 해당하는 값만 암호화한 새 객체를 반환한다 (원본 불변).
 * ReadonlySet 을 넘기면 질문 단위 대상만으로 해석한다 (기존 호출 호환).
 */
export function encryptResponsesForStorage(
  responses: Record<string, unknown>,
  targets: PiiTargets | ReadonlySet<string>,
): Record<string, unknown> {
  const resolved: PiiTargets =
    targets instanceof Set ? { questionIds: targets, cellIds: new Map() } : (targets as PiiTargets);
  if (!hasPiiTargets(resolved)) return { ...responses };
  const out: Record<string, unknown> = {};
  for (const [qid, value] of Object.entries(responses)) {
    if (qid === OPT_TEXTS_KEY) {
      out[qid] = encryptOptTextsSidecar(value, resolved.cellIds);
      continue;
    }
    if (resolved.questionIds.has(qid)) {
      out[qid] = encryptAnswerValue(value);
      continue;
    }
    const cells = resolved.cellIds.get(qid);
    out[qid] = cells && cells.size > 0 ? encryptTableCellValues(value, cells) : value;
  }
  return out;
}

/**
 * 기타·상세 기재 사이드카(`__optTexts__` — 문항 id → 칸·보기 id → 글자)의 개인정보 칸 암호화.
 *
 * 보기형 표(radio·checkbox 를 표로 그린 문항)의 입력 칸 값은 문항 답이 아니라 이 사이드카에 칸 id 로 실린다
 * (`choice-table-cell-control`). 그 칸에 개인정보 암호화를 켜면 표 칸과 같은 규칙으로 그 글자만 암호화한다 —
 * 전에는 최상위 문항 키만 보아 평문으로 남았다(2026-12-03, 운영 실측 해당 문항 0건). 대상 칸은 `cellIds` 와 같다
 * (스냅샷 ∪ 라이브의 표 입력 칸 플래그 — 문항 유형과 무관하게 모인다).
 */
export function encryptOptTextsSidecar(
  value: unknown,
  cellIds: ReadonlyMap<string, ReadonlySet<string>>,
): unknown {
  if (!isPlainObject(value) || cellIds.size === 0) return value;
  const out: Record<string, unknown> = {};
  for (const [questionId, texts] of Object.entries(value)) {
    const cells = cellIds.get(questionId);
    if (!cells || cells.size === 0 || !isPlainObject(texts)) {
      out[questionId] = texts;
      continue;
    }
    const encrypted: Record<string, unknown> = {};
    for (const [cellId, text] of Object.entries(texts)) {
      // 접두사가 아니라 전체 모양으로 「이미 암호문」을 가른다 — 「v1: 010…」처럼 적은 평문이 그대로 남지 않게.
      encrypted[cellId] =
        cells.has(cellId) && typeof text === 'string' && text !== '' && !isServerCiphertext(text)
          ? encryptPii(text)
          : text;
    }
    out[questionId] = encrypted;
  }
  return out;
}

/** 사이드카 안의 암호문 글자를 푼다(접두사 감지 — 질문 메타데이터 없이, ADR-0012). */
export function decryptOptTextsSidecar(
  value: unknown,
  ctx?: { responseId?: string },
): unknown {
  if (!isPlainObject(value)) return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [questionId, texts] of Object.entries(value)) {
    const decryptCtx: { responseId?: string; questionId?: string } = { questionId };
    if (ctx?.responseId) decryptCtx.responseId = ctx.responseId;
    // 전체 모양이 암호문인 글만 푼다 — 「v2: 기존 포장」 같은 평문 기재를 풀려다 실패 경고를 내지 않게.
    if (isServerCiphertext(texts)) {
      out[questionId] = decryptAnswerValue(texts, decryptCtx);
      changed = true;
      continue;
    }
    if (!isPlainObject(texts)) {
      out[questionId] = texts;
      continue;
    }
    const inner: Record<string, unknown> = {};
    for (const [cellId, text] of Object.entries(texts)) {
      if (isServerCiphertext(text)) {
        inner[cellId] = decryptAnswerValue(text, decryptCtx);
        changed = true;
      } else {
        inner[cellId] = text;
      }
    }
    out[questionId] = inner;
  }
  return changed ? out : value;
}

/** 최상위 string 값의 암호문을 전부 복호화한 새 객체를 반환한다 (접두사 감지). */
export function decryptQuestionResponses(
  responses: Record<string, unknown>,
  ctx?: { responseId?: string },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [qid, value] of Object.entries(responses)) {
    if (qid === OPT_TEXTS_KEY) {
      out[qid] = decryptOptTextsSidecar(value, ctx);
      continue;
    }
    const decryptCtx: { responseId?: string; questionId?: string } = { questionId: qid };
    if (ctx?.responseId) decryptCtx.responseId = ctx.responseId;
    out[qid] = decryptAnswerValue(value, decryptCtx);
  }
  return out;
}
