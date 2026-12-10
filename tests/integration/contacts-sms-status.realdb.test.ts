/**
 * 조사 대상 목록 「문자」 열(`system.sms_status`) — 실 DB (PRD Implementation §1 · 「이 PRD 가 정한 것」 7 · 결정 Q3 · Q10 · Q11 · S3).
 *
 * - 표시 · 거르기(여러 값) · 정렬이 같은 식(최근 문자 상태)이다 — 칸에 보인 상태로 거르면 그 대상들이 나오고,
 *   정렬은 보낸 적 없음 → 발송 중 → 받음 → 실패 → 건너뜀 → 수신거부 차례다.
 * - 메일을 못 보는 주체(`canViewMail: false` — 외주 실사 링크 목록)는 열 · 후보 · 거르기 · 정렬 · 값이 서버에서 닫힌다.
 * - 모르는 값은 쓰기 해석이 거부한다(읽기는 조건을 버리고 알린다).
 * - 조사 대상 엑셀의 「문자」 열 글자.
 *
 * 실행: RUN_REALDB=1 DATABASE_URL=<전용 DB> pnpm exec vitest run <이 파일>. 일반 pnpm test 에서는 스킵된다.
 * 번호 대역은 010-0084-NNNN — 수신거부 번호는 전사 공통이라 스위트마다 대역을 가른다(src/server/sms/AGENTS.md 「테스트」).
 */
import { randomUUID } from 'node:crypto';

import ExcelJS from 'exceljs';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

import { db } from '@/db';
import { contactPii, contactTargets, surveys } from '@/db/schema';
import { smsCampaigns, smsOptoutNumbers, smsRecipients } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import {
  INTERNAL_DOWNLOAD_OPTIONS,
  fieldworkLinkDownloadOptions,
} from '@/lib/operations/contacts-export-format';
import { HEADER_FILTER_VALUE_SEPARATOR as SEP, encodeMultiClauseValue } from '@/lib/operations/filter-shared';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { buildContactsExportFile } from '@/server/operations/services/contacts-export';
import {
  loadContactFilterContext,
  resolveContactFilter,
} from '@/server/read-models/contact-filter-resolution';
import { loadContactsListPage } from '@/server/read-models/contacts-list-page';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';
import type { SmsLatestStatus, SmsRecipientStatus } from '@/shared/contracts/sms';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const phone = (n: number) => `010-0084-${String(n).padStart(4, '0')}`;

/** 휴대폰 열 둘(휴대폰2 만 발송 순서) + 메일 · 문자 열. */
const SCHEME: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
    { key: '휴대폰1', label: '휴대폰1', source: 'pii.휴대폰1', order: 2, piiType: 'mobile' },
    {
      key: '휴대폰2',
      label: '휴대폰2',
      source: 'pii.휴대폰2',
      order: 3,
      piiType: 'mobile',
      smsOrder: 1,
    },
    { key: 'email_count', label: '메일', source: 'system.email_count', order: 4 },
    { key: 'sms_status', label: '문자', source: 'system.sms_status', order: 5 },
  ],
};

/**
 * 대상 여덟(시스템ID 1~8) — 기대 상태는 손으로 적는다.
 * 1 실패(최근 한 통) · 2 받음 · 3 보낸 적 없음 · 4 수신거부(후보 휴대폰2 거부, 보낸 적 있음) · 5 발송 중 · 6 건너뜀
 * 7 실패(휴대폰1 만 거부 — 휴대폰1 은 후보가 아니라 덮지 않는다) · 8 보낸 적 없음(휴대폰 없음)
 */
const EXPECTED: Record<number, SmsLatestStatus> = {
  1: 'failed',
  2: 'delivered',
  3: 'none',
  4: 'optout',
  5: 'pending',
  6: 'skipped',
  7: 'failed',
  8: 'none',
};

