import { describe, expect, it } from 'vitest';

import { eucKrByteLength } from '@/lib/sms/euc-kr';
import { SMS_OPTOUT_NOTICE } from '@/lib/sms/message';

import { buildSmsRecipientMessage } from './recipient-message';

const base = {
  titleSnapshot: '{{업체명 || DQ2}} 설문 안내',
  bodySnapshot: '{{담당자}}님, 안녕하세요.',
  buttonLabelSnapshot: '설문하러 가기',
  inviteCode: 'AbCdEfGhIj',
  linkBaseUrl: 'https://survey.example.kr',
};

describe('buildSmsRecipientMessage — 수신자 한 명에게 나갈 제목과 최종 본문', () => {
  it('일반 명단 값으로 치환하고 짧은 개인 링크 줄과 수신거부 문구를 붙인다', () => {
    const message = buildSmsRecipientMessage({
      ...base,
      attrs: { 업체명: '', DQ2: '메가상사', 담당자: '김담당' },
    });
    expect(message.title).toBe('메가상사 설문 안내');
    expect(message.body).toBe(
      ['김담당님, 안녕하세요.', '설문하러 가기: https://survey.example.kr/i/AbCdEfGhIj', SMS_OPTOUT_NOTICE].join(
        '\n\n',
      ),
    );
  });

  it('치환 재료는 일반 명단 값뿐이다 — 개인정보 열 이름을 토큰으로 써도 값이 들어가지 않는다', () => {
    // 암호화된 열(휴대폰 · 이메일)은 attrs 에 없다. 본문에 그 열 이름을 토큰으로 써도 빈 글자다.
    const message = buildSmsRecipientMessage({
      ...base,
      bodySnapshot: '연락처 {{휴대폰}} / {{이메일}} 로 안내드립니다.',
      attrs: { 업체명: '가나상사' },
    });
    expect(message.body.startsWith('연락처  /  로 안내드립니다.')).toBe(true);
    expect(message.body).not.toMatch(/01\d[- ]?\d{3,4}[- ]?\d{4}/);
    expect(message.body).not.toContain('@');
  });

  it('같은 템플릿이면 대상마다 링크 줄 길이가 같다 — 짧은 초대 코드는 길이가 고정이다', () => {
    const a = buildSmsRecipientMessage({ ...base, attrs: { 담당자: '가' }, inviteCode: '0000000000' });
    const b = buildSmsRecipientMessage({ ...base, attrs: { 담당자: '가' }, inviteCode: 'zzzzzzzzzz' });
    expect(eucKrByteLength(a.body)).toBe(eucKrByteLength(b.body));
  });

  it('제목은 치환한 그대로다 — 머리를 붙이지 않는다(테스트 회차도 같은 글자가 나간다)', () => {
    const message = buildSmsRecipientMessage({
      ...base,
      titleSnapshot: '[TEST] {{업체명}} 설문 안내',
      attrs: { 업체명: '가나상사' },
    });
    // 담당자가 쓴 글자는 건드리지 않는다 — 머리를 더하지도 빼지도 않는다
    expect(message.title).toBe('[TEST] 가나상사 설문 안내');
    expect(eucKrByteLength(buildSmsRecipientMessage({ ...base, titleSnapshot: '설문 안내', attrs: {} }).title)).toBe(9);
  });
});
