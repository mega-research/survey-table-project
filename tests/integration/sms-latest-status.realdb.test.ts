/**
 * 최근 문자 상태 (CONTEXT.md 「최근 문자 상태」 · PRD Implementation §1 · 「이 PRD 가 정한 것」 1) — real local DB.
 *
 * - 이 설문에서 그 대상에게 간 가장 최근 문자 한 통(단건 · 대체 포함, 가짜 회차 제외)의 결과.
 * - 대상의 발송 후보 번호(파티션 스킴의 문자 발송 순서, 없으면 휴대폰 열 전부)가 **모두** 문자 수신거부
 *   번호면 보낸 적이 있든 없든 「수신거부」가 덮는다. 일부만 거부면 최근 상태 그대로, 휴대폰이 없으면 보낸 적 없음.
 * - 「수신거부」인 대상은 발송의 번호 판정이 「수신거부 번호」로 빼는 대상과 같은 집합이다.
 * - 문자 위저드의 「최근 문자」 · 「컨택원」 머리글 조건과 「필터 결과 전체 선택」이 같은 집합을 고른다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL (`pnpm db:isolated sdb03`). 일반 pnpm test 에서는 스킵.
 * 번호 대역은 010-0083-NNNN(수신거부 번호는 전사 공통이라 스위트마다 대역을 가른다 — src/server/sms/AGENTS.md 「테스트」).
 */

import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
}));
// 실DB 테스트에는 요청 세션이 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

import { db } from '@/db';
import {
  contactAssignments,
  contactPii,
  contactTargets,
  surveys as surveysTable,
} from '@/db/schema';
import { smsCampaigns, smsOptoutNumbers, smsRecipients, smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { HEADER_FILTER_VALUE_SEPARATOR } from '@/lib/operations/filter-shared';
import {
  loadSendNumberMaterials,
  resolveSendNumbers,
} from '@/server/read-models/sms-send-number';
import {
  contactFilterInputFromUrl,
  loadContactFilterContext,
  resolveContactFilter,
} from '@/server/read-models/contact-filter-resolution';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { inngest } from '@/lib/inngest/client';
import { createSmsCampaign, fetchSmsCandidateIds } from '@/server/sms/services/campaigns';
import { listSmsCandidateIds, listSmsCandidates } from '@/server/sms/services/campaigns-read';
import type { ContactColumnDef, ContactColumnScheme } from '@/shared/contracts/contacts';
import type {
  SmsCampaignKind,
  SmsDeliveryChannel,
  SmsLatestStatus,
  SmsRecipientStatus,
} from '@/shared/contracts/sms';

import { resolvedFilterForTest } from '../helpers/resolved-contact-filter';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const SEP = HEADER_FILTER_VALUE_SEPARATOR;
const phone = (n: number) => `010-0083-${String(n).padStart(4, '0')}`;

/** 휴대폰 열 둘 + 이름 열 + 컨택원 열 스킴. smsOrder 를 주면 그 열만 후보다. */
function scheme(order: { 휴대폰1?: number; 휴대폰2?: number } = {}): ContactColumnScheme {
  const columns: ContactColumnDef[] = [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 0 },
    {
      key: '휴대폰1',
      label: '휴대폰1',
      source: 'pii.휴대폰1',
      order: 1,
      piiType: 'mobile',
      ...(order.휴대폰1 != null ? { smsOrder: order.휴대폰1 } : {}),
    },
    {
      key: '휴대폰2',
      label: '휴대폰2',
      source: 'pii.휴대폰2',
      order: 2,
      piiType: 'mobile',
      ...(order.휴대폰2 != null ? { smsOrder: order.휴대폰2 } : {}),
    },
    { key: '담당자', label: '담당자', source: 'pii.담당자', order: 3, piiType: 'name' },
    { key: 'contact_owner', label: '컨택원', source: 'system.contact_owner', order: 4 },
  ];
  return { version: 1, headerRow: 1, columns };
}

