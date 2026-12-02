import { createRouterClient, ORPCError } from '@orpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContactUploadMapping } from '@/shared/contracts/contacts';
import type { ORPCContext } from '@/server/context';

vi.mock('../services/contact-uploads', () => ({
  parseExcelPreview: vi.fn(),
  ingestContactUpload: vi.fn(),
  ingestContactUploadByLink: vi.fn(),
  matchContactUpload: vi.fn(),
  matchContactUploadByLink: vi.fn(),
}));

vi.mock('../services/contact-columns', () => ({
  updateContactColumns: vi.fn(),
  getExistingContactsCount: vi.fn(),
}));

vi.mock('@/server/data-scope', () => ({
  loadOperationsDataScope: vi.fn(async () => 'real'),
}));

vi.mock('@/server/rpc-survey-access', () => ({
  assertSurveyCapabilityRpc: vi.fn(),
  assertScopedSurveyCapabilityRpc: vi.fn(),
}));

import {
  assertScopedSurveyCapabilityRpc,
  assertSurveyCapabilityRpc,
} from '@/server/rpc-survey-access';

import * as columnsSvc from '../services/contact-columns';
import * as uploadsSvc from '../services/contact-uploads';
import { uploads } from './uploads';

function authedContext(): ORPCContext {
  return { db: {} as never, user: { id: 'admin-1', email: 'a@b.com', name: '관리자', status: 'active', isSuperadmin: false , userType: 'internal'} };
}

const mapping: ContactUploadMapping = {
  systemFields: {},
  selectedAttrsKeys: ['name'],
  headerRow: 1,
  sheetName: 'Sheet1',
};

function xlsxFile(): File {
  return new File([new Uint8Array([1, 2, 3])], 'contacts.xlsx');
}

