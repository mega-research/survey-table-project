import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

type CampaignStatus = 'draft' | 'queued' | 'sending' | 'completed' | 'partial' | 'cancelled';
type RecipientStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'skipped_unsubscribed';

interface RecipientState {
  recipientId: string;
  id: string;
  emailSnapshot: string | null;
  inviteCode: string;
  unsubscribeToken: string;
  attrs: Record<string, string>;
  unsubscribedAt: Date | null;
  archivedAt: Date | null;
  status: RecipientStatus;
  errorReason: string | null;
  resendMessageId: string | null;
  sendAttemptedAt: Date | null;
  sendLeaseToken: string | null;
  sendLeaseExpiresAt: Date | null;
  sendPayloadSnapshot: {
    from: string;
    replyTo: string;
    to: string;
    subject: string;
    html: string;
    attachments: Array<{
      filename: string;
      contentType?: string;
      sha256: string;
    }>;
  } | null;
  contactTargetId: string | null;
}

const {
  state,
  sendRecipientMock,
  renderMock,
  resolveAttachmentsMock,
  waitForTurnMock,
  limiterPaces,
  sharedPaceMock,
  clearHeartbeatMock,
  sentryMessageMock,
} = vi.hoisted(() => ({
  state: {
    campaign: {
      id: 'c1',
      surveyId: 's1',
      status: 'sending' as CampaignStatus,
      archivedAt: null as Date | null,
      isTest: false,
      fallbackEnabled: true,
      subjectSnapshot: 'subject',
      bodyHtmlSnapshot: '<p>body</p>',
      fromLocalSnapshot: 'noreply',
      fromNameSnapshot: 'Survey',
      replyToSnapshot: null as string | null,
      attachmentsSnapshot: [] as unknown[],
      startedAt: new Date('2026-07-22T00:00:00Z'),
    },
    campaignExists: true,
    surveyTestModeEnabled: false,
    surveyDeletedAt: null as Date | null,
    recipients: [] as RecipientState[],
    events: [] as string[],
    selectLocks: [] as string[],
    setPayloads: [] as Array<Record<string, unknown>>,
    executeQueries: [] as unknown[],
    cancelDuringRender: false,
    contactMutationDuringRender: null as 'delete' | 'unsubscribe' | null,
    failNextTerminalUpdate: false,
    /** 인증 오류 뒤 「회차에 앞선 인증 실패가 있는가」 조회(status = 'failed' 를 묻는 수신자 select)를 한 번 실패시킨다. */
    failNextFailedRecipientLookup: false,
  },
  sendRecipientMock: vi.fn(),
  renderMock: vi.fn(),
  resolveAttachmentsMock: vi.fn(),
  waitForTurnMock: vi.fn(),
  /** 묶음마다 레이트리미터에 넘긴 속도 — 줄(lane)이 어떤 속도를 고르는지 본다. */
  limiterPaces: [] as Array<{ intervalMs: () => number }>,
  sharedPaceMock: vi.fn(),
  clearHeartbeatMock: vi.fn(),
  sentryMessageMock: vi.fn(),
}));

const dialect = new PgDialect();

process.env['NEXT_PUBLIC_APP_URL'] = 'https://example.com';
process.env['RESEND_FROM_DOMAIN'] = 'mail.example.com';

function compiled(query: unknown): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(query as never);
}

function hasNullGuard(query: unknown, column: string): boolean {
  return compiled(query).sql.includes(`\"${column}\" is null`);
}

function hasNotNullGuard(query: unknown, column: string): boolean {
  return compiled(query).sql.includes(`\"${column}\" is not null`);
}

function requestedIds(query: unknown): Set<string> {
  return new Set(compiled(query).params.filter((value): value is string => (
    typeof value === 'string' && state.recipients.some((row) => row.id === value)
  )));
}

function expectedRecipientStatus(query: unknown): RecipientStatus | null {
  const q = compiled(query);
  const matches = [...q.sql.matchAll(/\"mail_recipients\"\.\"status\" = \$(\d+)/g)];
  if (matches.length !== 1 || !matches[0]?.[1]) return null;
  const value = q.params[Number(matches[0][1]) - 1];
  return typeof value === 'string' ? value as RecipientStatus : null;
}

function recipientRows(query: unknown | null): RecipientState[] {
  let rows = state.recipients.filter(
    (row) => row.status === 'queued' || row.status === 'sending',
  );
  if (!query) return rows;
  const ids = requestedIds(query);
  if (ids.size > 0) rows = rows.filter((row) => ids.has(row.id));
  const expectedStatus = expectedRecipientStatus(query);
  if (expectedStatus !== null) {
    rows = rows.filter((row) => row.status === expectedStatus);
  }
  if (hasNullGuard(query, 'archived_at')) {
    const includesSending = compiled(query).params.includes('sending');
    rows = rows.filter(
      (row) => row.archivedAt === null || (includesSending && row.status === 'sending'),
    );
  }
  if (hasNotNullGuard(query, 'email_snapshot')) {
    rows = rows.filter((row) => row.emailSnapshot !== null);
  }
  return rows;
}

function makeSelect() {
  let tableName = '';
  let whereQuery: unknown | null = null;
  const resolveRows = () => {
    if (tableName === 'mail_campaigns') {
      return state.campaignExists ? [{ ...state.campaign }] : [];
    }
    if (tableName === 'surveys') {
      return [{ testModeEnabled: state.surveyTestModeEnabled, deletedAt: state.surveyDeletedAt }];
    }
    if (tableName === 'contact_attempts') {
      // 수신거부/negative 재검증 조회 — 이 스위트의 관심사가 아니라 항상 빈 결과.
      return [];
    }
    if (tableName === 'contact_targets') {
      const params = whereQuery ? compiled(whereQuery).params : [];
      const row = state.recipients.find((candidate) => (
        candidate.contactTargetId !== null && params.includes(candidate.contactTargetId)
      ));
      return row?.contactTargetId
        ? [{ id: row.contactTargetId, unsubscribedAt: row.unsubscribedAt }]
        : [];
    }
    if (
      state.failNextFailedRecipientLookup
      && whereQuery
      && expectedRecipientStatus(whereQuery) === 'failed'
    ) {
      state.failNextFailedRecipientLookup = false;
      throw new Error('auth lookup failed');
    }
    return recipientRows(whereQuery).map((row) => ({ ...row }));
  };
  const chain = {
    from(table: { [key: symbol]: unknown }) {
      tableName = Reflect.get(table, Symbol.for('drizzle:Name')) as string;
      return chain;
    },
    innerJoin() {
      return chain;
    },
    leftJoin() {
      return chain;
    },
    where(query: unknown) {
      whereQuery = query;
      return chain;
    },
    orderBy() {
      return chain;
    },
    limit() {
      return chain;
    },
    for: async (mode: string) => {
      state.selectLocks.push(`${tableName}:${mode}`);
      return resolveRows();
    },
    then: <T>(resolve: (rows: unknown[]) => T) => Promise.resolve(resolveRows()).then(resolve),
  };
  return chain;
}

function makeUpdate(table: { [key: symbol]: unknown }) {
  const tableName = Reflect.get(table, Symbol.for('drizzle:Name')) as string;
  let payload: Record<string, unknown> = {};
  let whereQuery: unknown | null = null;
  let applied = false;
  let result: Array<{ id: string }> = [];

  const apply = () => {
    if (applied) return result;
    applied = true;
    state.setPayloads.push(payload);

    if (tableName === 'mail_campaigns') {
      Object.assign(state.campaign, payload);
      result = [{ id: state.campaign.id }];
      return result;
    }

    const ids = whereQuery ? requestedIds(whereQuery) : new Set<string>();
    const expectedStatus = whereQuery ? expectedRecipientStatus(whereQuery) : null;
    const candidates = state.recipients.filter((row) => (
      (ids.size === 0 || ids.has(row.id))
      && (expectedStatus === null || row.status === expectedStatus)
      && (!whereQuery || !hasNullGuard(whereQuery, 'archived_at') || row.archivedAt === null)
      && (!whereQuery || !hasNotNullGuard(whereQuery, 'email_snapshot') || row.emailSnapshot !== null)
    ));

    for (const row of candidates) {
      if (payload['status'] === 'sending') state.events.push(`claim:${row.id}`);
      const appliedPayload = { ...payload };
      if (
        appliedPayload['errorReason'] !== null
        && typeof appliedPayload['errorReason'] === 'object'
      ) {
        const [activeErrorReason] = compiled(appliedPayload['errorReason']).params;
        appliedPayload['errorReason'] = row.archivedAt === null ? activeErrorReason : null;
      }
      Object.assign(row, appliedPayload);
    }
    result = candidates.map((row) => ({ id: row.id, archivedAt: row.archivedAt }));
    return result;
  };

  const terminal = {
    returning: async () => {
      if (
        state.failNextTerminalUpdate
        && (payload['status'] === 'sent' || payload['status'] === 'failed')
      ) {
        state.failNextTerminalUpdate = false;
        throw new Error('db commit failed');
      }
      return apply();
    },
    then: <T>(resolve: (rows: unknown[]) => T) => Promise.resolve(apply()).then(resolve),
  };
  return {
    set(next: Record<string, unknown>) {
      payload = next;
      return {
        where(query: unknown) {
          whereQuery = query;
          return terminal;
        },
      };
    },
  };
}

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(() => makeSelect()),
    update: vi.fn((table: { [key: symbol]: unknown }) => makeUpdate(table)),
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown> | unknown) => callback({
      select: vi.fn(() => makeSelect()),
      update: vi.fn((table: { [key: symbol]: unknown }) => makeUpdate(table)),
      execute: vi.fn(async (query: unknown) => {
        state.executeQueries.push(query);
        if (
          state.campaign.status === 'sending'
          && recipientRows(null).length === 0
        ) {
          state.campaign.status = 'completed';
        }
      }),
    })),
  },
}));

