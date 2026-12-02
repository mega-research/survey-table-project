import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { BillingForecast } from '@/shared/contracts/mail-io';

import { SendBillingForecast } from './send-billing-forecast';

function forecast(overrides: Partial<BillingForecast> = {}): BillingForecast {
  return {
    remainingIncluded: 12_345,
    team: { name: '3팀', remainingShare: 2_000 },
    projectedOverage: 0,
    projectedOverageBundles: 0,
    projectedOverageCostKrw: 0,
    shareStatus: 'saved',
    ...overrides,
  };
}

function valueOf(term: string): string {
  const dt = screen.getByText(term, { selector: 'dt' });
  return dt.nextElementSibling?.textContent?.trim() ?? '';
}

describe('SendBillingForecast — 발송 확인 창의 정산 예측 블록', () => {
  it('세 줄 — 남은 포함 통수 · 팀 남은 몫 · 예상 초과(없음)', () => {
    render(<SendBillingForecast forecast={forecast()} />);
    expect(valueOf('이번 주기 남은 포함 통수')).toBe('12,345통');
    expect(valueOf('3팀 남은 몫')).toBe('2,000통');
    expect(valueOf('이번 발송 뒤 예상 초과')).toBe('없음');
  });

  it('몫을 넘긴 팀은 「n통 넘김」', () => {
    render(<SendBillingForecast forecast={forecast({ team: { name: '1팀', remainingShare: -1_200 } })} />);
    expect(valueOf('1팀 남은 몫')).toBe('1,200통 넘김');
  });

  it('예상 초과가 있으면 통 · 묶음 · 비용', () => {
    render(
      <SendBillingForecast
        forecast={forecast({ projectedOverage: 1_001, projectedOverageBundles: 2, projectedOverageCostKrw: 2_600 })}
      />,
    );
    expect(valueOf('이번 발송 뒤 예상 초과')).toBe('1,001통 · 2묶음 · 2,600원');
  });

  it('팀이 없는 설문이면 미배정 안내', () => {
    render(<SendBillingForecast forecast={forecast({ team: null })} />);
    expect(
      screen.getByText('이 설문은 팀이 정해지지 않아 미배정으로 셉니다 — 설문의 팀은 재배치 센터에서 정합니다'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/남은 몫/)).not.toBeInTheDocument();
  });

  it('몫을 저장하지 않은 기간이면 균등 임시 계산이라고 알린다', () => {
    render(<SendBillingForecast forecast={forecast({ shareStatus: 'provisional-equal' })} />);
    expect(screen.getByText('몫 미정 — 균등으로 계산 중')).toBeInTheDocument();
  });
});
