import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
}));

vi.mock('./resend-client', () => ({
  getResend: () => ({ emails: { send: sendMock } }),
}));

import {
  RetryableCampaignSendError,
  sendCampaignRecipient,
} from './send-bulk';

const input = {
  from: 'Survey <survey@mail.example.com>',
  replyTo: 'reply@example.com',
  campaignId: 'campaign-1',
  idempotencyKey: 'campaign/campaign-1/recipient/recipient-1',
  recipient: {
    recipientId: 'recipient-1',
    to: 'target@example.com',
    subject: '설문 참여',
    html: '<p>본문</p>',
  },
};

beforeEach(() => {
  sendMock.mockReset();
});

describe('sendCampaignRecipient', () => {
  it('recipient별 stable idempotency key와 payload로 발송한다', async () => {
    sendMock.mockResolvedValue({ data: { id: 'message-1' }, error: null });

    await expect(sendCampaignRecipient(input)).resolves.toEqual({
      kind: 'accepted',
      resendMessageId: 'message-1',
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ['target@example.com'],
        headers: { 'X-Entity-Ref-ID': input.idempotencyKey },
        tags: expect.arrayContaining([
          { name: 'campaign_id', value: 'campaign-1' },
          { name: 'recipient_id', value: 'recipient-1' },
        ]),
      }),
      { idempotencyKey: input.idempotencyKey },
    );
  });

  it('한 칸에 주소가 여럿이면 메일 한 통의 받는 사람 여러 명으로 보낸다', async () => {
    sendMock.mockResolvedValue({ data: { id: 'message-2' }, error: null });

    await sendCampaignRecipient({
      ...input,
      recipient: { ...input.recipient, to: 'ceo@example.com / staff@example.co.kr' },
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['ceo@example.com', 'staff@example.co.kr'] }),
      { idempotencyKey: input.idempotencyKey },
    );
  });

  it('재시도로 해결되지 않는 Resend 오류는 permanent failure로 반환한다', async () => {
    sendMock.mockResolvedValue({
      data: null,
      error: {
        name: 'validation_error',
        message: 'invalid email',
        statusCode: 422,
      },
    });

    await expect(sendCampaignRecipient(input)).resolves.toEqual({
      kind: 'permanent_failure',
      errorReason: 'invalid email',
    });
  });

  it.each([
    { name: 'rate_limit_exceeded', statusCode: 429 },
    { name: 'monthly_quota_exceeded', statusCode: 429 },
    { name: 'concurrent_idempotent_requests', statusCode: 409 },
    { name: 'unknown_error', statusCode: null },
  ])('$name 오류는 retryable 예외로 전파한다', async ({ name, statusCode }) => {
    sendMock.mockResolvedValue({
      data: null,
      error: { name, message: 'retry later', statusCode },
    });

    await expect(sendCampaignRecipient(input)).rejects.toBeInstanceOf(
      RetryableCampaignSendError,
    );
  });

  it.each([
    { name: 'rate_limit_exceeded', statusCode: 429, reason: 'rate_limited' },
    { name: 'too_many_requests', statusCode: 429, reason: 'rate_limited' },
    { name: 'monthly_quota_exceeded', statusCode: 429, reason: 'other' },
    { name: 'daily_quota_exceeded', statusCode: 429, reason: 'other' },
    { name: 'internal_server_error', statusCode: 500, reason: 'other' },
  ])('$name($statusCode) 는 재시도 사유 $reason 로 던진다 — 초당 한도만 묶음 안에서 기다린다', async ({
    name,
    statusCode,
    reason,
  }) => {
    sendMock.mockResolvedValue({
      data: null,
      error: { name, message: 'retry later', statusCode },
    });

    await expect(sendCampaignRecipient(input)).rejects.toMatchObject({ reason });
  });

  // 401·403 은 받는 주소가 아니라 발송 계정·도메인의 문제다(2026-12-03 아키텍처 리뷰 D5) — 영구 실패로 확정하면
  // 수신자마다 다음 순위 주소로 대체 발송이 줄줄이 나간다. 묶음 단계 재시도로 보내고 사유를 provider_auth 로 단다
  // (묶음 시도마다 한 번 Sentry 로 알린다). 발송 도메인 인증 문제는 이름이 validation_error 인 403 으로 온다 —
  // 이름이 아니라 상태로 가른다.
  it.each([
    { name: 'missing_api_key', statusCode: 401 },
    { name: 'restricted_api_key', statusCode: 401 },
    { name: 'invalid_api_key', statusCode: 403 },
    { name: 'validation_error', statusCode: 403 },
  ])('$name($statusCode) 는 주소 거부가 아니다 — 재시도 사유 provider_auth 로 던진다', async ({ name, statusCode }) => {
    sendMock.mockResolvedValue({
      data: null,
      error: { name, message: 'The mail.example.com domain is not verified', statusCode },
    });

    await expect(sendCampaignRecipient(input)).rejects.toMatchObject({ reason: 'provider_auth' });
  });

  it('주소 거부(422)는 지금처럼 영구 실패다', async () => {
    sendMock.mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: 'invalid email', statusCode: 422 },
    });

    await expect(sendCampaignRecipient(input)).resolves.toMatchObject({ kind: 'permanent_failure' });
  });

  // 재시도 예외의 문구는 Inngest 실패 이력·로그에 그대로 남는다 — 발송 서비스의 오류 문구는 받는 주소·도메인을
  // 담을 수 있어 상태 코드와 오류 이름만 싣는다.
  it.each([
    { name: 'invalid_api_key', statusCode: 403 },
    { name: 'internal_server_error', statusCode: 500 },
    { name: 'rate_limit_exceeded', statusCode: 429 },
  ])('재시도 예외 문구에 발송 서비스의 오류 원문을 싣지 않는다 — $name', async ({ name, statusCode }) => {
    sendMock.mockResolvedValue({
      data: null,
      error: { name, message: 'cannot send to target@example.com via mail.example.com', statusCode },
    });

    const error = await sendCampaignRecipient(input).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(RetryableCampaignSendError);
    const message = (error as Error).message;
    expect(message).not.toContain('target@example.com');
    expect(message).not.toContain('mail.example.com');
    expect(message).toContain(String(statusCode));
    expect(message).toContain(name);
  });

  // 받지 않은 것이 확실한 거절(401·403·429)만 표시한다 — 처음 인수한 수신자를 발송 중이 아니라 대기로 되돌리는 근거다.
  // 5xx·409(같은 키의 요청 처리 중)는 접수됐을 수 있다.
  it.each([
    { name: 'invalid_api_key', statusCode: 403, rejected: true },
    { name: 'missing_api_key', statusCode: 401, rejected: true },
    { name: 'rate_limit_exceeded', statusCode: 429, rejected: true },
    { name: 'daily_quota_exceeded', statusCode: 429, rejected: true },
    { name: 'internal_server_error', statusCode: 500, rejected: false },
    { name: 'concurrent_idempotent_requests', statusCode: 409, rejected: false },
  ])('$name($statusCode) 의 providerRejected 는 $rejected', async ({ name, statusCode, rejected }) => {
    sendMock.mockResolvedValue({ data: null, error: { name, message: 'x', statusCode } });

    await expect(sendCampaignRecipient(input)).rejects.toMatchObject({ providerRejected: rejected });
  });
});