// negative 결과코드 재검증은 이 스위트의 관심사가 아니다 — 빈 목록으로 무력화해
// db mock 에 결과코드 조회 분기를 추가하지 않는다 (전용 검증은
// campaign-dispatch-unsubscribe.test.ts).
vi.mock('@/server/read-models/result-code-statuses', () => ({
  getResultCodeStatuses: vi.fn(async () => ({ positive: [], negative: [] })),
}));

// 회신 주소는 발송 시점에 소유자를 조인해 해석한다(티켓 20) — 이 스위트의 @/db mock 은
// select 체인을 발송 경로 모양으로만 흉내내므로 read-model 을 모듈 단위로 고정한다.
// null 이면 fromLocal@domain 폴백이라 이 파일들이 검증하던 발송 동작은 그대로다.
vi.mock('@/server/read-models/survey-owner-email', () => ({
  getSurveyOwnerEmail: vi.fn(async () => null),
}));

vi.mock('@react-email/render', () => ({
  render: renderMock,
}));

vi.mock('@/server/mail/services/render-for-send', () => ({
  renderForCampaignSend: (input: { subject: string; inviteUrl: string }) => ({
    subject: input.subject,
    bodyHtml: input.inviteUrl,
  }),
}));

vi.mock('@/server/mail/services/campaign-send-rate-limit', () => ({
  FAST_LANE_SEND_INTERVAL_MS: 1_000,
  fixedCampaignSendPace: (intervalMs: number) => ({
    refresh: async () => {},
    intervalMs: () => intervalMs,
  }),
  createCampaignProviderRateLimiter: (
    _clock: unknown,
    pace: { intervalMs: () => number },
  ) => {
    limiterPaces.push(pace);
    return { waitForTurn: waitForTurnMock };
  },
}));

// 발송 중 표시(heartbeat)는 실DB 로 따로 본다(mail-dispatch-heartbeat.realdb) — 여기서는 어느 줄이 무엇을 부르는가만.
vi.mock('@/server/mail/services/campaign-dispatch-pace', () => ({
  createSharedBulkPace: sharedPaceMock,
  clearDispatchHeartbeat: clearHeartbeatMock,
}));

vi.mock('@/server/mail/services/send-bulk', () => ({
  resolveCampaignAttachments: resolveAttachmentsMock,
  sendCampaignRecipient: sendRecipientMock,
  RetryableCampaignSendError: class RetryableCampaignSendError extends Error {
    constructor(
      message: string,
      readonly reason: 'rate_limited' | 'other' = 'other',
    ) {
      super(message);
    }
  },
}));

vi.mock('@sentry/nextjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nextjs')>()),
  captureMessage: sentryMessageMock,
}));

vi.mock('@/server/mail/services/template-wrapper', () => ({
  MailWrapper: () => null,
}));

import {
  dispatchCampaignChunk,
  prepareCampaignDispatch,
  terminalizeUnresolvedCampaignDispatch,
} from '@/server/mail/services/campaign-dispatch';
import { RetryableCampaignSendError } from '@/server/mail/services/send-bulk';

function makeRecipient(id: string, overrides: Partial<RecipientState> = {}): RecipientState {
  return {
    id,
    recipientId: id,
    emailSnapshot: `${id}@example.com`,
    inviteCode: `invite-${id}`,
    unsubscribeToken: `unsubscribe-${id}`,
    attrs: {},
    unsubscribedAt: null,
    archivedAt: null,
    status: 'queued',
    errorReason: null,
    resendMessageId: null,
    sendAttemptedAt: null,
    sendLeaseToken: null,
    sendLeaseExpiresAt: null,
    sendPayloadSnapshot: null,
    contactTargetId: `contact-${id}`,
    ...overrides,
  };
}

