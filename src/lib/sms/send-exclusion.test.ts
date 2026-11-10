import { describe, expect, it } from 'vitest';

import { eucKrByteLength } from './euc-kr';
import { SMS_BODY_MAX_BYTES, SMS_TITLE_MAX_BYTES } from './message';
import {
  SMS_EXCLUSION_LABEL,
  SMS_EXCLUSION_REASONS,
  decideSmsRecipient,
  emptySmsExclusionCounts,
  isSmsMessageTooLong,
  totalSmsExclusions,
} from './send-exclusion';

const message = { title: '설문 안내', body: '안녕하세요.' };
const send = { kind: 'send', columnKey: '휴대폰', number: '01000000001' } as const;

describe('isSmsMessageTooLong — 치환 뒤 길이 한도', () => {
  it('제목 40byte · 본문 2,000byte 까지는 보낸다(경계 포함)', () => {
    const title = '가'.repeat(SMS_TITLE_MAX_BYTES / 2);
    const body = '가'.repeat(SMS_BODY_MAX_BYTES / 2);
    expect(eucKrByteLength(title)).toBe(40);
    expect(eucKrByteLength(body)).toBe(2000);
    expect(isSmsMessageTooLong({ title, body })).toBe(false);
  });

  it('본문이 1byte 라도 넘으면 길이 초과다', () => {
    expect(isSmsMessageTooLong({ title: '안내', body: `${'가'.repeat(1000)}a` })).toBe(true);
  });

  it('제목이 1byte 라도 넘으면 길이 초과다', () => {
    expect(isSmsMessageTooLong({ title: `${'가'.repeat(20)}a`, body: '안녕하세요.' })).toBe(true);
  });

  it('한글은 2byte, 영문 · 숫자 · 줄바꿈은 1byte 로 잰다', () => {
    expect(isSmsMessageTooLong({ title: 'a'.repeat(40), body: 'a\n'.repeat(1000) })).toBe(false);
    expect(isSmsMessageTooLong({ title: 'a'.repeat(41), body: '' })).toBe(true);
  });
});

describe('decideSmsRecipient — 이 대상에게 보내는가, 빠지면 왜', () => {
  it('걸리는 것이 없으면 판정한 번호와 만든 글자로 보낸다', () => {
    expect(
      decideSmsRecipient({
        contactRefused: false,
        negativeCode: false,
        number: send,
        buildMessage: () => message,
      }),
    ).toEqual({ kind: 'send', columnKey: '휴대폰', number: '01000000001', ...message });
  });

  it('번호 판정의 네 가지 빠짐은 그대로 이유가 된다', () => {
    for (const kind of ['missing', 'not_mobile', 'opted_out', 'dead'] as const) {
      expect(
        decideSmsRecipient({
          contactRefused: false,
          negativeCode: false,
          number: { kind },
          buildMessage: () => message,
        }),
      ).toEqual({ kind: 'excluded', reason: kind });
    }
  });

  it('보낼 번호가 있어도 치환 뒤 글자가 한도를 넘으면 길이 초과로 빠진다', () => {
    expect(
      decideSmsRecipient({
        contactRefused: false,
        negativeCode: false,
        number: send,
        buildMessage: () => ({ title: '안내', body: '가'.repeat(1001) }),
      }),
    ).toEqual({ kind: 'excluded', reason: 'too_long' });
  });

  it('컨택 결과 수신거부가 가장 먼저다 — 번호가 있어도, 다른 결과코드가 겹쳐도', () => {
    expect(
      decideSmsRecipient({
        contactRefused: true,
        negativeCode: true,
        number: send,
        buildMessage: () => message,
      }),
    ).toEqual({ kind: 'excluded', reason: 'contact_refused' });
  });

  it('부정적 컨택 결과는 번호 사정보다 먼저다', () => {
    expect(
      decideSmsRecipient({
        contactRefused: false,
        negativeCode: true,
        number: { kind: 'missing' },
        buildMessage: () => message,
      }),
    ).toEqual({ kind: 'excluded', reason: 'negative_code' });
  });

  it('빠지는 대상의 글자는 만들지 않는다', () => {
    let built = 0;
    const buildMessage = () => {
      built += 1;
      return message;
    };
    decideSmsRecipient({ contactRefused: true, negativeCode: false, number: send, buildMessage });
    decideSmsRecipient({
      contactRefused: false,
      negativeCode: false,
      number: { kind: 'missing' },
      buildMessage,
    });
    expect(built).toBe(0);
  });
});

describe('제외 건수', () => {
  it('이유는 일곱이고 전부 화면 글자가 있다', () => {
    expect(SMS_EXCLUSION_REASONS).toEqual([
      'contact_refused',
      'negative_code',
      'missing',
      'not_mobile',
      'opted_out',
      'dead',
      'too_long',
    ]);
    expect(SMS_EXCLUSION_REASONS.map((r) => SMS_EXCLUSION_LABEL[r])).toEqual([
      '컨택 결과 수신거부',
      '부정적 컨택 결과',
      '번호 없음',
      '휴대폰 번호 아님',
      '수신거부 번호',
      '없는 번호뿐',
      '길이 초과',
    ]);
  });

  it('빈 건수는 전부 0 이고 합계는 이유별 건수의 합이다', () => {
    const counts = emptySmsExclusionCounts();
    expect(totalSmsExclusions(counts)).toBe(0);
    counts.missing = 2;
    counts.too_long = 1;
    expect(totalSmsExclusions(counts)).toBe(3);
  });
});
