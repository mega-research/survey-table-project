'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';

import { ORPCError } from '@orpc/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Folder, FolderPlus, ListPlus, Plus } from 'lucide-react';
import { toast } from 'sonner';

import { SkeletonFrame } from '@/components/loading/skeleton-frame';
import { ListPagination } from '@/components/ui/list-pagination';
import { LOGIN_PATH } from '@/lib/auth/protected-paths';
import { cn } from '@/lib/utils';
import {
  INITIAL_ADVANCED_FILTERS,
  INITIAL_SURVEY_LIST_PAGE_QUERY,
  SURVEY_LIST_PAGE_SIZE,
  type SurveyListPageQuery,
  type SurveyListWhose,
} from '@/shared/contracts/survey-builder-io';
import type { PersonalTagItem } from '@/shared/contracts/workspace-io';
import {
  ShallowLink,
  pushShallowUrl,
  replaceShallowUrl,
} from '@/shared/lib/shallow-navigation';
import { surveyListPageQueryOptions, surveyListScopeParam } from '@/shared/lib/survey-list-queries';
import { useWorkScopeOptional } from '@/shared/lib/work-scope-context';
import { internalOperationsPaths } from '@/utils/operations-paths';

import {
  personalTagKeys,
  useCreatePersonalTag,
  useMyPersonalTags,
  useRecordTagFilter,
  useSaveSurveyListWhose,
  useSetFavorite,
  useSetTagLink,
} from '../queries/use-personal-marks';
import { useMoveSurveyToGroup, useSurveyGroups } from '../queries/use-survey-groups';
import { useDeleteSurvey, useDuplicateSurvey, useRestoreSurvey } from '../queries/use-surveys';
import { AdvancedSearchPanel } from './advanced-search-panel';
import { CreateTeamPickDialog } from './create-team-pick-dialog';
import { DeletedSurveyCard } from './deleted-survey-card';
import {
  EmptyDeletedState,
  EmptyGroupState,
  MineEmptyState,
  NoResultsEmptyState,
  NoSurveysEmptyState,
  NoTeamEmptyState,
} from './empty-states';
import { GroupCollectModal } from './groups/group-collect-modal';
import { GroupDeleteDialog } from './groups/group-delete-dialog';
import { resolveGroupFallbackHref } from './groups/group-delete-plan';
import { GroupManageModal } from './groups/group-manage-modal';
import { GroupNameDialog, type GroupNameDialogTarget } from './groups/group-name-dialog';
import { GroupRelocateDialog } from './groups/group-relocate-dialog';
import { type GroupScreenSubgroup, resolveGroupScreen } from './groups/group-screen';
import { GroupViewFooterNote, GroupViewHeader } from './groups/group-view-header';
import {
  GroupScreenSectionTitle,
  NoDirectSurveysNote,
  SubgroupSection,
} from './groups/subgroup-section';
import { ListToolbar } from './list-toolbar';
import { keepPreviousListPage, placeholderIsOtherView } from './list-view-switch';
import { keepKnownTagIds } from './personal-tags';
import { SurveyCard } from './survey-card';
import { SurveyCardGridSkeleton, SurveyListBodyBlocks } from './survey-list-skeleton';
import {
  addTagFilter,
  applyTrashAccess,
  changeSurveyListQuery,
  clearNarrowingFilters,
  clearSearchBox,
  hasNarrowingFilters,
  parseSurveyListQuery,
  pickTagSuggestion,
  removeTagFilter,
  surveyListHref,
} from './survey-list-url';

/**
 * 설문 목록 (.pen FLOW 6, 역할 모델 v2 티켓 08 · 시안 F8-a) — 목록 상태 세그먼트 · 검색 · 정렬 · 상세 검색 ·
 * 페이지네이션 · 카드 그리드.
 *
 * 작업 범위는 사이드바(AdminShell)가 컨텍스트로 내려준다. **쿼리 키에 범위가 들어가므로**
 * 팀을 바꾸면 키가 갈려 이전 팀의 캐시를 재사용하지 않고, 팀 미배치(none)는 조회 자체를
 * 하지 않는다(FLOW 9-1). 컨텍스트가 없는 트리(셸 밖)에서는 범위 미지정으로 조회한다 —
 * 서버가 쿠키·멤버십으로 해석한다.
 */
