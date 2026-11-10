import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SmsFallbackChainNotice, smsCampaignHeading } from './sms-fallback-chain-notice';

const BASE = '/admin/surveys/sv-1/operations/sms/campaigns';

describe('smsCampaignHeading — 회차 상세의 제목', () => {
  it('단체 회차는 회차 번호다', () => {
    expect(smsCampaignHeading({ kind: 'bulk', runNumber: 3 })).toBe('문자 3회차');
  });

  it('대체 회차는 별도 대역 번호(2000001~) 대신 「대체 발송」이라고 적는다', () => {
    expect(smsCampaignHeading({ kind: 'fallback', runNumber: 2_000_001 })).toBe('문자 대체 발송');
  });

  it('단건 회차도 번호 대신 「단건 문자」다', () => {
    expect(smsCampaignHeading({ kind: 'single', runNumber: 1_000_004 })).toBe('단건 문자');
  });
});

describe('SmsFallbackChainNotice — 대체 회차와 원래 회차를 잇는다', () => {
  it('대체 회차가 붙은 회차는 몇 명에게 한 통 더 나갔는지와 대체 회차로 가는 링크를 보인다', () => {
    render(
      <SmsFallbackChainNotice
        base={BASE}
        campaign={{
          kind: 'bulk',
          parent: null,
          fallbackCampaign: { id: 'fb-1', recipientCount: 2 },
        }}
      />,
    );
    expect(
      screen.getByText(/없는 번호로 확정된 2명에게 다음 순위 번호로 한 통을 더 보냈습니다/),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: '대체 회차 보기' }).getAttribute('href')).toBe(
      `${BASE}/fb-1`,
    );
  });

  it('대체 회차는 무엇을 다시 보낸 회차인지와 원래 회차로 가는 링크를 보인다', () => {
    render(
      <SmsFallbackChainNotice
        base={BASE}
        campaign={{
          kind: 'fallback',
          parent: { id: 'p-1', runNumber: 3, kind: 'bulk' },
          fallbackCampaign: null,
        }}
      />,
    );
    expect(screen.getByText(/문자 3회차에서 없는 번호로 확정된 사람에게/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '원래 회차 보기' }).getAttribute('href')).toBe(
      `${BASE}/p-1`,
    );
  });

  it('사슬의 가운데 회차는 위아래 링크를 둘 다 보인다', () => {
    render(
      <SmsFallbackChainNotice
        base={BASE}
        campaign={{
          kind: 'fallback',
          parent: { id: 'p-1', runNumber: 2_000_001, kind: 'fallback' },
          fallbackCampaign: { id: 'fb-2', recipientCount: 1 },
        }}
      />,
    );
    expect(screen.getByText(/문자 대체 발송에서 없는 번호로 확정된 사람에게/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '원래 회차 보기' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '대체 회차 보기' })).toBeTruthy();
  });

  it('원래 회차가 지워진 대체 회차는 링크 없이 설명만 보인다', () => {
    render(
      <SmsFallbackChainNotice
        base={BASE}
        campaign={{ kind: 'fallback', parent: null, fallbackCampaign: null }}
      />,
    );
    expect(screen.getByText(/없는 번호로 확정된 사람에게/)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('대체 발송과 무관한 회차에는 아무것도 그리지 않는다', () => {
    const { container } = render(
      <SmsFallbackChainNotice
        base={BASE}
        campaign={{ kind: 'bulk', parent: null, fallbackCampaign: null }}
      />,
    );
    expect(container.textContent).toBe('');
  });
});
