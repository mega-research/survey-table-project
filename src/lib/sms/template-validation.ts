/**
 * 문자 템플릿 저장 검증 — 편집 화면(입력마다)과 저장 서비스가 같은 함수를 쓴다.
 *
 * 한도는 LMS 기준이다: 제목 40byte · 최종 본문 2,000byte(EUC-KR). 최종 본문은 시스템이 붙이는
 * 링크 줄 · 수신거부 문구까지 센다. 템플릿 단계에서는 대상이 없어 명단 토큰을 글자 그대로 세고
 * (치환 뒤 한도를 넘는 대상은 발송 전 사전 점검이 「길이 초과」로 뺀다), 개인 링크는 길이가 같은
 * 자리표시 링크로 센다.
 *
 * client-safe.
 */
import { eucKrByteLength, findUnsupportedSmsChars } from './euc-kr';
import {
  SMS_BODY_MAX_BYTES,
  SMS_LINK_TOKEN_KEY,
  SMS_TEST_TITLE_PREFIX,
  SMS_TITLE_MAX_BYTES,
  buildSmsFinalBody,
  extractSmsTokenKeys,
  hasSmsQuoteToken,
  normalizeSmsText,
  withSmsTestPrefix,
} from './message';

/** 템플릿 이름 글자 수 상한 — 메일 템플릿 이름과 같다 */
export const SMS_TEMPLATE_NAME_MAX_LENGTH = 100;
/** 버튼 이름 글자 수 상한 — 통신사 한도는 확인 전이라 넉넉한 쪽의 남용 방지선 */
export const SMS_BUTTON_LABEL_MAX_LENGTH = 30;
/**
 * 테스트 회차에서 제목이 쓸 수 있는 바이트 — 제목 머리(`[TEST] `, 7byte)가 한도에 들기 때문이다.
 * 이보다 긴 제목은 저장은 되지만 테스트 회차의 사전 점검이 「길이 초과」로 뺀다. 편집 화면이 미리 알린다.
 */
export const SMS_TEST_TITLE_MAX_BYTES =
  SMS_TITLE_MAX_BYTES - eucKrByteLength(`${SMS_TEST_TITLE_PREFIX} `);

export interface SmsTemplateDraft {
  name: string;
  title: string;
  body: string;
  buttonLabel: string;
}

/**
 * 입력을 저장 모양으로 정돈한다 — 글자 정돈(`normalizeSmsText`) 뒤 이름 · 제목 · 버튼 이름은 앞뒤
 * 공백을 걷고 본문은 끝 공백만 걷는다(앞 들여쓰기는 담당자가 쓴 그대로). 편집 화면과 저장 서비스가
 * 이 함수 하나를 거친 값으로 세고 검증한다 — 화면이 보인 바이트와 저장된 글자가 같아야 한다.
 */
export function normalizeSmsTemplateDraft(draft: SmsTemplateDraft): SmsTemplateDraft {
  return {
    name: normalizeSmsText(draft.name).trim(),
    title: normalizeSmsText(draft.title).trim(),
    body: normalizeSmsText(draft.body).trimEnd(),
    buttonLabel: normalizeSmsText(draft.buttonLabel).trim(),
  };
}

export type SmsTemplateField = 'title' | 'body' | 'buttonLabel';

export type SmsTemplateIssue =
  | { code: 'name_required' }
  | { code: 'name_too_long' }
  | { code: 'title_required' }
  | { code: 'title_multiline' }
  | { code: 'title_too_long'; bytes: number; limit: number }
  | { code: 'body_required' }
  | { code: 'body_too_long'; bytes: number; limit: number }
  | { code: 'button_label_required' }
  | { code: 'button_label_multiline' }
  | { code: 'button_label_too_long' }
  | { code: 'unsupported_chars'; field: SmsTemplateField; chars: string[] }
  | { code: 'link_token'; field: SmsTemplateField }
  | { code: 'quote_token'; field: SmsTemplateField };

export interface SmsTemplateMeasure {
  titleBytes: number;
  titleLimit: number;
  /** 테스트 회차에 나갈 제목(머리 `[TEST]` 를 붙인 것)의 바이트 — 한도는 같은 `titleLimit` */
  testTitleBytes: number;
  /** 링크 줄 · 수신거부 문구까지 붙인 최종 본문 */
  bodyBytes: number;
  bodyLimit: number;
  /** 최종 본문 가운데 시스템이 붙이는 줄(빈 줄 포함)이 차지하는 바이트 */
  fixedBytes: number;
}

/** 편집 화면에 보일 바이트 수. `linkPlaceholder` 는 `smsInviteUrlPlaceholder` 가 준다. */
export function measureSmsTemplate(
  draft: SmsTemplateDraft,
  linkPlaceholder: string,
): SmsTemplateMeasure {
  const finalBody = (body: string) =>
    buildSmsFinalBody({ body, buttonLabel: draft.buttonLabel, inviteUrl: linkPlaceholder });
  return {
    titleBytes: eucKrByteLength(draft.title.trim()),
    titleLimit: SMS_TITLE_MAX_BYTES,
    testTitleBytes: eucKrByteLength(withSmsTestPrefix(draft.title, true)),
    bodyBytes: eucKrByteLength(finalBody(draft.body)),
    bodyLimit: SMS_BODY_MAX_BYTES,
    fixedBytes: eucKrByteLength(finalBody('')),
  };
}