beforeEach(() => {
  state.campaign.status = 'sending';
  state.campaign.archivedAt = null;
  state.campaign.isTest = false;
  state.campaign.fallbackEnabled = true;
  state.campaign.attachmentsSnapshot = [];
  state.campaignExists = true;
  state.surveyTestModeEnabled = false;
  state.surveyDeletedAt = null;
  state.recipients = [makeRecipient('r1')];
  state.events = [];
  state.selectLocks = [];
  state.setPayloads = [];
  state.executeQueries = [];
  state.cancelDuringRender = false;
  state.contactMutationDuringRender = null;
  state.failNextTerminalUpdate = false;
  state.failNextFailedRecipientLookup = false;
  renderMock.mockReset();
  renderMock.mockImplementation(async (element: { props: Record<string, unknown> }) => {
    if (state.cancelDuringRender) state.campaign.status = 'cancelled';
    if (state.contactMutationDuringRender === 'delete') {
      state.recipients[0]!.contactTargetId = null;
    } else if (state.contactMutationDuringRender === 'unsubscribe') {
      state.recipients[0]!.unsubscribedAt = new Date('2026-07-22T00:00:01Z');
    }
    return JSON.stringify(element.props);
  });
  sendRecipientMock.mockReset();
  limiterPaces.length = 0;
  sharedPaceMock.mockReset();
  sharedPaceMock.mockImplementation(() => ({
    refresh: async () => {},
    intervalMs: () => 125,
    activeCount: () => 1,
  }));
  clearHeartbeatMock.mockReset();
  clearHeartbeatMock.mockResolvedValue(undefined);
  waitForTurnMock.mockReset();
  waitForTurnMock.mockImplementation(async () => {
    state.events.push('rate-limit');
  });
  resolveAttachmentsMock.mockReset();
  resolveAttachmentsMock.mockResolvedValue(undefined);
  sendRecipientMock.mockImplementation(async (input: {
    recipient: { recipientId: string };
  }) => {
    state.events.push('send');
    return {
      kind: 'accepted',
      resendMessageId: `message-${input.recipient.recipientId}`,
    };
  });
});

describe('prepareCampaignDispatch campaign gate', () => {
  it('campaign 행 잠금 아래 상태 판정과 recipient 조회를 수행한다', async () => {
    state.campaign.status = 'queued';

    await expect(prepareCampaignDispatch('c1')).resolves.toEqual({ recipientIds: ['r1'] });

    expect(state.selectLocks[0]).toBe('mail_campaigns:update');
  });

  it.each<CampaignStatus>(['draft', 'completed', 'partial', 'cancelled'])(
    '%s 캠페인은 prepare에서 발송을 시작하지 않는다',
    async (status) => {
      state.campaign.status = status;

      await expect(prepareCampaignDispatch('c1')).resolves.toBeNull();
      expect(state.campaign.status).toBe(status);
    },
  );

  it('보관된 캠페인은 prepare에서 발송을 시작하지 않는다', async () => {
    state.campaign.archivedAt = new Date('2026-07-22T00:00:00Z');

    await expect(prepareCampaignDispatch('c1')).resolves.toBeNull();
    expect(state.campaign.status).toBe('sending');
  });

  it('worker crash 뒤 보관된 캠페인에 ambiguous sending이 있으면 cleanup을 예약한다', async () => {
    state.campaign.archivedAt = new Date('2026-07-22T00:00:00Z');
    state.recipients = [makeRecipient('ambiguous', {
      status: 'sending',
      sendAttemptedAt: new Date('2026-07-21T23:59:00Z'),
      sendPayloadSnapshot: {
        from: 'Survey <noreply@mail.example.com>',
        replyTo: 'noreply@mail.example.com',
        to: 'ambiguous@example.com',
        subject: 'subject',
        html: 'persisted html',
        attachments: [],
      },
    })];

    await expect(prepareCampaignDispatch('c1')).resolves.toEqual({
      recipientIds: [],
      requiresCleanup: true,
    });
  });

  it('활성 캠페인의 non-archived queued recipient만 예약한다', async () => {
    state.campaign.status = 'queued';
    state.recipients.push(makeRecipient('archived', { archivedAt: new Date() }));

    await expect(prepareCampaignDispatch('c1')).resolves.toEqual({ recipientIds: ['r1'] });
    expect(state.campaign.status).toBe('sending');
  });

  it('발송 또는 복구할 recipient가 없으면 sending에 남기지 않고 즉시 종결한다', async () => {
    state.campaign.status = 'queued';
    state.recipients = [];

    await expect(prepareCampaignDispatch('c1')).resolves.toEqual({ recipientIds: [] });

    expect(state.campaign.status).toBe('completed');
    expect(state.executeQueries).toHaveLength(1);
  });
});

describe('retry exhaustion cleanup', () => {
  it('최종 retry 뒤 남은 queued와 stale sending을 failed로 종결한다', async () => {
    const now = new Date('2026-07-23T00:00:00Z');
    state.recipients = [
      makeRecipient('r-queued'),
      makeRecipient('r-stale', {
        status: 'sending',
        sendAttemptedAt: new Date('2026-07-22T00:00:00Z'),
        sendLeaseToken: null,
        sendLeaseExpiresAt: new Date('2026-07-22T00:01:00Z'),
      }),
    ];

    await expect(terminalizeUnresolvedCampaignDispatch('c1', now)).resolves.toEqual({
      terminalized: 2,
      busyUntil: null,
    });
    expect(state.recipients).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'r-queued', status: 'failed' }),
      expect.objectContaining({ id: 'r-stale', status: 'failed' }),
    ]));
  });

  it('아직 유효한 lease는 건드리지 않고 다음 cleanup 시각을 반환한다', async () => {
    const now = new Date('2026-07-23T00:00:00Z');
    const busyUntil = new Date('2026-07-23T00:00:30Z');
    state.recipients = [makeRecipient('busy', {
      status: 'sending',
      sendAttemptedAt: new Date('2026-07-22T00:00:00Z'),
      sendLeaseToken: '00000000-0000-4000-8000-000000000001',
      sendLeaseExpiresAt: busyUntil,
    })];

    await expect(terminalizeUnresolvedCampaignDispatch('c1', now)).resolves.toEqual({
      terminalized: 0,
      busyUntil: busyUntil.toISOString(),
    });
    expect(state.recipients[0]!.status).toBe('sending');
  });

  it.each([
    { label: '취소된', status: 'cancelled' as const, archivedAt: null },
    {
      label: '보관된',
      status: 'sending' as const,
      archivedAt: new Date('2026-07-22T12:00:00Z'),
    },
  ])('$label 캠페인도 ambiguous sending을 정리하되 활성 카운터를 바꾸지 않는다', async ({
    status,
    archivedAt,
  }) => {
    const now = new Date('2026-07-23T00:00:00Z');
    state.campaign.status = status;
    state.campaign.archivedAt = archivedAt;
    state.recipients = [makeRecipient('ambiguous', {
      status: 'sending',
      archivedAt,
      sendAttemptedAt: new Date('2026-07-22T00:00:00Z'),
      sendLeaseToken: null,
      sendLeaseExpiresAt: new Date('2026-07-22T00:01:00Z'),
      sendPayloadSnapshot: {
        from: 'Survey <noreply@mail.example.com>',
        replyTo: 'noreply@mail.example.com',
        to: 'ambiguous@example.com',
        subject: 'subject',
        html: 'persisted html',
        attachments: [],
      },
    })];

    await expect(terminalizeUnresolvedCampaignDispatch('c1', now)).resolves.toEqual({
      terminalized: 1,
      busyUntil: null,
    });
    expect(state.recipients[0]).toMatchObject({
      status: 'failed',
      errorReason: archivedAt === null
        ? '발송 작업의 최종 재시도까지 실패했습니다.'
        : null,
      sendAttemptedAt: null,
      sendLeaseToken: null,
      sendLeaseExpiresAt: null,
      sendPayloadSnapshot: null,
    });
    expect(state.setPayloads.filter((payload) => (
      'queuedCount' in payload || 'failedCount' in payload
    ))).toHaveLength(0);
    expect(state.executeQueries).toHaveLength(0);
  });

  it('inactive campaign의 message id가 복구된 sending은 sent로 확정하고 payload를 지운다', async () => {
    const now = new Date('2026-07-23T00:00:00Z');
    state.campaign.status = 'cancelled';
    state.recipients = [makeRecipient('accepted', {
      status: 'sending',
      resendMessageId: 'message-accepted',
      sendAttemptedAt: new Date('2026-07-22T00:00:00Z'),
      sendLeaseToken: null,
      sendLeaseExpiresAt: new Date('2026-07-22T00:01:00Z'),
      sendPayloadSnapshot: {
        from: 'Survey <noreply@mail.example.com>',
        replyTo: 'noreply@mail.example.com',
        to: 'accepted@example.com',
        subject: 'subject',
        html: 'persisted html',
        attachments: [],
      },
    })];

    await expect(terminalizeUnresolvedCampaignDispatch('c1', now)).resolves.toEqual({
      terminalized: 1,
      busyUntil: null,
    });
    expect(state.recipients[0]).toMatchObject({
      status: 'sent',
      resendMessageId: 'message-accepted',
      sendLeaseToken: null,
      sendLeaseExpiresAt: null,
      sendPayloadSnapshot: null,
    });
    expect(state.setPayloads.filter((payload) => (
      'queuedCount' in payload || 'sentCount' in payload
    ))).toHaveLength(0);
    expect(state.executeQueries).toHaveLength(0);
  });
});

