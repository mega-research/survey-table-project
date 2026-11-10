import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/surveys/sv-1/operations/sms/templates',
}));

import { OperationsTabStrip } from './operations-tab-strip';

describe('OperationsTabStrip — 문자 탭', () => {
  it('담당자에게는 메일 다음에 「문자」 탭이 있다', () => {
    render(<OperationsTabStrip surveyId="sv-1" isGuest={false} />);
    const tabs = screen.getAllByRole('button').map((el) => el.textContent?.trim());
    expect(tabs).toContain('문자');
    expect(tabs.indexOf('문자')).toBe(tabs.indexOf('메일') + 1);
  });

  it('「문자」 메뉴에 템플릿과 단체 발송이 있다', async () => {
    const user = userEvent.setup();
    render(<OperationsTabStrip surveyId="sv-1" isGuest={false} />);
    await user.click(screen.getByRole('button', { name: '문자' }));
    expect((await screen.findByRole('link', { name: '템플릿' })).getAttribute('href')).toBe(
      '/admin/surveys/sv-1/operations/sms/templates',
    );
    expect(screen.getByRole('link', { name: '단체 발송' }).getAttribute('href')).toBe(
      '/admin/surveys/sv-1/operations/sms/campaigns',
    );
  });

  it('「문자」 메뉴에서 전사 공통 「문자 수신거부」 페이지로 간다', async () => {
    const user = userEvent.setup();
    render(<OperationsTabStrip surveyId="sv-1" isGuest={false} />);
    await user.click(screen.getByRole('button', { name: '문자' }));
    expect((await screen.findByRole('link', { name: '문자 수신거부' })).getAttribute('href')).toBe(
      '/admin/sms-optout',
    );
  });

  it('게스트에게는 「문자」 탭이 없다', () => {
    render(<OperationsTabStrip surveyId="sv-1" isGuest />);
    expect(screen.getByRole('button', { name: '메일' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '문자' })).toBeNull();
  });

  it('보기 전용 게스트에게는 「문자」 탭이 없다', () => {
    render(<OperationsTabStrip surveyId="sv-1" isGuest viewOnly />);
    expect(screen.queryByRole('button', { name: '문자' })).toBeNull();
  });
});
