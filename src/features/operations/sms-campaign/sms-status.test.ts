import { describe, expect, it } from 'vitest';

import {
  smsCampaignStatusValues,
  smsFailureCategoryValues,
  smsRecipientStatusValues,
} from '@/shared/contracts/sms';

import {
  SMS_CAMPAIGN_STATUS_META,
  isSmsCampaignInFlight,
  smsRecipientDetailText,
  smsRecipientStatusMeta,
} from './sms-status';

describe('문자 회차 · 수신자 상태 글자', () => {
  it('회차 상태 어휘마다 글자가 있다', () => {
    for (const status of smsCampaignStatusValues) {
      expect(SMS_CAMPAIGN_STATUS_META[status].label).not.toBe('');
    }
  });

  it('수신자 상태 어휘마다 글자가 있고, 접수됨은 담당자에게 「발송 중」이다', () => {
    for (const status of smsRecipientStatusValues) {
      expect(smsRecipientStatusMeta(status).label).not.toBe('');
    }
    expect(smsRecipientStatusMeta('sent').label).toBe('발송 중');
    expect(smsRecipientStatusMeta('delivered').label).toBe('받음');
  });

  it('받음은 받은 방식을, 실패는 이유를 글자로 보인다', () => {
    const base = { failureCategory: null, deliveryChannel: null, errorReason: null };
    expect(smsRecipientDetailText({ ...base, status: 'delivered', deliveryChannel: 'rcs' })).toBe(
      'RCS 로 받음',
    );
    expect(smsRecipientDetailText({ ...base, status: 'delivered', deliveryChannel: 'lms' })).toBe(
      'LMS 로 받음',
    );
    expect(smsRecipientDetailText({ ...base, status: 'failed', failureCategory: 'dead_number' })).toBe(
      '없는 번호',
    );
    expect(smsRecipientDetailText({ ...base, status: 'failed', failureCategory: 'timeout' })).toBe(
      '시간초과',
    );
    expect(
      smsRecipientDetailText({
        ...base,
        status: 'failed',
        failureCategory: 'platform',
        errorReason: '번호를 읽지 못함',
      }),
    ).toBe('우리 쪽 문제 — 번호를 읽지 못함');
  });

  it('실패 이유 다섯을 전부 글자로 보인다 — 수신거부 · 결과 미확인 포함', () => {
    const base = { status: 'failed' as const, deliveryChannel: null, errorReason: null };
    expect(
      smsFailureCategoryValues.map((failureCategory) => smsRecipientDetailText({ ...base, failureCategory })),
    ).toEqual(['없는 번호', '시간초과', '수신거부', '우리 쪽 문제', '결과 미확인']);
  });

  it('「우리 쪽 문제」에만 솔라피 상태코드를 덧붙인다 — 무엇을 고칠지 찾는 단서다', () => {
    const base = { status: 'failed' as const, deliveryChannel: null, errorReason: null };
    expect(smsRecipientDetailText({ ...base, failureCategory: 'platform', statusCode: '3059' })).toBe(
      '우리 쪽 문제 — 코드 3059',
    );
    expect(smsRecipientDetailText({ ...base, failureCategory: 'platform', statusCode: null })).toBe(
      '우리 쪽 문제',
    );
    expect(smsRecipientDetailText({ ...base, failureCategory: 'dead_number', statusCode: '3032' })).toBe(
      '없는 번호',
    );
    expect(smsRecipientDetailText({ ...base, failureCategory: 'unknown', statusCode: null })).toBe(
      '결과 미확인',
    );
    // 받음에는 코드를 붙이지 않는다
    expect(
      smsRecipientDetailText({
        status: 'delivered',
        failureCategory: null,
        deliveryChannel: 'lms',
        errorReason: null,
        statusCode: '4000',
      }),
    ).toBe('LMS 로 받음');
  });

  it('건너뜀은 건너뛴 이유를 보이고, 아직 결과가 없으면 빈 글자다', () => {
    const base = { failureCategory: null, deliveryChannel: null };
    expect(
      smsRecipientDetailText({ ...base, status: 'skipped_unsubscribed', errorReason: '조사 대상이 삭제됨' }),
    ).toBe('조사 대상이 삭제됨');
    expect(smsRecipientDetailText({ ...base, status: 'sent', errorReason: null })).toBe('');
  });

  it('대기 · 발송 중 회차만 결과를 기다린다', () => {
    expect(smsCampaignStatusValues.filter(isSmsCampaignInFlight)).toEqual(['queued', 'sending']);
  });
});
