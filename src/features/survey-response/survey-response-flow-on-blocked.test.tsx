import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type BlockReport, SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import type { Question, Survey } from '@/types/survey';

/**
 * 운영 도구(`survey:render --next`)가 받는 차단 보고 — 누른 쪽 · 막힌 쪽 · 막은 문항 · 막은 칸.
 * 머묾과 옮겨짐을 화면 글자가 아니라 이 두 쪽 번호로 가른다(Codex 2차).
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

function createSurvey(questions: Question[], extra: Partial<Survey> = {}): Survey {
  return {
    id: 'survey-on-blocked',
    title: '차단 보고 설문',
    status: 'published',
    currentVersionId: 'version-1',
    groups: [],
    questions,
    settings: {
      isPublic: true,
      allowMultipleResponses: true,
      showProgressBar: true,
      shuffleQuestions: false,
      requireLogin: false,
      thankYouMessage: '감사합니다.',
      requireInviteToken: false,
    },
    lookups: [],
    createdAt: new Date('2026-12-03T00:00:00.000Z'),
    updatedAt: new Date('2026-12-03T00:00:00.000Z'),
    ...extra,
  } as Survey;
}

function renderWithReports(survey: Survey, initialResponses?: Record<string, unknown>) {
  const reports: BlockReport[] = [];
  render(
    <SurveyResponseFlow
      mode="preview"
      surveyIdentifier="preview-on-blocked"
      previewContext={{
        survey,
        versionId: 'version-1',
        ...(initialResponses ? { initialResponses } : {}),
        onBlocked: (report) => reports.push(report),
      }}
    />,
  );
  return reports;
}

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: vi.fn() });
  Element.prototype.scrollIntoView = vi.fn();
  useSurveyResponseStore.getState().resetResponseState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('차단 보고 (운영 도구 전용 콜백)', () => {
  it('텍스트형 쿼터 대상 칸이 비어 필수로 막히면 같은 쪽 번호와 대상 칸을 낸다', async () => {
    const table = {
      id: 'q1',
      type: 'table',
      title: '일반 현황',
      required: false,
      order: 0,
      tableColumns: [{ id: 'col', label: '내용' }],
      tableRowsData: [
        { id: 'r-name', label: '기업명', cells: [{ id: 'c-name', type: 'input', content: '', placeholder: '기업명 입력' }] },
        { id: 'r-addr', label: '주소', cells: [{ id: 'c-sido', type: 'input', content: '', placeholder: '시도 입력' }] },
      ],
    } as Question;
    const next = { id: 'q2', type: 'text', title: '다음 쪽 질문', required: false, order: 1, pageBreakBefore: true } as Question;
    const reports = renderWithReports(
      createSurvey([table, next], {
        quotaGate: { questionIds: ['q1'], cellIdsByQuestion: { q1: ['c-sido'] } },
      } as Partial<Survey>),
    );
    const user = userEvent.setup();

    await user.type(await screen.findByPlaceholderText('기업명 입력'), '메가리서치');
    await user.click(screen.getByRole('button', { name: '다음' }));

    expect(screen.queryByText('다음 쪽 질문')).not.toBeInTheDocument();
    expect(reports).toEqual([
      { kind: 'required', fromStepIndex: 0, stepIndex: 0, pageNumber: 1, questionIds: ['q1'], cellIds: ['c-sido'] },
    ]);

    // 실제 표 입력에서 「다음」까지 — 대상 칸을 채우면 넘어간다(옛 quota-text-target-gate-flow 의 화면 경로)
    await user.type(screen.getByPlaceholderText('시도 입력'), '경기도');
    await user.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText('다음 쪽 질문')).toBeInTheDocument();
  });

  it('제출이 앞쪽 표의 제약 위반으로 막히면 누른 쪽 · 옮겨진 쪽과 그 쪽의 위반 칸을 낸다', async () => {
    // 앞쪽 표의 합계 제약이 뒤쪽 문항(q-last = 예)일 때만 검사된다 — 「다음」은 지나고 제출이 앞쪽에서 막힌다
    const table = {
      id: 't1',
      type: 'table',
      title: '숫자 표',
      required: false,
      order: 0,
      tableColumns: [{ id: 'col', label: '값' }],
      tableRowsData: [
        {
          id: 'r1',
          label: '값',
          cells: [{ id: 'c-num', type: 'input', content: '', inputType: 'number', placeholder: '값 입력' }],
        },
      ],
      sumConstraints: [
        {
          id: 's1',
          cellIds: ['c-num'],
          operator: 'gte',
          target: 10,
          errorMessage: '10 이상',
          whenQuestion: {
            logicType: 'AND',
            conditions: [
              { id: 'w', sourceQuestionId: 'q-last', conditionType: 'value-match', requiredValues: ['yes'], logicType: 'AND' },
            ],
          },
        },
      ],
    } as unknown as Question;
    const last = {
      id: 'q-last',
      type: 'radio',
      title: '마지막 질문',
      required: false,
      order: 1,
      pageBreakBefore: true,
      options: [
        { id: 'o-yes', value: 'yes', label: '예' },
        { id: 'o-no', value: 'no', label: '아니오' },
      ],
    } as Question;
    // 맨 앞 쪽은 표시 조건으로 숨는다 — 보고의 쪽 번호는 구조 순번(1)이 아니라 응답자 화면의 쪽(1쪽)이어야 한다
    const hiddenFirst = {
      id: 'q-hidden',
      type: 'text',
      title: '숨은 첫 쪽 질문',
      required: false,
      order: -1,
      displayCondition: {
        logicType: 'AND',
        conditions: [
          { id: 'h', sourceQuestionId: 'q-last', conditionType: 'value-match', requiredValues: ['never'], logicType: 'AND' },
        ],
      },
    } as unknown as Question;
    const reports = renderWithReports(createSurvey([hiddenFirst, { ...table, pageBreakBefore: true } as Question, last]));
    const user = userEvent.setup();

    await user.type(await screen.findByPlaceholderText('값 입력'), '5');
    await user.click(screen.getByRole('button', { name: '다음' }));
    await user.click(await screen.findByLabelText('예'));
    expect(reports).toEqual([]);
    await user.click(screen.getByRole('button', { name: '다음' }));

    await waitFor(() =>
      expect(reports).toEqual([
        { kind: 'numeric', fromStepIndex: 2, stepIndex: 1, pageNumber: 1, questionIds: ['t1'], cellIds: ['c-num'] },
      ]),
    );
    expect(await screen.findByPlaceholderText('값 입력')).toBeInTheDocument();
  });
});
