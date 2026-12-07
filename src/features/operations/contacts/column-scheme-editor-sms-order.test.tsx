import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ColumnSchemeEditor } from '@/features/operations/contacts/column-scheme-editor';
import type { ContactColumnDef, ContactColumnScheme } from '@/shared/contracts/contacts';
import { client } from '@/shared/lib/rpc';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: {
    contacts: {
      columns: { update: vi.fn() },
    },
  },
}));

const updateMock = vi.mocked(client.contacts.columns.update);

const pii = (
  key: string,
  order: number,
  piiType: NonNullable<ContactColumnDef['piiType']>,
  extra: Partial<ContactColumnDef> = {},
): ContactColumnDef => ({ key, label: key, source: `pii.${key}`, order, piiType, ...extra });

const scheme = (columns: ContactColumnDef[]): ContactColumnScheme => ({
  version: 1,
  headerRow: 1,
  columns: [{ key: 'resid', label: '시스템ID', source: 'system.resid', order: 0 }, ...columns],
});

const twoMobiles = scheme([
  pii('대표 휴대폰', 1, 'mobile'),
  pii('담당 휴대폰', 2, 'mobile'),
  pii('대표 전화', 3, 'phone'),
  pii('e-mail', 4, 'email'),
]);

describe('ColumnSchemeEditor 문자 발송 순서', () => {
  beforeAll(() => {
    // Radix Select 가 jsdom 에 없는 포인터 API 를 부른다.
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false) as never;
    Element.prototype.releasePointerCapture = vi.fn();
  });
  beforeEach(() => vi.clearAllMocks());

  it('휴대폰 열이 둘 이상이면 「문자 발송 순서」 칸이 나오고 휴대폰 열에만 고르는 칸이 있다', () => {
    render(<ColumnSchemeEditor surveyId="sv-1" scheme={twoMobiles} />);

    expect(screen.getByRole('columnheader', { name: '문자 발송 순서' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '대표 휴대폰 문자 발송 순서' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '담당 휴대폰 문자 발송 순서' })).toBeInTheDocument();
    // 일반 전화 열 · 이메일 열에는 순위를 줄 수 없다
    expect(screen.queryByRole('combobox', { name: '대표 전화 문자 발송 순서' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'e-mail 문자 발송 순서' })).not.toBeInTheDocument();
    expect(screen.getByText(/지금 설정: 지정 없음 — 열 이름 가나다순으로 보낼 수 있는 첫 열의 번호/)).toBeInTheDocument();
  });

  it('순위가 없는 칸은 값 이름이 아니라 「지정 안 함」으로 보인다', () => {
    render(<ColumnSchemeEditor surveyId="sv-1" scheme={twoMobiles} />);
    const trigger = screen.getByRole('combobox', { name: '대표 휴대폰 문자 발송 순서' });
    expect(trigger).toHaveTextContent('지정 안 함');
    expect(trigger).not.toHaveTextContent('_none');
  });

  it('휴대폰 열이 하나뿐이면 칸이 나오지 않는다 — 일반 전화 열은 세지 않는다', () => {
    render(
      <ColumnSchemeEditor
        surveyId="sv-1"
        scheme={scheme([pii('휴대폰', 1, 'mobile'), pii('대표 전화', 2, 'phone'), pii('팩스', 3, 'phone')])}
      />,
    );
    expect(screen.queryByRole('columnheader', { name: '문자 발송 순서' })).not.toBeInTheDocument();
  });

  it('저장된 순위를 지금 설정으로 보인다', () => {
    render(
      <ColumnSchemeEditor
        surveyId="sv-1"
        scheme={scheme([
          pii('대표 휴대폰', 1, 'mobile', { smsOrder: 2 }),
          pii('담당 휴대폰', 2, 'mobile', { smsOrder: 1 }),
        ])}
      />,
    );
    expect(screen.getByText('지금 설정: 담당 휴대폰 → 대표 휴대폰')).toBeInTheDocument();
  });

  it('순위를 고르고 저장하면 그 열에 smsOrder 가 실리고 메일 발송 주소 순서는 그대로다', async () => {
    updateMock.mockResolvedValue(undefined as never);
    const user = userEvent.setup();
    render(
      <ColumnSchemeEditor
        surveyId="sv-1"
        scheme={scheme([
          pii('대표 휴대폰', 1, 'mobile'),
          pii('담당 휴대폰', 2, 'mobile'),
          pii('e-mail', 3, 'email', { mailOrder: 1 }),
        ])}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: '담당 휴대폰 문자 발송 순서' }));
    await user.click(await screen.findByRole('option', { name: '1순위' }));
    expect(screen.getByText('지금 설정: 담당 휴대폰')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(updateMock).toHaveBeenCalledTimes(1);
    const saved = updateMock.mock.calls[0]![0].scheme.columns;
    expect(saved.find((c) => c.key === '담당 휴대폰')).toMatchObject({ smsOrder: 1 });
    expect(saved.find((c) => c.key === '대표 휴대폰')).not.toHaveProperty('smsOrder');
    expect(saved.find((c) => c.key === 'e-mail')).toMatchObject({ mailOrder: 1 });
    expect(saved.find((c) => c.key === 'e-mail')).not.toHaveProperty('smsOrder');
  });
});
