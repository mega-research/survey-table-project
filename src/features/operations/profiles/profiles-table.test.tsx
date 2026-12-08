import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/client/tok/responses',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { attrValues: { list: vi.fn() } }, surveyResponse: { manage: {} } },
}));

import type { ProfilesRow } from '@/shared/contracts/operations-io';
import type { ProfileColumnDef } from '@/shared/contracts/operations';

import { type ProfilesRowAction, ProfilesTable } from './profiles-table';

function row(idx: number, id: string): ProfilesRow {
  return {
    id,
    idx,
    platform: 'desktop',
    browser: 'Chrome',
    status: 'completed',
    currentStepId: null,
    visibleStepIndex: null,
    visibleStepTotal: null,
    startedAt: new Date('2026-12-01T01:00:00Z'),
    completedAt: new Date('2026-12-01T01:05:00Z'),
    totalSeconds: 300,
    groupValue: null,
    resid: null,
    attrs: null,
    contactTargetId: null,
    ipHash: null,
    deviceId: 'dev12345',
    fpHash: 'fp123456',
    entryParams: null,
    isTest: false,
  };
}

const COLUMNS: ProfileColumnDef[] = [
  { key: 'sys.idx', label: '순번', order: 0 },
  { key: 'sys.deviceId', label: '브라우저 ID', order: 1 },
];

function renderTable(rowAction: ProfilesRowAction) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <ProfilesTable
        rows={[row(2, 'v1.KEY-two'), row(1, 'v1.KEY/one')]}
        total={2}
        page={1}
        pageSize={50}
        sort="idx"
        dir="desc"
        stepLocations={{}}
        totalSteps={5}
        surveyId="00000000-0000-4000-8000-000000000001"
        view="active"
        hasContacts={false}
        basePath="/client/tok/responses"
        rowAction={rowAction}
        columnScheme={COLUMNS}
        piiByTarget={{}}
      />
    </QueryClientProvider>,
  );
}

describe('ProfilesTable 행 끝 칸', () => {
  it('조회 모드 — 「조회」 링크가 행 id(조회 키)를 주소에 싣고 수정 메뉴는 없다', () => {
    renderTable({ kind: 'view' });
    expect(screen.getByRole('columnheader', { name: '조회' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '응답 1번 조회' });
    expect(link).toHaveAttribute('href', '/client/tok/responses/v1.KEY%2Fone?idx=1');
    expect(screen.queryByRole('button', { name: /액션/ })).toBeNull();
  });

  it('없음 모드 — 끝 열 자체가 없다', () => {
    renderTable({ kind: 'none' });
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toHaveLength(2);
    expect(headers[1]).toBe('브라우저 ID');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('메뉴 모드 — 지금처럼 「편집」 열에 행 메뉴가 선다', () => {
    renderTable({ kind: 'menu', canManage: false });
    expect(screen.getByRole('columnheader', { name: '편집' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '응답 #1 액션' })).toBeInTheDocument();
  });

  it('브라우저 ID 열은 받은 값을 그린다', () => {
    renderTable({ kind: 'none' });
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]!).getByText('dev12345')).toBeInTheDocument();
  });
});
