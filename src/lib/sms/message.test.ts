import { describe, expect, it } from 'vitest';

import { generateInviteCode } from '@/lib/survey-url';
import { substituteTokens } from '@/lib/survey/substitute-tokens';

import { findUnsupportedSmsChars } from './euc-kr';
import {
  SMS_DEFAULT_BUTTON_LABEL,
  SMS_INVITE_CODE_LENGTH,
  SMS_OPTOUT_NOTICE,
  buildSmsFinalBody,
  extractSmsTokenKeys,
  normalizeSmsText,
  renderSmsMessage,
  renderSmsPreview,
  smsInviteUrlPlaceholder,
  type SmsPreviewSegment,
  withSmsTestPrefix,
} from './message';

const INVITE_URL = 'https://survey.example.kr/i/AbCdEfGhIj';

function joined(segments: SmsPreviewSegment[]): string {
  return segments.map((s) => (s.kind === 'missing' || s.kind === 'empty' ? '' : s.text)).join('');
}

describe('문자 한 통의 고정 문구', () => {
  it('버튼 이름 기본값은 「설문하러 가기」', () => {
    expect(SMS_DEFAULT_BUTTON_LABEL).toBe('설문하러 가기');
  });

  it('수신거부 문구는 080 번호를 담은 고정 한 줄', () => {
    expect(SMS_OPTOUT_NOTICE).toBe('무료수신거부 080-500-4233');
  });
});

describe('buildSmsFinalBody — 최종 본문 조립', () => {
  it('본문 + 빈 줄 + 「버튼 이름: 개인 링크」 + 빈 줄 + 수신거부 문구', () => {
    expect(
      buildSmsFinalBody({ body: '안녕하세요.', buttonLabel: '설문하러 가기', inviteUrl: INVITE_URL }),
    ).toBe(`안녕하세요.\n\n설문하러 가기: ${INVITE_URL}\n\n무료수신거부 080-500-4233`);
  });

  it('본문 끝의 빈 줄·공백은 걷고 붙인다', () => {
    expect(
      buildSmsFinalBody({ body: '안녕하세요.\n\n  ', buttonLabel: '참여', inviteUrl: INVITE_URL }),
    ).toBe(`안녕하세요.\n\n참여: ${INVITE_URL}\n\n무료수신거부 080-500-4233`);
  });

  it('버튼 이름 앞뒤 공백은 걷는다', () => {
    expect(
      buildSmsFinalBody({ body: '본문', buttonLabel: '  참여  ', inviteUrl: INVITE_URL }),
    ).toContain(`\n\n참여: ${INVITE_URL}\n\n`);
  });
});

describe('smsInviteUrlPlaceholder — 길이를 재는 자리표시 링크', () => {
  it('실제 개인 링크와 길이가 같다', () => {
    expect(generateInviteCode()).toHaveLength(SMS_INVITE_CODE_LENGTH);
    const placeholder = smsInviteUrlPlaceholder('https://survey.example.kr');
    expect(placeholder).toHaveLength(INVITE_URL.length);
    expect(placeholder.startsWith('https://survey.example.kr/i/')).toBe(true);
  });

  it('주소 끝 슬래시는 걷는다', () => {
    expect(smsInviteUrlPlaceholder('https://survey.example.kr/')).toHaveLength(INVITE_URL.length);
  });
});

describe('normalizeSmsText', () => {
  it('CRLF·CR 을 LF 로 바꾼다', () => {
    expect(normalizeSmsText('가\r\n나\r다')).toBe('가\n나\n다');
  });

  it('붙여넣기에 딸려 온 보이지 않는 글자를 걷는다 — 줄바꿈 없는 공백은 공백으로, 폭 없는 글자는 지운다', () => {
    expect(normalizeSmsText('가\u00A0나\u200B다\uFEFF')).toBe('가 나다');
    expect(findUnsupportedSmsChars(normalizeSmsText('가\u00A0나\u200B다\u202F라'))).toEqual([]);
  });

  it('눈에 보이는 글자와 전각 공백은 그대로 둔다', () => {
    expect(normalizeSmsText('가\u3000나 — 😀')).toBe('가\u3000나 — 😀');
  });
});

describe('extractSmsTokenKeys — 쓰인 명단 토큰 키', () => {
  it('중복 없이 모으고 대체 식은 조각마다 센다', () => {
    expect(extractSmsTokenKeys(['{{업체명 || DQ2}} 귀하', '{{ 담당자 }}님 {{업체명}}'])).toEqual([
      '업체명',
      'DQ2',
      '담당자',
    ]);
  });

  it('응답 인용 토큰은 명단 토큰이 아니다', () => {
    expect(extractSmsTokenKeys(['{{{인용}}} {{이름}}'])).toEqual(['이름']);
  });
});

describe('renderSmsMessage — 대상 한 명에게 나갈 제목·본문', () => {
  const attrs = { 업체명: '', DQ2: '메가상사', 담당자: '김담당' };

  it('명단 토큰을 치환하고 링크 줄·수신거부 문구를 붙인다', () => {
    const out = renderSmsMessage({
      title: '{{업체명 || DQ2}} 설문 안내',
      body: '{{담당자}}님, 메가리서치입니다.',
      buttonLabel: '설문하러 가기',
      attrs,
      inviteUrl: INVITE_URL,
    });
    expect(out.title).toBe('메가상사 설문 안내');
    expect(out.body).toBe(
      `김담당님, 메가리서치입니다.\n\n설문하러 가기: ${INVITE_URL}\n\n무료수신거부 080-500-4233`,
    );
  });

  it('없는 키는 빈 글자가 된다', () => {
    const out = renderSmsMessage({
      title: '안내',
      body: '{{없는키}}님께',
      buttonLabel: '참여',
      attrs,
      inviteUrl: INVITE_URL,
    });
    expect(out.body.startsWith('님께\n\n')).toBe(true);
  });

  it('버튼 이름은 치환하지 않는다', () => {
    const out = renderSmsMessage({
      title: '안내',
      body: '본문',
      buttonLabel: '{{담당자}}',
      attrs,
      inviteUrl: INVITE_URL,
    });
    expect(out.body).toContain(`{{담당자}}: ${INVITE_URL}`);
  });
});

