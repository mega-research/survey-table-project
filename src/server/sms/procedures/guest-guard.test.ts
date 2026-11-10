import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertSmsNotGuest } from './guest-guard';

afterEach(() => vi.unstubAllEnvs());

describe('assertSmsNotGuest — 문자 표면은 게스트에게 열지 않는다', () => {
  it('게스트 grant 를 가진 계정은 FORBIDDEN', () => {
    vi.stubEnv('GUEST_SURVEY_GRANTS', 'guest-1:s1');
    expect(() => assertSmsNotGuest('guest-1')).toThrowError(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
  });

  it('grant 가 없는 계정은 통과한다', () => {
    vi.stubEnv('GUEST_SURVEY_GRANTS', 'guest-1:s1');
    expect(() => assertSmsNotGuest('admin-1')).not.toThrow();
  });
});