describe('dispatchCampaignChunk 안전 발송', () => {
  it('prepare 뒤 recipient가 사라져 chunk 조회가 0행이면 campaign을 finalize한다', async () => {
    state.recipients = [];

    await expect(dispatchCampaignChunk('c1', ['missing'])).resolves.toEqual({
      sent: 0,
      failed: 0,
    });

    expect(state.campaign.status).toBe('completed');
    expect(state.executeQueries).toHaveLength(1);
  });

  it('worker crash 뒤 lease가 만료된 sending recipient를 같은 key로 복구한다', async () => {
    state.recipients = [makeRecipient('r1', {
      status: 'sending',
      sendAttemptedAt: new Date(Date.now() - 60_000),
      sendLeaseToken: '00000000-0000-4000-8000-000000000001',
      sendLeaseExpiresAt: new Date(Date.now() - 1_000),
      sendPayloadSnapshot: {
        from: 'Survey <noreply@mail.example.com>',
        replyTo: 'noreply@mail.example.com',
        to: 'r1@example.com',
        subject: 'subject',
        html: 'persisted html',
        attachments: [],
      },
    })];

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 1,
      failed: 0,
    });

    expect(sendRecipientMock).toHaveBeenCalledWith(expect.objectContaining({
      campaignId: 'c1',
      idempotencyKey: 'campaign/c1/recipient/r1',
      recipient: expect.objectContaining({ recipientId: 'r1' }),
    }));
    expect(state.recipients[0]).toMatchObject({
      status: 'sent',
      resendMessageId: 'message-r1',
    });
  });

  it('accepted send 뒤 DB 실패도 lease 만료 후 같은 key와 message id로 복구한다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T00:00:00Z'));
    state.failNextTerminalUpdate = true;

    try {
      await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow('db commit failed');

      state.recipients[0]!.emailSnapshot = 'changed@example.com';
      state.recipients[0]!.attrs = { name: 'changed' };
      state.recipients[0]!.inviteCode = 'changed-invite';
      state.recipients[0]!.unsubscribeToken = 'changed-unsubscribe';
      process.env['NEXT_PUBLIC_APP_URL'] = 'https://changed.example.com';
      process.env['RESEND_FROM_DOMAIN'] = 'changed.example.com';

      const retry = dispatchCampaignChunk('c1', ['r1']);
      await vi.advanceTimersByTimeAsync(30_001);

      await expect(retry).resolves.toEqual({ sent: 1, failed: 0 });
      expect(sendRecipientMock).toHaveBeenCalledTimes(2);
      expect(sendRecipientMock.mock.calls.map(([call]) => call.idempotencyKey)).toEqual([
        'campaign/c1/recipient/r1',
        'campaign/c1/recipient/r1',
      ]);
      expect(sendRecipientMock.mock.calls[1]![0]).toEqual(sendRecipientMock.mock.calls[0]![0]);
      expect(state.recipients[0]).toMatchObject({
        status: 'sent',
        resendMessageId: 'message-r1',
      });
      expect(state.setPayloads.filter((payload) => payload['status'] === 'sent')).toHaveLength(1);
    } finally {
      process.env['NEXT_PUBLIC_APP_URL'] = 'https://example.com';
      process.env['RESEND_FROM_DOMAIN'] = 'mail.example.com';
      vi.useRealTimers();
    }
  });

  it('알 수 없는 외부 오류는 lease만 해제해 throw하고 다음 retry가 같은 key로 재시도한다', async () => {
    sendRecipientMock.mockRejectedValueOnce(new Error('network reset'));

    await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow('network reset');
    expect(state.recipients[0]).toMatchObject({
      status: 'sending',
      sendLeaseToken: null,
    });

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 1,
      failed: 0,
    });
    expect(sendRecipientMock.mock.calls.map(([call]) => call.idempotencyKey)).toEqual([
      'campaign/c1/recipient/r1',
      'campaign/c1/recipient/r1',
    ]);
  });

  it('retry 첨부 bytes가 최초 payload와 다르면 같은 key로 외부 호출하지 않는다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T00:00:00Z'));
    state.failNextTerminalUpdate = true;
    state.campaign.attachmentsSnapshot = [{
      key: 'mail/file.pdf',
      filename: 'file.pdf',
      size: 2,
      mime: 'application/pdf',
    }];
    resolveAttachmentsMock
      .mockResolvedValueOnce([{
        filename: 'file.pdf',
        content: Buffer.from('v1'),
        contentType: 'application/pdf',
      }])
      .mockResolvedValueOnce([{
        filename: 'file.pdf',
        content: Buffer.from('v2'),
        contentType: 'application/pdf',
      }]);

    try {
      await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow('db commit failed');

      const retry = dispatchCampaignChunk('c1', ['r1']);
      const rejection = expect(retry).rejects.toThrow(
        '첨부 파일이 최초 발송 payload와 달라 webhook 복구를 기다립니다.',
      );
      await vi.advanceTimersByTimeAsync(30_001);

      await rejection;
      expect(sendRecipientMock).toHaveBeenCalledTimes(1);
      expect(state.recipients[0]).toMatchObject({
        status: 'sending',
        sendLeaseToken: null,
        sendPayloadSnapshot: expect.objectContaining({
          attachments: [expect.objectContaining({ sha256: expect.any(String) })],
        }),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('23시간 recovery cutoff를 지난 unresolved send는 재발송 없이 failed로 마감한다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T23:00:00Z'));
    state.recipients = [makeRecipient('r1', {
      status: 'sending',
      sendAttemptedAt: new Date('2026-07-22T00:00:00Z'),
      sendLeaseToken: '00000000-0000-4000-8000-000000000001',
      sendLeaseExpiresAt: new Date('2026-07-22T00:01:00Z'),
    })];

    try {
      await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
        sent: 0,
        failed: 1,
      });
      expect(sendRecipientMock).not.toHaveBeenCalled();
      expect(state.recipients[0]).toMatchObject({
        status: 'failed',
        sendLeaseToken: null,
        sendLeaseExpiresAt: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('23시간 경계여도 살아 있는 lease를 먼저 기다린 뒤 terminalize한다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T23:00:00Z'));
    state.recipients = [makeRecipient('r1', {
      status: 'sending',
      sendAttemptedAt: new Date('2026-07-22T00:00:00Z'),
      sendLeaseToken: '00000000-0000-4000-8000-000000000001',
      sendLeaseExpiresAt: new Date('2026-07-22T23:00:30Z'),
      sendPayloadSnapshot: {
        from: 'Survey <noreply@mail.example.com>',
        replyTo: 'noreply@mail.example.com',
        to: 'r1@example.com',
        subject: 'subject',
        html: 'persisted html',
        attachments: [],
      },
    })];

    try {
      const dispatch = dispatchCampaignChunk('c1', ['r1']);
      await vi.advanceTimersByTimeAsync(0);
      expect(state.recipients[0]!.status).toBe('sending');

      await vi.advanceTimersByTimeAsync(30_001);
      await expect(dispatch).resolves.toEqual({ sent: 0, failed: 1 });
      expect(sendRecipientMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('삭제된 캠페인은 예약 chunk에서 외부 발송 없이 종료한다', async () => {
    state.campaignExists = false;

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: 0,
      cancelled: true,
    });
    expect(sendRecipientMock).not.toHaveBeenCalled();
  });

  it('첫 claim 전에 contact가 삭제된 queued recipient는 외부 발송 없이 failed로 종결한다', async () => {
    state.recipients = [makeRecipient('r1', { contactTargetId: null })];

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: 1,
    });
    expect(sendRecipientMock).not.toHaveBeenCalled();
    expect(state.recipients[0]!.status).toBe('failed');
  });

  it.each([
    { mutation: 'delete' as const, status: 'failed' as const },
    { mutation: 'unsubscribe' as const, status: 'skipped_unsubscribed' as const },
  ])('outer load 뒤 contact $mutation 경합을 claim에서 다시 확인한다', async ({
    mutation,
    status,
  }) => {
    state.contactMutationDuringRender = mutation;

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: mutation === 'delete' ? 1 : 0,
    });

    expect(sendRecipientMock).not.toHaveBeenCalled();
    expect(state.recipients[0]).toMatchObject({ status });
  });

  it('stale sending retry 중 contact가 수신거부되면 재발송 없이 복구 창을 유지한다', async () => {
    state.recipients = [makeRecipient('r1', {
      status: 'sending',
      unsubscribedAt: new Date('2026-07-22T00:00:00Z'),
      sendAttemptedAt: new Date(Date.now() - 60_000),
      sendLeaseToken: null,
      sendLeaseExpiresAt: new Date(Date.now() - 1_000),
      sendPayloadSnapshot: {
        from: 'Survey <noreply@mail.example.com>',
        replyTo: 'noreply@mail.example.com',
        to: 'r1@example.com',
        subject: 'subject',
        html: 'persisted html',
        attachments: [],
      },
    })];

    await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow(
      'contact가 삭제 또는 수신거부되어 webhook 복구를 기다립니다.',
    );
    expect(sendRecipientMock).not.toHaveBeenCalled();
    expect(state.recipients[0]).toMatchObject({
      status: 'sending',
      sendPayloadSnapshot: expect.any(Object),
    });
  });

  it('archived in-flight snapshot이 scrub됐으면 webhook 복구 창을 위해 sending을 유지한다', async () => {
    state.recipients = [makeRecipient('r1', {
      status: 'sending',
      archivedAt: new Date('2026-07-22T00:00:00Z'),
      contactTargetId: null,
      emailSnapshot: null,
      sendAttemptedAt: new Date(Date.now() - 60_000),
      sendLeaseToken: null,
      sendLeaseExpiresAt: new Date(Date.now() - 1_000),
      sendPayloadSnapshot: null,
    })];

    await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow(
      '발송 payload snapshot이 없어 webhook 복구를 기다립니다.',
    );
    expect(sendRecipientMock).not.toHaveBeenCalled();
    expect(state.recipients[0]!.status).toBe('sending');
  });

  it('archived sending의 복구 만료는 errorReason에 PII를 다시 쓰지 않는다', async () => {
    state.recipients = [makeRecipient('r1', {
      status: 'sending',
      archivedAt: new Date('2026-07-22T00:00:00Z'),
      contactTargetId: null,
      emailSnapshot: null,
      sendAttemptedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      sendLeaseToken: null,
      sendLeaseExpiresAt: new Date(Date.now() - 60_000),
      sendPayloadSnapshot: {
        from: 'Survey <noreply@mail.example.com>',
        replyTo: 'noreply@mail.example.com',
        to: 'private@example.com',
        subject: 'subject',
        html: 'persisted html',
        attachments: [],
      },
    })];

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: 1,
    });
    expect(state.recipients[0]).toMatchObject({
      status: 'failed',
      errorReason: null,
      sendPayloadSnapshot: null,
    });
  });

  it.each<CampaignStatus>(['draft', 'completed', 'partial', 'cancelled'])(
    '%s 캠페인은 chunk에서 외부 발송하지 않는다',
    async (status) => {
      state.campaign.status = status;

      await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
        sent: 0,
        failed: 0,
        cancelled: true,
      });
      expect(sendRecipientMock).not.toHaveBeenCalled();
    },
  );

  it('보관된 캠페인은 chunk에서 외부 발송하지 않는다', async () => {
    state.campaign.archivedAt = new Date('2026-07-22T00:00:00Z');

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: 0,
      cancelled: true,
    });
    expect(sendRecipientMock).not.toHaveBeenCalled();
  });

  it('테스트 캠페인은 실제 invite와 sandbox unsubscribe 및 campaign footer를 쓴다', async () => {
    state.campaign.isTest = true;

    await dispatchCampaignChunk('c1', ['r1']);

    const html = sendRecipientMock.mock.calls[0]![0].recipient.html as string;
    expect(html).toContain('/i/invite-r1');
    expect(html).toContain('/unsubscribe/__test__');
    expect(html).toContain('campaign');
  });

  it('실제 캠페인의 invite, unsubscribe, footer 정책은 기존 동작을 유지한다', async () => {
    await dispatchCampaignChunk('c1', ['r1']);

    const html = sendRecipientMock.mock.calls[0]![0].recipient.html as string;
    expect(html).toContain('/i/invite-r1');
    expect(html).toContain('/unsubscribe/unsubscribe-r1');
    expect(html).toContain('"testFooterKind":null');
    expect(html).not.toContain('/unsubscribe/__test__');
  });

  it('삭제된 설문의 캠페인은 청크가 통째로 발송을 접는다', async () => {
    // soft delete(티켓 17)는 캠페인·수신자 행을 살려둔다 — 지워진 설문의 초대 메일이
    // 계속 나가면 수신자는 열리지 않는 링크를 받고 발송 비용만 든다.
    state.surveyDeletedAt = new Date('2026-08-30T00:00:00Z');

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: 0,
      cancelled: true,
    });

    expect(sendRecipientMock).not.toHaveBeenCalled();
    expect(state.recipients[0]).toMatchObject({ status: 'queued' });
  });

  it('삭제된 설문이면 prepare 가 recipient 를 하나도 내주지 않는다', async () => {
    state.surveyDeletedAt = new Date('2026-08-30T00:00:00Z');

    await expect(prepareCampaignDispatch('c1')).resolves.toBeNull();
  });

  it('청크 도중 설문이 삭제되면 남은 recipient 의 claim 이 막힌다', async () => {
    // 청크 시작 시점에는 살아 있었으므로 chunk 초입 가드는 통과한다. 남은 방어선은
    // recipient claim 안의 재검증뿐이고, 그것이 실제로 서는지를 본다.
    // 청크 안 발송은 최대 4건이 겹치므로(DISPATCH_CONCURRENCY) 삭제 전에 이미 claim 한
    // 수신자는 나간다 — 막히는 것은 삭제 뒤에 claim 을 시도하는 수신자(r5·r6)다.
    for (const id of ['r2', 'r3', 'r4', 'r5', 'r6']) state.recipients.push(makeRecipient(id));
    sendRecipientMock.mockImplementationOnce(async (input: {
      recipient: { recipientId: string };
    }) => {
      state.events.push('send');
      state.surveyDeletedAt = new Date('2026-08-30T00:00:00Z');
      return {
        kind: 'accepted',
        resendMessageId: `message-${input.recipient.recipientId}`,
      };
    });

    const result = await dispatchCampaignChunk('c1', ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);

    expect(result).toMatchObject({ cancelled: true });
    expect(sendRecipientMock.mock.calls.length).toBeLessThanOrEqual(4);
    expect(state.recipients.find((row) => row.id === 'r5')).toMatchObject({ status: 'queued' });
    expect(state.recipients.find((row) => row.id === 'r6')).toMatchObject({ status: 'queued' });
  });

  it('테스트 모드 ON 중에도 기존 실제 캠페인은 발송과 상태 갱신을 계속한다', async () => {
    state.surveyTestModeEnabled = true;
    state.campaign.isTest = false;

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({ sent: 1, failed: 0 });

    expect(sendRecipientMock).toHaveBeenCalledOnce();
    expect(state.recipients[0]).toMatchObject({
      status: 'sent',
      resendMessageId: 'message-r1',
    });
  });

  it('외부 발송 직전에 eligible recipient만 원자 인수한다', async () => {
    state.recipients.push(
      makeRecipient('archived', { archivedAt: new Date() }),
      makeRecipient('no-email', { emailSnapshot: null }),
    );

    await dispatchCampaignChunk('c1', ['r1', 'archived', 'no-email']);

    expect(sendRecipientMock).toHaveBeenCalledTimes(1);
    expect(sendRecipientMock.mock.calls[0]![0].recipient).toEqual(
      expect.objectContaining({ recipientId: 'r1', to: 'r1@example.com' }),
    );
    expect(state.events).toEqual(['claim:r1', 'rate-limit', 'send']);
    expect(waitForTurnMock).toHaveBeenCalledOnce();
    expect(state.recipients.find((row) => row.id === 'archived')?.status).toBe('queued');
    expect(state.recipients.find((row) => row.id === 'no-email')?.status).toBe('failed');
  });

  it('campaign 재검사와 claim 사이 취소도 발송을 시작하지 않는다', async () => {
    state.cancelDuringRender = true;

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: 0,
      cancelled: true,
    });
    expect(sendRecipientMock).not.toHaveBeenCalled();
    expect(state.recipients[0]?.status).toBe('queued');
  });

  it('동일 chunk가 동시에 실행돼도 claim된 recipient는 한 번만 발송한다', async () => {
    const results = await Promise.all([
      dispatchCampaignChunk('c1', ['r1']),
      dispatchCampaignChunk('c1', ['r1']),
    ]);

    expect(sendRecipientMock).toHaveBeenCalledTimes(1);
    expect(results.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
    expect(state.setPayloads.filter((payload) => payload['status'] === 'sent')).toHaveLength(1);
  });

  it('claim 뒤 보관된 recipient는 결과를 저장하되 활성 campaign counter를 바꾸지 않는다', async () => {
    sendRecipientMock.mockImplementationOnce(async () => {
      state.recipients[0]!.archivedAt = new Date('2026-07-22T00:00:01Z');
      return { kind: 'accepted', resendMessageId: 'message-r1' };
    });

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 1,
      failed: 0,
    });

    expect(state.recipients[0]).toMatchObject({
      status: 'sent',
      resendMessageId: 'message-r1',
    });
    expect(state.setPayloads.filter((payload) => (
      'queuedCount' in payload || 'sentCount' in payload || 'failedCount' in payload
    ))).toHaveLength(0);
  });

  it('claim 뒤 보관된 recipient의 provider 오류는 errorReason에 PII를 다시 쓰지 않는다', async () => {
    sendRecipientMock.mockImplementationOnce(async () => {
      state.recipients[0]!.archivedAt = new Date('2026-07-22T00:00:01Z');
      state.recipients[0]!.errorReason = null;
      return {
        kind: 'permanent_failure',
        errorReason: 'private@example.com 주소가 거부되었습니다.',
      };
    });

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({
      sent: 0,
      failed: 1,
    });

    expect(state.recipients[0]).toMatchObject({
      status: 'failed',
      errorReason: null,
      sendPayloadSnapshot: null,
    });
  });

  it('sending 결과 전이가 중복 실행돼도 반환값과 terminal update는 한 번만 센다', async () => {
    sendRecipientMock.mockResolvedValueOnce({
      kind: 'permanent_failure',
      errorReason: 'invalid email',
    });

    const first = await dispatchCampaignChunk('c1', ['r1']);
    const retry = await dispatchCampaignChunk('c1', ['r1']);

    expect(first).toEqual({ sent: 0, failed: 1 });
    expect(retry).toEqual({ sent: 0, failed: 0, cancelled: true });
    expect(state.setPayloads.filter((payload) => payload['status'] === 'failed')).toHaveLength(1);
  });

  it('메일 서비스가 주소를 거부하면 failed 전이와 같은 문장에 대체 발송 처리 대기 표식을 남긴다', async () => {
    sendRecipientMock.mockResolvedValueOnce({
      kind: 'permanent_failure',
      errorReason: 'invalid email',
    });

    await dispatchCampaignChunk('c1', ['r1']);

    const failed = state.setPayloads.find((payload) => payload['status'] === 'failed');
    expect(failed?.['fallbackPendingAt']).toBeInstanceOf(Date);
  });

  it('다음 순위로 보내기를 끈 회차는 주소가 거부돼도 처리 대기 표식을 남기지 않는다', async () => {
    state.campaign.fallbackEnabled = false;
    sendRecipientMock.mockResolvedValueOnce({
      kind: 'permanent_failure',
      errorReason: 'invalid email',
    });

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({ sent: 0, failed: 1 });

    const failed = state.setPayloads.find((payload) => payload['status'] === 'failed');
    expect(failed).toBeDefined();
    expect(failed).not.toHaveProperty('fallbackPendingAt');
  });

  it('인증 오류 뒤 수신자 확정 문장이 DB 오류로 던져도 회차 경보는 남는다 — 재인수가 성공해도 실패로 알리지 않는다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T00:00:00Z'));
    sentryMessageMock.mockClear();
    state.failNextTerminalUpdate = true;
    sendRecipientMock
      .mockResolvedValueOnce({ kind: 'provider_auth_failure', statusCode: 403, errorName: 'validation_error' })
      .mockResolvedValueOnce({ kind: 'accepted', resendMessageId: 'message-r1' });

    try {
      await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow('db commit failed');
      expect(sentryMessageMock).toHaveBeenCalledTimes(1);

      const retry = dispatchCampaignChunk('c1', ['r1']);
      await vi.advanceTimersByTimeAsync(30_001);
      await expect(retry).resolves.toEqual({ sent: 1, failed: 0 });
    } finally {
      vi.useRealTimers();
    }

    expect(state.recipients[0]).toMatchObject({ status: 'sent', resendMessageId: 'message-r1' });
    expect(sentryMessageMock).toHaveBeenCalledTimes(1);
    const [message, context] = sentryMessageMock.mock.calls[0] as [string, Record<string, unknown>];
    // 두 경우(실패로 확정 · 재인수 성공) 모두 참인 사실만 — 「실패」라고 알리면 이미 간 메일을 다시 보낼 수 있다.
    expect(message).toBe('메일 서비스가 발송 요청에 인증 오류를 돌려줌 — 발송 키·발신 도메인 확인 필요');
    expect(context).toMatchObject({ fingerprint: ['mail-provider-auth', 'c1'] });
  });

  it('인증 오류 뒤 앞선 실패 조회가 DB 오류로 던져도 회차 경보를 내고 원래 오류를 다시 던진다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T00:00:00Z'));
    sentryMessageMock.mockClear();
    state.failNextFailedRecipientLookup = true;
    sendRecipientMock
      .mockResolvedValueOnce({ kind: 'provider_auth_failure', statusCode: 401, errorName: 'restricted_api_key' })
      .mockResolvedValueOnce({ kind: 'accepted', resendMessageId: 'message-r1' });

    try {
      await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow('auth lookup failed');
      expect(sentryMessageMock).toHaveBeenCalledTimes(1);

      const retry = dispatchCampaignChunk('c1', ['r1']);
      await vi.advanceTimersByTimeAsync(30_001);
      await expect(retry).resolves.toEqual({ sent: 1, failed: 0 });
    } finally {
      vi.useRealTimers();
    }

    expect(state.recipients[0]).toMatchObject({ status: 'sent' });
    expect(sentryMessageMock).toHaveBeenCalledTimes(1);
    expect(sentryMessageMock.mock.calls[0]?.[1]).toMatchObject({
      fingerprint: ['mail-provider-auth', 'c1'],
      tags: { statusCode: '401' },
    });
  });

  it('메일 서비스 인증 오류(401·403)는 실패로 끝내되 대체 발송 표식을 남기지 않고 고정 문구만 적는다', async () => {
    sendRecipientMock.mockResolvedValueOnce({
      kind: 'provider_auth_failure',
      statusCode: 403,
      errorName: 'validation_error',
    });

    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toEqual({ sent: 0, failed: 1 });

    const failed = state.setPayloads.find((payload) => payload['status'] === 'failed');
    expect(failed).toBeDefined();
    expect(failed).not.toHaveProperty('fallbackPendingAt');
    expect(state.recipients[0]).toMatchObject({
      status: 'failed',
      errorReason: expect.stringContaining('메일 서비스 인증 오류(403)'),
      sendPayloadSnapshot: null,
    });
  });
});

