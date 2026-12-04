/**
 * 내부 화면 로딩 경계 스모크 (화면 사이 이동 로딩 — 티켓 01).
 *
 * 경계마다 그 화면의 뼈대가 「불러오는 중」 한 번(화면 이름을 붙여)과 낭독되지 않는 덩어리를 그리는지 본다.
 * 배치가 실제 화면과 맞는지는 사람이 staging 에서 본다(PRD 「Testing Decisions」).
 */
import type { ComponentType } from 'react';

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import ProfileLoading from './profile/loading';
import ReassignmentLoading from './reassignment/loading';
import SurveyReassignLoading from './reassignment/surveys/[surveyId]/loading';
import SurveyListLoading from './surveys/(list)/loading';
import ConsoleContactsLoading from './surveys/(survey)/[id]/operations/contacts/loading';
import ConsoleTabLoading from './surveys/(survey)/[id]/operations/loading';
import ConsoleProfilesLoading from './surveys/(survey)/[id]/operations/profiles/loading';
import TeamDetailLoading from './teams/[teamId]/loading';
import TeamsLoading from './teams/loading';
import UsersLoading from './users/loading';

const BOUNDARIES: [string, ComponentType, string][] = [
  ['설문 목록', SurveyListLoading, '설문 목록을 불러오는 중'],
  ['팀 관리', TeamsLoading, '팀 목록을 불러오는 중'],
  ['팀 상세', TeamDetailLoading, '팀 정보를 불러오는 중'],
  ['사용자 관리', UsersLoading, '사용자 목록을 불러오는 중'],
  ['재배치 센터', ReassignmentLoading, '재배치 목록을 불러오는 중'],
  ['단건 재배치', SurveyReassignLoading, '설문 재배치 정보를 불러오는 중'],
  ['프로필', ProfileLoading, '프로필을 불러오는 중'],
  ['콘솔 탭 본문', ConsoleTabLoading, '탭 내용을 불러오는 중'],
  ['콘솔 조사 대상 본문', ConsoleContactsLoading, '탭 내용을 불러오는 중'],
  ['콘솔 응답 내역 본문', ConsoleProfilesLoading, '탭 내용을 불러오는 중'],
];

describe('내부 화면 로딩 경계', () => {
  it.each(BOUNDARIES)('%s — 「불러오는 중」 한 번과 낭독되지 않는 뼈대', (_name, Loading, label) => {
    const { container } = render(<Loading />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(label);
    const blocks = container.querySelectorAll('[data-slot="skeleton"]');
    expect(blocks.length).toBeGreaterThan(3);
    for (const block of blocks) expect(block.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(container.querySelector('[data-loading-frame]')).toHaveClass('loading-appear');
  });

  it('조사 대상·응답 내역 경계는 표 모양, 그 밖의 콘솔 탭 경계는 현황 모양이다', () => {
    const tableRows = (Loading: ComponentType) => {
      const { container, unmount } = render(<Loading />);
      const rows = container.querySelectorAll('.border-slate-100').length;
      unmount();
      return rows;
    };
    expect(tableRows(ConsoleContactsLoading)).toBeGreaterThan(0);
    expect(tableRows(ConsoleProfilesLoading)).toBeGreaterThan(0);
    expect(tableRows(ConsoleTabLoading)).toBe(0);
  });
});
