import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { SurveyListItem } from '@/shared/contracts/survey-builder-io';
import type { PersonalTagItem } from '@/shared/contracts/workspace-io';

import { type CardTagging, SurveyCard } from './survey-card';

// 누른 자리 표시는 자리만 본다 — 동작은 link-pending-indicator.test 가 본다.
vi.mock('@/components/loading/link-pending-indicator', () => ({
  LinkPendingIndicator: () => <i data-testid="pending-slot" />,
}));

function item(over: Partial<SurveyListItem> = {}): SurveyListItem {
  return {
    id: 's-1',
    title: '고객 만족도 조사',
    description: null,
    slug: null,
    privateToken: null,
    responseCount: 20,
    completedResponseCount: 12,
    fieldworkCompletedCount: 0,
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    endDate: null,
    isPublic: true,
    status: 'published',
    lifecycle: 'running',
    teamId: 'team-1',
    teamName: '연구1본부 - 1팀',
    visibility: 'team',
    assignmentStatus: 'assigned',
    ownerUserId: 'u-1',
    ownerName: '홍길동',
    surveyGroupId: null,
    cardTitle: null,
    deletedAt: null,
    isParticipant: false,
    isFullParticipant: false,
    isLedParticipant: false,
    ...over,
  };
}

function renderCard(
  survey: SurveyListItem,
  favorite: { isFavorite: boolean; onFavoriteChange: (on: boolean) => void } = {
    isFavorite: false,
    onFavoriteChange: vi.fn(),
  },
  tagging: CardTagging = {
    myTagIds: [],
    tags: [],
    onToggle: vi.fn(),
    onCreate: vi.fn(),
    activeTagIds: [],
    onFilterByTag: vi.fn(),
  },
  groupPath: readonly string[] = [],
) {
  return render(
    <SurveyCard
      survey={survey}
      groupPath={groupPath}
      isFavorite={favorite.isFavorite}
      onFavoriteChange={favorite.onFavoriteChange}
      tagging={tagging}
      viewer={{
        scope: { kind: 'team', teamId: 'team-1' },
        currentUserId: 'u-1',
        isSuperadmin: false,
        leaderTeamIds: [],
      }}
      onDelete={vi.fn()}
      onDuplicate={vi.fn()}
      isDuplicating={false}
      groups={[]}
      onMoveToGroup={null}
    />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
      ),
    },
  );
}

/**
 * 카드의 종료 배지 (ADR-0030).
 *
 * 목록에는 상태 칩이 있지만 「전체」로 볼 때는 카드만 보고 끝난 조사를 알아봐야 한다.
 * 진행중·작성중에는 배지를 달지 않는다 — 대부분의 카드가 같은 배지를 달면 아무것도 말하지
 * 않게 되고, 눈에 띄어야 하는 것은 「이 설문은 더 이상 응답을 받지 않는다」 하나다.
 */
describe('SurveyCard — 종료 배지', () => {
  it('종료된 설문에는 종료 배지가 선다', () => {
    renderCard(item({ status: 'closed' }));
    expect(screen.getByText('종료')).toBeInTheDocument();
  });

  it('진행중·작성중 설문에는 종료 배지가 없다', () => {
    const { unmount } = renderCard(item({ status: 'published' }));
    expect(screen.queryByText('종료')).toBeNull();
    unmount();
    renderCard(item({ status: 'draft' }));
    expect(screen.queryByText('종료')).toBeNull();
  });
});

describe('SurveyCard — 카드 제목 (0140)', () => {
  it('카드 제목이 있으면 그것을 보이고 설문지 제목은 툴팁으로 둔다', () => {
    renderCard(item({ title: '응답자에게 보이는 긴 제목', cardTitle: '2026 1차' }));
    const heading = screen.getByText('2026 1차');
    expect(heading).toHaveAttribute('title', '설문지 제목: 응답자에게 보이는 긴 제목');
    expect(screen.queryByText('응답자에게 보이는 긴 제목')).toBeNull();
  });

  it('카드 제목이 없으면 설문지 제목을 보인다', () => {
    renderCard(item({ title: '고객 만족도 조사', cardTitle: null }));
    expect(screen.getByText('고객 만족도 조사')).toBeInTheDocument();
  });
});

/**
 * 응답수 줄 — 전체 응답 수를 보고 비어 있는 설문으로 오해하는 일이 잦아 온라인 응답 완료와
 * 실사 완료 처리 두 숫자만 보인다.
 */
describe('SurveyCard — 응답수 줄', () => {
  it('온라인 응답 완료와 실사 완료 처리 수를 보이고 전체 응답 수는 싣지 않는다', () => {
    renderCard(item({ responseCount: 20, completedResponseCount: 12, fieldworkCompletedCount: 3 }));
    expect(screen.getByText(/온라인 응답 완료 12건 · 실사 완료 처리 3건/)).toBeInTheDocument();
    expect(screen.queryByText(/전체 응답/)).toBeNull();
  });
});

