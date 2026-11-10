/**
 * 문자 한 통의 모양 — 최종 본문 조립 · 명단 토큰 치환 · 편집 화면 미리보기 조각.
 *
 * 최종 본문 = 템플릿 본문(토큰 치환, 평문) + 빈 줄 + 「<버튼 이름>: <개인 링크>」 + 빈 줄 +
 * 「무료수신거부 080-500-4233」 (PRD 「문자 한 통의 모양」). 링크 줄과 수신거부 문구는 시스템이
 * 붙이는 고정 줄이라 담당자가 지울 수 없다(ADR-0036).
 *
 * 문자는 평문이다 — 여기서 나오는 글자는 어느 것도 HTML 로 해석하면 안 된다.
 * client-safe — 편집 화면 · 발송 서비스가 같이 쓴다.
 */
import { splitContactTokenKeys, substituteTokens } from '@/lib/survey/substitute-tokens';

/** LMS 제목 한도(EUC-KR byte) */
export const SMS_TITLE_MAX_BYTES = 40;
/** LMS 본문 한도(EUC-KR byte) — 링크 줄 · 수신거부 문구까지 붙인 최종 본문 기준 */
export const SMS_BODY_MAX_BYTES = 2000;
/** 본문 끝에 늘 붙는 수신거부 안내 — 080 번호는 전사 한 개 */
export const SMS_OPTOUT_NOTICE = '무료수신거부 080-500-4233';
/** 버튼 이름 기본값 — RCS 에서는 버튼 글자, LMS 에서는 링크 줄 머리 */
export const SMS_DEFAULT_BUTTON_LABEL = '설문하러 가기';
/** 짧은 초대 코드 길이(`generateInviteCode`) — 링크 길이를 미리 재는 데 쓴다 */
export const SMS_INVITE_CODE_LENGTH = 10;
/** 본문에 쓸 수 없는 링크 토큰 키 — 링크는 시스템이 붙이는 한 줄뿐이다 */
export const SMS_LINK_TOKEN_KEY = 'invite_link';

const SECTION_GAP = '\n\n';

// 붙여넣기에 딸려 오는 보이지 않는 글자 — 담당자가 화면에서 찾아 지울 수 없다.
// 폭 없는 글자(ZWSP · ZWNJ · ZWJ · BOM)는 지우고, 완성형에 없는 공백(NBSP · 좁은 공백류)은
// 보통 공백으로 바꾼다. 전각 공백(U+3000)은 완성형에 있어 그대로 둔다.
const ZERO_WIDTH_PATTERN = /[\u200B-\u200D\uFEFF]/g;
const ODD_SPACE_PATTERN = /[\u00A0\u2000-\u200A\u202F\u205F]/g;

/**
 * 저장 · 바이트 계산 전에 글자를 정돈한다 — 줄바꿈은 LF 로 통일하고(입력 경로에 따라 바이트 수가
 * 갈리지 않게), 워드 · 웹에서 붙여 넣을 때 딸려 오는 보이지 않는 글자를 걷는다. 눈에 보이는
 * 글자는 건드리지 않는다 — 보낼 수 없는 글자는 저장 검증이 글자를 짚어 막는다.
 */
export function normalizeSmsText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(ZERO_WIDTH_PATTERN, '')
    .replace(ODD_SPACE_PATTERN, ' ');
}

/** 「<버튼 이름>: <개인 링크>」 한 줄 */
export function buildSmsLinkLine(buttonLabel: string, inviteUrl: string): string {
  return `${buttonLabel.trim()}: ${inviteUrl}`;
}

/** 치환이 끝난 본문에 링크 줄 · 수신거부 문구를 붙인 최종 본문. 본문 끝 공백 · 빈 줄은 걷는다. */
export function buildSmsFinalBody(input: {
  body: string;
  buttonLabel: string;
  inviteUrl: string;
}): string {
  return [
    input.body.trimEnd(),
    buildSmsLinkLine(input.buttonLabel, input.inviteUrl),
    SMS_OPTOUT_NOTICE,
  ].join(SECTION_GAP);
}

