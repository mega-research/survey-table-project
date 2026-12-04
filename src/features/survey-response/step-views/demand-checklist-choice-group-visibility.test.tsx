import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DemandChecklist } from '@/features/survey-response/step-views/demand-checklist';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import { SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import type { Question, Survey } from '@/types/survey';
import type { StepItem } from '@/utils/group-ordering';

// 보기 그룹 표는 useMobileView(matchMedia)를 쓴다 — jsdom 에 없으니 데스크톱으로 고정
vi.mock('@/hooks/use-media-query', () => ({ useMobileView: () => false, useMediaQuery: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
// 조사표 판(PDF.js)은 jsdom 에서 열 수 없다 — 오른쪽 체크리스트만 본다
vi.mock('@/features/survey-response/response-document-pane', () => ({
  ResponseDocumentPane: () => <div data-testid="document-pane" />,
}));

/**
 * 조사표 분할 화면의 판단 항목이 아닌 문항도 보기 표의 숨은 그룹을 필수 안내에서 뺀다 — 일반 쪽(PageStepView)과
 * 같은 평가 재료(흐름의 evalCtx — 명단 값 위에 인용값)를 받아야 차단 판정과 같은 그룹을 짚는다(Codex 2차).
 */
function regionGatedGroups(): Question {
  return {
    id: 'q9',
    type: 'radio',
    title: '기대 정도 및 만족도',
    required: true,
    order: 1,
    choiceGroups: [
      { id: 'g1', type: 'radio', groupKey: 'rad1', label: '기대 수준', requiredMessage: '기대 수준을 골라 주세요' },
      { id: 'g2', type: 'radio', groupKey: 'rad2', label: '서울 만족도', requiredMessage: '서울 만족도를 골라 주세요' },
    ],
    tableColumns: [
      { id: 'c0', label: '항목' },
      { id: 'c1', label: '1' },
      { id: 'c2', label: '2' },
    ],
    tableRowsData: [
      {
        id: 'r1',
        cells: [
          { id: 'r1c0', type: 'text', content: '기대' },
          { id: 'r1c1', type: 'choice_opt', content: '1', choiceGroupId: 'g1' },
          { id: 'r1c2', type: 'choice_opt', content: '2', choiceGroupId: 'g1' },
        ],
      },
      {
        id: 'r2',
        // 지역이 서울일 때만 보이는 행 — 서울 만족도 그룹의 칸이 전부 이 행에 있다
        displayCondition: {
          logicType: 'AND',
          conditions: [
            {
              id: 'seoul',
              sourceQuestionId: '',
              conditionType: 'expression',
              logicType: 'AND',
              expressionConfig: {
                clauses: [
                  {
                    kind: 'comparison',
                    comparison: {
                      left: { kind: 'attr', attrsKey: '지역' },
                      op: '==',
                      right: { kind: 'literal', value: '서울' },
                    },
                  },
                ],
                joinOps: [],
              },
            },
          ],
        },
        cells: [
          { id: 'r2c0', type: 'text', content: '서울' },
          { id: 'r2c1', type: 'choice_opt', content: '1', choiceGroupId: 'g2' },
          { id: 'r2c2', type: 'choice_opt', content: '2', choiceGroupId: 'g2' },
        ],
      },
    ],
  } as unknown as Question;
}

describe('DemandChecklist — 판단 항목이 아닌 문항의 보기 표 필수 안내', () => {
  it('지역 조건으로 숨은 그룹은 필수 안내에 나오지 않는다', () => {
    const question = regionGatedGroups();
    const item: StepItem = { question, rootGroupId: null, rootGroupName: null, subgroupName: null };
    render(
      <DemandChecklist
        items={[item]}
        groups={[]}
        responses={{}}
        questions={[question]}
        onResponse={vi.fn()}
        highlightQuestionIds={new Set(['q9'])}
        requiredMessageQuestionIds={new Set(['q9'])}
        changeConfirmMessageQuestionIds={new Set()}
        numericIssues={new Map()}
        evalCtx={{ responses: {}, contactAttrs: { 지역: '부산' }, lookups: [] }}
      />,
    );
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('기대 수준을 골라 주세요');
    expect(banner).not.toHaveTextContent('서울 만족도를 골라 주세요');
  });
});

describe('분할 화면 흐름 — 「다음」이 막힌 뒤의 보기 표 필수 안내', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'scrollTo', { configurable: true, value: vi.fn() });
    Element.prototype.scrollIntoView = vi.fn();
    useSurveyResponseStore.getState().resetResponseState();
  });

  it('흐름이 평가 재료를 넘겨 명단 값으로 숨은 그룹을 안내하지 않는다', async () => {
    const question = { ...regionGatedGroups(), groupId: 'g-block' } as Question;
    const after = {
      id: 'q-after',
      type: 'text',
      title: '조사표 다음 질문',
      required: false,
      order: 2,
      pageBreakBefore: true,
    } as Question;
    const survey = {
      id: 'survey-demand-visibility',
      title: '분할 화면 설문',
      status: 'published',
      currentVersionId: 'version-1',
      groups: [{ id: 'g-block', surveyId: 'survey-demand-visibility', name: '블록 A', order: 0 }],
      questions: [question, after],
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
    } as unknown as Survey;
    render(
      <SurveyResponseFlow
        mode="preview"
        surveyIdentifier="preview-demand-visibility"
        previewContext={{
          survey,
          versionId: 'version-1',
          contactAttrs: { 지역: '부산' },
          documentView: {
            url: 'https://example.test/doc.pdf',
            pageCount: 1,
            anchors: [{ ownerKind: 'question', ownerId: 'q9', page: 1, x: 0, y: 0, w: 1, h: 1 }],
          },
        }}
      />,
    );
    await screen.findByText('기대 정도 및 만족도');
    expect(screen.getByTestId('document-pane')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: '다음' }));

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('기대 수준을 골라 주세요');
    expect(banner).not.toHaveTextContent('서울 만족도를 골라 주세요');
  });
});