run('조사 대상 목록 「문자」 열 (실 DB)', () => {
  let surveyId = '';
  const idByResid = new Map<number, string>();
  const residById = new Map<string, number>();
  const optedOut = [phone(4), phone(71)];

  beforeAll(async () => {
    const [survey] = await db
      .insert(surveys)
      .values({ title: '문자-열-테스트-설문', contactColumns: SCHEME })
      .returning({ id: surveys.id });
    if (!survey) throw new Error('survey 삽입 실패');
    surveyId = survey.id;

    for (let resid = 1; resid <= 8; resid++) {
      const [target] = await db
        .insert(contactTargets)
        .values({
          surveyId,
          resid,
          inviteCode: `s${randomUUID().replace(/-/g, '').slice(0, 9)}`,
          attrs: {},
        })
        .returning({ id: contactTargets.id });
      if (!target) throw new Error('target 삽입 실패');
      idByResid.set(resid, target.id);
      residById.set(target.id, resid);
      const mobiles: Record<string, string> =
        resid === 8 ? {} : resid === 7 ? { 휴대폰1: phone(71), 휴대폰2: phone(72) } : { 휴대폰2: phone(resid) };
      const cells = Object.entries(mobiles).map(([columnKey, value]) => ({
        contactTargetId: target.id,
        fieldType: 'mobile' as const,
        columnKey,
        cipher: encryptPii(value),
        blindIndex: blindIndex('mobile', value),
        maskHint: maskHint('mobile', value),
      }));
      if (cells.length > 0) await db.insert(contactPii).values(cells);
    }

    const newCampaign = async (runNumber: number) => {
      const [campaign] = await db
        .insert(smsCampaigns)
        .values({
          surveyId,
          runNumber,
          kind: 'bulk',
          simulated: false,
          titleSnapshot: '안내',
          bodySnapshot: '본문',
          buttonLabelSnapshot: '설문하기',
        })
        .returning({ id: smsCampaigns.id });
      if (!campaign) throw new Error('회차 삽입 실패');
      return campaign.id;
    };
    const first = await newCampaign(1);
    const second = await newCampaign(2);

    const sent = async (
      resid: number,
      status: SmsRecipientStatus,
      at: string,
      campaignId = first,
    ) => {
      const number = phone(resid);
      await db.insert(smsRecipients).values({
        campaignId,
        contactTargetId: idByResid.get(resid)!,
        phoneCipher: encryptPii(number),
        phoneBlindIndex: blindIndex('mobile', number),
        phoneMask: `010-****-${number.slice(-4)}`,
        phoneColumnKey: '휴대폰2',
        sentTitle: '안내',
        sentBody: '본문',
        status,
        deliveryChannel: status === 'delivered' ? 'rcs' : null,
        failureCategory: status === 'failed' ? 'timeout' : null,
        createdAt: new Date(at),
      });
    };
    // 1 은 받은 뒤 실패한 한 통이 더 늦다 — 최근 한 통이 이긴다.
    await sent(1, 'delivered', '2026-12-01T01:00:00Z');
    await sent(1, 'failed', '2026-12-02T01:00:00Z', second);
    await sent(2, 'delivered', '2026-12-01T01:00:00Z');
    await sent(4, 'delivered', '2026-12-01T01:00:00Z');
    await sent(5, 'sent', '2026-12-01T01:00:00Z');
    await sent(6, 'skipped_unsubscribed', '2026-12-01T01:00:00Z');
    await sent(7, 'failed', '2026-12-01T01:00:00Z');

    for (const p of optedOut) {
      await db
        .insert(smsOptoutNumbers)
        .values({
          phoneBlindIndex: blindIndex('mobile', p),
          phoneCipher: encryptPii(p.replace(/-/g, '')),
          phoneMask: `010-****-${p.slice(-4)}`,
          source: 'import',
        })
        .onConflictDoNothing();
    }
  });

  afterAll(async () => {
    await db
      .delete(smsOptoutNumbers)
      .where(inArray(smsOptoutNumbers.phoneBlindIndex, optedOut.map((p) => blindIndex('mobile', p))));
    if (surveyId) await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  async function page(
    searchParams: Record<string, string | string[]>,
    canViewMail = true,
  ) {
    return loadContactsListPage({
      surveyId,
      scope: 'real',
      canViewMail,
      includeContactOwner: true,
      share: FIELDWORK_SHARE_ALL,
      searchParams,
    });
  }

  const residsOf = (rows: Array<{ resid: number }>) => rows.map((r) => r.resid);

  it('칸은 대상마다 최근 문자 상태다 — 최근 한 통 · 후보 번호 전부 거부면 수신거부', async () => {
    const data = await page({});
    expect(data.scheme?.columns.map((c) => c.source)).toContain('system.sms_status');
    expect(Object.fromEntries(data.rows.map((r) => [r.resid, r.latestSmsStatus]))).toEqual(EXPECTED);
  });

  it('여러 값으로 거른다 — 열 머리 체크박스 · 조건 줄 여러 값이 같은 대상을 고른다', async () => {
    const header = await page({ hcol: 'system.sms_status', hm: 'in', hv: `failed${SEP}optout` });
    expect(residsOf(header.rows)).toEqual([1, 4, 7]);
    expect(header.total).toBe(3);

    const clause = await page({
      col: 'system.sms_status',
      q: encodeMultiClauseValue(['failed', 'optout']),
      op: '',
    });
    expect(residsOf(clause.rows)).toEqual([1, 4, 7]);
  });

  it('칸에 보인 상태로 거르면 정확히 그 칸의 대상들이 나온다 — 표시 · 거르기가 같은 식', async () => {
    const all = await page({});
    const byStatus = new Map<string, number[]>();
    for (const r of all.rows) {
      const list = byStatus.get(r.latestSmsStatus!) ?? [];
      list.push(r.resid);
      byStatus.set(r.latestSmsStatus!, list);
    }
    for (const status of ['none', 'pending', 'delivered', 'failed', 'skipped', 'optout'] as const) {
      const filtered = await page({ hcol: 'system.sms_status', hm: 'in', hv: status });
      expect(residsOf(filtered.rows), status).toEqual(byStatus.get(status) ?? []);
    }
  });

  it('머리글 정렬은 보낸 적 없음 → 발송 중 → 받음 → 실패 → 건너뜀 → 수신거부, 같은 상태 안은 시스템ID 순', async () => {
    const asc = await page({ sort: 'smsStatus', dir: 'asc' });
    expect(asc.sort).toBe('smsStatus');
    expect(residsOf(asc.rows)).toEqual([3, 8, 5, 2, 1, 7, 6, 4]);
    expect(asc.rows.map((r) => r.latestSmsStatus)).toEqual([
      'none',
      'none',
      'pending',
      'delivered',
      'failed',
      'failed',
      'skipped',
      'optout',
    ]);

    const desc = await page({ sort: 'smsStatus', dir: 'desc' });
    expect(residsOf(desc.rows)).toEqual([4, 6, 1, 7, 2, 5, 3, 8]);
  });

  it('메일을 못 보는 주체 — 열 · 후보 · 거르기 · 정렬 · 값이 서버에서 닫힌다', async () => {
    const data = await page(
      { hcol: 'system.sms_status', hm: 'in', hv: 'failed', sort: 'smsStatus', dir: 'asc' },
      false,
    );
    // 열
    expect(data.scheme?.columns.map((c) => c.source)).not.toContain('system.sms_status');
    // 후보 열 목록
    expect(data.columnCandidates.map((c) => c.source)).not.toContain('system.sms_status');
    // 거르기 — 주소의 조건은 버려져(읽기) 전체가 나온다
    expect(data.total).toBe(8);
    // 정렬 키 — 시스템ID 로 접는다
    expect(data.sort).toBe('resid');
    expect(residsOf(data.rows)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // 값 — 행에 싣지 않는다
    expect(data.rows.every((r) => r.latestSmsStatus === undefined)).toBe(true);

    const ctx = await loadContactFilterContext(surveyId, 'real', {
      isExternal: true,
      surface: 'contacts',
      canViewMail: false,
      share: FIELDWORK_SHARE_ALL,
    });
    await expect(
      resolveContactFilter(
        ctx,
        { headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: 'failed' }] },
        { mode: 'write' },
      ),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('모르는 값 — 쓰기 해석은 거부하고, 목록은 조건을 버려 넓히지 않고 알린다', async () => {
    const ctx = await loadContactFilterContext(surveyId, 'real', {
      isExternal: false,
      surface: 'contacts',
      share: FIELDWORK_SHARE_ALL,
    });
    await expect(
      resolveContactFilter(
        ctx,
        { headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: `failed${SEP}받음` }] },
        { mode: 'write' },
      ),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const read = await resolveContactFilter(
      ctx,
      { clauses: [{ source: 'system.sms_status', value: 'sent' }] },
      { mode: 'read' },
    );
    expect(read.clauses).toEqual([]);
    expect(read.unresolved).toHaveLength(1);
  });

  async function exportCells(options = INTERNAL_DOWNLOAD_OPTIONS) {
    const file = await buildContactsExportFile({
      surveyId,
      scope: 'real',
      share: FIELDWORK_SHARE_ALL,
      requestedColumns: ['system.resid', 'system.sms_status'],
      candidateOptions: options,
    });
    if (file.kind !== 'file') return file;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer);
    const ws = wb.getWorksheet('조사 대상')!;
    const rows: unknown[][] = [];
    ws.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
    return rows;
  }

  it('조사 대상 엑셀 — 「문자」 열이 상태 글자로 나간다(보낸 적 없으면 빈칸)', async () => {
    expect(await exportCells()).toEqual([
      ['시스템ID', '문자'],
      [1, '실패'],
      [2, '받음'],
      [3, ''],
      [4, '수신거부'],
      [5, '발송 중'],
      [6, '건너뜀'],
      [7, '실패'],
      [8, ''],
    ]);
  });

  it('조사 대상 엑셀 — 메일을 못 보는 외주 링크는 「문자」 열을 받지 못한다', async () => {
    const rows = await exportCells(fieldworkLinkDownloadOptions(new Set(['contacts.view'])));
    expect(rows).toEqual([['시스템ID'], [1], [2], [3], [4], [5], [6], [7], [8]]);
  });
});