describe('dispatchCampaignChunk 청크 안 동시 발송', () => {
  /** 발송 호출을 손으로 풀어 주는 장치 — 동시에 몇 건이 떠 있는지 센다. */
  function holdSends() {
    const pending = new Map<string, (result: unknown) => void>();
    let inFlight = 0;
    let maxInFlight = 0;
    sendRecipientMock.mockImplementation((input: { recipient: { recipientId: string } }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        pending.set(input.recipient.recipientId, (result) => {
          inFlight -= 1;
          resolve(result);
        });
      });
    });
    return {
      started: () => [...pending.keys()],
      maxInFlight: () => maxInFlight,
      accept(id: string) {
        pending.get(id)?.({ kind: 'accepted', resendMessageId: `message-${id}` });
        pending.delete(id);
      },
      reject(id: string, error: Error) {
        // 거절도 inFlight 를 줄인다 — resolve 대신 reject 를 쓰려면 Promise 를 따로 들고 있어야 해서 결과 객체로 대신 던진다.
        pending.get(id)?.(Promise.reject(error));
        pending.delete(id);
      },
    };
  }

  async function settleMicrotasks() {
    for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  }

  const ids = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];

  beforeEach(() => {
    state.recipients = ids.map((id) => makeRecipient(id));
  });

  it('청크 안 수신자를 최대 4건까지 겹쳐 보내고 전원 기록한다', async () => {
    const sends = holdSends();
    const run = dispatchCampaignChunk('c1', ids);

    await settleMicrotasks();
    expect(sends.started()).toHaveLength(4);

    for (let round = 0; round < 3; round += 1) {
      for (const id of sends.started()) sends.accept(id);
      await settleMicrotasks();
    }

    await expect(run).resolves.toEqual({ sent: 6, failed: 0 });
    expect(sends.maxInFlight()).toBe(4);
    expect(waitForTurnMock).toHaveBeenCalledTimes(6);
    expect(state.recipients.every((row) => row.status === 'sent')).toBe(true);
  });

  it('한 수신자가 던지면 새 수신자를 시작하지 않고 시작한 수신자를 기록한 뒤 첫 오류를 던진다', async () => {
    const sends = holdSends();
    const run = dispatchCampaignChunk('c1', ids);
    const outcome = run.then(() => 'resolved', (error: Error) => error.message);

    await settleMicrotasks();
    expect(sends.started()).toEqual(['r1', 'r2', 'r3', 'r4']);

    sends.reject('r1', new Error('network reset'));
    await settleMicrotasks();
    // 실패 뒤에는 빈자리가 나도 r5 를 시작하지 않는다.
    expect(sends.started()).toEqual(['r2', 'r3', 'r4']);

    for (const id of ['r2', 'r3', 'r4']) sends.accept(id);

    await expect(outcome).resolves.toBe('network reset');
    expect(sendRecipientMock).toHaveBeenCalledTimes(4);
    const byId = new Map(state.recipients.map((row) => [row.id, row]));
    expect(byId.get('r1')).toMatchObject({ status: 'sending', sendLeaseToken: null });
    for (const id of ['r2', 'r3', 'r4']) expect(byId.get(id)?.status).toBe('sent');
    for (const id of ['r5', 'r6']) expect(byId.get(id)?.status).toBe('queued');
  });

  it('진행 중 회차가 취소되면 새 수신자를 시작하지 않고 시작한 수신자는 기록한 뒤 cancelled 로 끝낸다', async () => {
    const sends = holdSends();
    const run = dispatchCampaignChunk('c1', ids);

    await settleMicrotasks();
    expect(sends.started()).toEqual(['r1', 'r2', 'r3', 'r4']);

    state.campaign.status = 'cancelled';
    sends.accept('r1');
    await settleMicrotasks();
    for (const id of ['r2', 'r3', 'r4']) sends.accept(id);

    await expect(run).resolves.toEqual({ sent: 4, failed: 0, cancelled: true });
    expect(sendRecipientMock).toHaveBeenCalledTimes(4);
    for (const id of ['r5', 'r6']) {
      expect(state.recipients.find((row) => row.id === id)?.status).toBe('queued');
    }
  });
});

