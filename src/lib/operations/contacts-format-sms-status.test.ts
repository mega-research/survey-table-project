import { describe, expect, it } from 'vitest';

import type { ContactColumnDef, ContactColumnScheme } from '@/shared/contracts/contacts';

import { normalizeContactColumnScheme, withSmsStatusColumn } from './contacts-format';

/**
 * 「문자」 열 읽기 보정(PRD 「이 PRD 가 정한 것」 8) — 「문자」 열이 없는 기존 설문의 스킴은 읽을 때 「메일」 열 다음
 * (「링크 클릭」이 있으면 그 다음)에 **숨긴 상태로** 끼운다. 링크 클릭 보정(보이는 상태)과 다른 점은 숨김 하나다.
 */
const col = (key: string, source: ContactColumnDef['source'], order: number): ContactColumnDef => ({
  key,
  label: key,
  source,
  order,
});
const scheme = (columns: ContactColumnDef[]): ContactColumnScheme => ({
  version: 1,
  headerRow: 1,
  columns,
});
const sources = (s: ContactColumnScheme) =>
  [...s.columns].sort((a, b) => a.order - b.order).map((c) => c.source);

describe('withSmsStatusColumn — 「문자」 열 읽기 보정', () => {
  it('「링크 클릭」 열 뒤에 숨긴 상태로 끼우고 순서 번호를 다시 매긴다', () => {
    const out = withSmsStatusColumn(
      scheme([
        col('resid', 'system.resid', 1),
        col('email_count', 'system.email_count', 2),
        col('link_click', 'system.link_click', 3),
        col('web', 'system.web', 4),
      ]),
    );
    expect(sources(out)).toEqual([
      'system.resid',
      'system.email_count',
      'system.link_click',
      'system.sms_status',
      'system.web',
    ]);
    expect(out.columns.map((c) => c.order)).toEqual([1, 2, 3, 4, 5]);
    expect(out.columns.find((c) => c.source === 'system.sms_status')).toEqual({
      key: 'sms_status',
      label: '문자',
      source: 'system.sms_status',
      order: 4,
      hidden: true,
    });
  });

  it('「링크 클릭」 열이 없으면 「메일」 열 바로 뒤다', () => {
    const out = withSmsStatusColumn(
      scheme([col('email_count', 'system.email_count', 1), col('web', 'system.web', 2)]),
    );
    expect(sources(out)).toEqual(['system.email_count', 'system.sms_status', 'system.web']);
  });

  it('이미 있으면 같은 객체를 그대로 돌려준다 — 보이게 켠 설정도 그대로', () => {
    const input = scheme([
      col('email_count', 'system.email_count', 1),
      col('sms_status', 'system.sms_status', 2),
    ]);
    expect(withSmsStatusColumn(input)).toBe(input);
  });

  it('「메일」 열이 없는 스킴은 건드리지 않는다', () => {
    const input = scheme([col('resid', 'system.resid', 1)]);
    expect(withSmsStatusColumn(input)).toBe(input);
  });

  it('스킴을 읽는 정규화가 이 보정을 거친다 — 링크 클릭 보정 다음에', () => {
    const out = normalizeContactColumnScheme(scheme([col('email_count', 'system.email_count', 1)]));
    expect(out?.columns.map((c) => [c.source, c.hidden ?? false])).toEqual([
      ['system.email_count', false],
      ['system.link_click', false],
      ['system.sms_status', true],
    ]);
  });
});
