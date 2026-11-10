import { createHash } from 'node:crypto';

import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { processMock, captureMock, afterTasks } = vi.hoisted(() => ({
  processMock: vi.fn(),
  captureMock: vi.fn(),
  afterTasks: [] as (() => Promise<void>)[],
}));

vi.mock('server-only', () => ({}));
vi.mock('@sentry/nextjs', () => ({ captureException: captureMock, captureMessage: vi.fn() }));
// 응답 뒤에 도는 일을 모아 두었다가 테스트가 직접 돌린다.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => Promise<void>) => {
    afterTasks.push(task);
  },
}));
vi.mock('@/server/sms/services/solapi-webhook', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/sms/services/solapi-webhook')>()),
  processSolapiSingleReports: processMock,
}));

import { POST } from '@/app/api/webhooks/solapi/route';

const SECRET = 'test-webhook-secret';
const DIGEST = createHash('sha1').update(SECRET).digest('hex');
const RECIPIENT = '11111111-2222-4333-8444-555555555555';

function request(body: string, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/webhooks/solapi', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const authed = { 'x-solapi-secret': DIGEST, 'x-solapi-event-name': 'SINGLE-REPORT' };
const reportBody = JSON.stringify([
  {
    messageId: 'M-1',
    type: 'LMS',
    to: '01000007771',
    from: '0200000000',
    statusCode: '4000',
    customFields: { recipientId: RECIPIENT },
  },
]);

async function runAfterTasks() {
  for (const task of afterTasks.splice(0)) await task();
}

describe('POST /api/webhooks/solapi', () => {
  beforeEach(() => {
    vi.stubEnv('SOLAPI_WEBHOOK_SECRET', SECRET);
    processMock.mockReset();
    processMock.mockResolvedValue({
      received: 1,
      applied: 1,
      unmatched: 0,
      pending: 0,
      settled: 0,
      failed: 0,
      firstError: null,
    });
    captureMock.mockReset();
    afterTasks.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['헤더 없음', {}],
    ['틀린 해시', { 'x-solapi-secret': createHash('sha1').update('other').digest('hex') }],
    ['secret 평문', { 'x-solapi-secret': SECRET }],
  ])('secret 불일치(%s)면 401 이고 아무것도 반영하지 않는다', async (_label, headers) => {
    const response = await POST(request(reportBody, headers));

    expect(response.status).toBe(401);
    await runAfterTasks();
    expect(processMock).not.toHaveBeenCalled();
  });

  it('secret 이 설정되지 않은 서버는 맞는 해시가 와도 401 이다', async () => {
    vi.stubEnv('SOLAPI_WEBHOOK_SECRET', '');

    const response = await POST(request(reportBody, authed));

    expect(response.status).toBe(401);
    expect(afterTasks).toHaveLength(0);
  });

  it('secret 이 맞으면 바로 200 을 돌려주고, 응답 뒤에 결과 줄을 반영한다 — 번호는 넘기지 않는다', async () => {
    const response = await POST(request(reportBody, authed));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, received: 1 });
    // 응답 전에는 반영하지 않았다
    expect(processMock).not.toHaveBeenCalled();

    await runAfterTasks();
    expect(processMock).toHaveBeenCalledOnce();
    expect(processMock.mock.calls[0]![0]).toEqual([
      { messageId: 'M-1', recipientId: RECIPIENT, statusCode: '4000', channel: 'lms' },
    ]);
    expect(JSON.stringify(processMock.mock.calls)).not.toContain('7771');
  });

  it('짝이 맞지 않는 결과도 200 으로 받는다(솔라피가 웹훅을 끄지 않게)', async () => {
    processMock.mockResolvedValue({
      received: 1,
      applied: 0,
      unmatched: 1,
      pending: 0,
      settled: 0,
      failed: 0,
      firstError: null,
    });

    const response = await POST(request(reportBody, authed));
    await runAfterTasks();

    expect(response.status).toBe(200);
    expect(captureMock).not.toHaveBeenCalled();
  });

  it('다른 이벤트(GROUP-REPORT)는 200 으로 받고 읽지 않는다', async () => {
    const response = await POST(
      request(reportBody, { ...authed, 'x-solapi-event-name': 'GROUP-REPORT' }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: 'unsupported event' });
    expect(afterTasks).toHaveLength(0);
  });

  it('읽을 수 없는 본문 · 결과 줄이 없는 본문도 200 이고 반영할 일을 만들지 않는다', async () => {
    const broken = await POST(request('{not json', authed));
    expect(broken.status).toBe(200);
    expect(await broken.json()).toEqual({ ok: true, ignored: 'invalid body' });

    const empty = await POST(request(JSON.stringify([{ groupId: 'G1' }]), authed));
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ ok: true, received: 0 });
    expect(afterTasks).toHaveLength(0);
  });

  it('응답 뒤 반영이 실패해도 이미 200 이고, 오류는 Sentry 로 간다(재조정이 메운다)', async () => {
    const boom = new Error('db down');
    processMock.mockResolvedValue({
      received: 1,
      applied: 0,
      unmatched: 0,
      pending: 0,
      settled: 0,
      failed: 1,
      firstError: boom,
    });

    const response = await POST(request(reportBody, authed));
    await runAfterTasks();

    expect(response.status).toBe(200);
    expect(captureMock).toHaveBeenCalledOnce();
    expect(captureMock.mock.calls[0]![0]).toBe(boom);
    // Sentry 에는 건수만 붙는다
    expect(JSON.stringify(captureMock.mock.calls[0]![1])).not.toContain('7771');

    processMock.mockRejectedValueOnce(new Error('unexpected'));
    await POST(request(reportBody, authed));
    await expect(runAfterTasks()).resolves.toBeUndefined();
    expect(captureMock).toHaveBeenCalledTimes(2);
  });
});
