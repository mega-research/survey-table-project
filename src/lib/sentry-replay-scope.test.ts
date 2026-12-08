import { describe, expect, it } from 'vitest';

import { isReplayRecordedPath } from './sentry-replay-scope';

describe('isReplayRecordedPath — 세션 리플레이는 응답자 화면에서만', () => {
  it.each([
    ['/survey/abc', true],
    ['/survey/abc/', true],
    ['/i/Ab3dE', true],
    // 운영 콘솔·클라이언트·외주 링크 — 명단·응답 개인정보가 가장 많은 화면이라 녹화하지 않는다.
    ['/surveys', false],
    ['/surveys/abc/operations/profiles', false],
    ['/client/tok/responses', false],
    ['/fw/tok/operations/contacts', false],
    ['/preview/tok', false],
    ['/unsubscribe/tok', false],
    ['/', false],
    ['/survey', false],
    ['/i', false],
  ])('%s → %s', (path, expected) => {
    expect(isReplayRecordedPath(path)).toBe(expected);
  });
});
