import type { ReactElement } from 'react';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 조사 대상 상세 — 문자 기록과 단건 문자 창을 누구에게 내리는가.
 *
 * 문자는 메일 탭 쓰기 칸(`mail.send`)을 함께 쓴다(2026-12-04). 이 본문은 외주 실사 링크 트리도 쓰는데
 * 링크에는 그 칸이 없으므로, 여기서 문자 기록 · 문자 템플릿을 읽지도 내리지도 않는 것을 고정한다.
 * 메일 기록과 문자 기록은 따로 읽어 따로 내린다.
 */

const mocks = vi.hoisted(() => ({
  getContactDetailById: vi.fn(),
  getContactColumnScheme: vi.fn(),
  getMailRecipientsForTarget: vi.fn(),
  listSmsHistoryForTarget: vi.fn(),
  getSmsTemplatesBySurvey: vi.fn(),
  listAssignmentOptions: vi.fn(),
  ContactDetailForm: vi.fn(() => null),
}));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@/features/operations/contacts/contact-detail-form', () => ({
  ContactDetailForm: mocks.ContactDetailForm,
}));
vi.mock('@/server/read-models/fieldwork-link-names', () => ({
  loadFieldworkLinkNames: async () => new Map(),
}));
vi.mock('@/server/mail/services/templates', () => ({ getMailTemplatesBySurvey: async () => [] }));
vi.mock('@/server/read-models/contacts', () => ({
  getContactColumnScheme: mocks.getContactColumnScheme,
  getContactDetailById: mocks.getContactDetailById,
  getContactResultCodes: async () => [],
  getEditableResponseIdForTarget: async () => null,
  getMailRecipientsForTarget: mocks.getMailRecipientsForTarget,
  getResponseEditLogs: async () => [],
}));
vi.mock('@/server/read-models/contact-assignment-options', () => ({
  listAssignmentOptions: mocks.listAssignmentOptions,
}));
vi.mock('@/server/read-models/contact-target-edit-logs', () => ({
  getContactTargetEditLogs: async () => [],
}));
vi.mock('@/server/sms/services/recipient-history', () => ({
  listSmsHistoryForTarget: mocks.listSmsHistoryForTarget,
}));
vi.mock('@/server/sms/services/templates', () => ({
  getSmsTemplatesBySurvey: mocks.getSmsTemplatesBySurvey,
}));

import type { SurveyCapability } from '@/shared/contracts/workspace';

import { ContactDetailScreen } from './contact-detail-screen';

const SURVEY = '11111111-1111-4111-8111-111111111111';
const CONTACT = '44444444-4444-4444-8444-444444444444';

const SCHEME = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: '업체명', label: '업체명', source: 'attrs.업체명', order: 0 },
    { key: '가 휴대폰', label: '대표자 휴대폰', source: 'pii.가 휴대폰', order: 1, piiType: 'mobile' },
    { key: '메일', label: '담당자 메일', source: 'pii.메일', order: 2, piiType: 'email' },
  ],
};

const SMS_ROW = {
  id: 'r-1',
  campaignId: 'c-1',
  kind: 'single',
  runNumber: 1_000_001,
  title: '가나상사 설문 안내',
  simulated: true,
  phoneMask: '010-****-0001',
  phoneColumnKey: '가 휴대폰',
  status: 'delivered',
  failureCategory: null,
  deliveryChannel: 'lms',
  errorReason: null,
  sentAt: new Date('2026-11-10T01:00:00Z'),
  deliveredAt: new Date('2026-11-10T01:00:05Z'),
  failedAt: null,
  createdAt: new Date('2026-11-10T00:59:58Z'),
};

const MAIL_ROW = { id: 'm-1', campaignTitle: '1차 메일', runNumber: 1, kind: 'bulk', status: 'sent' };

const SMS_TEMPLATE = {
  id: 't-1',
  name: '1차 안내',
  title: '{{업체명}} 설문 안내',
  body: '안내 본문',
  buttonLabel: '설문하러 가기',
  updatedAt: new Date('2026-11-01T00:00:00Z'),
};

function detail(pii: Record<string, { fieldType: string; plain: string; failed: boolean }>) {
  return {
    contact: {
      id: CONTACT,
      surveyId: SURVEY,
      resid: 7,
      attrs: { 업체명: '가나상사' },
      piiDecrypted: pii,
      memo: null,
      contactMethod: null,
      respondedAt: null,
      inviteToken: 'tok',
      inviteCode: 'code',
      responseId: null,
      groupValue: null,
      unsubscribedAt: null,
      assignmentId: null,
    },
    attempts: [],
  };
}

const WITH_MOBILE = { '가 휴대폰': { fieldType: 'mobile', plain: '010-0017-0001', failed: false } };