run('최근 문자 상태 (real local DB)', () => {
  const createdSurveyIds: string[] = [];
  const optedOutPhones = new Set<string>();
  let runNumber = 0;

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://survey.example.kr');
    vi.stubEnv('VERCEL_ENV', '');
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (optedOutPhones.size > 0) {
      await db.delete(smsOptoutNumbers).where(
        inArray(
          smsOptoutNumbers.phoneBlindIndex,
          [...optedOutPhones].map((p) => blindIndex('mobile', p)),
        ),
      );
    }
    for (const id of createdSurveyIds) {
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  async function newSurvey(columns: ContactColumnScheme): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '최근-문자-상태-테스트-설문', contactColumns: columns })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  async function newAssignment(surveyId: string, name: string): Promise<string> {
    const [row] = await db
      .insert(contactAssignments)
      .values({ surveyId, name })
      .returning({ id: contactAssignments.id });
    if (!row) throw new Error('컨택원 삽입 실패');
    return row.id;
  }

  /** 조사 대상 — 휴대폰 열 값(없으면 그 열 없음) + 이름 열. */
  async function newTarget(
    surveyId: string,
    resid: number,
    mobiles: { 휴대폰1?: string; 휴대폰2?: string },
    assignmentId?: string,
  ): Promise<string> {
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
        inviteCode: `l${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: {},
        assignmentId: assignmentId ?? null,
      })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    const cells = [
      ...Object.entries(mobiles).map(([columnKey, value]) => ({
        contactTargetId: target.id,
        fieldType: 'mobile' as const,
        columnKey,
        cipher: encryptPii(value),
        blindIndex: blindIndex('mobile', value),
        maskHint: maskHint('mobile', value),
      })),
      {
        contactTargetId: target.id,
        fieldType: 'name' as const,
        columnKey: '담당자',
        cipher: encryptPii(`대상${resid}`),
        blindIndex: blindIndex('name', `대상${resid}`),
        maskHint: maskHint('name', `대상${resid}`),
      },
    ];
    await db.insert(contactPii).values(cells);
    return target.id;
  }

  async function newCampaign(
    surveyId: string,
    opts: { kind?: SmsCampaignKind; simulated?: boolean; parentCampaignId?: string } = {},
  ): Promise<string> {
    const kind = opts.kind ?? 'bulk';
    runNumber += 1;
    const base = kind === 'single' ? 1_000_000 : kind === 'fallback' ? 2_000_000 : 0;
    const [row] = await db
      .insert(smsCampaigns)
      .values({
        surveyId,
        runNumber: base + runNumber,
        kind,
        parentCampaignId: opts.parentCampaignId ?? null,
        simulated: opts.simulated ?? false,
        titleSnapshot: '안내',
        bodySnapshot: '본문',
        buttonLabelSnapshot: '설문하기',
      })
      .returning({ id: smsCampaigns.id });
    if (!row) throw new Error('회차 삽입 실패');
    return row.id;
  }

  async function addRecipient(
    campaignId: string,
    contactTargetId: string,
    opts: {
      status: SmsRecipientStatus;
      channel?: SmsDeliveryChannel;
      at: string;
      number?: string;
    },
  ): Promise<void> {
    const number = opts.number ?? phone(9999);
    await db.insert(smsRecipients).values({
      campaignId,
      contactTargetId,
      phoneCipher: encryptPii(number),
      phoneBlindIndex: blindIndex('mobile', number),
      phoneMask: `010-****-${number.slice(-4)}`,
      phoneColumnKey: '휴대폰1',
      sentTitle: '안내',
      sentBody: '본문',
      status: opts.status,
      deliveryChannel: opts.channel ?? null,
      failureCategory: opts.status === 'failed' ? 'timeout' : null,
      createdAt: new Date(opts.at),
    });
  }

  async function optOut(...phones: string[]): Promise<void> {
    for (const p of phones) {
      optedOutPhones.add(p);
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
  }

  async function statusesOf(surveyId: string) {
    const result = await listSmsCandidates({
      surveyId,
      scope: 'real',
      filter: resolvedFilterForTest(),
      unrespondedOnly: false,
      page: 1,
      pageSize: 50,
    });
    return new Map(
      result.rows.map((r) => [r.id, { status: r.latestSmsStatus, channel: r.latestSmsChannel }]),
    );
  }

  /**
   * 순서 지정 없는 설문(휴대폰 열 둘 다 후보) — 대상마다 한 가지 사정.
   * 시각은 위에서 아래로 늦어진다.
   */
  async function seedUnordered() {
    const surveyId = await newSurvey(scheme());
    const owner = await newAssignment(surveyId, '이수진');
    const bulk = await newCampaign(surveyId);
    const single = await newCampaign(surveyId, { kind: 'single' });
    const fallback = await newCampaign(surveyId, { kind: 'fallback', parentCampaignId: bulk });
    const fake = await newCampaign(surveyId, { simulated: true });

    // 단체로 받고, 나중 단건이 실패 → 실패
    const failedLater = await newTarget(surveyId, 1, { 휴대폰1: phone(1) }, owner);
    await addRecipient(bulk, failedLater, { status: 'delivered', channel: 'rcs', at: '2026-12-01T01:00:00Z' });
    await addRecipient(single, failedLater, { status: 'failed', at: '2026-12-02T01:00:00Z' });

    // 단체로 받고, 나중 대체 회차가 아직 결과 대기 → 발송 중
    const fallbackPending = await newTarget(surveyId, 2, { 휴대폰1: phone(2), 휴대폰2: phone(3) });
    await addRecipient(bulk, fallbackPending, { status: 'delivered', channel: 'lms', at: '2026-12-01T01:00:00Z' });
    await addRecipient(fallback, fallbackPending, { status: 'sent', at: '2026-12-03T01:00:00Z' });

    // 받음(LMS) 뒤 가짜 회차가 실패 — 가짜는 빼므로 받음
    const deliveredThenFake = await newTarget(surveyId, 3, { 휴대폰1: phone(4) });
    await addRecipient(single, deliveredThenFake, { status: 'delivered', channel: 'lms', at: '2026-12-01T02:00:00Z' });
    await addRecipient(fake, deliveredThenFake, { status: 'failed', at: '2026-12-04T01:00:00Z' });

    // 보낸 적 없음
    const never = await newTarget(surveyId, 4, { 휴대폰1: phone(5) }, owner);
    // 가짜 회차만 — 보낸 적 없음
    const fakeOnly = await newTarget(surveyId, 5, { 휴대폰1: phone(6) });
    await addRecipient(fake, fakeOnly, { status: 'delivered', channel: 'rcs', at: '2026-12-04T02:00:00Z' });
    // 건너뜀
    const skipped = await newTarget(surveyId, 6, { 휴대폰1: phone(7) });
    await addRecipient(bulk, skipped, { status: 'skipped_unsubscribed', at: '2026-12-01T03:00:00Z' });
    // 대기 → 발송 중
    const queued = await newTarget(surveyId, 7, { 휴대폰1: phone(8) });
    await addRecipient(bulk, queued, { status: 'queued', at: '2026-12-01T03:00:00Z' });

    // 후보 번호 둘 다 수신거부 — 받은 적이 있어도 수신거부
    const allOptedOut = await newTarget(surveyId, 8, { 휴대폰1: phone(9), 휴대폰2: phone(10) });
    await addRecipient(bulk, allOptedOut, { status: 'delivered', channel: 'lms', at: '2026-12-01T04:00:00Z' });
    // 둘 중 하나만 수신거부 — 최근 상태 그대로
    const partlyOptedOut = await newTarget(surveyId, 9, { 휴대폰1: phone(11), 휴대폰2: phone(12) });
    await addRecipient(bulk, partlyOptedOut, { status: 'delivered', channel: 'rcs', at: '2026-12-01T04:00:00Z' });
    // 보낸 적 없는데 하나뿐인 번호가 수신거부 — 수신거부
    const neverOptedOut = await newTarget(surveyId, 10, { 휴대폰1: phone(13) });
    // 휴대폰 번호가 없다 — 보낸 적 없음
    const noMobile = await newTarget(surveyId, 11, {});

    await optOut(phone(9), phone(10), phone(11), phone(13));

    return {
      surveyId,
      owner,
      failedLater,
      fallbackPending,
      deliveredThenFake,
      never,
      fakeOnly,
      skipped,
      queued,
      allOptedOut,
      partlyOptedOut,
      neverOptedOut,
      noMobile,
    };
  }

  it('가장 최근 한 통(단건 · 대체 포함, 가짜 제외)과 후보 번호 전부 수신거부를 판정한다', async () => {
    const t = await seedUnordered();
    const statuses = await statusesOf(t.surveyId);

    const expected: Array<[string, SmsLatestStatus, SmsDeliveryChannel | null]> = [
      [t.failedLater, 'failed', null],
      [t.fallbackPending, 'pending', null],
      [t.deliveredThenFake, 'delivered', 'lms'],
      [t.never, 'none', null],
      [t.fakeOnly, 'none', null],
      [t.skipped, 'skipped', null],
      [t.queued, 'pending', null],
      [t.allOptedOut, 'optout', null],
      [t.partlyOptedOut, 'delivered', 'rcs'],
      [t.neverOptedOut, 'optout', null],
      [t.noMobile, 'none', null],
    ];
    for (const [id, status, channel] of expected) {
      expect({ id, ...statuses.get(id) }).toEqual({ id, status, channel });
    }
  });

  it('문자 발송 순서가 있으면 순위에 든 열만 후보다 — 후보 밖 열의 수신거부는 덮지 않는다', async () => {
    // 휴대폰1 만 순위가 있다 → 휴대폰1 만 후보
    const surveyId = await newSurvey(scheme({ 휴대폰1: 1 }));
    const candidateOptedOut = await newTarget(surveyId, 1, { 휴대폰1: phone(21), 휴대폰2: phone(22) });
    const otherOptedOut = await newTarget(surveyId, 2, { 휴대폰1: phone(23), 휴대폰2: phone(24) });
    await optOut(phone(21), phone(24));

    const statuses = await statusesOf(surveyId);
    expect(statuses.get(candidateOptedOut)?.status).toBe('optout');
    expect(statuses.get(otherOptedOut)?.status).toBe('none');
  });

  it('「수신거부」인 대상은 발송의 번호 판정이 「수신거부 번호」로 빼는 대상과 같은 집합이다', async () => {
    for (const surveyId of [
      (await seedUnordered()).surveyId,
      await (async () => {
        const id = await newSurvey(scheme({ 휴대폰2: 1, 휴대폰1: 2 }));
        await newTarget(id, 1, { 휴대폰1: phone(31), 휴대폰2: phone(32) });
        await newTarget(id, 2, { 휴대폰1: phone(33), 휴대폰2: phone(34) });
        await newTarget(id, 3, { 휴대폰2: phone(35) });
        await newTarget(id, 4, {});
        await optOut(phone(31), phone(32), phone(33), phone(35));
        return id;
      })(),
    ]) {
      const statuses = await statusesOf(surveyId);
      const ids = [...statuses.keys()];
      const resolutions = await resolveSendNumbers(
        db,
        ids,
        await loadSendNumberMaterials(db, surveyId, false),
      );
      const optedOutBySend = ids.filter((id) => resolutions.get(id)?.kind === 'opted_out').sort();
      const optedOutByStatus = ids.filter((id) => statuses.get(id)?.status === 'optout').sort();
      expect(optedOutByStatus.length).toBeGreaterThan(0);
      expect(optedOutByStatus).toEqual(optedOutBySend);
    }
  });

  it('「최근 문자」 조건으로 거른 대상 표와 「필터 결과 전체 선택」이 같은 대상을 고른다', async () => {
    const t = await seedUnordered();
    const args = {
      surveyId: t.surveyId,
      scope: 'real' as const,
      filter: resolvedFilterForTest(),
      unrespondedOnly: false,
    };

    const shown = await listSmsCandidates({
      ...args,
      latestSmsStatuses: ['optout', 'pending'],
      page: 1,
      pageSize: 50,
    });
    const shownIds = shown.rows.map((r) => r.id).sort();
    expect(shownIds).toEqual(
      [t.allOptedOut, t.neverOptedOut, t.fallbackPending, t.queued].sort(),
    );
    expect(shown.total).toBe(4);

    const ids = await listSmsCandidateIds({
      ...args,
      latestSmsStatuses: ['optout', 'pending'],
      limit: 100,
    });
    expect(ids.sort()).toEqual(shownIds);

    // 「전체 선택」 RPC 의 입력(머리글 조건 스냅샷)도 같은 집합
    const fetched = await fetchSmsCandidateIds({
      surveyId: t.surveyId,
      filter: {
        headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: `optout${SEP}pending` }],
      },
    });
    expect(fetched.ids.sort()).toEqual(shownIds);
  });

  it('「최근 문자」와 「컨택원」 머리글 조건을 함께 걸어도 화면과 전체 선택이 같다', async () => {
    const t = await seedUnordered();
    const headerClauses = [
      { source: 'system.contact_owner', mode: 'in' as const, hv: t.owner },
      { source: 'system.sms_status', mode: 'in' as const, hv: `failed${SEP}none` },
    ];

    // 화면 쪽 — 페이지와 같이 컨택원 조건은 조사 대상 필터 해석, 「최근 문자」는 서비스 인자
    const ctx = await loadContactFilterContext(t.surveyId, 'real', {
      isExternal: false,
      surface: 'contacts',
      share: FIELDWORK_SHARE_ALL,
    });
    const filter = await resolveContactFilter(
      ctx,
      contactFilterInputFromUrl({
        hcol: headerClauses[0]!.source,
        hm: headerClauses[0]!.mode,
        hv: headerClauses[0]!.hv,
      }),
      { mode: 'read' },
    );
    expect(filter.unresolved).toEqual([]);
    const shown = await listSmsCandidates({
      surveyId: t.surveyId,
      scope: 'real',
      filter,
      unrespondedOnly: false,
      latestSmsStatuses: ['failed', 'none'],
      page: 1,
      pageSize: 50,
    });
    const shownIds = shown.rows.map((r) => r.id).sort();
    expect(shownIds).toEqual([t.failedLater, t.never].sort());

    const fetched = await fetchSmsCandidateIds({ surveyId: t.surveyId, filter: { headerClauses } });
    expect(fetched.ids.sort()).toEqual(shownIds);
  });

  it('모르는 「최근 문자」 값은 전체 선택이 거부한다 — 버려서 넓히지 않는다', async () => {
    const t = await seedUnordered();
    await expect(
      fetchSmsCandidateIds({
        surveyId: t.surveyId,
        filter: {
          headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: `optout${SEP}opened` }],
        },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      fetchSmsCandidateIds({
        surveyId: t.surveyId,
        filter: { headerClauses: [{ source: 'system.sms_status', mode: 'text', hv: '받음' }] },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('발송은 「최근 문자」 조건을 담은 스냅샷을 받아 그대로 남기고, 모르는 값은 거부한다', async () => {
    const t = await seedUnordered();
    const [template] = await db
      .insert(smsTemplates)
      .values({ surveyId: t.surveyId, name: '안내', title: '안내', body: '본문', buttonLabel: '설문하기' })
      .returning({ id: smsTemplates.id });
    const filterSnapshot = {
      headerClauses: [
        { source: 'system.contact_owner', mode: 'in' as const, hv: t.owner },
        { source: 'system.sms_status', mode: 'in' as const, hv: `none${SEP}failed` },
      ],
    };

    const created = await createSmsCampaign(
      {
        surveyId: t.surveyId,
        smsTemplateId: template!.id,
        contactTargetIds: [t.never],
        filterSnapshot,
        requestId: randomUUID(),
      },
      '00000000-0000-4000-8000-0000000000ab',
    );
    const [row] = await db
      .select({ filterSnapshot: smsCampaigns.filterSnapshot })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, created.campaignId));
    expect(row?.filterSnapshot).toEqual(filterSnapshot);

    await expect(
      createSmsCampaign(
        {
          surveyId: t.surveyId,
          smsTemplateId: template!.id,
          contactTargetIds: [t.never],
          filterSnapshot: {
            headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: 'bounced' }],
          },
          requestId: randomUUID(),
        },
        '00000000-0000-4000-8000-0000000000ab',
      ),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
