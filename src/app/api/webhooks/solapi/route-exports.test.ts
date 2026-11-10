import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import * as route from '@/app/api/webhooks/solapi/route';

describe('솔라피 webhook Next route exports', () => {
  it('Next 가 허용하는 POST handler 만 export 한다', () => {
    expect(Object.keys(route).sort()).toEqual(['POST']);
  });
});
