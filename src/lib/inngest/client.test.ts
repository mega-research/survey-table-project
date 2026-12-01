import { describe, expect, it } from 'vitest';

import { loggableRunId } from './client';

describe('loggableRunId', () => {
  it('Inngest 실행 id 모양(ULID 26자)이면 그대로 싣는다', () => {
    expect(loggableRunId('01M8N9GDAQ74CCZ66R2673Y0HD')).toBe('01M8N9GDAQ74CCZ66R2673Y0HD');
  });

  it('서명 검증 전 본문에서 온 다른 글자는 싣지 않는다', () => {
    expect(loggableRunId('someone@example.com')).toBeNull();
    expect(loggableRunId('')).toBeNull();
    expect(loggableRunId('01M8N9GDAQ74CCZ66R2673Y0HD-extra')).toBeNull();
    expect(loggableRunId('01m8n9gdaq74ccz66r2673y0hd')).toBeNull();
  });
});
