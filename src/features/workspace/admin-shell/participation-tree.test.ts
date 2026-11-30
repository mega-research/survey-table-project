import { describe, expect, it } from 'vitest';

import type { SurveyListItem } from '@/shared/contracts/survey-builder-io';
import type { SurveyGroupListItem } from '@/shared/contracts/workspace-io';

import { buildParticipationTree, findParticipationPath } from './participation-tree';

const TEAM_5 = '55555555-5555-4555-8555-555555555555';
const TEAM_1 = '11111111-1111-4111-8111-111111111111';

function survey(
  over: Partial<SurveyListItem>,
): Pick<SurveyListItem, 'id' | 'teamId' | 'teamName' | 'surveyGroupId'> {
  return {
    id: crypto.randomUUID(),
    teamId: TEAM_5,
    teamName: '연구3본부 5팀',
    surveyGroupId: null,
    ...over,
  };
}

function group(id: string, name: string, order: number): SurveyGroupListItem {
  return { id, name, order, parentGroupId: null, surveyCount: 0, foreignTeamName: '연구3본부 5팀' };
}

describe('buildParticipationTree', () => {
  it('소유 팀별로 묶고 팀 이름순으로 세운다', () => {
    const tree = buildParticipationTree(
      [
        survey({ teamId: TEAM_5, teamName: '연구3본부 5팀' }),
        survey({ teamId: TEAM_1, teamName: '연구1본부 1팀' }),
        survey({ teamId: TEAM_5, teamName: '연구3본부 5팀' }),
      ],
      [],
    );
    expect(tree.map((t) => [t.teamName, t.surveyCount])).toEqual([
      ['연구1본부 1팀', 1],
      ['연구3본부 5팀', 2],
    ]);
  });

  it('팀 안에서 폴더는 그룹 목록 순서대로, 그룹 밖 설문은 미분류 수로 센다', () => {
    const tree = buildParticipationTree(
      [
        survey({ surveyGroupId: 'g-2025' }),
        survey({ surveyGroupId: 'g-2026' }),
        survey({ surveyGroupId: 'g-2026' }),
        survey({ surveyGroupId: null }),
      ],
      [group('g-2026', '2026', 0), group('g-2025', '2025', 1)],
    );
    expect(tree).toHaveLength(1);
    expect(tree[0]?.folders).toEqual([
      {
        groupId: 'g-2026',
        name: '2026',
        pathLabel: '2026',
        surveyCount: 2,
        linkable: true,
        children: [],
      },
      {
        groupId: 'g-2025',
        name: '2025',
        pathLabel: '2025',
        surveyCount: 1,
        linkable: true,
        children: [],
      },
    ]);
    expect(tree[0]?.ungroupedCount).toBe(1);
    expect(tree[0]?.surveyCount).toBe(4);
  });

  it('그룹 목록에 없는 그룹 id 는 미분류로 센다 — 이름 없는 폴더를 만들지 않는다', () => {
    const tree = buildParticipationTree([survey({ surveyGroupId: 'g-missing' })], []);
    expect(tree[0]?.folders).toEqual([]);
    expect(tree[0]?.ungroupedCount).toBe(1);
  });

  it('배치 대기 설문(팀 없음)은 세지 않는다', () => {
    expect(buildParticipationTree([survey({ teamId: null, teamName: null })], [])).toEqual([]);
  });

  // 2026-11-30 — 5팀은 「2025」·「2026」 밑에 같은 사람 이름 폴더가 한 벌씩 있다. 평평하게 그리면
  // 「김은철」이 두 줄로 서서 어느 해인지 모른다.
  describe('하위 그룹', () => {
    const Y2025 = { id: 'g-2025', name: '2025', order: 0 };
    const Y2026 = { id: 'g-2026', name: '2026', order: 1 };

    function collab(
      id: string,
      name: string,
      order: number,
      ancestors: { id: string; name: string; order: number }[] | undefined,
    ): SurveyGroupListItem {
      return { ...group(id, name, order), foreignAncestors: ancestors };
    }

    it('실사팀 범위로 온 위쪽 그룹 밑에 폴더를 매달고, 위쪽 그룹은 아래 전체를 센다', () => {
      const tree = buildParticipationTree(
        [
          survey({ surveyGroupId: 'g-kim-2025' }),
          survey({ surveyGroupId: 'g-kim-2026' }),
          survey({ surveyGroupId: 'g-kim-2026' }),
          survey({ surveyGroupId: 'g-lee-2026' }),
        ],
        [
          collab('g-kim-2025', '김은철', 0, [Y2025]),
          collab('g-kim-2026', '김은철', 0, [Y2026]),
          collab('g-lee-2026', '이수진', 3, [Y2026]),
        ],
      );
      const folders = tree[0]!.folders;
      expect(folders.map((f) => [f.name, f.surveyCount, f.linkable])).toEqual([
        ['2025', 1, false],
        ['2026', 3, false],
      ]);
      expect(folders[1]!.children.map((f) => [f.pathLabel, f.surveyCount, f.linkable])).toEqual([
        ['2026 › 김은철', 2, true],
        ['2026 › 이수진', 1, true],
      ]);
    });

    it('위쪽 그룹에도 볼 수 있는 설문이 직접 담겼으면 그 줄은 열 수 있다', () => {
      const tree = buildParticipationTree(
        [survey({ surveyGroupId: 'g-2026' }), survey({ surveyGroupId: 'g-kim-2026' })],
        [collab('g-2026', '2026', 1, []), collab('g-kim-2026', '김은철', 0, [Y2026])],
      );
      expect(tree[0]!.folders).toHaveLength(1);
      expect(tree[0]!.folders[0]).toMatchObject({ groupId: 'g-2026', linkable: true, surveyCount: 2 });
      expect(tree[0]!.folders[0]!.children.map((f) => f.groupId)).toEqual(['g-kim-2026']);
    });

    it('위쪽 구조가 안 왔으면(실사팀 밖) 평평한 한 줄이다', () => {
      const tree = buildParticipationTree(
        [survey({ surveyGroupId: 'g-kim-2026' })],
        [collab('g-kim-2026', '김은철', 0, undefined)],
      );
      expect(tree[0]!.folders.map((f) => [f.pathLabel, f.children.length])).toEqual([
        ['김은철', 0],
      ]);
    });

    it('내 팀 그룹은 목록의 상위 id 를 따라 묶는다', () => {
      const own = (id: string, name: string, parentGroupId: string | null): SurveyGroupListItem => ({
        id,
        name,
        order: 0,
        parentGroupId,
        surveyCount: 0,
        foreignTeamName: null,
      });
      const tree = buildParticipationTree(
        [survey({ surveyGroupId: 'g-child' })],
        [own('g-root', '실사 2026', null), own('g-child', '1차', 'g-root')],
      );
      expect(tree[0]!.folders[0]).toMatchObject({ name: '실사 2026', linkable: true });
      expect(tree[0]!.folders[0]!.children[0]).toMatchObject({ pathLabel: '실사 2026 › 1차' });
    });

    it('지금 폴더까지의 경로를 뿌리부터 찾는다', () => {
      const tree = buildParticipationTree(
        [survey({ surveyGroupId: 'g-kim-2026' })],
        [collab('g-kim-2026', '김은철', 0, [Y2026])],
      );
      expect(findParticipationPath(tree[0]!.folders, 'g-kim-2026')).toEqual([
        'g-2026',
        'g-kim-2026',
      ]);
      expect(findParticipationPath(tree[0]!.folders, 'g-none')).toEqual([]);
    });
  });
});
