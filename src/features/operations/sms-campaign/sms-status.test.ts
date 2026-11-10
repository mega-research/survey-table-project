import { describe, expect, it } from 'vitest';

import {
  smsCampaignStatusValues,
  smsFailureCategoryValues,
  smsRecipientStatusValues,
} from '@/shared/contracts/sms';

import {
  SMS_CAMPAIGN_STATUS_META,
  isSmsCampaignInFlight,
  smsCampaignCostText,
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

describe('smsCampaignCostText — 회차의 비용 글자', () => {
  const base = {
    status: 'completed' as const,
    simulated: false,
    estimatedCost: 1350,
    actualCost: null,
    costConfirmedAt: null,
  };

  it('확정 전에는 예상 비용을 「잠정」으로 보인다', () => {
    expect(smsCampaignCostText(base)).toEqual({ text: '1,350원', provisional: true });
    expect(smsCampaignCostText({ ...base, status: 'sending' })).toEqual({
      text: '1,350원',
      provisional: true,
    });
  });

  it('확정되면 예상이 아니라 과금된 금액을 보이고 잠정이 아니다', () => {
    expect(
      smsCampaignCostText({
        ...base,
        actualCost: 1215,
        costConfirmedAt: new Date('2026-11-13T02:00:00Z'),
      }),
    ).toEqual({ text: '1,215원', provisional: false });
  });

  it('과금 금액이 0원으로 확정된 회차는 0원이다', () => {
    expect(
      smsCampaignCostText({ ...base, actualCost: 0, costConfirmedAt: new Date('2026-11-13T02:00:00Z') }),
    ).toEqual({ text: '0원', provisional: false });
  });

  it('확정 시각이 없으면 실제 비용 칸에 값이 있어도 잠정이다(대체 회차의 묶음이 더 남았다)', () => {
    expect(smsCampaignCostText({ ...base, actualCost: 45 })).toEqual({
      text: '1,350원',
      provisional: true,
    });
  });

  it('가짜 회차와 접수 실패한 회차는 비용이 없다', () => {
    expect(smsCampaignCostText({ ...base, simulated: true, estimatedCost: null })).toEqual({
      text: '—',
      provisional: false,
    });
    expect(smsCampaignCostText({ ...base, status: 'rejected' })).toEqual({
      text: '—',
      provisional: false,
    });
  });

  it('예상 비용도 없는 회차는 대시다', () => {
    expect(smsCampaignCostText({ ...base, estimatedCost: null })).toEqual({
      text: '—',
      provisional: false,
    });
  });
});
