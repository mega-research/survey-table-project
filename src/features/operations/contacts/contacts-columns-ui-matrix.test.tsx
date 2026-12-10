import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => '/surveys/sv-1/operations/contacts',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: {
    contacts: {
      attrValues: {
        list: vi.fn(async ({ attrsKey }: { attrsKey: string }) =>
          attrsKey === '지역'
            ? { values: ['부산', '서울'], truncated: false, hasEmpty: true }
            : { values: [], truncated: true, hasEmpty: false },
        ),
        nonNumericCount: vi.fn(async () => 0),
      },
    },
  },
}));

import { ContactsTable } from '@/features/operations/contacts/contacts-table';
import { ValueWidget } from '@/features/operations/contacts/value-widget';
import type { ContactColumnScheme, ContactResultCode } from '@/shared/contracts/contacts';
import type { ContactAssignmentOption } from '@/shared/contracts/contacts-io';

const SEP = '\u001f';

/**
 * 조사 대상 열 대조 표 — 화면 쪽. 열 종류마다 표가 깔때기 · 정렬 버튼을 붙이는가, 깔때기를 열면 무엇이
 * 보이는가(체크박스 선택지와 그 순서 / 글자 칸), 조건 줄 값 위젯이 처음 무엇을 보이는가.
 * 기대는 이 파일이 손으로 적는다 — 구현 상수를 다시 읽지 않는다.
 */

const RESULT_CODES: ContactResultCode[] = [
  { code: '01', label: '01.응답 완료', status: 'positive' },
  { code: '02', label: '02.부재', status: 'neutral' },
] as ContactResultCode[];
const OWNERS: ContactAssignmentOption[] = [
  { id: '11111111-1111-4111-8111-111111111111', name: '10차', order: 1 },
];

const SCHEME: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
    { key: '지역', label: '지역', source: 'attrs.지역', order: 2 },
    { key: '업체명', label: '업체명', source: 'attrs.업체명', order: 3 },
    { key: '이메일', label: '이메일', source: 'pii.이메일', order: 4, piiType: 'email' },
    { key: 'contact_result', label: '컨택결과', source: 'system.contact_result', order: 5 },
    { key: 'email_count', label: '메일', source: 'system.email_count', order: 6 },
    { key: 'link_click', label: '링크 클릭', source: 'system.link_click', order: 7 },
    { key: 'web', label: 'web', source: 'system.web', order: 8 },
    { key: 'contact_owner', label: '컨택원', source: 'system.contact_owner', order: 9 },
    { key: 'sms_status', label: '문자', source: 'system.sms_status', order: 10 },
  ],
};

const SMS_LABELS = ['보낸 적 없음', '발송 중', '받음', '실패', '건너뜀', '수신거부'];

const MAIL_LABELS = ['열람', '전달 완료', '발송됨', '전송중', '대기', '수신거부', '반송', '신고', '실패', '— (없음)'];

type HeaderFilter = { checkboxes: string[] } | { text: true } | null;

/** 열 라벨 → 깔때기를 열면 보이는 것. null 이면 깔때기 없음. */
const HEADER_FILTERS: Record<string, HeaderFilter> = {
  시스템ID: null,
  지역: { checkboxes: ['부산', '서울', '— (없음)'] },
  업체명: { text: true },
  이메일: { text: true },
  컨택결과: { checkboxes: ['01.응답 완료', '02.부재', '— (없음)'] },
  메일: { checkboxes: MAIL_LABELS },
  '링크 클릭': { checkboxes: ['있음', '없음', '— (발송 이력 없음)'] },
  web: {
    checkboxes: ['응답 완료', '진행 중', '이탈', '자격 미달', '쿼터마감', '불량', '미응답'],
  },
  컨택원: { checkboxes: ['10차', '— (없음)'] },
  문자: { checkboxes: SMS_LABELS },
};

