import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Question } from '@/types/survey';

import { makeQuestion } from '../../../../tests/helpers/question-factory';
import {
  clearLocalDraft,
  decideLocalDraftRestore,
  LOCAL_DRAFT_TTL_MS,
  type LocalDraft,
  localDraftKey,
  readLocalDraft,
  sweepLocalDrafts,
  writeLocalDraft,
  type WriteLocalDraftInput,
} from './local-draft';

const SURVEY = 'survey-1';
const NOW = 1_700_000_000_000;

// 개인정보 플래그는 평면 Question 의 칸이다(유형별 변형 타입에는 없다).
const name: Question = { ...makeQuestion.text({ id: 'q-name' }), piiEncrypted: true };
const color = makeQuestion.radio({ id: 'q-color' });
const memo = makeQuestion.textarea({ id: 'q-memo' });
const contactTable = makeQuestion.table({
  id: 'q-table',
  tableRowsData: [
    {
      id: 'r1',
      label: '행',
      cells: [
        { id: 'c-phone', content: '', type: 'input', piiEncrypted: true },
        { id: 'c-age', content: '', type: 'input' },
      ],
    },
  ],
});
const QUESTIONS: Question[] = [name, color, memo, contactTable];

function input(overrides: Partial<WriteLocalDraftInput> = {}): WriteLocalDraftInput {
  return {
    sessionId: 'sess-1',
    versionId: 'v1',
    knownSeq: 3,
    stepId: 'group:g2',
    pending: { 'q-color': 'opt-1' },
    questions: QUESTIONS,
    hasRespondentInput: true,
    now: NOW,
    ...overrides,
  };
}

function draft(overrides: Partial<LocalDraft> = {}): LocalDraft {
  return {
    v: 1,
    sessionId: 'sess-1',
    versionId: 'v1',
    knownSeq: 3,
    stepId: 'group:g2',
    piiPending: [],
    savedAt: NOW,
    answers: { 'q-color': 'opt-1' },
    ...overrides,
  };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('localDraftKey — 세션 키와 같은 범위', () => {
  it('공개 링크는 설문당 하나, 초대 링크는 토큰마다 따로다', () => {
    expect(localDraftKey(SURVEY)).toBe('survey-draft:survey-1');
    expect(localDraftKey(SURVEY, 'tok-a')).toBe('survey-draft:survey-1:invite:tok-a');
    expect(localDraftKey(SURVEY, 'tok-a')).not.toBe(localDraftKey(SURVEY, 'tok-b'));
  });

  it('실사 PC 에서 대상자 둘의 사본이 섞이지 않는다', () => {
    writeLocalDraft(localDraftKey(SURVEY, 'tok-a'), input({ pending: { 'q-color': 'opt-1' } }));
    writeLocalDraft(localDraftKey(SURVEY, 'tok-b'), input({ pending: { 'q-color': 'opt-2' } }));
    expect(readLocalDraft(localDraftKey(SURVEY, 'tok-a'), NOW)?.answers).toEqual({ 'q-color': 'opt-1' });
    expect(readLocalDraft(localDraftKey(SURVEY, 'tok-b'), NOW)?.answers).toEqual({ 'q-color': 'opt-2' });
  });
});

describe('writeLocalDraft — 미저장 답의 기기 사본', () => {
  const key = localDraftKey(SURVEY);

  it('대기열·순번·페이지·세션 값을 적는다', () => {
    writeLocalDraft(key, input({ pending: { 'q-color': 'opt-2', 'q-memo': '메모' } }));
    expect(readLocalDraft(key, NOW)).toEqual(
      draft({ answers: { 'q-color': 'opt-2', 'q-memo': '메모' } }),
    );
  });

  it('개인정보 문항 값·표의 개인정보 칸 값은 저장된 문자열 어디에도 없고, 그 문항 id 만 남는다', () => {
    writeLocalDraft(
      key,
      input({
        pending: {
          'q-name': '홍길동',
          'q-color': 'opt-1',
          'q-table': { 'c-phone': '010-1234-5678', 'c-age': '41' },
        },
      }),
    );
    const raw = window.localStorage.getItem(key) ?? '';
    expect(raw).not.toContain('홍길동');
    expect(raw).not.toContain('010-1234-5678');
    const saved = readLocalDraft(key, NOW);
    expect(saved?.answers).toEqual({ 'q-color': 'opt-1', 'q-table': { 'c-age': '41' } });
    expect(saved?.piiPending.sort()).toEqual(['q-name', 'q-table']);
  });

  it('등록된 사이드카는 남기고 등록 안 된 `__` 키는 뺀다', () => {
    writeLocalDraft(
      key,
      input({ pending: { 'q-color': 'opt-1', __optTexts__: { 'q-color': { 'opt-1': '기타' } }, __unknown__: 1 } }),
    );
    expect(readLocalDraft(key, NOW)?.answers).toEqual({
      'q-color': 'opt-1',
      __optTexts__: { 'q-color': { 'opt-1': '기타' } },
    });
  });

  it('응답자 입력이 없으면(미리 채운 값만) 사본을 두지 않고, 있던 것도 지운다', () => {
    writeLocalDraft(key, input());
    writeLocalDraft(key, input({ hasRespondentInput: false }));
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('대기열이 비면(서버가 다 받았다) 지운다', () => {
    writeLocalDraft(key, input());
    writeLocalDraft(key, input({ pending: {} }));
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('저장소가 던져도(용량·시크릿) 조용히 넘어간다', () => {
    const real = window.localStorage;
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => {},
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: throwing });
    try {
      expect(() => writeLocalDraft(key, input())).not.toThrow();
      expect(readLocalDraft(key, NOW)).toBeNull();
    } finally {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: real });
    }
    // 저장소 접근 자체가 던지는 브라우저
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      expect(() => writeLocalDraft(key, input())).not.toThrow();
      expect(readLocalDraft(key, NOW)).toBeNull();
      expect(() => sweepLocalDrafts(NOW)).not.toThrow();
    } finally {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: real });
    }
  });
});

