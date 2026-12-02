import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';

import {
  RETRY_WINDOW_MS,
  classifySaveFailure,
  isRejectedBeforeHandling,
  isRetryWindowOver,
  nextRetryDelayMs,
} from './save-retry-schedule';

describe('nextRetryDelayMs — 2·5·10·30·60초, 이후 60초, ±30%', () => {
  const middle = () => 0.5; // 흔들기 0

  it.each([
    [1, 2_000],
    [2, 5_000],
    [3, 10_000],
    [4, 30_000],
    [5, 60_000],
    [6, 60_000],
    [20, 60_000],
  ])('%i번째 재시도 전 기다림은 %ims', (attempt, ms) => {
    expect(nextRetryDelayMs(attempt, middle)).toBe(ms);
  });

  it('흔들기는 ±30% 안이다', () => {
    expect(nextRetryDelayMs(5, () => 0)).toBe(42_000);
    expect(nextRetryDelayMs(5, () => 0.999999)).toBeLessThanOrEqual(78_000);
    expect(nextRetryDelayMs(5, () => 0.999999)).toBeGreaterThan(77_000);
  });

  it('0 이하 시도 번호는 첫 간격으로 접는다', () => {
    expect(nextRetryDelayMs(0, middle)).toBe(2_000);
  });
});

describe('isRetryWindowOver — 처음 실패부터 10분', () => {
  it('10분 전이면 아직, 10분이 되면 멈춘다', () => {
    const first = 1_000_000;
    expect(RETRY_WINDOW_MS).toBe(600_000);
    expect(isRetryWindowOver(first, first + 599_999)).toBe(false);
    expect(isRetryWindowOver(first, first + 600_000)).toBe(true);
  });
});

describe('classifySaveFailure', () => {
  it('ORPCError 가 아닌 오류(네트워크 끊김·응답 해석 실패)는 다시 보낸다', () => {
    expect(classifySaveFailure(new TypeError('Failed to fetch'))).toBe('retry');
    expect(classifySaveFailure(new Error('unexpected token <'))).toBe('retry');
  });

  it.each([
    ['INTERNAL_SERVER_ERROR', 500],
    ['BAD_GATEWAY', 502],
    ['SERVICE_UNAVAILABLE', 503],
    ['GATEWAY_TIMEOUT', 504],
    ['TOO_MANY_REQUESTS', 429],
    ['TIMEOUT', 408],
  ])('%s(%i)는 다시 보낸다', (code, status) => {
    expect(classifySaveFailure(new ORPCError(code, { status }))).toBe('retry');
  });

  it.each([
    ['NOT_FOUND', 404],
    ['CONFLICT', 409],
  ])('%s(%i)는 다시 보내도 안 되는 저장 불가다', (code, status) => {
    expect(classifySaveFailure(new ORPCError(code, { status }))).toBe('unsavable');
  });

  it.each([
    ['BAD_REQUEST', 400],
    ['FORBIDDEN', 403],
    ['UNAUTHORIZED', 401],
  ])('%s(%i)는 이 장치 밖이다 — 지금 화면 그대로', (code, status) => {
    expect(classifySaveFailure(new ORPCError(code, { status }))).toBe('other');
  });

  it('테스트 세션의 CONFLICT(테스트 링크 무효 등)는 이 장치 밖이다 — NOT_FOUND 는 그대로 저장 불가', () => {
    const conflict = new ORPCError('CONFLICT', { status: 409 });
    expect(classifySaveFailure(conflict, { testSession: true })).toBe('other');
    expect(classifySaveFailure(conflict, { testSession: false })).toBe('unsavable');
    expect(classifySaveFailure(new ORPCError('NOT_FOUND', { status: 404 }), { testSession: true })).toBe(
      'unsavable',
    );
  });

  it('429 만 서버가 처리하기 전에 거절한 실패다', () => {
    expect(isRejectedBeforeHandling(new ORPCError('TOO_MANY_REQUESTS', { status: 429 }))).toBe(true);
    expect(isRejectedBeforeHandling(new ORPCError('INTERNAL_SERVER_ERROR', { status: 500 }))).toBe(false);
    expect(isRejectedBeforeHandling(new TypeError('Failed to fetch'))).toBe(false);
  });

  it('번들이 갈려 instanceof 가 안 맞아도 code·status 모양으로 가른다', () => {
    const foreign = { name: 'ORPCError', code: 'NOT_FOUND', status: 404, defined: false, message: '' };
    expect(classifySaveFailure(foreign)).toBe('unsavable');
  });
});
