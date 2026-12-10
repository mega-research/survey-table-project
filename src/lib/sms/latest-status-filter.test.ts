import { describe, expect, it } from 'vitest';

import {
  SMS_LATEST_STATUS_SOURCE,
  smsLatestStatusHeaderEntry,
  splitSmsLatestStatusHeader,
} from './latest-status-filter';

/**
 * 문자 위저드의 「최근 문자」 머리글 조건 — 주소(hcol/hm/hv)와 회차 스냅샷의 headerClauses 에 실려 오고,
 * 조사 대상 필터 해석으로 가기 전에 이 모듈이 떼어 낸다. 모르는 값은 조용히 버리지 않고 센다.
 */

const SEP = '\u001f';
const owner = { source: 'system.contact_owner', mode: 'in', hv: `a${SEP}b` };

describe('splitSmsLatestStatusHeader', () => {
  it('「최근 문자」 조건이 없으면 머리글 조건을 그대로 두고 상태 조건도 없다', () => {
    expect(splitSmsLatestStatusHeader([owner])).toEqual({
      contactHeaderClauses: [owner],
      statuses: null,
      unknownCount: 0,
    });
    expect(splitSmsLatestStatusHeader(undefined)).toEqual({
      contactHeaderClauses: [],
      statuses: null,
      unknownCount: 0,
    });
  });

  it('「최근 문자」 조건을 떼어 값 목록으로 읽고 나머지 머리글 조건은 남긴다', () => {
    const result = splitSmsLatestStatusHeader([
      owner,
      { source: SMS_LATEST_STATUS_SOURCE, mode: 'in', hv: `optout${SEP}failed` },
    ]);
    expect(result).toEqual({
      contactHeaderClauses: [owner],
      statuses: ['optout', 'failed'],
      unknownCount: 0,
    });
  });

  it('모르는 값은 버리고 센다 — 아는 값만 남는다', () => {
    expect(
      splitSmsLatestStatusHeader([
        { source: SMS_LATEST_STATUS_SOURCE, mode: 'in', hv: `none${SEP}bogus${SEP}delivered` },
      ]),
    ).toEqual({ contactHeaderClauses: [], statuses: ['none', 'delivered'], unknownCount: 1 });
  });

  it('값이 하나도 없거나 in 이 아닌 조건은 해석 못 한 조건 하나다', () => {
    expect(
      splitSmsLatestStatusHeader([{ source: SMS_LATEST_STATUS_SOURCE, mode: 'text', hv: '받음' }]),
    ).toEqual({ contactHeaderClauses: [], statuses: null, unknownCount: 1 });
    expect(
      splitSmsLatestStatusHeader([{ source: SMS_LATEST_STATUS_SOURCE, mode: 'in', hv: '' }]),
    ).toEqual({ contactHeaderClauses: [], statuses: null, unknownCount: 1 });
  });

  it('같은 열이 둘이면 마지막이 이긴다 — 열 머리 필터 파서와 같은 규칙', () => {
    expect(
      splitSmsLatestStatusHeader([
        { source: SMS_LATEST_STATUS_SOURCE, mode: 'in', hv: 'bogus' },
        { source: SMS_LATEST_STATUS_SOURCE, mode: 'in', hv: 'skipped' },
      ]),
    ).toEqual({ contactHeaderClauses: [], statuses: ['skipped'], unknownCount: 0 });
  });
});

describe('smsLatestStatusHeaderEntry', () => {
  it('값 목록을 주소 · 스냅샷의 머리글 조건 한 줄로 되돌린다', () => {
    expect(smsLatestStatusHeaderEntry(['pending', 'skipped'])).toEqual({
      source: 'system.sms_status',
      mode: 'in',
      hv: `pending${SEP}skipped`,
    });
  });

  it('되돌린 줄은 다시 읽어도 같은 값이다', () => {
    const entry = smsLatestStatusHeaderEntry(['none', 'optout']);
    expect(splitSmsLatestStatusHeader([entry]).statuses).toEqual(['none', 'optout']);
  });
});
