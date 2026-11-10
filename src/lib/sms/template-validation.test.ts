import { describe, expect, it } from 'vitest';

import { eucKrByteLength } from './euc-kr';
import { SMS_OPTOUT_NOTICE, withSmsTestPrefix } from './message';
import { isSmsMessageTooLong } from './send-exclusion';
import {
  SMS_TEST_TITLE_MAX_BYTES,
  measureSmsTemplate,
  normalizeSmsTemplateDraft,
  smsTemplateIssueMessage,
  validateSmsTemplate,
  type SmsTemplateDraft,
} from './template-validation';

const LINK = 'https://survey.example.kr/i/0000000000';

function draft(over: Partial<SmsTemplateDraft> = {}): SmsTemplateDraft {
  return {
    name: '1차 안내',
    title: '설문 참여 안내',
    body: '안녕하세요. 메가리서치입니다.',
    buttonLabel: '설문하러 가기',
    ...over,
  };
}

/** 고정 줄(빈 줄 둘 + 링크 줄 + 수신거부 문구)이 차지하는 바이트 */
function fixedBytes(buttonLabel: string): number {
  return eucKrByteLength(`\n\n${buttonLabel}: ${LINK}\n\n${SMS_OPTOUT_NOTICE}`);
}

function codes(d: SmsTemplateDraft): string[] {
  return validateSmsTemplate(d, LINK).map((i) => i.code);
}

describe('measureSmsTemplate — 편집 화면에 보일 바이트 수', () => {
  it('제목은 제목만, 본문은 링크 줄·수신거부 문구까지 붙인 최종 본문으로 센다', () => {
    const m = measureSmsTemplate(draft({ title: '안내', body: '가나다' }), LINK);
    expect(m.titleBytes).toBe(4);
    expect(m.titleLimit).toBe(40);
    expect(m.bodyBytes).toBe(6 + fixedBytes('설문하러 가기'));
    expect(m.bodyLimit).toBe(2000);
    expect(m.fixedBytes).toBe(fixedBytes('설문하러 가기'));
  });

  it('버튼 이름이 길어지면 최종 본문 바이트도 는다', () => {
    const short = measureSmsTemplate(draft({ buttonLabel: '참여' }), LINK);
    const long = measureSmsTemplate(draft({ buttonLabel: '설문 참여하러 가기' }), LINK);
    expect(long.bodyBytes - short.bodyBytes).toBe(
      eucKrByteLength('설문 참여하러 가기') - eucKrByteLength('참여'),
    );
  });
});

describe('테스트 회차의 제목 한도 — 제목 머리 [TEST] 가 한도에 든다', () => {
  it('테스트 회차에서 제목은 33byte 까지다', () => {
    expect(SMS_TEST_TITLE_MAX_BYTES).toBe(33);
  });

  it('33byte 제목은 머리를 붙여도 발송 한도 안이고, 34byte 부터는 「길이 초과」다 — 발송 판정과 같은 경계', () => {
    const fits = `${'가'.repeat(16)}a`; // 33byte
    const over = '가'.repeat(17); // 34byte
    expect(eucKrByteLength(fits)).toBe(SMS_TEST_TITLE_MAX_BYTES);
    expect(isSmsMessageTooLong({ title: withSmsTestPrefix(fits, true), body: '본문' })).toBe(false);
    expect(isSmsMessageTooLong({ title: withSmsTestPrefix(over, true), body: '본문' })).toBe(true);
    // 실제 회차에서는 둘 다 나간다
    expect(isSmsMessageTooLong({ title: withSmsTestPrefix(over, false), body: '본문' })).toBe(false);
  });

  it('measure 는 머리를 붙인 제목의 바이트 수를 같이 준다', () => {
    const m = measureSmsTemplate(draft({ title: '가'.repeat(17) }), LINK);
    expect(m.titleBytes).toBe(34);
    expect(m.testTitleBytes).toBe(41);
    expect(measureSmsTemplate(draft({ title: '안내' }), LINK).testTitleBytes).toBe(11);
  });
});

