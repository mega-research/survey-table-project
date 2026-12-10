import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ColumnSchemeEditor } from '@/features/operations/contacts/column-scheme-editor';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

/**
 * 컬럼 설정의 「발송 표 표시」 칸 (시안 장면 ①) — 메일 · 문자 발송 화면이 같은 설정을 쓴다.
 * 칸 이름과 안내만 바뀌고 저장 키(showInMail)는 그대로다.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { columns: { update: vi.fn() } } },
}));

const scheme: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
    { key: '기관명', label: '기관명', source: 'attrs.기관명', order: 2, showInMail: true },
  ],
};

describe('ColumnSchemeEditor 발송 표 표시 칸', () => {
  it('칸 이름은 「발송 표 표시」이고 「메일 표시」 머리글은 없다', () => {
    render(<ColumnSchemeEditor surveyId="sv-1" scheme={scheme} />);
    expect(screen.getByRole('columnheader', { name: '발송 표 표시' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '메일 표시' })).not.toBeInTheDocument();
  });

  it('켠 열이 메일 · 문자 발송 화면의 대상 표와 회차 상세 표에 함께 보인다고 안내한다', () => {
    render(<ColumnSchemeEditor surveyId="sv-1" scheme={scheme} />);
    expect(
      screen.getByText(/켠 열은 메일·문자 발송 화면의 대상 표와 회차 상세 표에 함께 보입니다/),
    ).toBeInTheDocument();
  });
});