describe('renderSmsPreview — 편집 화면 미리보기 조각', () => {
  const sample = { attrs: { 업체명: '메가상사', 빈칸: ' ' }, inviteUrl: INVITE_URL };

  it('값이 있는 토큰은 값 조각, 없는 키는 missing, 빈 값은 empty 로 가른다', () => {
    const out = renderSmsPreview({
      title: '{{업체명}} 안내',
      body: '{{없는키}} / {{빈칸}} / {{업체명}}',
      buttonLabel: '참여',
      sample,
      linkPlaceholder: 'https://x/i/0000000000',
    });
    expect(out.title).toEqual([
      { kind: 'value', text: '메가상사' },
      { kind: 'text', text: ' 안내' },
    ]);
    expect(out.body.map((s) => s.kind)).toEqual([
      'missing',
      'text',
      'empty',
      'text',
      'value',
      'text',
      'link',
      'text',
      'optout',
    ]);
    expect(out.body[0]).toEqual({ kind: 'missing', text: '{{없는키}}' });
  });

  it('조각을 이으면 실제로 나갈 본문과 같다', () => {
    const input = {
      title: '{{업체명 || DQ2}} 설문 안내',
      body: '{{업체명}} 담당자님께\n{{없는키}}안녕하세요.\n\n',
      buttonLabel: '설문하러 가기',
    };
    const preview = renderSmsPreview({ ...input, sample, linkPlaceholder: 'unused' });
    const sent = renderSmsMessage({ ...input, attrs: sample.attrs, inviteUrl: sample.inviteUrl });
    expect(joined(preview.title)).toBe(sent.title);
    expect(joined(preview.body)).toBe(sent.body);
  });

  it('대체 식은 왼쪽부터 처음으로 값이 있는 열을 쓴다 — 응답 화면 치환과 같다', () => {
    const attrs = { 업체명: '  ', DQ2: '대체상사' };
    const preview = renderSmsPreview({
      title: '',
      body: '{{업체명 || DQ2}}',
      buttonLabel: '참여',
      sample: { attrs, inviteUrl: INVITE_URL },
      linkPlaceholder: 'unused',
    });
    expect(preview.body[0]).toEqual({ kind: 'value', text: '대체상사' });
    expect(substituteTokens('{{업체명 || DQ2}}', attrs)).toBe('대체상사');
  });

  it('샘플 대상이 없으면 토큰은 전부 missing 이고 링크는 자리표시 링크다', () => {
    const preview = renderSmsPreview({
      title: '{{업체명}}',
      body: '본문',
      buttonLabel: '참여',
      sample: null,
      linkPlaceholder: 'https://x/i/0000000000',
    });
    expect(preview.title).toEqual([{ kind: 'missing', text: '{{업체명}}' }]);
    expect(preview.body.find((s) => s.kind === 'link')).toEqual({
      kind: 'link',
      text: '참여: https://x/i/0000000000',
    });
    expect(preview.body.at(-1)).toEqual({ kind: 'optout', text: '무료수신거부 080-500-4233' });
  });

  it('조각의 글자는 평문 그대로다 — 태그를 해석하지 않는다', () => {
    const preview = renderSmsPreview({
      title: '',
      body: '<b>굵게</b> {{업체명}}',
      buttonLabel: '참여',
      sample: { attrs: { 업체명: '<i>상사</i>' }, inviteUrl: INVITE_URL },
      linkPlaceholder: 'unused',
    });
    expect(preview.body[0]).toEqual({ kind: 'text', text: '<b>굵게</b> ' });
    expect(preview.body[1]).toEqual({ kind: 'value', text: '<i>상사</i>' });
  });
});

describe('withSmsTestPrefix — 테스트 회차의 제목 머리', () => {
  it('테스트 회차의 제목은 [TEST] 로 시작한다', () => {
    expect(withSmsTestPrefix('가나상사 설문 안내', true)).toBe('[TEST] 가나상사 설문 안내');
  });

  it('실제 회차의 제목은 그대로다 — 담당자가 [TEST] 로 시작하게 썼어도 건드리지 않는다', () => {
    expect(withSmsTestPrefix('가나상사 설문 안내', false)).toBe('가나상사 설문 안내');
    expect(withSmsTestPrefix('[TEST] 설문 안내', false)).toBe('[TEST] 설문 안내');
  });

  it('이미 머리가 붙은 제목에 다시 붙여도 하나다', () => {
    const once = withSmsTestPrefix('설문 안내', true);
    expect(withSmsTestPrefix(once, true)).toBe('[TEST] 설문 안내');
    expect(withSmsTestPrefix('[TEST][TEST]  설문 안내', true)).toBe('[TEST] 설문 안내');
  });

  it('치환 뒤 제목이 비어도 머리만 남고 끝 공백은 없다', () => {
    expect(withSmsTestPrefix('', true)).toBe('[TEST]');
    expect(withSmsTestPrefix('   ', true)).toBe('[TEST]');
  });
});