export function SurveyListView() {
  const workScope = useWorkScopeOptional();
  const contextScope = workScope?.scope ?? null;

  // 화면이 지목하는 범위 문자열 — 컨텍스트의 해석된 범위에서 출발한다. 첫 렌더부터 실제
  // 범위가 키에 들어가야 "범위 미지정" 키 하나에 여러 팀의 응답이 겹쳐 쓰이지 않는다.
  // 서버 페이지가 미리 채운 목록도 같은 함수로 키를 만든다 — 여기서 따로 접으면 그 목록이 쓰이지 않는다.
  const requestedScope = surveyListScopeParam(contextScope);
  const isUnassigned = contextScope?.kind === 'none';

  // 휴지통은 슈퍼어드민의 시스템 전체 보기에만 있다(티켓 17). 범위를 바꾸면 주소의 조건도
  // 되돌리지만 그건 effect 라 한 렌더 늦는다 — 그 한 번의 요청이 FORBIDDEN 으로 떨어져 에러
  // 배너가 번쩍이므로 조회 조건 자체를 여기서 좁힌다.
  const canSeeDeleted = (workScope?.isSuperadmin ?? false) && contextScope?.kind === 'system';

  // 조건의 정본은 주소다(티켓 03) — 새로고침·뒤로 가기·링크 공유에서 살아 있어야 하고, 서버
  // 페이지네이션에서는 조건이 곧 조회 키다. 그룹 화면(`?group=`)·팀 좁힘(`?team=`)도 같은 주소에 있다.
  const searchParams = useSearchParams();
  const parsedQuery = useMemo(() => parseSurveyListQuery(searchParams), [searchParams]);

  // 내 태그 — 작업 범위와 무관한 한 목록(팀을 바꿔도 같다). 카드·검색 칩·「# 태그」 목록이 id 로
  // 이름·색을 여기서 찾는다.
  const { data: myTagsData, isError: myTagsError } = useMyPersonalTags();
  const myTags = myTagsData?.tags ?? EMPTY_TAGS;

  // 검색 칩(티켓 09) — 주소에 있어도 내 태그 목록에 없는 태그(다른 탭에서 지움)는 풀린다. 서버는 없는
  // 태그 id 를 거부하므로 그 칩으로 조회하지 않는다. 내 태그 목록이 오기 전에는 주소 그대로 둔다
  // (서버 페이지가 미리 받은 목록의 키와 같아야 한다).
  const urlQuery = useMemo<SurveyListPageQuery>(() => {
    if (!myTagsData || parsedQuery.tagIds.length === 0) return parsedQuery;
    const known = keepKnownTagIds(parsedQuery.tagIds, myTagsData.tags);
    return known.length === parsedQuery.tagIds.length
      ? parsedQuery
      : changeSurveyListQuery(parsedQuery, { tagIds: known });
  }, [parsedQuery, myTagsData]);
  const query = useMemo<SurveyListPageQuery>(
    () => applyTrashAccess(urlQuery, canSeeDeleted),
    [urlQuery, canSeeDeleted],
  );
  const showDeleted = query.deleted;
  const router = useRouter();
  const queryClient = useQueryClient();

  /**
   * 조건을 주소에 올린다. 치는 칸(검색·상세 검색)은 replace — 글자마다 뒤로 가기 기록이 쌓이지
   * 않게. 고르는 칸(목록 상태·정렬·페이지·휴지통·검색 칩)은 push — 뒤로 가기가 직전 조건으로 돌아간다.
   *
   * **서버 화면 이동이 아니라 주소만 바꾼다**(`shallow-navigation`). 목록은 주소를 읽어 RPC 로 스스로 조회하고 이전
   * 결과를 흐리게 남기므로, `router` 로 가면 서버가 페이지(관문 + 목록 미리 받기)를 다시 그릴 때까지 아무 변화 없이
   * 기다리게 된다(staging 11/30 「그룹 이동이 느리다」). 스크롤은 그대로 둔다(종전 `scroll: false`).
   */
  function navigateTo(next: SurveyListPageQuery, mode: 'push' | 'replace' = 'push') {
    if (next === urlQuery) return;
    if (mode === 'push') pushShallowUrl(surveyListHref(next));
    else replaceShallowUrl(surveyListHref(next));
  }

  /** 조건을 바꿔 주소에 올린다. 페이지가 아닌 조건이 바뀌면 1페이지로 돌아간다. */
  function updateQuery(patch: Partial<SurveyListPageQuery>, mode: 'push' | 'replace' = 'push') {
    navigateTo(changeSurveyListQuery(urlQuery, patch), mode);
  }

  // 지워진 태그 칩을 풀었으면 주소도 맞춘다 — 남겨 두면 새로고침·공유 링크가 같은 칩을 다시 건다.
  const staleTagChips = urlQuery !== parsedQuery;
  useEffect(() => {
    if (!staleTagChips) return;
    replaceShallowUrl(surveyListHref(urlQuery));
  }, [staleTagChips, urlQuery]);

  // 내 태그 목록이 오기 전에는 검색 칩이 걸린 조회를 미룬다 — 지워진 태그 칩이면 서버가 거부해
  // 오류 화면이 번쩍인다. 서버 페이지가 미리 받은 목록이 있으면 그것을 그대로 보인다.
  const waitingForTags = parsedQuery.tagIds.length > 0 && !myTagsData && !myTagsError;

  const { data, isLoading, error, isPlaceholderData, isFetching, refetch } = useQuery({
    ...surveyListPageQueryOptions(requestedScope, query),
    // 팀 미배치는 조회 자체를 하지 않는다 — 서버도 빈 목록을 주지만 왕복부터 없앤다.
    enabled: !isUnassigned && !waitingForTags,
    // 페이지·조건을 바꾸는 동안 이전 결과를 흐리게 남긴다 — 빈 화면으로 깜빡이지 않게.
    placeholderData: keepPreviousListPage,
  });
  const { mutate: deleteSurvey } = useDeleteSurvey();
  const { mutate: restoreSurvey, isPending: isRestoring } = useRestoreSurvey();
  const { mutate: duplicateSurvey, isPending: isDuplicating } = useDuplicateSurvey();
  const setFavorite = useSetFavorite();
  const setTagLink = useSetTagLink();
  // 태그를 검색에 걸 때마다 기록한다 — 툴바 「자주 쓰는 태그」 줄의 순서(0157). 거르기는 주소가 한다.
  const recordTagFilter = useRecordTagFilter();
  const saveWhose = useSaveSurveyListWhose();
  const createTag = useCreatePersonalTag();

  const requestedGroupId = query.groupId;
  const ungroupedOnly = query.ungrouped;
  // 그룹은 팀 소유물이라 **서버가 해석한 범위**로 물어야 한다 — 화면 컨텍스트의 팀을 쓰면
  // 쿠키가 접힌 경우(해산된 팀 등) 팀 A 의 그룹 목록으로 팀 B 의 설문을 좁히게 된다.
  // 이전 조건의 결과를 흐리게 보이는 동안(범위 전환 직후 포함)에는 그 결과의 범위를 믿지 않는다.
  const resolvedScope = (isPlaceholderData ? null : data?.scope) ?? contextScope ?? null;
  // 이전 결과가 다른 자리(팀·그룹·팀 좁힘)의 것이면 카드 자리를 뼈대로, 같은 자리 안 조건 변경이면 흐리게 둔다.
  const switchingView =
    isPlaceholderData &&
    placeholderIsOtherView(data, { scope: requestedScope, query });
  const teamScopeId = resolvedScope?.kind === 'team' ? resolvedScope.teamId : null;
  const {
    data: groups,
    isPending: groupsPending,
    isError: groupsError,
  } = useSurveyGroups(teamScopeId);
  const { mutate: moveSurveyToGroup } = useMoveSurveyToGroup();
  const [groupManagerOpen, setGroupManagerOpen] = useState(false);
  // 그룹 화면의 이름 창 — 「새 하위 그룹」과 폴더 줄의 「이름 바꾸기」가 함께 쓴다.
  const [groupNameTarget, setGroupNameTarget] = useState<GroupNameDialogTarget | null>(null);
  // 그룹 화면 머리의 「설문 담기」 — 지금 보고 있는 그룹에 미분류 설문을 넣는 창. **여는 순간의 그룹
  // id 를 든다**: 열림 표시만 따로 두면, 연 사이 그 그룹이 지워져 화면이 위 그룹으로 옮겨 갔을 때 창이
  // 위 그룹을 대상으로 다시 뜬다(「2026」에 담는 줄 알고 「이정운」에 담는다).
  const [collectGroupId, setCollectGroupId] = useState<string | null>(null);
  // 폴더 줄의 「옮기기」가 여는 창 — 그 그룹을 통째로 옮길 자리를 고른다.
  const [relocateTarget, setRelocateTarget] = useState<{ id: string; name: string } | null>(null);
  // 폴더 줄 ⋯ 메뉴의 「삭제」가 연다 — 지우면 그 안의 것들이 지금 보고 있는 이 그룹으로 올라온다.
  const [groupDeleteTarget, setGroupDeleteTarget] = useState<{
    id: string;
    name: string;
    parentGroupId: string | null;
  } | null>(null);
  const [teamPickOpen, setTeamPickOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // 작업 범위를 바꾸면 주소의 조건을 전부 되돌린다 — 이전 팀에서 남은 검색어·페이지가 새 팀
  // 목록을 조용히 0건/빈 페이지로 만들지 않게(새 워크스페이스에서 시작하는 것과 동일 취급).
  // 그룹·팀 좁힘은 사이드바 링크가 새 주소로 열므로 따로 되돌릴 것이 없다.
  const scopeKey =
    contextScope?.kind === 'team'
      ? `team:${contextScope.teamId}`
      : (contextScope?.kind ?? 'no-shell');
  const prevScopeKeyRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    setAdvancedOpen(false);
    replaceShallowUrl('/surveys');
  }, [scopeKey]);

  // 검색 칩이 걸린 조회가 실패하면 내 태그 목록을 다시 읽는다 — 다른 탭에서 지운 태그가 아직 이
  // 탭의 목록에 남아 있으면(목록은 1분 동안 다시 읽지 않는다) 서버가 거부한다. 다시 읽은 목록에서
  // 그 태그가 빠지면 칩이 풀리고 조회 키가 바뀌어 목록이 돌아온다.
  // 세션을 잃었으면(만료·폐기) 지금 목록 주소를 실어 로그인으로 보낸다. 조건 변경이 서버 화면 이동이던 때는 페이지
  // 관문(requirePageUser)이 이 일을 했는데, 얕은 이동에서는 목록 RPC 만 돌아 「불러올 수 없습니다」에 갇힌다(Codex
  // 리뷰). 새 문서로 가는 것이 요점이다 — 잃은 세션으로 쌓은 화면 상태를 들고 가지 않는다. 복귀 주소는 로그인
  // 화면이 다시 정제한다(safe-redirect).
  const sessionLost = error instanceof ORPCError && error.code === 'UNAUTHORIZED';
  useEffect(() => {
    if (!sessionLost) return;
    const here = `${window.location.pathname}${window.location.search}`;
    window.location.assign(`${LOGIN_PATH}?redirect=${encodeURIComponent(here)}`);
  }, [sessionLost]);

  const tagQueryFailed = error !== null && query.tagIds.length > 0;
  useEffect(() => {
    if (tagQueryFailed) void queryClient.invalidateQueries({ queryKey: personalTagKeys.mine() });
  }, [tagQueryFailed, queryClient]);

  // 카드가 내 태그 목록에 없는 태그 id 를 받으면 그 목록을 다시 읽는다 — 다른 탭에서 만든 태그가 이 탭의 목록(1분
  // 동안 다시 읽지 않는다)에 아직 없으면 카드는 이름을 못 찾아 그 태그를 빼고 그린다. 팀을 바꿀 때 전체를 다시 부르던
  // 무효화가 이것을 우연히 덮었는데, 그 재조회를 걷었다(staging 11/30 · Codex 리뷰). 같은 모르는 id 묶음으로는
  // 한 번만 읽는다 — 다시 읽어도 없으면(그 사이 지움) 되풀이하지 않는다.
  const unknownCardTagIds = useMemo(() => {
    if (!myTagsData || !data) return '';
    const known = new Set(myTagsData.tags.map((tag) => tag.id));
    const unknown = new Set<string>();
    for (const item of data.items) {
      for (const tagId of item.myTagIds) if (!known.has(tagId)) unknown.add(tagId);
    }
    return [...unknown].sort().join(',');
  }, [data, myTagsData]);
  const refetchedForUnknownTagsRef = useRef('');
  useEffect(() => {
    if (unknownCardTagIds === '' || refetchedForUnknownTagsRef.current === unknownCardTagIds) return;
    refetchedForUnknownTagsRef.current = unknownCardTagIds;
    void queryClient.invalidateQueries({ queryKey: personalTagKeys.mine() });
  }, [unknownCardTagIds, queryClient]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const groupList = useMemo(() => groups ?? [], [groups]);
  // **관리 표면은 내 팀 그룹만 받는다.** 목록에는 협업 그룹(타 팀 폴더)이 함께 오는데, 그것은
  // 「보이는 폴더」일 뿐 내가 고칠 수 있는 폴더가 아니다 — 이름 변경·정렬·삭제는 그 팀 멤버만
  // 하고(procedures 의 관문), 담기는 팀이 같아야 한다(SurveyTeamMismatchError). 그대로 넘기면
  // 그룹 관리 모달에 남의 팀 폴더가 서고 케밥의 「그룹 이동」이 CONFLICT 나는 목적지를 준다.
  // 활성 그룹 판정은 협업 그룹도 봐야 하므로 groupList 를 그대로 쓴다.
  const manageableGroups = useMemo(
    () => groupList.filter((g) => g.foreignTeamName === null),
    [groupList],
  );
  const activeGroup = groupList.find((g) => g.id === requestedGroupId) ?? null;
  // 그룹 화면의 재료 — 브레드크럼 경로 · 폴더 줄로 그릴 하위 그룹 · 「새 하위 그룹」을 보일지(3단계 중첩).
  const groupScreen = useMemo(
    () => (activeGroup ? resolveGroupScreen(groupList, activeGroup.id) : null),
    [groupList, activeGroup],
  );
  const subgroups = groupScreen?.subgroups ?? EMPTY_SUBGROUPS;
  // 「설문 담기」는 **내 팀 그룹 화면이면 어느 단계에서든** 된다 — 설문은 1·2·3단계 어디에든 직접
  // 담긴다. 협업 그룹(타 팀 폴더)은 그 팀 사람만 채우므로 대상이 아니다. 판정은 서버가 다시 한다.
  const collectTargetGroup =
    activeGroup && activeGroup.foreignTeamName === null && teamScopeId !== null
      ? activeGroup
      : null;
  // 담기 창은 **연 그룹을 보고 있는 동안만** 열려 있다. 그 그룹이 목록에서 사라졌거나(다른 팀원이
  // 지웠다) 화면이 다른 그룹으로 옮겨 갔으면 닫는다 — 닫아 두지 않으면 나중에 같은 주소로 돌아왔을 때
  // 누르지도 않은 창이 저절로 뜬다.
  const collectingInto =
    collectGroupId !== null && collectTargetGroup?.id === collectGroupId
      ? collectTargetGroup
      : null;
  if (collectGroupId !== null && collectingInto === null) setCollectGroupId(null);
  // 그룹 화면의 검색은 그 그룹 아래 전체에서 찾는다(티켓 08) — 넓혔는지는 서버가 답한다(내 팀 그룹 +
  // 검색어). 주소의 검색어가 아니라 **그려진 결과**의 값을 본다: 조건을 바꾸는 동안 흐리게 남긴 이전
  // 결과에는 이전 범위의 숫자와 카드가 있다.
  const searchedSubtree = activeGroup !== null && (data?.groupSubtree ?? false);
  // 지목한 그룹이 없으면(삭제됐거나 남의 팀 id) 주소를 정리한다 — 서버는 그 그룹으로 좁혀 빈
  // 결과를 주므로, 두면 유령 그룹 주소로 빈 화면에 갇힌다. 시스템 전체 보기에는 그룹 개념이
  // 없어 언제나 정리한다. 그룹 목록이 아직 안 왔거나 실패했으면 손대지 않는다 — "아직 안 왔다"
  // 와 "없더라" 는 다른 상태다.
  //
  // **보고 있던 그룹이 지워졌으면 그 위 그룹 화면으로 간다**(최상위였으면 설문 목록). 그룹을 지우면
  // 내용물이 한 단계 위로 올라가므로 방금 보던 것들이 거기에 있다. 마지막으로 본 경로를 기억해 두고
  // 남아 있는 가장 가까운 위 그룹을 고른다 — 내가 지웠든 다른 팀원이 지웠든 같은 길이다.
  const groupsSettled = teamScopeId !== null && !groupsPending && !groupsError;
  const groupMissing =
    requestedGroupId !== null &&
    (resolvedScope?.kind === 'system' || (groupsSettled && !activeGroup));
  const lastGroupPathRef = useRef<readonly { id: string }[]>([]);
  useEffect(() => {
    if (groupScreen) lastGroupPathRef.current = groupScreen.path;
  }, [groupScreen]);
  useEffect(() => {
    if (!groupMissing) return;
    const lastPath = lastGroupPathRef.current;
    const wasViewing = lastPath.at(-1)?.id === requestedGroupId;
    replaceShallowUrl(wasViewing ? resolveGroupFallbackHref(lastPath, groupList) : '/surveys');
    // 다른 그룹 화면으로 옮겨 가는 것이라 맨 위에서 시작한다(종전 router.replace 의 기본 스크롤과 같다).
    window.scrollTo(0, 0);
  }, [groupMissing, requestedGroupId, groupList]);

  // 팀 좁힘은 서버가 실제로 건 경우에만 제목을 바꾼다 — 지목한 팀 설문이 없으면 좁히지 않는다.
  const activeTeam = data?.activeTeam ?? null;
  const counts = data?.lifecycleCounts ?? { all: 0, draft: 0, running: 0, closed: 0 };
  const favoriteCount = data?.favoriteCount ?? 0;
  const owners = data?.owners ?? [];
  const total = data?.total ?? 0;

  // 검색 칩 — 주소의 순서대로, 이름·색은 내 태그 목록에서(지워진 태그는 위에서 이미 풀렸다).
  const myTagsById = new Map(myTags.map((t) => [t.id, t]));
  const chipTags = query.tagIds.flatMap((id) => {
    const found = myTagsById.get(id);
    return found ? [found] : [];
  });

  // 보는 자리 「팀 전체 | 내 설문」(0158) — 주소에 없으면 서버가 정한 값(저장된 선택·역할 기본값)을 보인다.
  // 팀 범위에만 있다. 고르면 주소를 바꾸고(지금 화면) 계정에도 남긴다(다음에 주소 없이 열 때).
  const whose = data?.whose ?? query.whose;
  const showWhose = resolvedScope?.kind === 'team' && !showDeleted && whose !== null;
  function changeWhose(next: SurveyListWhose) {
    saveWhose(next);
    updateQuery({ whose: next });
  }
  const mineEmpty =
    data?.whose === 'mine' && data.total === 0 && (data.teamWideTotal ?? 0) > 0
      ? (data.teamWideTotal ?? 0)
      : null;

  /** 결과 0개 화면이 푸는 조건 — 검색·검색 칩·목록 상태·즐겨찾기·상세 검색. 그룹·팀 좁힘은 주소가 가리키는 화면이다. */
  const activeConditions = [
    ...(query.q.trim() !== ''
      ? [{ key: 'q', label: `검색어 「${query.q.trim()}」`, onClear: () => updateQuery({ q: '' }) }]
      : []),
    ...chipTags.map((tag) => ({
      key: `tag-${tag.id}`,
      label: `태그 「${tag.name}」`,
      onClear: () => navigateTo(removeTagFilter(urlQuery, tag.id)),
    })),
    ...(query.lifecycle !== 'all'
      ? [
          {
            key: 'lifecycle',
            label: LIFECYCLE_LABELS[query.lifecycle],
            onClear: () => updateQuery({ lifecycle: 'all' }),
          },
        ]
      : []),
    ...(query.favorites
      ? [{ key: 'favorites', label: '즐겨찾기', onClear: () => updateQuery({ favorites: false }) }]
      : []),
    ...(hasNarrowingFilters({ ...INITIAL_SURVEY_LIST_PAGE_QUERY, advanced: query.advanced })
      ? [
          {
            key: 'advanced',
            label: '상세 검색',
            onClear: () => updateQuery({ advanced: INITIAL_ADVANCED_FILTERS }),
          },
        ]
      : []),
  ];

  function handleDelete(surveyId: string) {
    if (confirm('이 설문을 삭제하시겠습니까?')) {
      deleteSurvey(surveyId, {
        onError: (err) => toast.error(err instanceof Error ? err.message : '삭제에 실패했습니다.'),
      });
    }
  }

  function handleDuplicate(surveyId: string) {
    if (isDuplicating) return;
    duplicateSurvey(surveyId, {
      // duplicate 는 원본 미존재 시 null 을 반환하므로 성공 콜백에서도 분기한다.
      onSuccess: (copy) => {
        if (copy) toast.success('설문이 복제되었습니다');
        else toast.error('설문 복제에 실패했습니다');
      },
      onError: () => toast.error('설문 복제에 실패했습니다'),
    });
  }

  function handleRestore(surveyId: string) {
    restoreSurvey(surveyId, {
      onSuccess: () => toast.success('설문을 복구했습니다'),
      onError: (err) =>
        toast.error(err instanceof Error ? err.message : '설문을 복구하지 못했습니다.'),
    });
  }

  function handleMoveToGroup(surveyId: string, nextGroupId: string | null) {
    moveSurveyToGroup(
      { surveyId, groupId: nextGroupId },
      {
        onSuccess: () => toast.success(nextGroupId ? '그룹으로 이동했습니다' : '그룹에서 뺐습니다'),
        onError: (err) =>
          toast.error(err instanceof Error ? err.message : '그룹을 옮기지 못했습니다.'),
      },
    );
  }

  // 팀 미배치 — 조회 없이 빈 상태만 (.pen FLOW 9-1).
  if (isUnassigned) {
    return (
      <div className="p-10">
        <NoTeamEmptyState />
      </div>
    );
  }

  // 서버가 해석한 범위가 정답이다 — 요청한 범위와 다를 수 있다(해산된 팀 쿠키 등).
  const scope = resolvedScope ?? { kind: 'none' as const };
  const isSystemScope = scope.kind === 'system';
  const canCreate = scope.kind === 'team';
  // 시스템 전체 보기에서는 팀을 골라 만든다 — 범위를 바꾸지 않고 생성 화면에 팀을 넘긴다.
  const canCreateByPickingTeam = isSystemScope && (workScope?.isSuperadmin ?? false);
  // 그룹은 팀 소유물이라 팀 범위에서만 존재한다 — 시스템 전체 보기에는 그룹 개념이 없다(.pen 6-2).
  const canManageGroups = teamScopeId !== null;
  // 그룹 화면 주소로 들어왔으면 그룹 목록이 올 때까지 기다린다 — 먼저 그리면 그룹 머리 없이
  // 카드가 번쩍인다. 없는 그룹이라 주소를 정리하는 중에도 빈 결과를 그리지 않는다.
  const showLoading =
    isLoading ||
    (waitingForTags && !data) ||
    (requestedGroupId !== null && teamScopeId !== null && groupsPending) ||
    groupMissing;
  const currentUserId = workScope?.currentUserId ?? null;
  const isSuperadmin = workScope?.isSuperadmin ?? false;
  const leaderTeamIds = workScope?.leaderTeamIds ?? [];

  return (
    // 목록 영역 폭 상한 — .pen FLOW 6-2 본문(976px)보다 넓혀 카드 한 장이 약 410px 가 된다.
    // 큰 모니터에서 3열 카드가 가로로만 늘어나지 않게 막는 것이 목적이다.
    <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-[18px] px-9 py-[30px]">
      <div className="flex items-center justify-between gap-6">
        {activeGroup && groupScreen ? (
          <GroupViewHeader
            path={groupScreen.path}
            foreignTeamName={activeGroup.foreignTeamName}
            surveyCount={activeGroup.surveyCount}
          />
        ) : activeTeam ? (
          <h1 className="text-2xl font-semibold text-[#1C1C1E]">
            {activeTeam.name}
            {ungroupedOnly && <span className="text-[#6E6E73]"> · 미분류</span>}
          </h1>
        ) : (
          <h1 className="text-2xl font-semibold text-[#1C1C1E]">
            {isSystemScope ? '설문 목록 — 시스템 전체 보기' : '설문 목록'}
          </h1>
        )}
        <div className="flex shrink-0 items-center gap-2.5">
          {canManageGroups && (
            <button
              type="button"
              onClick={() => setGroupManagerOpen(true)}
              className="flex h-[42px] items-center gap-1.5 rounded-[9px] border border-[#E5E5EA] bg-white px-[18px] text-[14px] font-medium text-[#374151] hover:bg-[#F5F5F7]"
            >
              <Folder className="h-4 w-4" />
              그룹 관리
            </button>
          )}
          {/* 3단계 그룹과 협업 그룹(타 팀 폴더)에서는 보이지 않는다 — 만들 수 없는 것을 눌러 보고
              오류를 만나지 않게. 판정은 서버가 다시 한다. */}
          {activeGroup && groupScreen?.canCreateSubgroup && teamScopeId && (
            <button
              type="button"
              onClick={() =>
                setGroupNameTarget({
                  kind: 'create-subgroup',
                  teamId: teamScopeId,
                  parent: { id: activeGroup.id, name: activeGroup.name },
                })
              }
              className="flex h-[42px] items-center gap-1.5 rounded-[9px] border border-[#E5E5EA] bg-white px-[18px] text-[14px] font-medium text-[#374151] hover:bg-[#F5F5F7]"
            >
              <FolderPlus className="h-4 w-4" />새 하위 그룹
            </button>
          )}
          {/* 이 그룹에 바로 담는다 — 「설문 담기」의 입구는 여기 하나다(그룹 관리 창은 구조만 다룬다). */}
          {collectTargetGroup && (
            <button
              type="button"
              onClick={() => setCollectGroupId(collectTargetGroup.id)}
              className="flex h-[42px] items-center gap-1.5 rounded-[9px] border border-[#E5E5EA] bg-white px-[18px] text-[14px] font-medium text-[#374151] hover:bg-[#F5F5F7]"
            >
              <ListPlus className="h-4 w-4" />
              설문 담기
            </button>
          )}
          {canCreate ? (
            <Link
              href="/surveys/create"
              className="flex h-[42px] items-center gap-1.5 rounded-[9px] bg-[#2E4FCE] px-4 text-[14px] font-semibold text-white hover:bg-[#2743AE]"
            >
              <Plus className="h-4 w-4" />새 설문 만들기
            </Link>
          ) : canCreateByPickingTeam ? (
            <button
              type="button"
              onClick={() => setTeamPickOpen(true)}
              className="flex h-[42px] items-center gap-1.5 rounded-[9px] bg-[#2E4FCE] px-4 text-[14px] font-semibold text-white hover:bg-[#2743AE]"
            >
              <Plus className="h-4 w-4" />새 설문 만들기
            </button>
          ) : (
            // 시스템 전체 보기는 조회 범위라 소유 목적지가 될 수 없다 (.pen 6-2 노트).
            <span
              title={
                isSystemScope
                  ? '설문을 만들려면 소유 팀을 먼저 선택하세요'
                  : '소속된 팀이 없어 설문을 만들 수 없습니다'
              }
              className="flex h-[42px] cursor-not-allowed items-center gap-1.5 rounded-[9px] bg-[#E5E7EB] px-4 text-[14px] font-semibold text-[#9CA3AF]"
            >
              <Plus className="h-4 w-4" />새 설문 만들기
            </span>
          )}
        </div>
      </div>

      {/* 첫 로딩 — 머리는 이미 서 있으니 그 아래(툴바·카드 격자)만 들어오는 동안의 뼈대와 같은 모양으로. */}
      {showLoading && (
        <SkeletonFrame appear="immediate" label="설문 목록을 불러오는 중">
          <SurveyListBodyBlocks />
        </SkeletonFrame>
      )}

      {/* 같은 조건을 다시 눌러도 주소·쿼리 키가 같아 다시 읽지 않는다(창 포커스 재조회도 꺼져 있다) — 일시 장애에서
          돌아올 길을 여기 둔다. 세션을 잃은 경우는 위에서 로그인으로 보내므로 문구를 그리지 않는다. */}
      {error && !sessionLost && !showLoading && (
        <div className="py-24 text-center text-[13.5px] text-[#6E6E73]">
          설문 목록을 불러올 수 없습니다.{' '}
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="text-[#2E4FCE] hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            다시 시도
          </button>
        </div>
      )}

      {/* 그룹 목록을 못 가져오면 `?group=` 주소인데 팀 전체 목록이 그려진다 — 정상 폴백
          ("불러왔는데 그 그룹이 없더라")과 갈라서 조용히 서지 않게 한다. */}
      {requestedGroupId !== null && groupsError && !showLoading && !error && (
        <div className="py-24 text-center text-[13.5px] text-[#6E6E73]">
          그룹을 불러올 수 없습니다.{' '}
          <ShallowLink href="/surveys" className="text-[#2E4FCE] hover:underline">
            전체 목록으로
          </ShallowLink>
        </div>
      )}

      {!showLoading && !error && !(requestedGroupId !== null && groupsError) && (
        <>
          <ListToolbar
            counts={counts}
            lifecycle={query.lifecycle}
            onLifecycleChange={(lifecycle) => updateQuery({ lifecycle })}
            resultCount={total}
            searchQuery={query.q}
            onSearchQueryChange={(q) => updateQuery({ q }, 'replace')}
            suggestScope={requestedScope}
            owners={owners}
            // 소유자 후보는 상세 검색의 소유자 조건으로 건다 — 고르는 칸이라 push(뒤로 가기로 되돌린다).
            onPickOwner={(ownerUserId, q) =>
              updateQuery({ q, advanced: { ...query.advanced, ownerUserId } })
            }
            // 설문 후보를 고르면 카드의 「현황」과 같은 응답 현황으로 간다 — 편집 권한이 없는 팀원도 열 수 있다.
            onPickSurvey={(surveyId) => router.push(internalOperationsPaths(surveyId).overview)}
            sortBy={query.sort}
            onSortByChange={(sort) => updateQuery({ sort })}
            searchPlaceholder={
              // 하위 그룹이 있는 내 팀 그룹만 「아래 전체」를 말한다(시안 G1) — 하위 그룹이 없으면 넓어질
              // 것이 없고, 협업 그룹(타 팀 폴더)의 검색은 직접 담긴 설문에서 멈춘다.
              activeGroup && subgroups.length > 0
                ? `「${activeGroup.name}」 아래 전체에서 찾기 — 하위 그룹의 설문도 함께 나옵니다`
                : activeGroup
                  ? `이 그룹 안에서 ${SEARCH_PLACEHOLDER}`
                  : SEARCH_PLACEHOLDER
            }
            advancedOpen={advancedOpen}
            onToggleAdvanced={() => setAdvancedOpen(!advancedOpen)}
            deletedCount={data?.deletedCount ?? null}
            showDeleted={showDeleted}
            // 모드를 바꾸면 목록이 통째로 갈리므로 목록 상태·검색어·즐겨찾기·검색 칩도 함께 되돌린다 —
            // 남겨두면 휴지통이 「진행중 + 검색어」로 좁혀진 채 열려 비어 보인다.
            onToggleDeleted={(deleted) =>
              updateQuery({ deleted, lifecycle: 'all', q: '', favorites: false, tagIds: [] })
            }
            // 휴지통에는 즐겨찾기 조건이 없다 — 단추 자체를 그리지 않는다(서버도 그 조합을 거부한다).
            favorites={
              showDeleted
                ? null
                : {
                    on: query.favorites,
                    count: favoriteCount,
                    onToggle: (favorites) => updateQuery({ favorites }),
                  }
            }
            searchChips={{
              tags: chipTags,
              onRemove: (tagId) => navigateTo(removeTagFilter(urlQuery, tagId)),
              // 칩과 글자만 — 즐겨찾기·목록 상태·상세 검색은 각자 자리에서 푼다.
              onClearAll: () => navigateTo(clearSearchBox(urlQuery)),
            }}
            // 고르면 칩 + 남은 검색어를 한 번에 — 고르는 칸이라 push(뒤로 가기로 되돌린다).
            tagSuggestions={{
              tags: myTags,
              onPick: (tagId, q) => {
                recordTagFilter(tagId);
                navigateTo(pickTagSuggestion(urlQuery, tagId, q));
              },
            }}
            // 휴지통에는 태그 조건이 없다 — 단추 자체를 그리지 않는다(서버도 그 조합을 거부한다).
            tagFilter={
              showDeleted
                ? null
                : {
                    tags: myTags,
                    selectedIds: query.tagIds,
                    onToggle: (tagId, on) => {
                      if (on) recordTagFilter(tagId);
                      navigateTo(
                        on ? addTagFilter(urlQuery, tagId) : removeTagFilter(urlQuery, tagId),
                      );
                    },
                    onClearSelection: () => updateQuery({ tagIds: [] }),
                  }
            }
            whose={showWhose && whose ? { value: whose, onChange: changeWhose } : null}
            advancedPanel={
              advancedOpen && (
                <AdvancedSearchPanel
                  advanced={query.advanced}
                  onChange={(patch) =>
                    updateQuery({ advanced: { ...query.advanced, ...patch } }, 'replace')
                  }
                  onReset={() => updateQuery({ advanced: INITIAL_ADVANCED_FILTERS }, 'replace')}
                  onClose={() => setAdvancedOpen(false)}
                  owners={owners}
                />
              )
            }
          />

          {/* 하위 그룹 폴더 줄 — 하위 그룹이 없으면 아무것도 그리지 않아 화면이 전과 같다.
              그 아래는 이 그룹에 **직접** 담긴 설문뿐이라, 둘이 함께 있을 때만 구역 제목을 단다.
              폴더 줄은 검색 중에도 그대로다(구조이지 검색 결과가 아니다). 검색이 아래 전체에서 찾았으면
              카드가 하위 그룹의 설문까지라 제목이 그 범위와 결과 수를 말한다 — 그때 「전체」 숫자는
              아래 전체의 설문 수이지 직접 담긴 수가 아니다.
              **「직접 담긴 설문」의 숫자는 「팀 전체」로 볼 때만 적는다** — 「내 설문」의 「전체」 숫자는
              내 것만 센 수라 「이 그룹에 직접 담긴 설문 수」가 아니다. */}
          <SubgroupSection
            subgroups={subgroups}
            onRename={(group) => setGroupNameTarget({ kind: 'rename', group })}
            onRelocate={setRelocateTarget}
            onDelete={setGroupDeleteTarget}
          />
          {subgroups.length > 0 &&
            (searchedSubtree ? (
              <GroupScreenSectionTitle count={total}>
                이 그룹과 하위 그룹에서 찾은 설문
              </GroupScreenSectionTitle>
            ) : (
              <GroupScreenSectionTitle count={whose === 'team' ? counts.all : null}>
                이 그룹에 직접 담긴 설문
              </GroupScreenSectionTitle>
            ))}

          {scope.kind === 'none' ? (
            // 셸 밖 트리에서 서버가 미배치로 해석한 경우 — FLOW 9-1 문구로 안내한다.
            <NoTeamEmptyState />
          ) : switchingView ? (
            // 다른 자리로 옮기는 중 — 이전 카드·빈 화면 안내는 옮겨 가는 곳의 것이 아니다. 그룹 머리는 이미 새 자리다.
            <SkeletonFrame label="설문을 불러오는 중">
              <SurveyCardGridSkeleton />
            </SkeletonFrame>
          ) : mineEmpty !== null ? (
            // 「내 설문」은 비었는데 같은 조건으로 팀 전체에는 있다 — 「설문이 없다」로 읽히지 않게 먼저 본다.
            <MineEmptyState teamWideTotal={mineEmpty} onShowTeam={() => changeWhose('team')} />
          ) : counts.all === 0 && !searchedSubtree ? (
            // 「전체」 숫자는 범위·그룹·팀 좁힘까지만 센다 — 0 이면 조건과 무관하게 빈 화면이다.
            // 아래 전체에서 찾은 검색만은 예외다: 그때의 0 은 「이 그룹이 비었다」가 아니라 「아래 어디에도
            // 없다」라, 빈 그룹 안내 대신 조건을 푸는 결과 없음 화면으로 간다.
            // 휴지통이 비어 있는 것·그룹이 비어 있는 것·팀에 설문이 없는 것은 다른 화면이다 —
            // 여기서 「새 설문 만들기」를 권하면 방금 무엇을 보러 왔는지와 어긋나고, 그룹 좁힘은
            // 주소가 소유해 「조건 풀기」로는 풀리지 않는다.
            showDeleted ? (
              <EmptyDeletedState />
            ) : activeGroup ? (
              // 하위 그룹만 있는 그룹은 「비어 있는 그룹」이 아니다 — 큰 빈 화면이 폴더 줄 아래에 서면
              // 방금 본 폴더들과 어긋난다.
              subgroups.length > 0 ? (
                <NoDirectSurveysNote />
              ) : (
                <EmptyGroupState />
              )
            ) : (
              <NoSurveysEmptyState canCreate={canCreate} />
            )
          ) : total === 0 ? (
            <NoResultsEmptyState
              conditions={activeConditions}
              onClearAll={() => navigateTo(clearNarrowingFilters(urlQuery))}
            />
          ) : (
            <>
              {/* 넓은 화면에서도 3열이 상한이다 — 폭에 맞춰 열을 늘리면(4~5열) 카드가 촘촘해 읽기 어렵다.
                  조건을 바꾸는 동안에는 이전 결과를 흐리게 남긴다(빈 화면 깜빡임 없음). 흐림은 0.15초 뒤 시작한다 —
                  빨리 오는 결과에 깜빡이지 않게. 지연은 흐려질 때만 걸어 결과가 오면 바로 걷힌다. */}
              <div
                aria-busy={isPlaceholderData}
                className={cn(
                  'grid grid-cols-1 gap-6 transition-opacity md:grid-cols-2 xl:grid-cols-3',
                  isPlaceholderData && 'pointer-events-none opacity-50 delay-150',
                )}
              >
                {items.map((survey) =>
                  // 휴지통은 카드가 다르다 — 삭제된 설문에서 할 수 있는 일은 복구뿐이라
                  // 케밥·수정·현황·분석이 전부 없다(티켓 17). 서버가 목록을 갈라 주므로
                  // 화면은 행이 들고 온 deletedAt 만 보면 된다.
                  survey.deletedAt ? (
                    <DeletedSurveyCard
                      key={survey.id}
                      survey={survey}
                      onRestore={handleRestore}
                      isRestoring={isRestoring}
                    />
                  ) : (
                    <SurveyCard
                      key={survey.id}
                      survey={survey}
                      isFavorite={survey.isFavorite}
                      onFavoriteChange={(on) => setFavorite(survey.id, on)}
                      tagging={{
                        myTagIds: survey.myTagIds,
                        tags: myTags,
                        onToggle: (tagId, on) => setTagLink(survey.id, tagId, on),
                        onCreate: (name) => createTag(survey.id, name),
                        activeTagIds: query.tagIds,
                        onFilterByTag: (tagId) => {
                          recordTagFilter(tagId);
                          navigateTo(addTagFilter(urlQuery, tagId));
                        },
                      }}
                      viewer={{ scope, currentUserId, isSuperadmin, leaderTeamIds }}
                      onDelete={handleDelete}
                      onDuplicate={handleDuplicate}
                      isDuplicating={isDuplicating}
                      groups={manageableGroups}
                      onMoveToGroup={canManageGroups ? handleMoveToGroup : null}
                      groupPath={survey.groupPath}
                    />
                  ),
                )}
              </div>

              <div className="flex flex-col items-center gap-1">
                <ListPagination
                  page={data?.page ?? 1}
                  totalPages={data?.totalPages ?? 1}
                  onPageChange={(page) => updateQuery({ page })}
                />
                <p className="text-[12.5px] text-[#6E6E73] tabular-nums">
                  {formatPageRange(total, data?.page ?? 1)}
                </p>
              </div>
            </>
          )}

          {activeGroup && <GroupViewFooterNote />}
        </>
      )}

      {canCreateByPickingTeam && (
        <CreateTeamPickDialog
          open={teamPickOpen}
          onOpenChange={setTeamPickOpen}
          teams={workScope?.teams ?? []}
        />
      )}

      {groupManagerOpen && teamScopeId && (
        <GroupManageModal
          teamId={teamScopeId}
          groups={manageableGroups}
          onClose={() => setGroupManagerOpen(false)}
        />
      )}

      {groupNameTarget && (
        <GroupNameDialog target={groupNameTarget} onClose={() => setGroupNameTarget(null)} />
      )}

      {collectingInto && teamScopeId && (
        <GroupCollectModal
          teamId={teamScopeId}
          group={collectingInto}
          onClose={() => setCollectGroupId(null)}
        />
      )}

      {relocateTarget && (
        <GroupRelocateDialog
          group={relocateTarget}
          groups={groupList}
          onClose={() => setRelocateTarget(null)}
        />
      )}

      {groupDeleteTarget && teamScopeId && (
        <GroupDeleteDialog
          group={groupDeleteTarget}
          teamId={teamScopeId}
          onClose={() => setGroupDeleteTarget(null)}
        />
      )}
    </div>
  );
}

const EMPTY_TAGS: readonly PersonalTagItem[] = [];
const EMPTY_SUBGROUPS: readonly GroupScreenSubgroup[] = [];

/** 검색창 안내 — 단어마다 이 칸들 중 하나에 들면 맞는다(내 태그는 요청자 본인의 태그 이름). */
const SEARCH_PLACEHOLDER = '설문 이름, 설명, 소유자, 내 태그 — 여러 단어는 띄어서';

const LIFECYCLE_LABELS = { draft: '작성중', running: '진행중', closed: '종료' } as const;

/** 「총 N개 중 1–24」 — 보이는 페이지가 전체 결과의 어디인지. */
function formatPageRange(total: number, page: number): string {
  if (total === 0) return '총 0개';
  const start = (page - 1) * SURVEY_LIST_PAGE_SIZE + 1;
  const end = Math.min(page * SURVEY_LIST_PAGE_SIZE, total);
  return `총 ${total}개 중 ${start}–${end}`;
}