/** 정렬 버튼이 서는 열과 그 정렬 키(주소의 sort). */
const SORT_KEYS: Record<string, string> = {
  시스템ID: 'resid',
  지역: 'attrs.지역',
  업체명: 'attrs.업체명',
  메일: 'mailStatus',
  web: 'webActivity',
  컨택원: 'owner',
  문자: 'smsStatus',
};

function renderTable() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ContactsTable
        rows={[]}
        total={0}
        page={1}
        pageSize={20}
        scheme={SCHEME}
        // 어느 열도 활성 정렬이 아니게 — 정렬 버튼을 누르면 그 열의 정렬 키가 주소에 실린다.
        sort="createdAt"
        dir="asc"
        surveyId="00000000-0000-4000-8000-000000000001"
        resultCodeOptions={RESULT_CODES}
        assignmentOptions={OWNERS}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false) as never;
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

describe('조사 대상 열 대조 표 — 표 머리', () => {
  it('표가 스킴의 열 전부를 덮는다', () => {
    expect(Object.keys(HEADER_FILTERS).sort()).toEqual(SCHEME.columns.map((c) => c.label).sort());
  });

  it.each(Object.entries(HEADER_FILTERS))('%s — 깔때기', async (label, expected) => {
    const user = userEvent.setup();
    renderTable();
    const trigger = screen.queryByRole('button', { name: `${label} 필터` });
    if (expected === null) {
      expect(trigger).toBeNull();
      return;
    }
    expect(trigger).not.toBeNull();
    await user.click(trigger!);
    const dialog = await screen.findByText(`${label} 필터`, { selector: 'div' });
    const panel = dialog.parentElement!;
    if ('text' in expected) {
      await waitFor(() => expect(within(panel).getByRole('textbox')).toBeInTheDocument());
      return;
    }
    await waitFor(() =>
      expect(
        within(panel)
          .getAllByRole('checkbox')
          .map((c) => c.getAttribute('aria-label')),
      ).toEqual(expected.checkboxes),
    );
  });

  it('정렬 버튼이 서는 열과 정렬 키', async () => {
    const user = userEvent.setup();
    renderTable();
    const keys: Record<string, string> = {};
    for (const th of screen.getAllByRole('columnheader')) {
      const sortButton = within(th)
        .queryAllByRole('button')
        .find((b) => !b.getAttribute('aria-label'));
      if (!sortButton) continue;
      pushMock.mockClear();
      await user.click(sortButton);
      const url = String(pushMock.mock.calls.at(-1)?.[0] ?? '');
      const label = (th.textContent ?? '').replace(/[▲▼]/g, '').trim();
      keys[label] = new URLSearchParams(url.split('?')[1] ?? '').get('sort') ?? '';
    }
    expect(keys).toEqual(SORT_KEYS);
  });
});

/**
 * 조건 줄에서 열을 고른 직후 위젯이 보이는 것 — 조건 줄이 넣는 고른 직후 값(서버 대조 표가 손으로 적은 값)으로 그린다.
 * 선택 상자 열은 그 값의 글자, 입력 열은 입력 칸.
 */
const VALUE_WIDGETS: Record<string, { value: string; select: string } | { input: true }> = {
  'system.resid': { input: true },
  'attrs.지역': { input: true },
  'pii.이메일': { input: true },
  'system.contact_result': { value: '', select: '결과코드 선택' },
  'system.email_count': { value: 'delivered', select: '전달 완료' },
  'system.link_click': { value: 'not_clicked', select: '없음' },
  'system.web': { value: 'completed', select: '응답 완료' },
  'system.contact_owner': { value: '', select: '컨택원 선택' },
  'system.sms_status': { value: 'failed', select: '실패' },
};

/**
 * 값이 빈 선택 상자 열 — 값 목록에서 마지막 체크를 풀면 조건이 빠진다. 그때 기본값 글자를 보이면 화면에는 골라진
 * 것처럼 보이는데 조건은 없다(Codex 2차) — 자리표시자를 보인다.
 */