/**
 * 카드의 별 (설문 즐겨찾기·태그 티켓 06) — 제목 줄 오른쪽(케밥 왼쪽)에 늘 보인다. 누르는 즉시
 * 바라는 상태를 올린다 — 낙관적 갱신·마지막 의도 전송은 목록 화면의 훅이 진다.
 */
describe('SurveyCard — 즐겨찾기 별', () => {
  it('꺼진 별은 「즐겨찾기 추가」 단추이고 누르면 켜기를 올린다', async () => {
    const onFavoriteChange = vi.fn();
    renderCard(item(), { isFavorite: false, onFavoriteChange });

    const star = screen.getByRole('button', { name: '즐겨찾기 추가' });
    expect(star).toHaveAttribute('aria-pressed', 'false');
    await userEvent.setup().click(star);
    expect(onFavoriteChange).toHaveBeenCalledWith(true);
  });

  it('켜진 별은 「즐겨찾기 해제」 단추이고 누르면 끄기를 올린다', async () => {
    const onFavoriteChange = vi.fn();
    renderCard(item(), { isFavorite: true, onFavoriteChange });

    const star = screen.getByRole('button', { name: '즐겨찾기 해제' });
    expect(star).toHaveAttribute('aria-pressed', 'true');
    await userEvent.setup().click(star);
    expect(onFavoriteChange).toHaveBeenCalledWith(false);
  });

  it('편집 권한이 없는 설문에도 별이 선다', () => {
    // 동료 소유 + 참여자 아님 — 수정 버튼은 잠기지만 별은 볼 수 있으면 켤 수 있다.
    renderCard(item({ ownerUserId: 'u-2', visibility: 'invite_only', isParticipant: true }));
    expect(screen.getByRole('button', { name: '즐겨찾기 추가' })).toBeEnabled();
  });
});

/**
 * 카드의 태그 줄 (설문 즐겨찾기·태그 티켓 07, 시안 F6 ①) — 응답 수 줄 아래, 최대 2개 + 「+N」.
 * 태그가 없으면 줄이 없고 마우스를 올리면 「+ 태그」가 보인다. 줄·「+ 태그」·케밥 「태그」가 같은
 * 태그 창을 연다.
 */
describe('SurveyCard — 내 태그 줄', () => {
  const tags: PersonalTagItem[] = [
    { id: 'a', name: 'A사', color: 'blue', linkCount: 1 },
    { id: 'b', name: '2026', color: 'red', linkCount: 1 },
    { id: 'c', name: '실태조사', color: 'green', linkCount: 1 },
  ];
  const tagging = (myTagIds: string[], activeTagIds: string[] = []): CardTagging => ({
    myTagIds,
    tags,
    onToggle: vi.fn(),
    onCreate: vi.fn(),
    activeTagIds,
    onFilterByTag: vi.fn(),
  });

  it('붙인 순서대로 2개와 「+N」을 보인다 — 「+N」은 태그 창을 여는 단추다', () => {
    renderCard(item(), undefined, tagging(['c', 'a', 'b']));
    const row = screen.getByRole('group', { name: '내 태그' });
    expect(row).toHaveTextContent('실태조사');
    expect(row).toHaveTextContent('A사');
    expect(row).not.toHaveTextContent('2026');
    expect(screen.getByRole('button', { name: '태그 편집' })).toHaveTextContent('+1');
  });

  /** 검색 칩과 맞물리기 (티켓 09, 시안 F8-c) — 왜 이 카드가 보이는지 바로 보이게. */
  it('걸린 검색 칩과 같은 태그는 맨 앞에 서고 누를 단추가 아니다', () => {
    renderCard(item(), undefined, tagging(['c', 'a', 'b'], ['b']));
    const row = screen.getByRole('group', { name: '내 태그' });
    expect(row.textContent).toMatch(/^2026실태조사/);
    expect(screen.queryByRole('button', { name: '2026 태그로 거르기' })).toBeNull();
    expect(screen.getByRole('button', { name: '실태조사 태그로 거르기' })).toBeInTheDocument();
  });

  it('다른 태그를 누르면 그 태그를 검색 칩으로 더한다 — 태그 창은 열리지 않는다', async () => {
    const props = tagging(['c', 'a'], []);
    renderCard(item(), undefined, props);
    await userEvent.setup().click(screen.getByRole('button', { name: 'A사 태그로 거르기' }));
    expect(props.onFilterByTag).toHaveBeenCalledExactlyOnceWith('a');
    expect(screen.queryByRole('listbox', { name: '내 태그' })).toBeNull();
  });

  it('태그가 없으면 태그는 없고 「+ 태그」 단추만 있다', () => {
    renderCard(item(), undefined, tagging([]));
    expect(screen.queryByRole('button', { name: '태그 편집' })).toBeNull();
    expect(screen.getByRole('button', { name: '태그 추가' })).toBeInTheDocument();
  });

  it('태그가 없어도 태그 줄 자리는 남고 「+ 태그」는 그 줄에 선다 — 응답 수 줄 폭을 먹지 않는다', () => {
    renderCard(item(), undefined, tagging([]));
    const add = screen.getByRole('button', { name: '태그 추가' });
    // 같은 줄 카드끼리 뼈대가 같아야 태그 있는 이웃 옆에서 가운데가 비어 보이지 않는다.
    expect(add.parentElement).toHaveClass('h-7');
    const responseLine = screen.getByText(/온라인 응답 완료/);
    expect(responseLine).toHaveClass('truncate');
    expect(responseLine.contains(add)).toBe(false);
    expect(add.parentElement?.contains(responseLine)).toBe(false);
  });

  it('태그 줄을 누르면 태그 창이 열리고, 목록에서 누르면 그 설문에 붙이기를 올린다', async () => {
    const props = tagging(['a']);
    renderCard(item(), undefined, props);
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '태그 편집' }));
    const list = await screen.findByRole('listbox', { name: '내 태그' });
    expect(list).toBeInTheDocument();

    await user.click(screen.getByRole('option', { name: '2026' }));
    expect(props.onToggle).toHaveBeenCalledWith('b', true);
    // 창은 닫히지 않는다.
    expect(screen.getByRole('listbox', { name: '내 태그' })).toBeInTheDocument();
  });

  it('「+ 태그」와 케밥 「태그」도 같은 창을 연다', async () => {
    const user = userEvent.setup();
    const { unmount } = renderCard(item(), undefined, tagging([]));
    await user.click(screen.getByRole('button', { name: '태그 추가' }));
    expect(await screen.findByRole('listbox', { name: '내 태그' })).toBeInTheDocument();
    unmount();

    renderCard(item(), undefined, tagging(['a']));
    await user.click(screen.getByRole('button', { name: '더보기' }));
    await user.click(await screen.findByRole('menuitem', { name: '태그' }));
    expect(await screen.findByRole('listbox', { name: '내 태그' })).toBeInTheDocument();
  });
});

