import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { SmsCampaignListRow, SmsRecipientRow } from '@/shared/contracts/sms-io';

import { SmsCampaignsList } from './sms-campaigns-list';
import { SmsSentTextCard } from './sms-sent-text-card';
import { SmsRecipientsTable } from './sms-recipients-table';
import { SmsSimulatedBanner } from './sms-simulated-banner';

function campaign(overrides: Partial<SmsCampaignListRow>): SmsCampaignListRow {
  return {
    id: 'c-1',
    runNumber: 1,
    title: '설문 안내',
    status: 'completed',
    simulated: false,
    isTest: false,
    recipientCount: 4,
    sentCount: 4,
    deliveredCount: 2,
    failedCount: 1,
    skippedUnsubscribedCount: 0,
    estimatedCost: null,
    actualCost: null,
    costConfirmedAt: null,
    createdAt: new Date('2026-11-10T01:00:00Z'),
    completedAt: null,
    senderNumber: '0234471087',
    ...overrides,
  };
}

function recipient(overrides: Partial<SmsRecipientRow>): SmsRecipientRow {
  return {
    id: 'r-1',
    contactTargetId: 'ct-1',
    resid: 1,
    attrs: { 업체명: '가나상사' },
    phoneMask: '010-****-0001',
    phoneColumnKey: '담당자 휴대폰',
    status: 'delivered',
    statusCode: '4000',
    failureCategory: null,
    deliveryChannel: 'rcs',
    errorReason: null,
    sentAt: new Date('2026-11-10T01:00:00Z'),
    deliveredAt: new Date('2026-11-10T01:00:05Z'),
    failedAt: null,
    ...overrides,
  };
}

describe('문자 회차 목록', () => {
  it('가짜 회차에는 「가짜 발송」 표식이 붙고 실제 회차에는 없다', () => {
    render(
      <SmsCampaignsList
        surveyId="sv-1"
        rows={[
          campaign({ id: 'c-1', runNumber: 2, simulated: true }),
          campaign({ id: 'c-2', runNumber: 1, simulated: false }),
        ]}
      />,
    );
    const [, fakeRow, realRow] = screen.getAllByRole('row');
    expect(within(fakeRow!).getByText('가짜 발송')).toBeTruthy();
    expect(within(realRow!).queryByText('가짜 발송')).toBeNull();
  });

  it('대상 · 받음 · 실패와 아직 결과가 없는 인원을 보이고 회차 상세로 잇는다', () => {
    render(<SmsCampaignsList surveyId="sv-1" rows={[campaign({ status: 'sending' })]} />);
    const row = screen.getAllByRole('row')[1]!;
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(
      expect.arrayContaining(['#1', '4', '2', '1', '발송 중']),
    );
    expect(within(row).getByRole('link', { name: '#1' }).getAttribute('href')).toBe(
      '/surveys/sv-1/operations/sms/campaigns/c-1',
    );
    // 메일 회차 목록처럼 줄 어디를 눌러도 상세로 간다 — 칸마다 같은 주소의 링크다
    for (const cell of within(row).getAllByRole('cell')) {
      expect(within(cell).getByRole('link').getAttribute('href')).toBe(
        '/surveys/sv-1/operations/sms/campaigns/c-1',
      );
    }
  });

  it('비용 칸 — 확정 전에는 예상 비용에 「잠정」, 확정 뒤에는 과금 금액, 가짜 회차는 대시다', () => {
    render(
      <SmsCampaignsList
        surveyId="sv-1"
        rows={[
          campaign({ id: 'c-3', runNumber: 3, estimatedCost: 1350 }),
          campaign({
            id: 'c-2',
            runNumber: 2,
            estimatedCost: 1350,
            actualCost: 1215,
            costConfirmedAt: new Date('2026-11-13T02:00:00Z'),
          }),
          campaign({ id: 'c-1', runNumber: 1, simulated: true }),
        ]}
      />,
    );
    const header = screen.getAllByRole('columnheader').map((th) => th.textContent);
    const costIndex = header.indexOf('비용');
    expect(costIndex).toBeGreaterThan(-1);
    const costOf = (row: HTMLElement) => within(row).getAllByRole('cell')[costIndex]!.textContent;
    const [, provisional, confirmed, simulated] = screen.getAllByRole('row');
    expect(costOf(provisional!)).toBe('1,350원잠정');
    expect(costOf(confirmed!)).toBe('1,215원');
    expect(costOf(simulated!)).toBe('—');
  });

  it('「보낸 번호」 열 — 회차에 적힌 번호를 하이픈으로, 가짜 회차처럼 번호가 없으면 대시', () => {
    render(
      <SmsCampaignsList
        surveyId="sv-1"
        rows={[campaign({ id: 'c-1' }), campaign({ id: 'c-2', runNumber: 2, simulated: true, senderNumber: '' })]}
      />,
    );
    expect(screen.getByRole('columnheader', { name: '보낸 번호' })).toBeInTheDocument();
    const [first, second] = screen.getAllByRole('row').slice(1);
    expect(within(first!).getByText('02-3447-1087')).toBeInTheDocument();
    expect(within(second!).queryByText('02-3447-1087')).toBeNull();
  });

  it('회차가 없으면 첫 발송으로 잇는다', () => {
    render(<SmsCampaignsList surveyId="sv-1" rows={[]} />);
    expect(screen.getByRole('link', { name: /첫 단체 문자 보내기/ }).getAttribute('href')).toBe(
      '/surveys/sv-1/operations/sms/campaigns/new',
    );
  });
});

