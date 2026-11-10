import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SMS_PHONE_REDACTED_MARKER } from '@/lib/sms/phone-redaction';
import type { SmsHistoryRow } from '@/shared/contracts/sms-io';

import { ContactSmsHistoryCard } from './contact-sms-history-card';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

function row(overrides: Partial<SmsHistoryRow> = {}): SmsHistoryRow {
  return {
    id: 'r-1',
    campaignId: 'c-1',
    kind: 'single',
    runNumber: 1_000_001,
    title: '가나상사 설문 안내',
    simulated: false,
    phoneMask: '010-****-0001',
    phoneColumnKey: '가 휴대폰',
    status: 'delivered',
    failureCategory: null,
    deliveryChannel: 'lms',
    errorReason: null,
    sentAt: new Date('2026-11-10T01:00:00Z'),
    deliveredAt: new Date('2026-11-10T01:01:05Z'),
    failedAt: null,
    createdAt: new Date('2026-11-10T00:59:58Z'),
    ...overrides,
  };
}

const LABELS = { '가 휴대폰': '대표자 휴대폰', '나 휴대폰': '실무자 휴대폰' };

describe('ContactSmsHistoryCard — 조사 대상 상세의 문자 기록', () => {
  it('한 줄에 언제 · 어느 번호 열 · 가린 번호 · 결과 · 받은 방식이 보인다', () => {
    render(<ContactSmsHistoryCard rows={[row()]} columnLabels={LABELS} />);

    expect(screen.getByText('문자 발송 현황 (1건)')).toBeInTheDocument();
    const item = screen.getByRole('listitem');
    // 결과가 다 정해진 기록에는 「새로 고침」이 없다
    expect(screen.queryByRole('button', { name: '새로 고침' })).not.toBeInTheDocument();
    expect(within(item).getByText('단건 · 가나상사 설문 안내')).toBeInTheDocument();
    expect(within(item).getByText('대표자 휴대폰')).toBeInTheDocument();
    expect(within(item).getByText('010-****-0001')).toBeInTheDocument();
    expect(within(item).getByText('받음')).toBeInTheDocument();
    expect(within(item).getByText('LMS 로 받음')).toBeInTheDocument();
    // 발송 시각(한국시)
    expect(within(item).getByText(/2026\. 11\. 10\. 10:00/)).toBeInTheDocument();
  });

  it('회차 종류를 글자로 가른다 — 단체는 회차 번호, 단건 · 대체는 이름', () => {
    render(
      <ContactSmsHistoryCard
        rows={[
          row({ id: 'a', kind: 'bulk', runNumber: 3, title: '3차 안내' }),
          row({ id: 'b', kind: 'single', runNumber: 1_000_002, title: '단건 안내' }),
          row({ id: 'c', kind: 'fallback', runNumber: 2_000_001, title: '대체 안내' }),
        ]}
        columnLabels={LABELS}
      />,
    );
    expect(screen.getByText('3회차 · 3차 안내')).toBeInTheDocument();
    expect(screen.getByText('단건 · 단건 안내')).toBeInTheDocument();
    expect(screen.getByText('대체 발송 · 대체 안내')).toBeInTheDocument();
  });

  it('실패는 이유가, 건너뜀은 건너뛴 까닭이 글자로 보인다', () => {
    render(
      <ContactSmsHistoryCard
        rows={[
          row({
            id: 'a',
            status: 'failed',
            failureCategory: 'dead_number',
            deliveryChannel: null,
            deliveredAt: null,
            failedAt: new Date('2026-11-10T02:00:00Z'),
          }),
          row({
            id: 'b',
            status: 'skipped_unsubscribed',
            deliveryChannel: null,
            errorReason: '문자 수신거부 번호',
            sentAt: null,
            deliveredAt: null,
          }),
        ]}
        columnLabels={LABELS}
      />,
    );
    const [failed, skipped] = screen.getAllByRole('listitem');
    expect(within(failed!).getByText('실패')).toBeInTheDocument();
    expect(within(failed!).getByText('없는 번호')).toBeInTheDocument();
    expect(within(skipped!).getByText('건너뜀')).toBeInTheDocument();
    expect(within(skipped!).getByText('문자 수신거부 번호')).toBeInTheDocument();
  });

  it('아직 결과가 없는 한 통은 「발송 중」 · 「대기」로 보인다', () => {
    render(
      <ContactSmsHistoryCard
        rows={[
          row({ id: 'a', status: 'sent', deliveryChannel: null, deliveredAt: null }),
          row({ id: 'b', status: 'queued', deliveryChannel: null, sentAt: null, deliveredAt: null }),
        ]}
        columnLabels={LABELS}
      />,
    );
    // 결과를 기다리는 한 통이 있으면 맨 위에 「새로 고침」 줄이 생긴다
    const [notice, sent, queued] = screen.getAllByRole('listitem');
    expect(within(notice!).getByText('결과를 기다리는 문자가 있습니다.')).toBeInTheDocument();
    expect(within(notice!).getByRole('button', { name: '새로 고침' })).toBeInTheDocument();
    expect(within(sent!).getByText('발송 중')).toBeInTheDocument();
    expect(within(queued!).getByText('대기')).toBeInTheDocument();
    expect(within(queued!).getByText('발송 대기')).toBeInTheDocument();
  });

  it('보관기한이 지나 파기된 번호는 표식 원문 대신 「파기됨」이다', () => {
    render(
      <ContactSmsHistoryCard
        rows={[row({ phoneMask: SMS_PHONE_REDACTED_MARKER })]}
        columnLabels={LABELS}
      />,
    );
    expect(screen.getByText('파기됨')).toBeInTheDocument();
    expect(screen.queryByText(SMS_PHONE_REDACTED_MARKER)).not.toBeInTheDocument();
    // 나머지 칸은 그대로다
    expect(screen.getByText('대표자 휴대폰')).toBeInTheDocument();
    expect(screen.getByText('LMS 로 받음')).toBeInTheDocument();
  });

  it('가짜 발송 회차의 한 통에는 「가짜 발송」 표식이 붙는다', () => {
    render(
      <ContactSmsHistoryCard
        rows={[row({ id: 'a', simulated: true }), row({ id: 'b', simulated: false })]}
        columnLabels={LABELS}
      />,
    );
    const [fake, real] = screen.getAllByRole('listitem');
    expect(within(fake!).getByText('가짜 발송')).toBeInTheDocument();
    expect(within(real!).queryByText('가짜 발송')).not.toBeInTheDocument();
  });

  it('컬럼 설정에 없는 열은 열 키를 그대로 보인다', () => {
    render(<ContactSmsHistoryCard rows={[row({ phoneColumnKey: '옛 휴대폰' })]} columnLabels={LABELS} />);
    expect(screen.getByText('옛 휴대폰')).toBeInTheDocument();
  });

  it('기록이 없으면 없다고 알리고, 머리에는 가장 최근 한 통의 상태와 넘겨받은 버튼이 있다', () => {
    const { rerender } = render(
      <ContactSmsHistoryCard rows={[]} columnLabels={LABELS} action={<button type="button">문자 보내기</button>} />,
    );
    expect(screen.getByText('문자 발송 현황 (0건)')).toBeInTheDocument();
    expect(screen.getByText('발송 내역이 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '문자 보내기' })).toBeInTheDocument();

    rerender(
      <ContactSmsHistoryCard
        rows={[
          row({ id: 'a', status: 'failed', failureCategory: 'timeout', deliveryChannel: null }),
          row({ id: 'b', status: 'delivered' }),
        ]}
        columnLabels={LABELS}
      />,
    );
    // 머리의 배지 = 최신 줄의 상태
    const summary = screen.getByText('문자 발송 현황 (2건)').closest('summary')!;
    expect(within(summary).getByText('실패')).toBeInTheDocument();
  });

  it('메일 기록과 다른 카드다 — 제목이 「문자 발송 현황」이고 메일 글자가 없다', () => {
    const { container } = render(<ContactSmsHistoryCard rows={[row()]} columnLabels={LABELS} />);
    expect(container.textContent).not.toContain('이메일');
    expect(container.textContent).not.toContain('열람');
  });
});