describe('validateSmsTemplate — 저장 검증', () => {
  it('멀쩡한 템플릿은 문제가 없다', () => {
    expect(validateSmsTemplate(draft(), LINK)).toEqual([]);
  });

  it('이름 · 제목 · 본문 · 버튼 이름이 비면 막는다', () => {
    expect(codes(draft({ name: '  ' }))).toEqual(['name_required']);
    expect(codes(draft({ title: '' }))).toEqual(['title_required']);
    expect(codes(draft({ body: ' \n ' }))).toEqual(['body_required']);
    expect(codes(draft({ buttonLabel: ' ' }))).toEqual(['button_label_required']);
  });

  it('제목 40byte 는 통과, 41byte 는 막는다', () => {
    expect(codes(draft({ title: '가'.repeat(20) }))).toEqual([]);
    const issues = validateSmsTemplate(draft({ title: `${'가'.repeat(20)}a` }), LINK);
    expect(issues).toEqual([{ code: 'title_too_long', bytes: 41, limit: 40 }]);
  });

  it('최종 본문 2,000byte 는 통과, 2,001byte 는 막는다', () => {
    const room = 2000 - fixedBytes('설문하러 가기');
    expect(codes(draft({ body: 'a'.repeat(room) }))).toEqual([]);
    const issues = validateSmsTemplate(draft({ body: 'a'.repeat(room + 1) }), LINK);
    expect(issues).toEqual([{ code: 'body_too_long', bytes: 2001, limit: 2000 }]);
  });

  it('이모지처럼 못 옮기는 글자는 어느 칸에 있든 막고 글자를 알려 준다', () => {
    expect(validateSmsTemplate(draft({ body: '감사합니다 😀🎉' }), LINK)).toEqual([
      { code: 'unsupported_chars', field: 'body', chars: ['😀', '🎉'] },
    ]);
    expect(codes(draft({ title: '안내 😀' }))).toEqual(['unsupported_chars']);
    expect(codes(draft({ buttonLabel: '참여 👉' }))).toEqual(['unsupported_chars']);
  });

  it('링크 토큰이 든 본문 · 제목은 막는다', () => {
    expect(validateSmsTemplate(draft({ body: '여기로: {{invite_link}}' }), LINK)).toEqual([
      { code: 'link_token', field: 'body' },
    ]);
    expect(validateSmsTemplate(draft({ body: '{{ invite_link }}' }), LINK)).toEqual([
      { code: 'link_token', field: 'body' },
    ]);
    expect(validateSmsTemplate(draft({ title: '{{invite_link}}' }), LINK)).toEqual([
      { code: 'link_token', field: 'title' },
    ]);
    expect(codes(draft({ body: '{{업체명 || invite_link}}' }))).toEqual(['link_token']);
  });

  it('명단 토큰은 막지 않는다', () => {
    expect(codes(draft({ title: '{{업체명 || DQ2}}', body: '{{담당자}}님께' }))).toEqual([]);
  });

  it('응답 인용 토큰은 문자에서 값이 없어 막는다', () => {
    expect(validateSmsTemplate(draft({ body: '{{{지난응답}}}' }), LINK)).toEqual([
      { code: 'quote_token', field: 'body' },
    ]);
  });

  it('버튼 이름은 한 줄이고 30자를 넘지 못한다', () => {
    expect(codes(draft({ buttonLabel: '설문\n참여' }))).toEqual(['button_label_multiline']);
    expect(codes(draft({ buttonLabel: 'a'.repeat(31) }))).toEqual(['button_label_too_long']);
    expect(codes(draft({ buttonLabel: 'a'.repeat(30) }))).toEqual([]);
  });

  it('제목은 한 줄이다', () => {
    expect(codes(draft({ title: '설문\n안내' }))).toEqual(['title_multiline']);
  });

  it('이름은 100자를 넘지 못한다', () => {
    expect(codes(draft({ name: '가'.repeat(101) }))).toEqual(['name_too_long']);
  });

  it('문제가 여럿이면 전부 돌려준다', () => {
    expect(codes(draft({ title: '', body: '😀 {{invite_link}}' }))).toEqual([
      'title_required',
      'unsupported_chars',
      'link_token',
    ]);
  });
});

describe('smsTemplateIssueMessage — 화면이 글자로 알리는 문구', () => {
  it('한도 초과는 지금 바이트 수와 한도를 적는다', () => {
    expect(smsTemplateIssueMessage({ code: 'title_too_long', bytes: 41, limit: 40 })).toBe(
      '제목이 40byte 를 넘습니다 (지금 41byte).',
    );
    expect(smsTemplateIssueMessage({ code: 'body_too_long', bytes: 2001, limit: 2000 })).toBe(
      '본문이 2,000byte 를 넘습니다 (지금 2,001byte — 링크 줄 · 수신거부 문구 포함).',
    );
  });

  it('못 옮기는 글자는 칸 이름과 글자를 적는다', () => {
    expect(
      smsTemplateIssueMessage({ code: 'unsupported_chars', field: 'body', chars: ['😀', '\t'] }),
    ).toBe('본문에 문자로 보낼 수 없는 글자가 있습니다: 😀 탭');
  });

  it('링크 토큰은 링크가 자동으로 붙는다는 것을 알린다', () => {
    expect(smsTemplateIssueMessage({ code: 'link_token', field: 'body' })).toBe(
      '본문에 링크 토큰({{invite_link}})을 쓸 수 없습니다. 개인 링크는 본문 아래에 자동으로 붙습니다.',
    );
  });
});

describe('normalizeSmsTemplateDraft — 저장 모양으로 정돈', () => {
  it('이름 · 제목 · 버튼 이름은 앞뒤 공백을, 본문은 끝 공백만 걷고 줄바꿈을 LF 로 맞춘다', () => {
    expect(
      normalizeSmsTemplateDraft({
        name: '  1차 안내 ',
        title: ' 설문 안내\r\n',
        body: '  들여쓴 첫 줄\r\n둘째 줄\n\n ',
        buttonLabel: ' 참여 ',
      }),
    ).toEqual({
      name: '1차 안내',
      title: '설문 안내',
      body: '  들여쓴 첫 줄\n둘째 줄',
      buttonLabel: '참여',
    });
  });

  it('붙여넣기에 딸려 온 줄바꿈 없는 공백은 저장을 막지 않는다', () => {
    const cleaned = normalizeSmsTemplateDraft(draft({ body: '안녕하세요.\u00A0메가리서치입니다.' }));
    expect(validateSmsTemplate(cleaned, LINK)).toEqual([]);
  });
});