const FIELDS: readonly SmsTemplateField[] = ['title', 'body', 'buttonLabel'];

/** 저장을 막는 문제 전부 — 비어 있으면 저장할 수 있다. 순서는 칸 순서(이름 · 제목 · 본문 · 버튼). */
export function validateSmsTemplate(
  draft: SmsTemplateDraft,
  linkPlaceholder: string,
): SmsTemplateIssue[] {
  const issues: SmsTemplateIssue[] = [];
  const measure = measureSmsTemplate(draft, linkPlaceholder);

  const name = draft.name.trim();
  if (name.length === 0) issues.push({ code: 'name_required' });
  else if (name.length > SMS_TEMPLATE_NAME_MAX_LENGTH) issues.push({ code: 'name_too_long' });

  const title = draft.title.trim();
  if (title.length === 0) issues.push({ code: 'title_required' });
  else if (title.includes('\n')) issues.push({ code: 'title_multiline' });
  else if (measure.titleBytes > measure.titleLimit) {
    issues.push({ code: 'title_too_long', bytes: measure.titleBytes, limit: measure.titleLimit });
  }

  if (draft.body.trim().length === 0) issues.push({ code: 'body_required' });
  else if (measure.bodyBytes > measure.bodyLimit) {
    issues.push({ code: 'body_too_long', bytes: measure.bodyBytes, limit: measure.bodyLimit });
  }

  const buttonLabel = draft.buttonLabel.trim();
  if (buttonLabel.length === 0) issues.push({ code: 'button_label_required' });
  else if (buttonLabel.includes('\n')) issues.push({ code: 'button_label_multiline' });
  else if (buttonLabel.length > SMS_BUTTON_LABEL_MAX_LENGTH) {
    issues.push({ code: 'button_label_too_long' });
  }

  for (const field of FIELDS) {
    const chars = findUnsupportedSmsChars(draft[field]);
    if (chars.length > 0) issues.push({ code: 'unsupported_chars', field, chars });
  }
  for (const field of FIELDS) {
    if (extractSmsTokenKeys([draft[field]]).includes(SMS_LINK_TOKEN_KEY)) {
      issues.push({ code: 'link_token', field });
    }
  }
  for (const field of FIELDS) {
    if (hasSmsQuoteToken(draft[field])) issues.push({ code: 'quote_token', field });
  }
  return issues;
}

const FIELD_LABEL: Record<SmsTemplateField, string> = {
  title: '제목',
  body: '본문',
  buttonLabel: '버튼 이름',
};

const CHAR_NAME: Record<string, string> = { '\t': '탭', ' ': '줄바꿈 없는 공백' };

/** 보이지 않는 글자는 이름으로, 나머지는 글자 그대로. */
function describeChar(ch: string): string {
  const named = CHAR_NAME[ch];
  if (named) return named;
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x20 || code === 0x7f || /^\s$/u.test(ch) || /^\p{Cf}$/u.test(ch)) {
    return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return ch;
}

const formatBytes = (n: number) => n.toLocaleString('ko-KR');

/** 화면이 글자로 알리는 문구 — 색만으로 알리지 않는다. */
export function smsTemplateIssueMessage(issue: SmsTemplateIssue): string {
  switch (issue.code) {
    case 'name_required':
      return '템플릿 이름을 적어 주세요.';
    case 'name_too_long':
      return `템플릿 이름은 ${SMS_TEMPLATE_NAME_MAX_LENGTH}자까지 적을 수 있습니다.`;
    case 'title_required':
      return '제목을 적어 주세요.';
    case 'title_multiline':
      return '제목은 한 줄로 적어 주세요.';
    case 'title_too_long':
      return `제목이 ${formatBytes(issue.limit)}byte 를 넘습니다 (지금 ${formatBytes(issue.bytes)}byte).`;
    case 'body_required':
      return '본문을 적어 주세요.';
    case 'body_too_long':
      return `본문이 ${formatBytes(issue.limit)}byte 를 넘습니다 (지금 ${formatBytes(issue.bytes)}byte — 링크 줄 · 수신거부 문구 포함).`;
    case 'button_label_required':
      return '버튼 이름을 적어 주세요.';
    case 'button_label_multiline':
      return '버튼 이름은 한 줄로 적어 주세요.';
    case 'button_label_too_long':
      return `버튼 이름은 ${SMS_BUTTON_LABEL_MAX_LENGTH}자까지 적을 수 있습니다.`;
    case 'unsupported_chars':
      return `${FIELD_LABEL[issue.field]}에 문자로 보낼 수 없는 글자가 있습니다: ${issue.chars.map(describeChar).join(' ')}`;
    case 'link_token':
      return `${FIELD_LABEL[issue.field]}에 링크 토큰({{${SMS_LINK_TOKEN_KEY}}})을 쓸 수 없습니다. 개인 링크는 본문 아래에 자동으로 붙습니다.`;
    case 'quote_token':
      return `${FIELD_LABEL[issue.field]}에 응답 인용 토큰({{{…}}})을 쓸 수 없습니다. 문자에는 명단 토큰({{…}})만 쓸 수 있습니다.`;
  }
}
