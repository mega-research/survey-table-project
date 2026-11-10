/**
 * 문자(LMS) 글자 규칙 — EUC-KR 완성형(KS X 1001) 기준의 바이트 수와 보낼 수 없는 글자.
 *
 * 문자 한도는 글자 수가 아니라 EUC-KR 바이트다(영문·숫자 1byte, 한글·완성형 기호 2byte).
 * 완성형 밖 글자(이모지 · 긴 줄표 · 완성형 2,350자 밖 한글 음절 등)는 발송 서비스가 조용히
 * 지우고 보내므로, 편집 화면과 저장 검증이 먼저 찾아 막는다(PRD 「문자 한 통의 모양」).
 *
 * 표는 싣지 않고 플랫폼의 `TextDecoder('euc-kr')` 로 94×94 영역(0xA1~0xFE)을 한 번 풀어 만든다.
 * 그 디코더는 사실 CP949(확장 완성형)지만 94×94 영역만 풀면 KS X 1001 이다. 플랫폼마다 갈리는
 * 1998년 추가분(유로 · 등록상표 · 우편 기호)은 빼서 서버와 브라우저의 판정을 같게 둔다 —
 * 좁은 쪽이 안전하다(통신사 단말이 받는지 확인되지 않았다).
 *
 * client-safe — 편집 화면이 입력마다 부른다.
 */

/** 플랫폼마다 갈리는 KS X 1001:1998 추가 글자 — 지원하지 않는 것으로 고정한다. */
const PLATFORM_VARIANT_CHARS = ['€', '®', '㉾'];

const LEAD_MIN = 0xa1;
const LEAD_MAX = 0xfe;

let cachedTable: Set<string> | null = null;

function buildKsx1001Table(): Set<string> {
  const span = LEAD_MAX - LEAD_MIN + 1;
  const bytes = new Uint8Array(span * span * 2);
  let offset = 0;
  for (let lead = LEAD_MIN; lead <= LEAD_MAX; lead++) {
    for (let trail = LEAD_MIN; trail <= LEAD_MAX; trail++) {
      bytes[offset++] = lead;
      bytes[offset++] = trail;
    }
  }
  const decoder = new TextDecoder('euc-kr');
  const decoded = decoder.decode(bytes);
  const table = new Set<string>();
  if (decoded.length === span * span) {
    // 쌍마다 UTF-16 한 단위 — 한 번에 풀린 것을 그대로 쓴다.
    for (const ch of decoded) table.add(ch);
  } else {
    // 풀린 길이가 어긋나는 플랫폼이면 쌍마다 따로 푼다.
    for (let i = 0; i < bytes.length; i += 2) {
      table.add(decoder.decode(bytes.subarray(i, i + 2)));
    }
  }
  table.delete('�');
  for (const ch of PLATFORM_VARIANT_CHARS) table.delete(ch);
  return table;
}

function ksx1001Table(): Set<string> {
  cachedTable ??= buildKsx1001Table();
  return cachedTable;
}

/** 줄바꿈(LF)과 출력 가능한 ASCII — 1byte. 탭 등 다른 제어 문자는 보낼 수 없다. */
function isSingleByteChar(ch: string): boolean {
  if (ch === '\n') return true;
  const code = ch.codePointAt(0) ?? 0;
  return code >= 0x20 && code <= 0x7e;
}

/**
 * EUC-KR 바이트 수. 보낼 수 없는 글자는 2byte 로 센다 — 그 글자는 `findUnsupportedSmsChars`
 * 가 따로 막으므로 여기서는 숫자가 줄어 보이지 않게만 한다.
 */
export function eucKrByteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) bytes += isSingleByteChar(ch) ? 1 : 2;
  return bytes;
}

/** 문자로 보낼 수 없는 글자 — 중복 없이 나온 순서대로. 코드 포인트 단위(이모지는 한 글자). */
export function findUnsupportedSmsChars(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const table = ksx1001Table();
  for (const ch of text) {
    if (isSingleByteChar(ch) || table.has(ch) || seen.has(ch)) continue;
    seen.add(ch);
    found.push(ch);
  }
  return found;
}
