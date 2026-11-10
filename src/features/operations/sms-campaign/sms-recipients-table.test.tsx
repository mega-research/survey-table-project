import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SMS_PHONE_REDACTED_MARKER } from '@/lib/sms/phone-redaction';
import type { SmsRecipientRow } from '@/shared/contracts/sms-io';

import { SmsRecipientsTable } from './sms-recipients-table';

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
    deliveryChannel: 'lms',
    errorReason: null,
    sentAt: new Date('2026-11-10T01:00:00Z'),
    deliveredAt: new Date('2026-11-10T01:00:05Z'),
    failedAt: null,
    ...overrides,
  };
}

function renderTable(rows: SmsRecipientRow[]) {
  render(
    <SmsRecipientsTable
      basePath="/admin/surveys/sv-1/operations/sms/campaigns/c-1"
      rows={rows}
      total={rows.length}
      page={1}
      pageSize={25}
      displayColumns={[{ key: '업체명', label: '업체명', kind: 'attrs' }]}
      showResid
    />,
  );
}

describe('문자 수신자 표 — 보관기한이 지나 파기된 번호', () => {
  it('파기된 번호를 「파기됨」으로 보이고 표식 원문은 내지 않는다. 열 이름 · 상태 · 결과는 그대로 보인다', () => {
    renderTable([
      recipient({ id: 'r-1', resid: 1, phoneMask: SMS_PHONE_REDACTED_MARKER }),
      recipient({
        id: 'r-2',
        resid: 2,
        phoneMask: SMS_PHONE_REDACTED_MARKER,
        status: 'failed',
        statusCode: '3032',
        failureCategory: 'dead_number',
        deliveryChannel: null,
        deliveredAt: null,
        failedAt: new Date('2026-11-10T01:00:07Z'),
      }),
    ]);

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(within(row).getByText('파기됨')).toBeInTheDocument();
      expect(within(row).getByText('담당자 휴대폰')).toBeInTheDocument();
      expect(within(row).getByText('가나상사')).toBeInTheDocument();
    }
    expect(screen.queryByText(SMS_PHONE_REDACTED_MARKER)).not.toBeInTheDocument();
    expect(within(rows[0]!).getByText('받음')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('실패')).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/없는 번호/)).toBeInTheDocument();
  });

  it('파기되지 않은 번호는 가린 표시 그대로다 — 같은 표에 섞여 있어도 줄마다 따로 판정한다', () => {
    renderTable([
      recipient({ id: 'r-1', resid: 1, phoneMask: '010-****-0001' }),
      recipient({ id: 'r-2', resid: 2, phoneMask: SMS_PHONE_REDACTED_MARKER }),
    ]);

    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]!).getByText('010-****-0001')).toBeInTheDocument();
    expect(within(rows[0]!).queryByText('파기됨')).not.toBeInTheDocument();
    expect(within(rows[1]!).getByText('파기됨')).toBeInTheDocument();
  });
});