/** 연구원(참여자 열) — 메일 탭 쓰기 칸이 있다 */
const STAFF: ReadonlySet<SurveyCapability> = new Set([
  'contacts.view',
  'contacts.manage',
  'responses.view',
  'mail.view',
  'mail.send',
  'mail.sendSingle',
]);
/** 외주 실사 링크 열 — 단건 메일만 있다 */
const LINK: ReadonlySet<SurveyCapability> = new Set([
  'contacts.view',
  'contacts.editInfo',
  'responses.view',
  'mail.sendSingle',
]);

/** 본문이 조사 대상 상세 폼에 내린 props */
async function renderedFormProps(
  capabilities: ReadonlySet<SurveyCapability> = STAFF,
): Promise<Record<string, unknown>> {
  const tree = (await ContactDetailScreen({
    surveyId: SURVEY,
    contactId: CONTACT,
    basePath: `/surveys/${SURVEY}/operations`,
    capabilities,
    scope: 'real',
    share: { kind: 'all' },
    canProxyRespond: true,
    includeContactOwner: true,
  })) as ReactElement<{ children: ReactElement[] }>;
  const form = tree.props.children.find(
    (child) => (child as ReactElement).type === mocks.ContactDetailForm,
  ) as ReactElement<Record<string, unknown>> | undefined;
  if (!form) throw new Error('ContactDetailForm 을 찾지 못했다');
  return form.props;
}

describe('조사 대상 상세 — 문자 기록과 단건 문자 창', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getContactDetailById.mockResolvedValue(detail(WITH_MOBILE));
    mocks.getContactColumnScheme.mockResolvedValue(SCHEME);
    mocks.getMailRecipientsForTarget.mockResolvedValue([MAIL_ROW]);
    mocks.listSmsHistoryForTarget.mockResolvedValue([SMS_ROW]);
    mocks.getSmsTemplatesBySurvey.mockResolvedValue([SMS_TEMPLATE]);
    mocks.listAssignmentOptions.mockResolvedValue([]);
  });

  it('담당자에게는 문자 기록 · 열 이름 · 템플릿을 내린다 — 메일 기록과 다른 읽기 · 다른 prop 이다', async () => {
    const props = await renderedFormProps();

    expect(mocks.listSmsHistoryForTarget).toHaveBeenCalledWith(CONTACT, 'real');
    expect(mocks.getMailRecipientsForTarget).toHaveBeenCalledWith(CONTACT, 'real');
    expect(props['mailHistory']).toEqual([MAIL_ROW]);
    expect(props['sms']).toEqual({
      history: [SMS_ROW],
      // 개인정보 열의 열 키 → 열 이름(일반 명단 열은 없다)
      columnLabels: { '가 휴대폰': '대표자 휴대폰', 메일: '담당자 메일' },
      templates: [
        {
          id: 't-1',
          name: '1차 안내',
          title: '{{업체명}} 설문 안내',
          body: '안내 본문',
          buttonLabel: '설문하러 가기',
        },
      ],
      disabledReason: null,
    });
    // 문자 쪽 prop 에는 번호 평문이 없다
    expect(JSON.stringify(props['sms'])).not.toContain('0017');
  });

  it('메일 탭 쓰기 칸이 없는 주체(외주 링크)에게는 문자 기록 · 문자 템플릿을 읽지도 내리지도 않는다', async () => {
    const props = await renderedFormProps(LINK);

    expect(mocks.listSmsHistoryForTarget).not.toHaveBeenCalled();
    expect(mocks.getSmsTemplatesBySurvey).not.toHaveBeenCalled();
    expect(props).not.toHaveProperty('sms');
    // 메일 기록은 종전대로 내린다
    expect(props['mailHistory']).toEqual([MAIL_ROW]);
  });

  it('휴대폰 값이 없으면 「휴대폰 번호 정보가 없습니다」, 템플릿이 없으면 「문자 템플릿이 없습니다」로 창을 막는다', async () => {
    mocks.getContactDetailById.mockResolvedValue(
      detail({
        '가 휴대폰': { fieldType: 'mobile', plain: '  ', failed: false },
        메일: { fieldType: 'email', plain: 'a@example.com', failed: false },
      }),
    );
    expect((await renderedFormProps())['sms']).toMatchObject({
      disabledReason: '휴대폰 번호 정보가 없습니다',
    });

    mocks.getContactDetailById.mockResolvedValue(detail(WITH_MOBILE));
    mocks.getSmsTemplatesBySurvey.mockResolvedValue([]);
    expect((await renderedFormProps())['sms']).toMatchObject({
      disabledReason: '문자 템플릿이 없습니다',
      history: [SMS_ROW],
    });
  });
});
