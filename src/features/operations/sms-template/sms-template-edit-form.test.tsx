import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createMock, updateMock, replaceMock, refreshMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  updateMock: vi.fn(),
  replaceMock: vi.fn(),
  refreshMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, refresh: refreshMock, back: vi.fn() }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { sms: { templates: { create: createMock, update: updateMock } } },
}));

import { SmsTemplateEditForm } from './sms-template-edit-form';

const LINK = 'https://survey.example.kr/i/0000000000';
const SAMPLE = {
  attrs: { 업체명: '', DQ2: '메가상사', 담당자: '김담당' },
  inviteUrl: 'https://survey.example.kr/i/AbCdEfGhIj',
  resid: 7,
};
const CATALOG = [
  { key: '업체명', label: '업체명', category: 'attrs' as const },
  { key: 'DQ2', label: '회사 이름', category: 'attrs' as const },
];

function renderForm(props: Partial<Parameters<typeof SmsTemplateEditForm>[0]> = {}) {
  return render(
    <SmsTemplateEditForm
      surveyId="sv-1"
      catalog={CATALOG}
      sample={SAMPLE}
      linkPlaceholder={LINK}
      {...props}
    />,
  );
}

const field = (label: string) => screen.getByLabelText(label, { exact: false });
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const saveButton = () => screen.getByRole('button', { name: '저장' });
/**
 * 오른쪽 칸의 미리보기 — 창(좁은 화면)이 닫혀 있으면 이것 하나뿐이다. 칸을 가리는 것은 CSS(lg 미만 hidden)라
 * jsdom 에서는 늘 문서에 있다.
 */
const preview = () => screen.getByRole('region', { name: '미리보기' });

