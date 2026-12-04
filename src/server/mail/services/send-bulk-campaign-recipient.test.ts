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
    { name: 'missing_api_key', statusCode: 401 },
    { name: 'restricted_api_key', statusCode: 401 },
    { name: 'invalid_api_key', statusCode: 403 },
    { name: 'validation_error', statusCode: 403 },
  ])('$name($statusCode) 는 주소 거부가 아니라 메일 서비스 인증 오류로 돌려준다 — 원문은 싣지 않는다', async ({
    name,
    statusCode,
  }) => {
    sendMock.mockResolvedValue({
      data: null,
      error: { name, message: 'domain not verified for target@example.com', statusCode },
    });

    const result = await sendCampaignRecipient(input);
    expect(result).toEqual({ kind: 'provider_auth_failure', statusCode, errorName: name });
    expect(JSON.stringify(result)).not.toContain('example.com');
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
});