/**
 * 하위 그룹 경로 줄 (설문 그룹 3단계 중첩 티켓 08).
 *
 * 그룹 화면의 검색은 그 그룹 아래 전체에서 찾는다 — 카드가 어느 하위 그룹의 설문인지 적지 않으면
 * 찾은 설문이 어디 있는지 알 수 없다. 그 그룹에 직접 담긴 설문과 그 밖의 목록에는 줄이 없다.
 */
describe('SurveyCard — 하위 그룹 경로 줄', () => {
  it('경로가 있으면 한 줄로 적는다 — 무슨 줄인지는 보이지 않는 글자로 앞에 붙는다', () => {
    renderCard(item(), undefined, undefined, ['2026', '상반기']);
    // 긴 이름은 한 줄에서 잘리므로 전체 경로를 툴팁으로 남긴다.
    const line = screen.getByTitle('2026 › 상반기');
    expect(line).toHaveTextContent(/^담긴 하위 그룹: 2026 › 상반기$/);
    // 문단에 붙인 aria-label 은 읽히지 않는다 — 맥락은 글자여야 한다(화면에는 보이지 않는다).
    expect(line).not.toHaveAttribute('aria-label');
    expect(screen.getByText('담긴 하위 그룹:')).toHaveClass('sr-only');
  });

  it('한 단계 아래면 그 그룹 이름만 적는다', () => {
    renderCard(item(), undefined, undefined, ['2025']);
    expect(screen.getByTitle('2025')).toHaveTextContent(/^담긴 하위 그룹: 2025$/);
  });

  it('경로가 비었으면 줄이 없다 — 직접 담긴 설문과 그 밖의 목록', () => {
    renderCard(item(), undefined, undefined, []);
    expect(screen.queryByText(/담긴 하위 그룹/)).toBeNull();
  });
});

describe('SurveyCard — 누른 자리 표시 (화면 사이 이동 로딩 티켓 02)', () => {
  it('갈 곳이 있는 동작 버튼(수정·현황 등)마다 표시 자리가 붙고, 비활성 버튼에는 없다', () => {
    renderCard(item());
    const links = screen.getAllByRole('link').filter((a) => a.querySelector('[data-testid="pending-slot"]'));
    const hrefs = links.map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/surveys/s-1/edit');
    expect(hrefs.some((h) => h?.startsWith('/surveys/s-1/operations'))).toBe(true);
    for (const disabled of document.querySelectorAll('[aria-disabled]')) {
      expect(disabled.querySelector('[data-testid="pending-slot"]')).toBeNull();
    }
  });
});