describe('문자 회차 상세 — 수신자 표', () => {
  const props = {
    basePath: '/surveys/sv-1/operations/sms/campaigns/c-1',
    total: 4,
    page: 1,
    pageSize: 25,
    displayColumns: [{ key: '업체명', label: '업체명', kind: 'attrs' as const, source: 'attrs.업체명' as const }],
    showResid: true,
  };

  it('수신자마다 가린 번호 · 번호 열 · 상태와 받은 방식 · 실패 이유를 글자로 보인다', () => {
    render(
      <SmsRecipientsTable
        {...props}
        rows={[
          recipient({ id: 'r-1', resid: 1, deliveryChannel: 'rcs' }),
          recipient({ id: 'r-2', resid: 2, phoneMask: '010-****-0002', deliveryChannel: 'lms' }),
          recipient({
            id: 'r-3',
            resid: 3,
            phoneMask: '010-****-0003',
            status: 'failed',
            statusCode: '3032',
            failureCategory: 'dead_number',
            deliveryChannel: null,
          }),
          recipient({
            id: 'r-4',
            resid: 4,
            phoneMask: '010-****-0004',
            status: 'failed',
            statusCode: '3040',
            failureCategory: 'timeout',
            deliveryChannel: null,
          }),
        ]}
      />,
    );
    const body = screen.getAllByRole('row').slice(1).map((row) => row.textContent ?? '');
    expect(body[0]).toContain('010-****-0001');
    expect(body[0]).toContain('담당자 휴대폰');
    expect(body[0]).toContain('받음');
    expect(body[0]).toContain('RCS 로 받음');
    expect(body[1]).toContain('LMS 로 받음');
    expect(body[2]).toContain('실패');
    expect(body[2]).toContain('없는 번호');
    expect(body[3]).toContain('시간초과');
  });

  it('수신거부 · 우리 쪽 문제 · 결과 미확인도 실패 이유를 글자로 보이고, 아직 결과가 없으면 「발송 중」이다', () => {
    const failed = { status: 'failed' as const, deliveryChannel: null, deliveredAt: null };
    render(
      <SmsRecipientsTable
        {...props}
        rows={[
          recipient({ id: 'r-1', ...failed, statusCode: '3061', failureCategory: 'optout' }),
          recipient({ id: 'r-2', resid: 2, ...failed, statusCode: '3059', failureCategory: 'platform' }),
          recipient({ id: 'r-3', resid: 3, ...failed, statusCode: null, failureCategory: 'unknown' }),
          recipient({
            id: 'r-4',
            resid: 4,
            status: 'sent',
            statusCode: null,
            deliveryChannel: null,
            deliveredAt: null,
          }),
        ]}
      />,
    );
    const body = screen.getAllByRole('row').slice(1).map((row) => row.textContent ?? '');
    expect(body[0]).toContain('실패');
    expect(body[0]).toContain('수신거부');
    expect(body[1]).toContain('우리 쪽 문제 — 코드 3059');
    expect(body[2]).toContain('결과 미확인');
    expect(body[3]).toContain('발송 중');
    expect(body[3]).not.toContain('실패');
  });

  it('조사 대상이 지워진 수신자도 깨지지 않고 「삭제됨」으로 남는다', () => {
    render(
      <SmsRecipientsTable
        {...props}
        rows={[
          recipient({
            contactTargetId: null,
            resid: null,
            attrs: {},
            status: 'skipped_unsubscribed',
            deliveryChannel: null,
            errorReason: '조사 대상이 삭제됨',
          }),
        ]}
      />,
    );
    const row = screen.getAllByRole('row')[1]!;
    expect(within(row).getByText('삭제됨')).toBeTruthy();
    expect(within(row).getByText('건너뜀')).toBeTruthy();
    expect(within(row).getByText('조사 대상이 삭제됨')).toBeTruthy();
  });

  it('수신자가 한 쪽을 넘으면 쪽 링크가 나온다', () => {
    render(<SmsRecipientsTable {...props} total={60} rows={[recipient({})]} />);
    const pager = screen.getByRole('navigation', { name: '수신자 페이지' });
    expect(within(pager).getByRole('link', { name: '2' }).getAttribute('href')).toBe(
      `${props.basePath}?page=2`,
    );
  });
});

describe('가짜 발송 배너', () => {
  it('「가짜 발송 — 실제로 나가지 않았습니다」를 글자로 알린다', () => {
    render(<SmsSimulatedBanner />);
    expect(screen.getByRole('status').textContent).toContain('가짜 발송 — 실제로 나가지 않았습니다');
  });
});

describe('문자 회차 상세 — 보낸 문구 카드', () => {
  it('맨 위에 보낸 번호, 그 아래 제목 · 본문 · 버튼 이름 — 출처는 적지 않는다', () => {
    render(
      <SmsSentTextCard senderNumber="0234471087" title="설문 안내" body="본문입니다" buttonLabel="참여하기" />,
    );
    const terms = screen.getAllByRole('term').map((t) => t.textContent);
    expect(terms).toEqual(['보낸 번호', '제목', '본문', '버튼 이름']);
    expect(screen.getByText('02-3447-1087')).toBeInTheDocument();
    expect(screen.queryByText(/대표 발신번호/)).toBeNull();
  });

  it('가짜 발송 회차처럼 번호가 없으면 대시', () => {
    render(<SmsSentTextCard senderNumber="" title="설문 안내" body="본문" buttonLabel="참여하기" />);
    const numberTerm = screen.getByText('보낸 번호');
    expect(numberTerm.nextElementSibling?.textContent).toBe('—');
  });
});