describe('readLocalDraft · sweepLocalDrafts — 지난 것·깨진 것', () => {
  it('7일이 지난 사본은 없는 것으로 보고 지운다', () => {
    const key = localDraftKey(SURVEY);
    writeLocalDraft(key, input());
    expect(readLocalDraft(key, NOW + LOCAL_DRAFT_TTL_MS)).not.toBeNull();
    expect(readLocalDraft(key, NOW + LOCAL_DRAFT_TTL_MS + 1)).toBeNull();
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('깨진 JSON·다른 버전 모양은 없는 것으로 보고 지운다', () => {
    const key = localDraftKey(SURVEY);
    window.localStorage.setItem(key, '{oops');
    expect(readLocalDraft(key, NOW)).toBeNull();
    window.localStorage.setItem(key, JSON.stringify({ ...draft(), v: 2 }));
    expect(readLocalDraft(key, NOW)).toBeNull();
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('정리는 모든 설문의 지난 사본을 지우고 남의 키·새 사본은 건드리지 않는다', () => {
    writeLocalDraft(localDraftKey('old-survey'), input({ now: NOW - LOCAL_DRAFT_TTL_MS - 1 }));
    writeLocalDraft(localDraftKey(SURVEY, 'tok'), input());
    window.localStorage.setItem('survey-session:x', 'sess');
    sweepLocalDrafts(NOW);
    expect(window.localStorage.getItem(localDraftKey('old-survey'))).toBeNull();
    expect(window.localStorage.getItem(localDraftKey(SURVEY, 'tok'))).not.toBeNull();
    expect(window.localStorage.getItem('survey-session:x')).toBe('sess');
  });

  it('clearLocalDraft 는 그 키만 지운다', () => {
    writeLocalDraft(localDraftKey(SURVEY), input());
    writeLocalDraft(localDraftKey(SURVEY, 'tok'), input());
    clearLocalDraft(localDraftKey(SURVEY));
    expect(readLocalDraft(localDraftKey(SURVEY), NOW)).toBeNull();
    expect(readLocalDraft(localDraftKey(SURVEY, 'tok'), NOW)).not.toBeNull();
  });
});

describe('decideLocalDraftRestore — 다시 들어왔을 때 사본을 쓰는가', () => {
  const base = { expectedSessionId: 'sess-1', questions: QUESTIONS };

  it('사본이 없으면 지금 동작 그대로', () => {
    expect(decideLocalDraftRestore({ ...base, draft: null, resume: { kind: 'open', draftSeq: 0 } })).toEqual({
      action: 'ignore',
    });
  });

  it('종결된 응답이면 사본을 지운다', () => {
    expect(decideLocalDraftRestore({ ...base, draft: draft(), resume: { kind: 'concluded' } })).toEqual({
      action: 'discard',
    });
  });

  it('서버 순번이 이 기기가 아는 순번보다 작거나 같으면 사본 승 — 위치·개인정보 문항 id 도 넘긴다', () => {
    const d = draft({ knownSeq: 5, piiPending: ['q-name'] });
    for (const draftSeq of [0, 4, 5]) {
      expect(decideLocalDraftRestore({ ...base, draft: d, resume: { kind: 'open', draftSeq } })).toEqual({
        action: 'overlay',
        answers: { 'q-color': 'opt-1' },
        stepId: 'group:g2',
        piiPending: ['q-name'],
      });
    }
  });

  it('서버 순번이 더 크면(다른 기기·탭이 더 저장) 서버 승 — 사본을 지운다', () => {
    expect(
      decideLocalDraftRestore({ ...base, draft: draft({ knownSeq: 5 }), resume: { kind: 'open', draftSeq: 6 } }),
    ).toEqual({ action: 'discard' });
  });

  it('서버에 응답이 없으면 사본의 세션 값으로 이어 간다', () => {
    expect(decideLocalDraftRestore({ ...base, draft: draft(), resume: { kind: 'none' } })).toEqual({
      action: 'continue_without_row',
      sessionId: 'sess-1',
      answers: { 'q-color': 'opt-1' },
      stepId: 'group:g2',
      piiPending: [],
    });
  });

  it('공개 링크에서 다른 세션의 사본이면 지운다, 초대 링크는 세션을 비교하지 않는다', () => {
    const other = draft({ sessionId: 'sess-old' });
    expect(decideLocalDraftRestore({ ...base, draft: other, resume: { kind: 'open', draftSeq: 0 } })).toEqual({
      action: 'discard',
    });
    expect(
      decideLocalDraftRestore({ ...base, expectedSessionId: null, draft: other, resume: { kind: 'open', draftSeq: 0 } })
        .action,
    ).toBe('overlay');
  });

  it('재배포로 없어진 문항의 답·개인정보 문항 id 는 거르고, 남는 것이 없으면 지운다', () => {
    const d = draft({ answers: { 'q-gone': 'x', 'q-color': 'opt-1' }, piiPending: ['q-gone-pii', 'q-name'] });
    expect(decideLocalDraftRestore({ ...base, draft: d, resume: { kind: 'open', draftSeq: 0 } })).toEqual({
      action: 'overlay',
      answers: { 'q-color': 'opt-1' },
      stepId: 'group:g2',
      piiPending: ['q-name'],
    });
    const onlyGone = draft({ answers: { 'q-gone': 'x' }, piiPending: [] });
    expect(decideLocalDraftRestore({ ...base, draft: onlyGone, resume: { kind: 'open', draftSeq: 0 } })).toEqual({
      action: 'discard',
    });
  });

  it('지워진 보기를 가리키는 답은 걸러지고, 그 문항만 빠진다', () => {
    const d = draft({ answers: { 'q-color': 'opt-deleted', 'q-memo': '메모' } });
    const decision = decideLocalDraftRestore({ ...base, draft: d, resume: { kind: 'open', draftSeq: 0 } });
    expect(decision.action).toBe('overlay');
    if (decision.action === 'overlay') expect(decision.answers).toEqual({ 'q-memo': '메모' });
  });
});
