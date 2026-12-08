import 'server-only';

import { decryptSharedSecret, encryptSharedSecret } from '@/lib/crypto/aes';
import type { ProfilesRow } from '@/shared/contracts/operations-io';

/**
 * 클라이언트 링크 응답 내역의 행 투영 (ADR-0047).
 *
 * 화면은 직원 응답 내역과 한 벌이다 — 열·검색·필터·정렬·개인정보 열까지 같다. 다른 것은 **행 id 둘**이다.
 * 응답 id 는 진행 중 실응답의 공개 답 저장(`/api/response/draft`)을 지나는 쓰기 열쇠이고, 조사 대상 id 는
 * 대상 단위 표면들의 키다. 읽기만 하는 클라이언트에게 쓰기 열쇠를 주지 않으려고 두 id 를 불투명한 값으로
 * 바꾼다 — 응답 조회 칩이 켜진 링크면 행 id 는 이 링크에서만 풀리는 조회 키, 아니면 `row-<순번>`.
 * 두 id 를 키로 쓰는 사전(응답값·개인정보)도 같은 값으로 바꿔 끼운다. 표는 두 id 를 키로만 쓰므로 화면은
 * 그대로다.
 */
export interface ClientProfilesProjectionInput {
  rows: ProfilesRow[];
  /** 응답 id → 열 키 → 표시 글자. */
  answerValues: Record<string, Record<string, string>>;
  /** 조사 대상 id → 개인정보 열 키 → 평문. */
  piiByTarget: Record<string, Record<string, string>>;
  /** 관문이 승인한 링크 — 조회 키를 이 링크에 묶는다. */
  linkId: string;
  /** 응답 조회 칩 — 켜졌을 때만 행 id 가 조회 키다. */
  viewKeys: boolean;
}

export function projectProfilesForClientLink(input: ClientProfilesProjectionInput): {
  rows: ProfilesRow[];
  answerValues: Record<string, Record<string, string>>;
  piiByTarget: Record<string, Record<string, string>>;
} {
  const answerValues: Record<string, Record<string, string>> = {};
  const piiByTarget: Record<string, Record<string, string>> = {};
  const rows = input.rows.map((row) => {
    const id = input.viewKeys
      ? encodeClientResponseViewKey(input.linkId, row.id)
      : `row-${row.idx}`;
    const answers = input.answerValues[row.id];
    if (answers) answerValues[id] = answers;
    let contactTargetId: string | null = null;
    if (row.contactTargetId !== null) {
      contactTargetId = `target-${row.idx}`;
      const pii = input.piiByTarget[row.contactTargetId];
      if (pii) piiByTarget[contactTargetId] = pii;
    }
    return { ...row, id, contactTargetId };
  });
  return { rows, answerValues, piiByTarget };
}

// ── 응답 조회 키 ────────────────────────────────────────────────────────────────
// 클라이언트 주소·payload 에 응답 id 를 싣지 않는다 — 응답 id 는 진행 중 실응답의 쓰기 권한이다
// (공개 답 저장이 응답 id 하나로 지난다). 키는 `<링크 id>:<응답 id>` 를 인증 암호화(AES-GCM, 공유 비밀
// 키)한 것이라 이 서버만 풀고, 다른 링크의 세션으로는 풀어도 링크가 맞지 않아 거부된다 — 링크를 닫고 새로
// 발급하면 옛 키는 전부 죽는다.

const VIEW_KEY_SEP = ':';

function toBase64Url(b64: string): string {
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64Url(b64url: string): string {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  return b64 + '='.repeat((4 - (b64.length % 4)) % 4);
}

/** 조회 키 만들기 — `v1:<base64>` 를 주소에 실을 수 있게 `v1.<base64url>` 로 바꾼다. */
export function encodeClientResponseViewKey(linkId: string, responseId: string): string {
  const token = encryptSharedSecret(`${linkId}${VIEW_KEY_SEP}${responseId}`);
  const sep = token.indexOf(':');
  return `${token.slice(0, sep)}.${toBase64Url(token.slice(sep + 1))}`;
}

/** 조회 키 풀기 — 이 링크의 키가 아니거나 위조·손상이면 null(사유를 가르지 않는다). */
export function decodeClientResponseViewKey(linkId: string, key: string): string | null {
  const dot = key.indexOf('.');
  if (dot <= 0 || key.length > 512) return null;
  let plain: string;
  try {
    plain = decryptSharedSecret(`${key.slice(0, dot)}:${fromBase64Url(key.slice(dot + 1))}`);
  } catch {
    return null;
  }
  const sep = plain.indexOf(VIEW_KEY_SEP);
  if (sep < 0 || plain.slice(0, sep) !== linkId) return null;
  const responseId = plain.slice(sep + 1);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(responseId)
    ? responseId
    : null;
}