/**
 * 실제 개인 링크(`buildInviteUrl`)와 길이가 같은 자리표시 링크 — 대상이 정해지기 전(템플릿 저장 ·
 * 편집 화면)에 최종 본문의 바이트 수를 재는 데 쓴다. 개인 링크는 `<주소>/i/<10자 코드>` 라
 * 대상마다 길이가 같다.
 */
export function smsInviteUrlPlaceholder(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/i/${'0'.repeat(SMS_INVITE_CODE_LENGTH)}`;
}

// 응답 화면 치환(`substituteTokens`)과 같은 문법 — 삼중 괄호(응답 인용)를 먼저 잡아 안쪽 이중
// 괄호만 부분 치환되는 일을 막는다. 문자에는 인용값이 없어 삼중 괄호는 늘 빈 글자가 된다.
const TOKEN_PATTERN = /\{\{\{([^{}]+)\}\}\}|\{\{([^{}]+)\}\}/g;

/** 제목 · 본문에 쓰인 명단 토큰 키 — 중복 없이 나온 순서대로. 대체 식(`a || b`)은 조각마다 센다. */
export function extractSmsTokenKeys(sources: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const source of sources) {
    for (const match of source.matchAll(TOKEN_PATTERN)) {
      const inner = match[2];
      if (inner === undefined) continue;
      for (const key of splitContactTokenKeys(inner)) keys.add(key);
    }
  }
  return [...keys];
}

/** 응답 인용 토큰(`{{{이름}}}`)이 들었는가 — 문자에서는 값이 없어 조용히 사라진다. */
export function hasSmsQuoteToken(text: string): boolean {
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    if (match[1] !== undefined) return true;
  }
  return false;
}

/** 테스트 회차의 제목 머리 — 받은 사람이 테스트 문자인 것을 제목에서 바로 안다 */
export const SMS_TEST_TITLE_PREFIX = '[TEST]';

const LEADING_TEST_PREFIX_PATTERN = /^(?:\[TEST\]\s*)+/;

/**
 * 테스트 회차면 제목 머리에 `[TEST]` 를 붙인다. 실제 회차의 제목은 건드리지 않는다.
 * 이미 머리가 붙은 제목에 다시 불러도 머리는 하나다 — 회차의 제목 스냅샷과 수신자별 제목이 같은
 * 함수를 거쳐도 겹치지 않는다. 머리(7byte)는 제목 한도(`SMS_TITLE_MAX_BYTES`)에 든다.
 */
export function withSmsTestPrefix(title: string, isTest: boolean): string {
  if (!isTest) return title;
  const rest = title.trim().replace(LEADING_TEST_PREFIX_PATTERN, '');
  return rest ? `${SMS_TEST_TITLE_PREFIX} ${rest}` : SMS_TEST_TITLE_PREFIX;
}

/**
 * 대상 한 명에게 나갈 제목과 최종 본문. 치환 재료는 일반 명단 값(attrs)과 개인 링크뿐이다 —
 * 암호화된 명단 열 값은 넣지 않는다. 버튼 이름은 치환하지 않는다(고정 글자).
 */
export function renderSmsMessage(input: {
  title: string;
  body: string;
  buttonLabel: string;
  attrs: Record<string, string>;
  inviteUrl: string;
}): { title: string; body: string } {
  return {
    title: substituteTokens(input.title, input.attrs).trim(),
    body: buildSmsFinalBody({
      body: substituteTokens(input.body, input.attrs),
      buttonLabel: input.buttonLabel,
      inviteUrl: input.inviteUrl,
    }),
  };
}

/**
 * 미리보기 조각 — 화면이 종류별로 색을 달리해 **텍스트 노드로** 그린다.
 * - `text` 템플릿 글자 그대로 · `value` 샘플 대상 값으로 바뀐 토큰
 * - `missing` 샘플 대상에 없는 키(`{{키}}` 그대로 보인다) · `empty` 값이 빈 키(`{{키}}`)
 * - `link` 시스템이 붙인 링크 줄 · `optout` 수신거부 문구
 * 실제 발송에서 `missing` · `empty` 는 빈 글자다.
 */
export type SmsPreviewSegment = {
  kind: 'text' | 'value' | 'missing' | 'empty' | 'link' | 'optout';
  text: string;
};

export interface SmsPreviewSampleValues {
  attrs: Record<string, string>;
  inviteUrl: string;
}

function resolveTokenSegment(inner: string, attrs: Record<string, string> | null): SmsPreviewSegment {
  const label = `{{${inner.trim()}}}`;
  if (!attrs) return { kind: 'missing', text: label };
  const keys = splitContactTokenKeys(inner);
  // 대체 식이 아니면 응답 화면 치환과 같이 값 그대로(공백뿐인 값은 빈 값으로 보인다).
  let sawKey = false;
  for (const key of keys) {
    if (!(key in attrs)) continue;
    sawKey = true;
    const value = attrs[key];
    if (typeof value === 'string' && value.trim().length > 0) return { kind: 'value', text: value };
  }
  return { kind: sawKey ? 'empty' : 'missing', text: label };
}

function segmentText(text: string, attrs: Record<string, string> | null): SmsPreviewSegment[] {
  const out: SmsPreviewSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const index = match.index;
    if (index > last) out.push({ kind: 'text', text: text.slice(last, index) });
    const quoteInner = match[1];
    out.push(
      quoteInner !== undefined
        ? { kind: 'missing', text: `{{{${quoteInner.trim()}}}}` }
        : resolveTokenSegment(match[2] ?? '', attrs),
    );
    last = index + match[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

const isBlankInSend = (segment: SmsPreviewSegment) =>
  segment.kind === 'missing' || segment.kind === 'empty';

/** 실제로 나갈 글자 기준으로 끝 공백을 걷는다 — 발송 때 빈 글자가 되는 조각은 건너뛴다. */
function trimSegmentsEnd(segments: SmsPreviewSegment[]): SmsPreviewSegment[] {
  const out = [...segments];
  for (let i = out.length - 1; i >= 0; i--) {
    const segment = out[i];
    if (!segment || isBlankInSend(segment)) continue;
    const trimmed = segment.text.trimEnd();
    if (trimmed.length > 0) {
      out[i] = { ...segment, text: trimmed };
      break;
    }
    out.splice(i, 1);
  }
  return out;
}

function trimSegmentsStart(segments: SmsPreviewSegment[]): SmsPreviewSegment[] {
  const out = [...segments];
  for (let i = 0; i < out.length; ) {
    const segment = out[i];
    if (!segment || isBlankInSend(segment)) {
      i++;
      continue;
    }
    const trimmed = segment.text.trimStart();
    if (trimmed.length > 0) {
      out[i] = { ...segment, text: trimmed };
      break;
    }
    out.splice(i, 1);
  }
  return out;
}

/**
 * 편집 화면 미리보기 — 샘플 대상 값으로 치환하고 링크 줄 · 수신거부 문구까지 붙인 조각 목록.
 * 샘플 대상이 없으면 토큰은 전부 `missing`, 링크는 자리표시 링크다.
 */
export function renderSmsPreview(input: {
  title: string;
  body: string;
  buttonLabel: string;
  sample: SmsPreviewSampleValues | null;
  linkPlaceholder: string;
}): { title: SmsPreviewSegment[]; body: SmsPreviewSegment[] } {
  const attrs = input.sample?.attrs ?? null;
  const inviteUrl = input.sample?.inviteUrl ?? input.linkPlaceholder;
  return {
    title: trimSegmentsStart(trimSegmentsEnd(segmentText(input.title, attrs))),
    body: [
      ...trimSegmentsEnd(segmentText(input.body, attrs)),
      { kind: 'text', text: SECTION_GAP },
      { kind: 'link', text: buildSmsLinkLine(input.buttonLabel, inviteUrl) },
      { kind: 'text', text: SECTION_GAP },
      { kind: 'optout', text: SMS_OPTOUT_NOTICE },
    ],
  };
}

/** 미리보기 조각을 실제로 나갈 글자로 잇는다 — 바이트 수를 재는 데 쓴다. */
export function smsPreviewText(segments: readonly SmsPreviewSegment[]): string {
  return segments.map((s) => (isBlankInSend(s) ? '' : s.text)).join('');
}
