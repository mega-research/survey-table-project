/**
 * 설문 화면으로 오는 동안의 뼈대 — 주소로 모양 고르기 (화면 사이 이동 로딩 티켓 02).
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { nav } = vi.hoisted(() => ({ nav: { pathname: '/surveys' } }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

import { SurveyScreenSkeleton, surveyScreenSkeletonKind } from './survey-screen-skeleton';

const ID = '11111111-2222-4333-8444-555555555555';

describe('surveyScreenSkeletonKind', () => {
  it.each([
    ['/surveys', 'list'],
    [`/surveys/${ID}/edit`, 'editor'],
    [`/surveys/${ID}/operations`, 'console'],
    [`/surveys/${ID}/operations/overview`, 'console'],
    [`/surveys/${ID}/operations/report`, 'console'],
    [`/surveys/${ID}/operations/contacts`, 'console-table'],
    [`/surveys/${ID}/operations/contacts/abc`, 'console-table'],
    [`/surveys/${ID}/operations/profiles`, 'console-table'],
    [`/surveys/${ID}/preview`, 'other'],
    [`/surveys/${ID}/analytics`, 'other'],
    ['/surveys/create', 'other'],
  ] as const)('%s → %s', (pathname, kind) => {
    expect(surveyScreenSkeletonKind(pathname)).toBe(kind);
  });
});

describe('SurveyScreenSkeleton', () => {
  beforeEach(() => {
    nav.pathname = '/surveys';
  });

  it.each([
    [`/surveys/${ID}/edit`, '설문을 불러오는 중'],
    [`/surveys/${ID}/operations/overview`, '운영 콘솔을 불러오는 중'],
    [`/surveys/${ID}/operations/contacts`, '운영 콘솔을 불러오는 중'],
    [`/surveys/${ID}/preview`, '불러오는 중'],
    ['/surveys', '설문 목록을 불러오는 중'],
  ])('%s — 그 화면 뼈대를 「%s」 한 번과 함께 그린다', (pathname, label) => {
    nav.pathname = pathname;
    const { container } = render(<SurveyScreenSkeleton />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(label);
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(1);
  });

  it('조사 대상으로 가면 표 모양 본문, 현황으로 가면 지표 모양 본문이다', () => {
    nav.pathname = `/surveys/${ID}/operations/contacts`;
    const table = render(<SurveyScreenSkeleton />);
    const tableRows = table.container.querySelectorAll('.border-slate-100').length;
    table.unmount();
    nav.pathname = `/surveys/${ID}/operations/overview`;
    const overview = render(<SurveyScreenSkeleton />);
    expect(tableRows).toBeGreaterThan(0);
    expect(overview.container.querySelectorAll('.border-slate-100')).toHaveLength(0);
  });
});
