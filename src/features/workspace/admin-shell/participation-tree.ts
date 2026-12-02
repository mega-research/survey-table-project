// 실사팀 사이드바의 참여 트리 — 순수 계산 (0139, .pen 사이드바_협업그룹_시안 「방식 A'」).
//
// 요약 조회(surveyBuilder.read.listSummaries)에서 센다 — 서버가 본문 목록과 같은 범위 조건·같은
// 그룹 접기를 쓰므로, 「5팀 3」인데 그 팀 화면에 카드가 2장인 어긋남이 생기지 않는다.
// 폴더 이름과 위쪽 구조만 그룹 목록에서 빌린다.
import type { SurveySummaryItem } from '@/shared/contracts/survey-builder-io';
import type { SurveyGroupListItem } from '@/shared/contracts/workspace-io';

export interface ParticipationFolder {
  groupId: string;
  name: string;
  /** 뿌리부터 이 폴더까지의 이름(「2026 › 김은철」) — 같은 이름의 폴더를 낭독·툴팁에서 가른다. */
  pathLabel: string;
  /** 이 폴더와 그 아래에 담긴, 내가 볼 수 있는 설문 수. */
  surveyCount: number;
  /**
   * 그룹 화면으로 열 수 있는가 — 그룹 목록에 줄로 선 그룹만 열린다. 실사팀이 이름만 받은 타 팀의
   * 위쪽 그룹(`foreignAncestors`)은 열 수 없어 펼치기만 한다.
   */
  linkable: boolean;
  children: ParticipationFolder[];
}

export interface ParticipationTeam {
  teamId: string;
  teamName: string;
  surveyCount: number;
  folders: ParticipationFolder[];
  /** 그룹에 안 든 설문 수 — 사이드바의 「미분류」 줄. */
  ungroupedCount: number;
}

const PATH_SEPARATOR = ' › ';

interface FolderStep {
  id: string;
  name: string;
  order: number;
  linkable: boolean;
}

/**
 * 그룹 하나의 뿌리부터 자기까지. 협업 그룹은 서버가 실어 준 위쪽 그룹(실사팀 범위에서만 온다)을,
 * 내 팀 그룹은 목록 안의 상위 id 를 따라 올라간다. 위쪽을 모르면 자기 하나다.
 */
function stepsOf(group: SurveyGroupListItem, byId: Map<string, SurveyGroupListItem>): FolderStep[] {
  const self: FolderStep = { id: group.id, name: group.name, order: group.order, linkable: true };
  if (group.foreignTeamName !== null) {
    const above = (group.foreignAncestors ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      order: a.order,
      // 위쪽 그룹에도 내가 볼 수 있는 설문이 직접 담겨 있으면 그 그룹도 목록의 줄이다.
      linkable: byId.has(a.id),
    }));
    return [...above, self];
  }
  const path: FolderStep[] = [self];
  const seen = new Set([group.id]);
  let parentId = group.parentGroupId;
  while (parentId !== null && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    seen.add(parent.id);
    path.unshift({ id: parent.id, name: parent.name, order: parent.order, linkable: true });
    parentId = parent.parentGroupId;
  }
  return path;
}

interface MutableFolder extends ParticipationFolder {
  order: number;
  children: MutableFolder[];
}

/**
 * 보이는 설문을 소유 팀 → 폴더 트리로 묶는다.
 *
 * 그룹 목록에 이름이 없는 그룹 id 는 미분류로 센다 — 이름 없는 폴더를 그리면 누를 수 없는
 * 줄이 생긴다(그룹 화면은 그룹 목록에 있는 id 만 연다). 배치 대기 설문(팀 없음)은 「소유 팀」이
 * 없으므로 세지 않는다. 폴더는 설문이 하나라도 아래에 있을 때만 선다 — 빈 가지는 그리지 않는다.
 * 형제 사이는 그룹 순서, 같으면 이름순이다(그룹 목록·그룹 트리와 같은 기준).
 */
export function buildParticipationTree(
  surveys: readonly Pick<SurveySummaryItem, 'teamId' | 'teamName' | 'surveyGroupId'>[],
  groups: readonly SurveyGroupListItem[],
): ParticipationTeam[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const byTeam = new Map<
    string,
    { teamName: string; total: number; ungrouped: number; roots: MutableFolder[] }
  >();

  for (const s of surveys) {
    if (!s.teamId) continue;
    const team = byTeam.get(s.teamId) ?? {
      teamName: s.teamName ?? '',
      total: 0,
      ungrouped: 0,
      roots: [],
    };
    byTeam.set(s.teamId, team);
    team.total += 1;

    const group = s.surveyGroupId ? byId.get(s.surveyGroupId) : undefined;
    if (!group) {
      team.ungrouped += 1;
      continue;
    }

    let siblings = team.roots;
    let parentLabel: string | null = null;
    for (const step of stepsOf(group, byId)) {
      let folder = siblings.find((f) => f.groupId === step.id);
      if (!folder) {
        const pathLabel: string =
          parentLabel === null ? step.name : `${parentLabel}${PATH_SEPARATOR}${step.name}`;
        folder = {
          groupId: step.id,
          name: step.name,
          pathLabel,
          surveyCount: 0,
          linkable: step.linkable,
          order: step.order,
          children: [],
        };
        siblings.push(folder);
      }
      folder.surveyCount += 1;
      parentLabel = folder.pathLabel;
      siblings = folder.children;
    }
  }

  return [...byTeam.entries()]
    .map(([teamId, t]) => ({
      teamId,
      teamName: t.teamName,
      surveyCount: t.total,
      ungroupedCount: t.ungrouped,
      folders: finalize(t.roots),
    }))
    .sort((a, b) => a.teamName.localeCompare(b.teamName, 'ko'));
}

function finalize(folders: MutableFolder[]): ParticipationFolder[] {
  return [...folders]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ko'))
    .map(({ order: _order, children, ...folder }) => ({
      ...folder,
      children: finalize(children),
    }));
}

/** 지목한 그룹까지의 폴더 id — 뿌리부터. 트리에 없으면 빈 배열이다(자동 펼침이 쓴다). */
export function findParticipationPath(
  folders: readonly ParticipationFolder[],
  groupId: string,
): string[] {
  for (const folder of folders) {
    if (folder.groupId === groupId) return [folder.groupId];
    const below = findParticipationPath(folder.children, groupId);
    if (below.length > 0) return [folder.groupId, ...below];
  }
  return [];
}
