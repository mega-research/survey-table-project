import { describe, expect, it } from 'vitest';

import { isInviteSpent } from './duplicate';

/**
 * 완료 표식(respondedAt)이 찍힌 초대가 아직 「이미 응답함」인가 — 12/04 사용자 결정(대기열 15번):
 * 대상의 응답이 휴지통에 간 완료 응답뿐이면 다시 들어와 새 응답으로 처음부터 한다.
 */
describe('isInviteSpent', () => {
  it('살아 있는 완료 응답이 있으면 막는다', () => {
    expect(isInviteSpent([{ status: 'completed', deleted: false }])).toBe(true);
  });

  it('휴지통에 간 완료 응답뿐이면 막지 않는다', () => {
    expect(isInviteSpent([{ status: 'completed', deleted: true }])).toBe(false);
  });

  it('휴지통에 간 자격미달 응답뿐이어도 막지 않는다', () => {
    expect(isInviteSpent([{ status: 'screened_out', deleted: true }])).toBe(false);
  });

  it('휴지통 완료 응답 + 살아 있는 완료 응답(복원 등)이면 막는다', () => {
    expect(
      isInviteSpent([
        { status: 'completed', deleted: true },
        { status: 'screened_out', deleted: false },
      ]),
    ).toBe(true);
  });

  it('휴지통 완료 응답 뒤 다시 들어와 진행 중인 새 응답이 있으면 막지 않는다(새로고침해도 이어 간다)', () => {
    expect(
      isInviteSpent([
        { status: 'completed', deleted: true },
        { status: 'in_progress', deleted: false },
      ]),
    ).toBe(false);
    expect(
      isInviteSpent([
        { status: 'completed', deleted: true },
        { status: 'drop', deleted: false },
      ]),
    ).toBe(false);
  });

  it('살아 있는 쿼터마감 행은 완료 표식이 아니다 — 응답 시작이 다시 열기를 판정한다', () => {
    expect(
      isInviteSpent([
        { status: 'completed', deleted: true },
        { status: 'quotaful_out', deleted: false },
      ]),
    ).toBe(false);
  });

  it('살아 있는 불량(bad) 응답은 막는다', () => {
    expect(
      isInviteSpent([
        { status: 'completed', deleted: true },
        { status: 'bad', deleted: false },
      ]),
    ).toBe(true);
  });

  it('살아 있는 알 수 없는 상태는 막는 쪽으로 접는다', () => {
    expect(
      isInviteSpent([
        { status: 'completed', deleted: true },
        { status: 'weird', deleted: false },
      ]),
    ).toBe(true);
  });

  it('표식을 남긴 응답을 찾지 못하면 지금처럼 막는다(휴지통 완료 응답이 있어야만 푼다)', () => {
    expect(isInviteSpent([])).toBe(true);
    expect(isInviteSpent([{ status: 'in_progress', deleted: true }])).toBe(true);
    expect(isInviteSpent([{ status: 'quotaful_out', deleted: true }])).toBe(true);
  });
});