describe('contacts.uploads procedures', () => {
  beforeEach(() => vi.clearAllMocks());

  it('parsePreview는 File 입력을 service.parseExcelPreview에 위임한다', async () => {
    vi.mocked(uploadsSvc.parseExcelPreview).mockResolvedValue({
      sheetNames: ['Sheet1'],
      headers: ['name'],
      rows: [{ name: '홍길동' }],
      totalRows: 1,
      visibleRows: [{ name: '홍길동' }],
      hiddenRows: 0,
      hiddenHeaders: [],
    } as never);
    const file = xlsxFile();
    const context = authedContext();
    const res = await createRouterClient({ uploads }, { context }).uploads.parsePreview({
      surveyId: 'sv-1',
      file,
      headerRow: 1,
    });
    // 외주 링크도 지나는 scoped 문이라 설문 id 로 관문을 진다 — 추가 권한이면 열린다.
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledWith(context.user, 'sv-1', 'contacts.append');
    expect(uploadsSvc.parseExcelPreview).toHaveBeenCalledOnce();
    const arg = vi.mocked(uploadsSvc.parseExcelPreview).mock.calls[0]?.[0];
    expect(arg?.file).toBeInstanceOf(File);
    expect(arg?.headerRow).toBe(1);
    expect(res.totalRows).toBe(1);
  });

  it('ingest는 File + mapping을 service.ingestContactUpload에 위임한다', async () => {
    vi.mocked(uploadsSvc.ingestContactUpload).mockResolvedValue({
      uploadId: 'up-1',
      uploadedRows: 1,
      mergedRows: 0,
      errorRows: 0,
      skippedRows: 0,
      skippedBreakdown: { policy: 0, fileDuplicates: 0, multiMatches: 0, emptyKeys: 0 },
      hiddenRowsExcluded: 0,
      hiddenColumnsExcluded: 0,
    } as never);
    const context = authedContext();
    const client = createRouterClient({ uploads }, { context });
    const file = xlsxFile();
    const res = await client.uploads.ingest({ surveyId: 'sv-1', file, mapping });
    // 교체(모드 생략)는 추가 권한에 명단 관리 권한을 더 묻는다.
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledWith(context.user, 'sv-1', 'contacts.append');
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledWith(context.user, 'sv-1', 'contacts.manage');
    expect(uploadsSvc.ingestContactUpload).toHaveBeenCalledOnce();
    const arg = vi.mocked(uploadsSvc.ingestContactUpload).mock.calls[0]?.[0];
    expect(arg?.file).toBeInstanceOf(File);
    expect(arg?.surveyId).toBe('sv-1');
    expect(res.uploadId).toBe('up-1');
  });

  it('matchPreview는 File + mapping을 service.matchContactUpload에 위임한다', async () => {
    vi.mocked(uploadsSvc.matchContactUpload).mockResolvedValue({
      matched: 1,
      unmatched: 0,
      fileDuplicates: 0,
      multiMatches: 0,
      emptyKeys: 0,
      unmatchedSamples: [],
      fileDuplicateSamples: [],
      multiMatchSamples: [],
      emptyKeySamples: [],
      emptyOverwrites: [],
    });
    const context = authedContext();
    const client = createRouterClient({ uploads }, { context });
    const res = await client.uploads.matchPreview({
      surveyId: 'survey-1',
      file: xlsxFile(),
      mapping: { ...mapping, mode: 'merge', mergeKeys: ['name'] },
    });
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledWith(
      context.user,
      'survey-1',
      'contacts.manage',
    );
    expect(uploadsSvc.matchContactUpload).toHaveBeenCalledOnce();
    expect(res.matched).toBe(1);
  });

  it('existingCount는 surveyId를 service.getExistingContactsCount에 위임한다', async () => {
    vi.mocked(columnsSvc.getExistingContactsCount).mockResolvedValue(7 as never);
    const context = authedContext();
    const client = createRouterClient({ uploads }, { context });
    const res = await client.uploads.existingCount({ surveyId: 'sv-1' });
    expect(assertSurveyCapabilityRpc).toHaveBeenCalledWith(context.user, 'sv-1', 'contacts.manage');
    expect(columnsSvc.getExistingContactsCount).toHaveBeenCalledWith('sv-1', 'real');
    expect(res).toBe(7);
  });

  it('추가 업로드는 명단 관리 권한을 묻지 않는다 — 외주 링크도 지나는 모드다', async () => {
    vi.mocked(uploadsSvc.ingestContactUpload).mockResolvedValue({
      uploadId: 'up-2',
      uploadedRows: 1,
      mergedRows: 0,
      errorRows: 0,
      skippedRows: 0,
      skippedBreakdown: { policy: 0, fileDuplicates: 0, multiMatches: 0, emptyKeys: 0 },
      hiddenRowsExcluded: 0,
      hiddenColumnsExcluded: 0,
    } as never);
    const context = authedContext();
    await createRouterClient({ uploads }, { context }).uploads.ingest({
      surveyId: 'sv-1',
      file: xlsxFile(),
      mapping: { ...mapping, mode: 'append' },
    });
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledTimes(1);
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledWith(context.user, 'sv-1', 'contacts.append');
    // 계정 주체는 링크 경로를 타지 않는다.
    expect(uploadsSvc.ingestContactUploadByLink).not.toHaveBeenCalled();
  });

  it('병합은 명단 관리 권한이 없으면 서비스에 닿지 않는다', async () => {
    vi.mocked(assertScopedSurveyCapabilityRpc)
      .mockResolvedValueOnce(undefined as never)
      .mockRejectedValueOnce(new ORPCError('FORBIDDEN', { message: '권한이 없습니다.' }));
    await expect(
      createRouterClient({ uploads }, { context: authedContext() }).uploads.ingest({
        surveyId: 'sv-1',
        file: xlsxFile(),
        mapping: { ...mapping, mode: 'merge', mergeKeys: ['name'] },
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(uploadsSvc.ingestContactUpload).not.toHaveBeenCalled();
  });

  it('타 팀 설문 id 로 ingest 하면 NOT_FOUND — 서비스에 닿지 않는다', async () => {
    vi.mocked(assertScopedSurveyCapabilityRpc).mockRejectedValueOnce(
      new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다.' }),
    );
    const client = createRouterClient({ uploads }, { context: authedContext() });
    await expect(
      client.uploads.ingest({ surveyId: 'sv-1', file: xlsxFile(), mapping }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(uploadsSvc.ingestContactUpload).not.toHaveBeenCalled();
  });

  it('인증 없으면 existingCount가 UNAUTHORIZED로 막힌다', async () => {
    const client = createRouterClient(
      { uploads },
      { context: { db: {} as never, user: null } },
    );
    await expect(
      client.uploads.existingCount({ surveyId: 'sv-1' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});
