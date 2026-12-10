import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { MailDisplayColumn } from '@/lib/contacts/mail-display-columns';
import type { SmsRecipientRow } from '@/shared/contracts/sms-io';

import { SmsRecipientsTable } from './sms-recipients-table';

/**
 * 문자 회차 상세 수신자 표의 「발송 표 표시」 열 · 컨택원 · 응답 (시안 장면 ③).
 * 메일 회차 상세와 같은 표시 열(개인정보는 가린 값)에 문자만의 응답 칸이 붙는다.
 */

function recipient(overrides: Partial<SmsRecipientRow>): SmsRecipientRow {
  return {
    id: 'r-1',
    contactTargetId: 'ct-1',
    resid: 10231,
    attrs: { 기관명: '한빛정밀' },
    piiMasks: { 담당자: '김*수' },
    assignmentName: '이수진',
    responseStatus: 'completed',
    progressPct: 100,
    phoneMask: '010-****-2381',
    phoneColumnKey: '휴대폰',
    status: 'delivered',
    statusCode: '4000',
    failureCategory: null,
    deliveryChannel: 'rcs',
    errorReason: null,
    sentAt: new Date('2026-12-10T01:00:00Z'),
    deliveredAt: new Date('2026-12-10T01:02:00Z'),
    failedAt: null,
    ...overrides,
  };
}

const displayColumns: MailDisplayColumn[] = [
  { key: '기관명', label: '기관명', kind: 'attrs', source: 'attrs.기관명' },
  { key: '담당자', label: '담당자', kind: 'pii', source: 'pii.담당자' },
  { key: 'contact_owner', label: '컨택원', kind: 'owner', source: 'system.contact_owner' },
];

function renderTable(rows: SmsRecipientRow[], columns: MailDisplayColumn[] = displayColumns) {
  render(
    <SmsRecipientsTable
      basePath="/surveys/sv-1/operations/sms/campaigns/c-1"
      rows={rows}
      total={rows.length}
      page={1}
      pageSize={25}
      displayColumns={columns}
      showResid
    />,
  );
}

function headers(): string[] {
  return screen.getAllByRole('columnheader').map((th) => th.textContent ?? '');
}

function cellsOf(rowIndex: number): string[] {
  const row = screen.getAllByRole('row')[rowIndex + 1]!;
  return within(row)
    .getAllByRole('cell')
    .map((c) => c.textContent ?? '');
}

describe('문자 회차 상세 수신자 표 — 표시 열 · 컨택원 · 응답', () => {
  it('표시 열(명단 · 개인정보 가린 값 · 컨택원)을 컬럼 설정 순서대로, 응답 칸을 상태 뒤에 그린다', () => {
    renderTable([recipient({})]);

    expect(headers()).toEqual([
      '시스템ID',
      '기관명',
      '담당자',
      '컨택원',
      '번호',
      '번호 열',
      '상태',
      '응답',
      '자세히',
      '결과 일시',
    ]);
    const cells = cellsOf(0);
    expect(cells.slice(0, 4)).toEqual(['#10231', '한빛정밀', '김*수', '이수진']);
  });

  it('응답 칸 — 완료 · 진행 중이면 진행 % · 응답이 없으면 미응답', () => {
    renderTable([
      recipient({ id: 'r-1', responseStatus: 'completed', progressPct: 100 }),
      recipient({ id: 'r-2', resid: 10232, responseStatus: 'in_progress', progressPct: 42 }),
      recipient({ id: 'r-3', resid: 10233, responseStatus: null, progressPct: null }),
    ]);
    const responseIndex = headers().indexOf('응답');

    expect(cellsOf(0)[responseIndex]).toContain('완료');
    expect(cellsOf(0)[responseIndex]).not.toContain('%');
    expect(cellsOf(1)[responseIndex]).toContain('42%');
    expect(cellsOf(2)[responseIndex]).toBe('미응답');
  });

  it('값이 없는 표시 칸(가린 값 없음 · 컨택원 배정 없음)은 대시다', () => {
    renderTable([recipient({ piiMasks: {}, assignmentName: null })]);
    expect(cellsOf(0).slice(2, 4)).toEqual(['—', '—']);
  });

  it('조사 대상이 지워진 수신자는 표시 열 · 응답이 대시다(미응답이라고 말하지 않는다)', () => {
    renderTable([
      recipient({
        contactTargetId: null,
        resid: null,
        attrs: {},
        piiMasks: {},
        assignmentName: null,
        responseStatus: null,
        progressPct: null,
      }),
    ]);
    const cells = cellsOf(0);
    const responseIndex = headers().indexOf('응답');
    expect(cells.slice(0, 4)).toEqual(['삭제됨', '—', '—', '—']);
    expect(cells[responseIndex]).toBe('—');
  });
});