const EMPTY_SELECT_PLACEHOLDERS: Record<string, string> = {
  'system.contact_result': '결과코드 선택',
  'system.email_count': '메일 상태 선택',
  'system.link_click': '링크 클릭 선택',
  'system.web': '응답 상태 선택',
  'system.contact_owner': '컨택원 선택',
  'system.sms_status': '문자 상태 선택',
};

/** 값 위젯의 선택 상자를 열면 나오는 선택지(순서까지). */
const VALUE_WIDGET_OPTIONS: Record<string, string[]> = {
  'system.contact_result': ['01.응답 완료', '02.부재', '— (없음)'],
  'system.email_count': MAIL_LABELS,
  'system.link_click': ['있음', '없음', '— (발송 이력 없음)'],
  'system.web': ['응답 완료', '진행 중', '이탈', '자격 미달', '쿼터마감', '불량', '미응답'],
  'system.contact_owner': ['10차', '— (없음)'],
  'system.sms_status': SMS_LABELS,
};

function renderWidget(source: string, value = '') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ValueWidget
        source={source}
        value={value}
        onChange={() => {}}
        resultCodeOptions={RESULT_CODES}
        assignmentOptions={OWNERS}
        surveyId="00000000-0000-4000-8000-000000000001"
      />
    </QueryClientProvider>,
  );
}

describe('조사 대상 열 대조 표 — 조건 줄 값 위젯', () => {
  it.each(Object.entries(VALUE_WIDGETS))('%s — 고른 직후', (source, expected) => {
    renderWidget(source, 'input' in expected ? '' : expected.value);
    if ('input' in expected) {
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(screen.getByRole('textbox')).toBeInTheDocument();
      return;
    }
    expect(screen.getByRole('combobox')).toHaveTextContent(expected.select);
  });

  it.each(Object.entries(EMPTY_SELECT_PLACEHOLDERS))('%s — 값이 비면 자리표시자', (source, text) => {
    renderWidget(source, '');
    expect(screen.getByRole('combobox')).toHaveTextContent(text);
  });

  it.each(Object.entries(VALUE_WIDGET_OPTIONS))('%s — 선택지', async (source, options) => {
    const user = userEvent.setup();
    renderWidget(source);
    await user.click(screen.getByRole('combobox'));
    const listed = (await screen.findAllByRole('option')).map((o) => o.textContent?.trim());
    expect(listed).toEqual(options);
  });

  it('레거시 web 값은 그 의미의 글자로 보인다', () => {
    renderWidget('system.web', 'false');
    expect(screen.getByRole('combobox')).toHaveTextContent('미완료 · 구필터');
  });

  it.each<[string, string[], string[]]>([
    ['system.contact_owner', ['11111111-1111-4111-8111-111111111111', '__none__'], ['10차', '— (없음)']],
    ['system.contact_result', ['02', '01'], ['02.부재', '01.응답 완료']],
    ['system.web', ['false', 'drop'], ['미완료 · 구필터 — 진행중·이탈 포함', '이탈']],
    ['system.link_click', ['clicked'], ['있음']],
    ['attrs.지역', ['서울', '__not_none__'], ['서울', '— 제외하고 보기']],
  ])('%s — 여러 값 칩 글자', (source, values, labels) => {
    renderWidget(source, `${SEP}${values.join(SEP)}${SEP}`);
    expect(
      screen.getAllByRole('button').map((b) => b.getAttribute('aria-label')?.replace(/ 빼기$/, '')),
    ).toEqual(labels);
  });

  it('코드가 겹친 결과코드 어휘는 칩에 첫 글자를 쓴다', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ValueWidget
          source="system.contact_result"
          value={`${SEP}01${SEP}`}
          onChange={() => {}}
          resultCodeOptions={
            [
              { code: '01', label: '01.먼저', status: 'positive' },
              { code: '01', label: '01.나중', status: 'positive' },
            ] as ContactResultCode[]
          }
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('01.먼저 빼기');
  });
});
