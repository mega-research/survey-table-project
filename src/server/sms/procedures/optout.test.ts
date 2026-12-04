import { createRouterClient } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

vi.mock('../services/optout-numbers', async () => {
  const actual =
    await vi.importActual<typeof import('../services/optout-numbers')>('../services/optout-numbers');
  return {
    ...actual,
    listSmsOptoutNumbers: vi.fn(),
    importSmsOptoutFile: vi.fn(),
    removeSmsOptoutNumber: vi.fn(),
  };
});

import * as svc from '../services/optout-numbers';
import { optout } from './optout';

const ROW_ID = '66666666-6666-4666-8666-666666666666';

function ctx(
  userId: string | null,
  userType: 'internal' | 'guest' | 'fieldwork' = 'internal',
): ORPCContext {
  return {
    db: {} as never,
    user: userId
      ? { id: userId, email: 'a@b.com', name: '담당자', status: 'active', isSuperadmin: false, userType }
      : null,
  };
}

const file = () => new File(['010-0000-0001'], '수신거부.csv');
const emptyList = { rows: [], total: 0, page: 1, pageSize: 50, searchProblem: null };

describe('sms.optout procedures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('list 는 쪽 번호와 찾는 값을 service 에 넘기고 가린 번호 · 출처 · 등록일만 돌려준다', async () => {
    const registeredAt = new Date('2026-11-10T00:00:00Z');
    vi.mocked(svc.listSmsOptoutNumbers).mockResolvedValue({
      rows: [
        {
          id: ROW_ID,
          phoneMask: '010-****-0001',
          source: 'import',
          registeredAt,
          // service 가 실수로 더 실어도 경계에서 떨어진다
          phoneCipher: 'cipher',
          phoneBlindIndex: 'hash',
        } as never,
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      searchProblem: null,
    });
    const client = createRouterClient({ optout }, { context: ctx('admin-1') });
    const result = await client.optout.list({ page: 1, search: '010-0000-0001' });
    expect(svc.listSmsOptoutNumbers).toHaveBeenCalledWith({ page: 1, search: '010-0000-0001' });
    expect(result.rows).toEqual([
      { id: ROW_ID, phoneMask: '010-****-0001', source: 'import', registeredAt },
    ]);
  });

  it('list 는 쪽 번호가 없으면 첫 쪽이다', async () => {
    vi.mocked(svc.listSmsOptoutNumbers).mockResolvedValue(emptyList);
    const client = createRouterClient({ optout }, { context: ctx('admin-1') });
    await client.optout.list({});
    expect(svc.listSmsOptoutNumbers).toHaveBeenCalledWith({ page: 1 });
  });

  it('import 는 파일과 올린 사람을 service 에 넘기고 결과 건수를 돌려준다', async () => {
    vi.mocked(svc.importSmsOptoutFile).mockResolvedValue({ added: 3, existing: 1, invalid: 2 });
    const client = createRouterClient({ optout }, { context: ctx('admin-1') });
    const upload = file();
    await expect(client.optout.import({ file: upload })).resolves.toEqual({
      added: 3,
      existing: 1,
      invalid: 2,
    });
    expect(svc.importSmsOptoutFile).toHaveBeenCalledWith(upload, 'admin-1');
  });

  it('읽을 수 없는 파일은 BAD_REQUEST 와 사람이 읽는 문구로 나간다', async () => {
    vi.mocked(svc.importSmsOptoutFile).mockRejectedValue(
      new svc.SmsOptoutImportError('파일이 비어 있습니다.'),
    );
    const client = createRouterClient({ optout }, { context: ctx('admin-1') });
    await expect(client.optout.import({ file: file() })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: '파일이 비어 있습니다.',
    });
  });

  it('remove 는 행 id 로 지우고 지웠는지를 돌려준다', async () => {
    vi.mocked(svc.removeSmsOptoutNumber).mockResolvedValue(true);
    const client = createRouterClient({ optout }, { context: ctx('admin-1') });
    await expect(client.optout.remove({ id: ROW_ID })).resolves.toEqual({ removed: true });
    expect(svc.removeSmsOptoutNumber).toHaveBeenCalledWith(ROW_ID);
    await expect(client.optout.remove({ id: 'not-a-uuid' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  describe('권한 — 내부 계정이면 누구나(전사 공통 목록, 설문에 묶이지 않는다)', () => {
    const calls = (userId: string | null, userType: 'internal' | 'guest' | 'fieldwork' = 'internal') => {
      const client = createRouterClient({ optout }, { context: ctx(userId, userType) });
      return [
        client.optout.list({ page: 1 }),
        client.optout.import({ file: file() }),
        client.optout.remove({ id: ROW_ID }),
      ];
    };
    const expectNoServiceCall = () => {
      expect(svc.listSmsOptoutNumbers).not.toHaveBeenCalled();
      expect(svc.importSmsOptoutFile).not.toHaveBeenCalled();
      expect(svc.removeSmsOptoutNumber).not.toHaveBeenCalled();
    };

    it('로그인하지 않으면 UNAUTHORIZED', async () => {
      for (const call of calls(null)) {
        await expect(call).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      }
      expectNoServiceCall();
    });

    it('내부 계정이 아니면(게스트 · 실사 계정) FORBIDDEN — 내부 계정 전용 베이스(authed)가 막는다', async () => {
      for (const userType of ['guest', 'fieldwork'] as const) {
        for (const call of calls('ext-1', userType)) {
          await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
        }
      }
      expectNoServiceCall();
    });
  });
});
