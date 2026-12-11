import { describe, expect, it } from 'vitest';

import {
  formatSenderNumber,
  normalizeSenderNumberInput,
  resolveSmsSender,
  senderExpiryDaysLeft,
} from './sender-number';

const TEAM = { name: '연구2본부 - 3팀', number: '0234472210' };
const DEFAULT = '0234471087';

describe('resolveSmsSender — 회차에 적을 발신번호 (PRD 표 3)', () => {
  it('팀 번호가 솔라피에서 ACTIVE 면 팀 번호로 보낸다', () => {
    expect(
      resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: new Set(['0234472210', DEFAULT]) }),
    ).toEqual({ kind: 'ok', number: '0234472210', teamNumberUnusable: null });
  });

  it('팀 번호가 없으면 대표 발신번호로 보낸다 — 안내 없음', () => {
    expect(
      resolveSmsSender({
        team: { name: TEAM.name, number: null },
        defaultNumber: DEFAULT,
        active: new Set([DEFAULT]),
      }),
    ).toEqual({ kind: 'ok', number: DEFAULT, teamNumberUnusable: null });
  });

  it('설문이 팀에 배정되지 않았으면 대표 발신번호로 보낸다', () => {
    expect(resolveSmsSender({ team: null, defaultNumber: DEFAULT, active: new Set([DEFAULT]) })).toEqual({
      kind: 'ok',
      number: DEFAULT,
      teamNumberUnusable: null,
    });
  });

  it('팀 번호를 솔라피에서 쓸 수 없으면 대표 발신번호로 보내고 그 사실을 알린다', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: new Set([DEFAULT]) })).toEqual({
      kind: 'ok',
      number: DEFAULT,
      teamNumberUnusable: { teamName: '연구2본부 - 3팀', teamNumber: '0234472210' },
    });
  });

  it('팀 번호도 대표 발신번호도 쓸 수 없으면 막는다', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: new Set() })).toEqual({
      kind: 'blocked',
      reason: 'no_sender',
    });
    expect(
      resolveSmsSender({ team: { name: TEAM.name, number: null }, defaultNumber: DEFAULT, active: new Set() }),
    ).toEqual({ kind: 'blocked', reason: 'no_sender' });
  });

  it('대표 발신번호가 없고 팀 번호도 없으면 막는다 — 솔라피 조회 여부와 무관', () => {
    expect(resolveSmsSender({ team: null, defaultNumber: null, active: new Set(['0234472210']) })).toEqual({
      kind: 'blocked',
      reason: 'no_sender',
    });
    expect(resolveSmsSender({ team: null, defaultNumber: null, active: null })).toEqual({
      kind: 'blocked',
      reason: 'no_sender',
    });
  });

  it('솔라피 조회가 실패하면 저장된 번호를 확인 없이 그대로 쓴다 — 팀 번호 먼저', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: null })).toEqual({
      kind: 'ok',
      number: '0234472210',
      teamNumberUnusable: null,
    });
    expect(
      resolveSmsSender({ team: { name: TEAM.name, number: null }, defaultNumber: DEFAULT, active: null }),
    ).toEqual({ kind: 'ok', number: DEFAULT, teamNumberUnusable: null });
  });

  it('대표 발신번호가 없어도 팀 번호가 ACTIVE 면 보낸다', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: null, active: new Set(['0234472210']) })).toEqual({
      kind: 'ok',
      number: '0234472210',
      teamNumberUnusable: null,
    });
  });
});

describe('normalizeSenderNumberInput — 입력칸 글자를 저장할 숫자로', () => {
  it('하이픈 · 공백 · 괄호를 떼고 숫자만 남긴다', () => {
    expect(normalizeSenderNumberInput('02-3447-1087')).toBe('0234471087');
    expect(normalizeSenderNumberInput(' (02) 3447 1087 ')).toBe('0234471087');
    expect(normalizeSenderNumberInput('1588-0114')).toBe('15880114');
    expect(normalizeSenderNumberInput('010-1234-5678')).toBe('01012345678');
  });

  it('전화번호 모양이 아니면 null — 글자가 섞였거나 자릿수가 맞지 않음', () => {
    for (const raw of ['', '   ', '02-3447-108a', '내선 1087', '12345', '0234471087123', '2234471087']) {
      expect(normalizeSenderNumberInput(raw)).toBeNull();
    }
  });
});

describe('formatSenderNumber — 화면에 보일 하이픈', () => {
  it('지역번호 02 · 0XX · 010 · 대표번호(15XX) · 0505', () => {
    expect(formatSenderNumber('0234471087')).toBe('02-3447-1087');
    expect(formatSenderNumber('025551234')).toBe('02-555-1234');
    expect(formatSenderNumber('0315551234')).toBe('031-555-1234');
    expect(formatSenderNumber('03155512345')).toBe('031-5551-2345');
    expect(formatSenderNumber('01012345678')).toBe('010-1234-5678');
    expect(formatSenderNumber('15880114')).toBe('1588-0114');
    expect(formatSenderNumber('050512345678')).toBe('0505-1234-5678');
  });

  it('모르는 모양은 그대로', () => {
    expect(formatSenderNumber('12345')).toBe('12345');
  });
});

describe('senderExpiryDaysLeft — 만료 30일 전부터 경고', () => {
  const now = new Date('2026-12-11T03:00:00Z');

  it('30일 안에 만료되면 남은 날 수(한국 날짜 기준)', () => {
    expect(senderExpiryDaysLeft(new Date('2026-12-30T00:00:00+09:00'), now)).toBe(19);
    expect(senderExpiryDaysLeft(new Date('2027-01-10T00:00:00+09:00'), now)).toBe(30);
    expect(senderExpiryDaysLeft(new Date('2026-12-11T23:00:00+09:00'), now)).toBe(0);
  });

  it('30일보다 멀거나 이미 지났거나 만료일이 없으면 null', () => {
    expect(senderExpiryDaysLeft(new Date('2027-01-11T00:00:00+09:00'), now)).toBeNull();
    expect(senderExpiryDaysLeft(new Date('2026-12-01T00:00:00+09:00'), now)).toBeNull();
    expect(senderExpiryDaysLeft(null, now)).toBeNull();
  });
});
