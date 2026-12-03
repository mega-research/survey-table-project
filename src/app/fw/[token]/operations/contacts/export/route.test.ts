/**
 * 외주 실사 링크의 조사 대상 다운로드 (2026-12-03).
 *
 * 고정하는 것은 관문과 「무엇을 받는가」를 정하는 세 값이다 — 판정은 조사 대상 목록 화면과 같은
 * `checkFieldworkLinkAccess(token, headers, 'contacts.export')`, 파티션은 주체를 넘긴 판정(외부 = real),
 * 담당 범위는 `resolveFieldworkShare`, 열 후보는 `fieldworkLinkDownloadOptions`(숨긴 열·메일 축 없음).
 * 범위가 SQL 에서 실제로 걸리는지는 `fieldwork-share.realdb` 가 본다.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/server/page-fieldwork-link-access', () => ({ checkFieldworkLinkAccess: vi.fn() }));
vi.mock('@/server/data-scope', () => ({ loadOperationsDataScope: vi.fn() }));
vi.mock('@/server/fieldwork-share-scope', () => ({ resolveFieldworkShare: vi.fn() }));
vi.mock('@/server/operations/services/contacts-export', () => ({
  buildContactsExportFile: vi.fn(),
}));

import { loadOperationsDataScope } from '@/server/data-scope';
import { resolveFieldworkShare } from '@/server/fieldwork-share-scope';
import { buildContactsExportFile } from '@/server/operations/services/contacts-export';
import { checkFieldworkLinkAccess } from '@/server/page-fieldwork-link-access';

import { GET } from './route';

const TOKEN = 'tok-1';
const SURVEY_ID = '22222222-2222-4222-8222-222222222222';
const actor = {
  kind: 'link',
  linkKind: 'fieldwork',
  linkId: 'link-1',
  surveyId: SURVEY_ID,
  shareDivided: true,
} as never;

function request(query = '?cols=system.resid&cols=attrs.회사명') {
  return new NextRequest(`http://localhost/fw/${TOKEN}/operations/contacts/export${query}`);
}
const params = { params: Promise.resolve({ token: TOKEN }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkFieldworkLinkAccess).mockResolvedValue({
    kind: 'ok',
    viewer: { actor, surveyId: SURVEY_ID, capabilities: new Set(['contacts.view', 'contacts.export']) },
  });
  vi.mocked(loadOperationsDataScope).mockResolvedValue('real');
  vi.mocked(resolveFieldworkShare).mockReturnValue({ kind: 'targets', linkId: 'link-1' });
  vi.mocked(buildContactsExportFile).mockResolvedValue({
    kind: 'file',
    buffer: new ArrayBuffer(4),
    filename: 'f.xlsx',
    columnCount: 2,
    rowCount: 3,
  });
});

describe('GET /fw/[token]/operations/contacts/export', () => {
  it('목록 화면과 같은 판정을 contacts.export 로 지난다', async () => {
    await GET(request(), params);
    expect(checkFieldworkLinkAccess).toHaveBeenCalledWith(TOKEN, expect.anything(), 'contacts.export');
  });

  it('자기 담당 범위·주체의 파티션·링크 열 후보로 만든다', async () => {
    const res = await GET(request(), params);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(loadOperationsDataScope).toHaveBeenCalledWith(SURVEY_ID, actor);
    expect(resolveFieldworkShare).toHaveBeenCalledWith(actor, SURVEY_ID);
    expect(buildContactsExportFile).toHaveBeenCalledWith({
      surveyId: SURVEY_ID,
      scope: 'real',
      share: { kind: 'targets', linkId: 'link-1' },
      requestedColumns: ['system.resid', 'attrs.회사명'],
      candidateOptions: { canViewMail: false, visibleOnly: true },
    });
  });

  it('세션이 없거나 끊겼으면 입구로 보내고 아무것도 읽지 않는다', async () => {
    vi.mocked(checkFieldworkLinkAccess).mockResolvedValueOnce({ kind: 'entrance' });
    const res = await GET(request(), params);

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`http://localhost/fw/${TOKEN}`);
    expect(buildContactsExportFile).not.toHaveBeenCalled();
  });

  it('권한이 없으면 404 이고 아무것도 읽지 않는다', async () => {
    vi.mocked(checkFieldworkLinkAccess).mockResolvedValueOnce({ kind: 'denied' });
    const res = await GET(request(), params);

    expect(res.status).toBe(404);
    expect(buildContactsExportFile).not.toHaveBeenCalled();
  });

  it('고칠 수 있는 거부는 400 으로 문구를 보낸다', async () => {
    vi.mocked(buildContactsExportFile).mockResolvedValueOnce({
      kind: 'rejected',
      message: '선택된 컬럼이 없습니다.',
    });
    const res = await GET(request('?cols=attrs.비고'), params);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: '선택된 컬럼이 없습니다.' });
  });
});
