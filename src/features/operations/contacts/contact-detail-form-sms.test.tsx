import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ContactColumnScheme } from '@/shared/contracts/contacts';
import type { SmsHistoryRow } from '@/shared/contracts/sms-io';

/**
 * 조사 대상 상세 — 문자 발송 현황 카드는 메일 발송 현황 카드와 따로 그려지고, 문자 재료(`sms`)를 받지
 * 못한 화면(게스트)에는 카드도 「문자 보내기」 버튼도 없다.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/shared/lib/rpc', () => ({
  client: {
    contacts: { targets: { update: vi.fn(), add: vi.fn(), remove: vi.fn() }, columns: { update: vi.fn() } },
    sms: { single: { options: vi.fn(), send: vi.fn() } },
    mail: { preview: { sample: vi.fn() }, campaigns: { sendSingle: vi.fn() } },
  },
}));

import { ContactDetailForm } from './contact-detail-form';
import { contactDetailPermissions } from './contact-detail-permissions';

/** 문자 카드가 서는 주체 — 메일 탭 쓰기 칸(mail.send)이 있다. */
const STAFF_CAPABILITIES = ['contacts.view', 'contacts.manage', 'responses.view', 'mail.view', 'mail.send', 'mail.sendSingle'] as const;

const scheme: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: '회사명', label: '회사명', source: 'attrs.회사명', order: 0 },
    { key: '가 휴대폰', label: '대표자 휴대폰', source: 'pii.가 휴대폰', order: 1, piiType: 'mobile' },
  ],
};

const smsRow: SmsHistoryRow = {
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
};

function renderForm(sms?: Parameters<typeof ContactDetailForm>[0]['sms']) {
  render(
    <ContactDetailForm
      surveyId="sv-1"
      basePath="/surveys/sv-1/operations"
      scheme={scheme}
      permissions={contactDetailPermissions(new Set(STAFF_CAPABILITIES), { proxyRespond: true })}
      editLogs={[]}
      resultCodes={[]}
      mailHistory={[]}
      mailSend={{ templates: [], disabledReason: null }}
      {...(sms ? { sms } : {})}
      initial={{
        id: 'ct-1',
        resid: 7,
        attrs: { 회사명: '가나상사' },
        piiDecrypted: { '가 휴대폰': { fieldType: 'mobile', plain: '010-0017-0001', failed: false } },
        memo: null,
        contactMethod: null,
        respondedAt: null,
        inviteCode: 'code',
        responseId: null,
        attempts: [],
      }}
    />,
  );
}

describe('조사 대상 상세 — 문자 발송 현황', () => {
  it('문자 재료를 받으면 메일 카드와 따로 문자 카드와 「문자 보내기」 버튼을 그린다', () => {
    renderForm({
      history: [smsRow],
      columnLabels: { '가 휴대폰': '대표자 휴대폰' },
      templates: [{ id: 't-1', name: '1차 안내', title: '제목', body: '본문', buttonLabel: '설문하러 가기' }],
      disabledReason: null,
    });

    expect(screen.getByText('이메일 발송 현황 (0건)')).toBeInTheDocument();
    expect(screen.getByText('문자 발송 현황 (1건)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '메일 보내기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '문자 보내기' })).toBeInTheDocument();
    // 문자 한 통은 문자 카드 안에만 있다
    const smsCard = screen.getByText('문자 발송 현황 (1건)').closest('details')!;
    const mailCard = screen.getByText('이메일 발송 현황 (0건)').closest('details')!;
    expect(smsCard).not.toBe(mailCard);
    expect(smsCard.textContent).toContain('단건 · 가나상사 설문 안내');
    expect(mailCard.textContent).not.toContain('가나상사 설문 안내');
  });

  it('문자 재료가 없으면(게스트) 문자 카드도 「문자 보내기」 버튼도 없다 — 메일 카드는 그대로다', () => {
    renderForm();

    expect(screen.queryByText(/문자 발송 현황/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '문자 보내기' })).not.toBeInTheDocument();
    expect(screen.getByText('이메일 발송 현황 (0건)')).toBeInTheDocument();
  });

  it('보낼 수 없는 대상은 버튼 대신 이유가 보인다', () => {
    renderForm({
      history: [],
      columnLabels: {},
      templates: [],
      disabledReason: '문자 템플릿이 없습니다',
    });
    expect(screen.queryByRole('button', { name: '문자 보내기' })).not.toBeInTheDocument();
    expect(screen.getByText('문자 템플릿이 없습니다')).toBeInTheDocument();
  });
});