describe('SmsTemplateEditForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom 에는 scrollIntoView 가 없다 — 명단 값 목록(cmdk)이 열릴 때 부른다.
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('버튼 이름 기본값은 「설문하러 가기」이고 발신 기관명 안내 상자는 없다', () => {
    renderForm();
    expect((field('버튼 이름') as HTMLInputElement).value).toBe('설문하러 가기');
    // 2026-12-07 사용자 — 본문 아래 안내 상자를 뺐다
    expect(screen.queryByText(/발신 기관명/)).toBeNull();
  });

  it('제목 · 최종 본문의 바이트 수와 한도를 보인다', () => {
    renderForm();
    type('제목', '설문 안내');
    type('본문', '가나다');
    expect(screen.getByText('9 / 40byte')).toBeTruthy();
    // 본문 6byte + 고정 줄(빈 줄 둘 · 「설문하러 가기」 줄 + 링크 줄 · 수신거부 문구)
    const fixed = 2 + (13 + 1 + LINK.length) + 2 + 25;
    expect(screen.getByText(`${6 + fixed} / 2,000byte`)).toBeTruthy();
  });

  it('제목이 40byte 를 넘으면 글자로 알리고 저장이 막힌다', () => {
    renderForm();
    type('템플릿 이름', '1차 안내');
    type('본문', '본문');
    type('제목', `${'가'.repeat(20)}a`);
    expect(screen.getByText('제목이 40byte 를 넘습니다 (지금 41byte).')).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('제목 칸에 테스트 회차의 [TEST] 머리 안내가 없다 — 34~40byte 제목도 경고 없이 저장된다', () => {
    renderForm();
    expect(screen.queryByText(/\[TEST\]/)).toBeNull();
    type('템플릿 이름', '1차 안내');
    type('본문', '본문');
    type('제목', '가'.repeat(20)); // 40byte — 실제 · 테스트 회차 모두 한도 안
    expect(screen.queryByText(/테스트 회차/)).toBeNull();
    expect(screen.queryByText(/40byte 를 넘습니다/)).toBeNull();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it('최종 본문이 2,000byte 를 넘으면 글자로 알리고 저장이 막힌다', () => {
    renderForm();
    type('템플릿 이름', '1차 안내');
    type('제목', '안내');
    type('본문', '가'.repeat(1000));
    expect(screen.getByText(/본문이 2,000byte 를 넘습니다/)).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('이모지를 넣으면 어느 글자인지 알리고 저장이 막힌다', () => {
    renderForm();
    type('템플릿 이름', '1차 안내');
    type('제목', '안내');
    type('본문', '감사합니다 😀');
    expect(screen.getByText('본문에 문자로 보낼 수 없는 글자가 있습니다: 😀')).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('링크 토큰을 넣으면 저장이 막힌다', () => {
    renderForm();
    type('템플릿 이름', '1차 안내');
    type('제목', '안내');
    type('본문', '여기로 {{invite_link}}');
    expect(screen.getByText(/링크 토큰\(\{\{invite_link\}\}\)을 쓸 수 없습니다/)).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('넓은 화면은 오른쪽 칸에 미리보기를 늘 띄우고, 좁은 화면만 바닥 줄 「미리보기」 버튼이 창으로 연다', () => {
    renderForm();
    // 오른쪽 칸 — 누르지 않아도 있고, 좁은 화면에서만 숨는다
    const side = preview();
    expect(side.parentElement?.className).toMatch(/\bhidden\b/);
    expect(side.parentElement?.className).toMatch(/\blg:block\b/);
    expect(screen.queryByRole('dialog')).toBeNull();

    // 버튼은 좁은 화면에만 — 누르면 같은 미리보기가 창으로 열린다
    const button = screen.getByRole('button', { name: '미리보기' });
    expect(button.className).toMatch(/\blg:hidden\b/);
    fireEvent.click(button);
    expect(within(screen.getByRole('dialog')).getByRole('region', { name: '미리보기' })).toBeTruthy();
    // 두 패널이 함께 서도 머리글 id 가 겹치지 않는다(창이 열리면 뒤 칸은 보조기기에서 가려지므로 hidden 까지 센다)
    const ids = screen
      .getAllByRole('region', { name: '미리보기', hidden: true })
      .map((r) => r.getAttribute('aria-labelledby'));
    expect(new Set(ids).size).toBe(2);
  });

  it('미리보기는 명단 토큰을 샘플 대상 값으로 바꾸고 링크 줄 · 수신거부 문구를 붙인다', () => {
    renderForm();
    type('제목', '{{업체명 || DQ2}} 설문 안내');
    type('본문', '{{담당자}}님, 안녕하세요.');
    const region = preview();
    expect(within(region).getByTestId('sms-preview-title').textContent).toBe('메가상사 설문 안내');
    expect(within(region).getByTestId('sms-preview-body').textContent).toBe(
      `김담당님, 안녕하세요.\n\n설문하러 가기\n${SAMPLE.inviteUrl}\n\n무료수신거부 080-500-4233`,
    );
    expect(within(region).getByText(/resid #7/)).toBeTruthy();
  });

  it('미리보기는 평문으로 그린다 — 태그를 요소로 만들지 않는다', () => {
    renderForm({ sample: { ...SAMPLE, attrs: { 담당자: '<img src=x onerror=alert(1)>' } } });
    type('본문', '<b>굵게</b> {{담당자}}');
    const body = within(preview()).getByTestId('sms-preview-body');
    expect(body.textContent).toContain('<b>굵게</b> <img src=x onerror=alert(1)>');
    expect(body.querySelector('b')).toBeNull();
    expect(body.querySelector('img')).toBeNull();
  });

  it('샘플 대상이 없으면 토큰이 그대로 보이고 그 사실을 알린다', () => {
    renderForm({ sample: null });
    type('본문', '{{업체명}}님');
    expect(within(preview()).getByText('{{업체명}}')).toBeTruthy();
    expect(within(preview()).getByText(/조사 대상이 없어/)).toBeTruthy();
  });

  it('새 템플릿을 저장하면 만들기를 부르고 편집 주소로 옮긴다', async () => {
    createMock.mockResolvedValue({
      id: 'tpl-1',
      name: '1차 안내',
      title: '안내',
      body: '본문',
      buttonLabel: '설문하러 가기',
    });
    renderForm();
    type('템플릿 이름', '1차 안내');
    type('제목', '안내');
    type('본문', '본문');
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledWith(
        '/surveys/sv-1/operations/sms/templates/tpl-1/edit',
      ),
    );
    expect(createMock).toHaveBeenCalledWith({
      surveyId: 'sv-1',
      input: { name: '1차 안내', title: '안내', body: '본문', buttonLabel: '설문하러 가기' },
    });
  });

  it('있던 템플릿을 저장하면 고치기를 부르고 「저장됨」을 보인다', async () => {
    const template = {
      id: 'tpl-1',
      name: '1차 안내',
      title: '안내',
      body: '본문',
      buttonLabel: '참여하기',
      updatedAt: new Date('2026-11-10T00:00:00Z'),
    };
    updateMock.mockResolvedValue({ ...template, body: '고친 본문' });
    renderForm({ template });
    expect((field('버튼 이름') as HTMLInputElement).value).toBe('참여하기');
    type('본문', '고친 본문');
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByText('저장됨')).toBeTruthy());
    expect(updateMock).toHaveBeenCalledWith({
      surveyId: 'sv-1',
      templateId: 'tpl-1',
      input: { name: '1차 안내', title: '안내', body: '고친 본문', buttonLabel: '참여하기' },
    });
    expect(refreshMock).toHaveBeenCalled();
  });

  it('저장 응답을 기다리는 동안 더 친 글자는 응답이 와도 지워지지 않는다', async () => {
    const template = {
      id: 'tpl-1',
      name: '1차 안내',
      title: '안내',
      body: '본문',
      buttonLabel: '참여하기',
      updatedAt: new Date('2026-11-10T00:00:00Z'),
    };
    let resolveUpdate: (value: unknown) => void = () => {};
    updateMock.mockReturnValue(new Promise((resolve) => (resolveUpdate = resolve)));
    renderForm({ template });

    type('본문', '본문 A');
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    // 응답이 오기 전에 담당자가 문구를 더 고친다
    type('본문', '본문 A 에 한 줄 더');
    resolveUpdate({ ...template, body: '본문 A' });

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect((field('본문') as HTMLTextAreaElement).value).toBe('본문 A 에 한 줄 더');
  });

  it('저장이 실패하면 서버 문구를 보이고 입력은 그대로 남는다', async () => {
    createMock.mockRejectedValue(new Error('본문에 문자로 보낼 수 없는 글자가 있습니다: ®'));
    renderForm();
    type('템플릿 이름', '1차 안내');
    type('제목', '안내');
    type('본문', '본문');
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByText('본문에 문자로 보낼 수 없는 글자가 있습니다: ®')).toBeTruthy(),
    );
    expect((field('본문') as HTMLTextAreaElement).value).toBe('본문');
  });

  it('명단 값 넣기는 고른 키를 본문 커서 자리에 토큰으로 넣는다', async () => {
    renderForm();
    type('본문', '님께');
    const body = field('본문') as HTMLTextAreaElement;
    body.setSelectionRange(0, 0);
    const user = userEvent.setup();
    // 메뉴는 공식 Combobox 다 — 트리거의 역할이 combobox 이고, 누른 다음 틱에 열린다.
    await user.click(screen.getByRole('combobox', { name: /명단 값 넣기/ }));
    await user.click(await screen.findByRole('option', { name: /\{\{DQ2\}\}/ }));
    expect(body.value).toBe('{{DQ2}}님께');
  });
});