describe('dispatchCampaignChunk 발송 줄과 Resend 속도 초과', () => {
  const rateLimited = () => new RetryableCampaignSendError('Too many requests', 'rate_limited');

  it('큰 회차 줄은 회차 수로 나눠 쓰는 속도를, 작은 회차 줄은 고정 초당 1건을 레이트리미터에 넘긴다', async () => {
    await dispatchCampaignChunk('c1', ['r1']);
    expect(sharedPaceMock).toHaveBeenCalledWith('c1');
    expect(limiterPaces[0]?.intervalMs()).toBe(125);

    // 첫 묶음이 전원 보내 회차가 종결됐다 — 다음 묶음을 위해 다시 연다.
    state.campaign.status = 'sending';
    state.recipients = [makeRecipient('r2')];
    sharedPaceMock.mockClear();
    await dispatchCampaignChunk('c1', ['r2'], { lane: 'fast' });
    expect(sharedPaceMock).not.toHaveBeenCalled();
    expect(limiterPaces[1]?.intervalMs()).toBe(1_000);
  });

  it('Resend 429 는 묶음 안에서 1·2초 기다렸다 같은 멱등 키로 다시 보내 sent 로 기록한다', async () => {
    vi.useFakeTimers();
    try {
      sendRecipientMock
        .mockRejectedValueOnce(rateLimited())
        .mockRejectedValueOnce(rateLimited());
      const run = dispatchCampaignChunk('c1', ['r1']);
      await vi.advanceTimersByTimeAsync(1_000 + 2_000);

      await expect(run).resolves.toEqual({ sent: 1, failed: 0 });
      expect(sendRecipientMock.mock.calls.map(([call]) => call.idempotencyKey)).toEqual([
        'campaign/c1/recipient/r1',
        'campaign/c1/recipient/r1',
        'campaign/c1/recipient/r1',
      ]);
      // 다시 보낼 때마다 레이트리미터 차례를 새로 받는다.
      expect(waitForTurnMock).toHaveBeenCalledTimes(3);
      expect(state.recipients[0]?.status).toBe('sent');
    } finally {
      vi.useRealTimers();
    }
  });

  it('429 가 네 번 이어지면 지금처럼 던져 lease 를 풀고 묶음 단계 재시도로 넘긴다', async () => {
    vi.useFakeTimers();
    try {
      sendRecipientMock.mockRejectedValue(rateLimited());
      const run = dispatchCampaignChunk('c1', ['r1']);
      const outcome = run.then(() => 'resolved', (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000);

      await expect(outcome).resolves.toBe('Too many requests');
      expect(sendRecipientMock).toHaveBeenCalledTimes(4);
      expect(state.recipients[0]).toMatchObject({ status: 'sending', sendLeaseToken: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('429 로 기다리는 사이 수신거부되면 다시 인수하다 막혀 두 번째 요청을 보내지 않는다', async () => {
    vi.useFakeTimers();
    try {
      sendRecipientMock.mockImplementationOnce(async () => {
        state.recipients[0]!.unsubscribedAt = new Date('2026-07-22T00:00:01Z');
        throw rateLimited();
      });
      const run = dispatchCampaignChunk('c1', ['r1']);
      const outcome = run.then(() => 'resolved', (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(outcome).resolves.toMatch('수신거부');
      expect(sendRecipientMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('한 수신자의 429 는 묶음의 다른 수신자 발송을 멈추지 않는다', async () => {
    vi.useFakeTimers();
    try {
      state.recipients = [makeRecipient('r1'), makeRecipient('r2')];
      sendRecipientMock.mockImplementationOnce(async () => {
        throw rateLimited();
      });
      const run = dispatchCampaignChunk('c1', ['r1', 'r2']);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(run).resolves.toEqual({ sent: 2, failed: 0 });
      expect(state.recipients.every((row) => row.status === 'sent')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('일찍 끝나는 마지막 묶음(회차 취소·남은 수신자 없음)도 발송 중 표시를 지운다', async () => {
    state.campaign.status = 'cancelled';
    await expect(dispatchCampaignChunk('c1', ['r1'])).resolves.toMatchObject({ cancelled: true });
    expect(clearHeartbeatMock).toHaveBeenCalledTimes(1);

    clearHeartbeatMock.mockClear();
    state.campaign.status = 'sending';
    state.recipients = [];
    await expect(dispatchCampaignChunk('c1', ['r1'], { finalChunk: true })).resolves.toEqual({
      sent: 0,
      failed: 0,
    });
    expect(clearHeartbeatMock).toHaveBeenCalledWith('c1');
  });

  it('429 가 아닌 재시도 오류는 기다리지 않고 바로 던진다', async () => {
    sendRecipientMock.mockRejectedValueOnce(new RetryableCampaignSendError('internal_server_error'));
    await expect(dispatchCampaignChunk('c1', ['r1'])).rejects.toThrow('internal_server_error');
    expect(sendRecipientMock).toHaveBeenCalledTimes(1);
  });

  it('큰 회차의 마지막 묶음·취소된 묶음은 발송 중 표시를 지우고, 중간 묶음·작은 회차 줄은 지우지 않는다', async () => {
    await dispatchCampaignChunk('c1', ['r1']);
    expect(clearHeartbeatMock).not.toHaveBeenCalled();

    state.campaign.status = 'sending';
    state.recipients = [makeRecipient('r2')];
    await dispatchCampaignChunk('c1', ['r2'], { lane: 'fast', finalChunk: true });
    expect(clearHeartbeatMock).not.toHaveBeenCalled();

    state.campaign.status = 'sending';
    state.recipients = [makeRecipient('r3')];
    await dispatchCampaignChunk('c1', ['r3'], { finalChunk: true });
    expect(clearHeartbeatMock).toHaveBeenCalledWith('c1');

    clearHeartbeatMock.mockClear();
    state.campaign.status = 'sending';
    state.recipients = [makeRecipient('r4')];
    state.cancelDuringRender = true;
    await expect(dispatchCampaignChunk('c1', ['r4'])).resolves.toMatchObject({ cancelled: true });
    expect(clearHeartbeatMock).toHaveBeenCalledWith('c1');
  });

  it('표시를 지우지 못해도 발송 결과는 그대로 돌려준다', async () => {
    clearHeartbeatMock.mockRejectedValueOnce(new Error('db down'));
    await expect(dispatchCampaignChunk('c1', ['r1'], { finalChunk: true })).resolves.toEqual({
      sent: 1,
      failed: 0,
    });
  });
});
