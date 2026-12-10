import { describe, expect, it } from 'vitest';

import { SMS_STATUS_FILTER_OPTIONS, smsStatusLabel } from '@/lib/operations/filter-shared';

import { SMS_LATEST_STATUS_META, smsRecipientStatusMeta } from './sms-status';

/**
 * 최근 문자 상태의 글자 — 문자 화면의 배지 표 · 조사 대상 목록 칸 · 선택지 · 엑셀이 같은 글자를 쓰고, 수신자 상태에서
 * 오는 넷은 회차 수신자 표의 글자와 같다(같은 결과를 두 화면이 다르게 부르지 않는다). 기대는 PRD S3 의 글자다.
 */
describe('최근 문자 상태 글자', () => {
  it('선택지 여섯 — 순서가 정렬 순서다', () => {
    expect(SMS_STATUS_FILTER_OPTIONS.map((o) => [o.value, o.label])).toEqual([
      ['none', '보낸 적 없음'],
      ['pending', '발송 중'],
      ['delivered', '받음'],
      ['failed', '실패'],
      ['skipped', '건너뜀'],
      ['optout', '수신거부'],
    ]);
  });

  it('배지 표의 글자는 선택지 글자와 같다', () => {
    for (const o of SMS_STATUS_FILTER_OPTIONS) {
      expect(SMS_LATEST_STATUS_META[o.value].label).toBe(o.label);
    }
  });

  it('수신자 상태에서 오는 넷은 회차 수신자 표의 글자와 같다', () => {
    expect(SMS_LATEST_STATUS_META.pending.label).toBe(smsRecipientStatusMeta('sent').label);
    expect(SMS_LATEST_STATUS_META.delivered.label).toBe(smsRecipientStatusMeta('delivered').label);
    expect(SMS_LATEST_STATUS_META.failed.label).toBe(smsRecipientStatusMeta('failed').label);
    expect(SMS_LATEST_STATUS_META.skipped.label).toBe(
      smsRecipientStatusMeta('skipped_unsubscribed').label,
    );
  });

  it('칸 · 엑셀 글자 — 보낸 적 없으면 빈 글자', () => {
    expect(smsStatusLabel('none')).toBe('');
    expect(smsStatusLabel(undefined)).toBe('');
    expect(smsStatusLabel('optout')).toBe('수신거부');
  });
});
