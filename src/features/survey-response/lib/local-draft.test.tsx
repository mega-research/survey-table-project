import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Question } from '@/types/survey';

import { makeQuestion } from '../../../../tests/helpers/question-factory';
import {
  appendSentSeq,
  clearLocalDraft,
  decideLocalDraftRestore,
  LOCAL_DRAFT_TTL_MS,
  type LocalDraft,
  localDraftKey,
  usesLocalDraft,
  nextDraftSeq,
  overlayLocalDraftAnswers,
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
// 보기형 표 — 표를 그린 radio. 입력 칸 값은 문항 답이 아니라 __optTexts__ 에 칸 id 로 실린다.
const choiceTable: Question = {
  ...makeQuestion.radio({ id: 'q-choice' }),
  tableRowsData: [
    {
      id: 'cr1',
      label: '연락',
      cells: [
        { id: 'cc-phone', content: '', type: 'input', piiEncrypted: true },
        { id: 'cc-note', content: '', type: 'input' },
      ],
    },
  ],
};
const QUESTIONS: Question[] = [name, color, memo, contactTable, choiceTable];

function input(overrides: Partial<WriteLocalDraftInput> = {}): WriteLocalDraftInput {
  return {
    sessionId: 'sess-1',
    versionId: 'v1',
    baseSeq: 3,
    sentSeqs: [],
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
    baseSeq: 3,
    sentSeqs: [],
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
    expect(decideLocalDraftRestore({ ...base, draft: null, resume: { kind: 'open', draftSeq: 3 } })).toEqual({
      action: 'ignore',
    });
  });

  it('종결된 응답이면 사본을 지운다', () => {
    expect(decideLocalDraftRestore({ ...base, draft: draft(), resume: { kind: 'concluded' } })).toEqual({
      action: 'discard',
    });
  });

  it('서버의 마지막 순번이 이 기기가 맞춘 순번이거나 보낸 순번이면 사본 승 — 위치·개인정보 문항 id 도 넘긴다', () => {
    // 맞춘 순번 3, 그 뒤 보낸 순번 412·907(성공 여부 모름 — 서버는 쓰기 전에 선점한다).
    const d = draft({ baseSeq: 3, sentSeqs: [412, 907], piiPending: ['q-name'] });
    for (const draftSeq of [3, 412, 907]) {
      expect(decideLocalDraftRestore({ ...base, draft: d, resume: { kind: 'open', draftSeq } })).toEqual({
        action: 'overlay',
        answers: { 'q-color': 'opt-1' },
        stepId: 'group:g2',
        piiPending: ['q-name'],
      });
    }
  });

  it('서버의 마지막 순번이 이 기기의 것이 아니면(다른 기기·탭이 썼거나 알 수 없음) 서버 승 — 사본을 지운다', () => {
    const d = draft({ baseSeq: 3, sentSeqs: [412] });
    for (const draftSeq of [0, 2, 400, 413, 9000]) {
      expect(decideLocalDraftRestore({ ...base, draft: d, resume: { kind: 'open', draftSeq } })).toEqual({
        action: 'discard',
      });
    }
  });

  it('두 기기가 같은 서버 순번에서 출발해도 다음 순번이 겹치지 않는다(1~1000 무작위 간격) — 옛 사본이 새 답을 덮지 않는다', () => {
    const spy = vi.spyOn(Math, 'random');
    spy.mockReturnValueOnce(0.1); // 기기 A: 3 → 104
    spy.mockReturnValueOnce(0.7); // 기기 B: 3 → 704
    const a = nextDraftSeq(3);
    const b = nextDraftSeq(3);
    expect(a).toBe(104);
    expect(b).toBe(704);
    // A 는 오프라인에서 a 를 보내려다 실패, B 가 b 로 저장 — A 를 다시 열면 서버 승.
    const aDraft = draft({ baseSeq: 3, sentSeqs: [a] });
    expect(decideLocalDraftRestore({ ...base, draft: aDraft, resume: { kind: 'open', draftSeq: b } }).action).toBe(
      'discard',
    );
  });

  it('다음 순번은 언제나 더 크고, 보낸 순번은 최근 100 개만 남긴다', () => {
    for (const current of [0, 5, 10_000]) {
      const next = nextDraftSeq(current);
      expect(next).toBeGreaterThan(current);
      expect(next).toBeLessThanOrEqual(current + 1000);
    }
    let sent: number[] = [];
    for (let i = 1; i <= 120; i += 1) sent = appendSentSeq(sent, i);
    expect(sent).toHaveLength(100);
    expect(sent[0]).toBe(21);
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
    expect(decideLocalDraftRestore({ ...base, draft: other, resume: { kind: 'open', draftSeq: 3 } })).toEqual({
      action: 'discard',
    });
    expect(
      decideLocalDraftRestore({ ...base, expectedSessionId: null, draft: other, resume: { kind: 'open', draftSeq: 3 } })
        .action,
    ).toBe('overlay');
  });

  it('재배포로 없어진 문항의 답·개인정보 문항 id 는 거르고, 남는 것이 없으면 지운다', () => {
    const d = draft({ answers: { 'q-gone': 'x', 'q-color': 'opt-1' }, piiPending: ['q-gone-pii', 'q-name'] });
    expect(decideLocalDraftRestore({ ...base, draft: d, resume: { kind: 'open', draftSeq: 3 } })).toEqual({
      action: 'overlay',
      answers: { 'q-color': 'opt-1' },
      stepId: 'group:g2',
      piiPending: ['q-name'],
    });
    const onlyGone = draft({ answers: { 'q-gone': 'x' }, piiPending: [] });
    expect(decideLocalDraftRestore({ ...base, draft: onlyGone, resume: { kind: 'open', draftSeq: 3 } })).toEqual({
      action: 'discard',
    });
  });

  it('지워진 보기를 가리키는 답은 걸러지고, 그 문항만 빠진다', () => {
    const d = draft({ answers: { 'q-color': 'opt-deleted', 'q-memo': '메모' } });
    const decision = decideLocalDraftRestore({ ...base, draft: d, resume: { kind: 'open', draftSeq: 3 } });
    expect(decision.action).toBe('overlay');
    if (decision.action === 'overlay') expect(decision.answers).toEqual({ 'q-memo': '메모' });
  });
});

describe('기타·상세 기재 사이드카의 개인정보 (Codex 리뷰)', () => {
  const key = localDraftKey(SURVEY);

  it('보기형 표의 개인정보 칸 글자는 사이드카에서도 빠지고, 다른 글자는 남는다', () => {
    writeLocalDraft(
      key,
      input({
        pending: {
          __optTexts__: {
            'q-table': { 'c-phone': '010-9999-0000', 'c-age': '서른' },
            'q-color': { 'opt-1': '기타 색' },
            'q-name': { x: '홍길동' },
          },
        },
      }),
    );
    const raw = window.localStorage.getItem(key) ?? '';
    expect(raw).not.toContain('010-9999-0000');
    expect(raw).not.toContain('홍길동');
    const saved = readLocalDraft(key, NOW);
    expect(saved?.answers).toEqual({
      __optTexts__: { 'q-table': { 'c-age': '서른' }, 'q-color': { 'opt-1': '기타 색' } },
    });
    expect(saved?.piiPending.sort()).toEqual(['q-name', 'q-table']);
  });
});

describe('overlayLocalDraftAnswers — 서버 답 위에 얹을 때 개인정보는 서버 값을 지킨다 (Codex 리뷰)', () => {
  it('개인정보 칸이 빠진 표를 얹으면 서버의 개인정보 칸은 남고 다른 칸은 사본 값', () => {
    const server = { 'q-table': { 'c-phone': '010-1111-2222', 'c-age': '40' }, 'q-color': 'opt-2' };
    const local = { 'q-table': { 'c-age': '41' } };
    expect(overlayLocalDraftAnswers(server, local, QUESTIONS)).toEqual({
      'q-table': { 'c-age': '41', 'c-phone': '010-1111-2222' },
    });
  });

  it('사이드카도 개인정보 항목은 서버 것을 지킨다', () => {
    const server = {
      __optTexts__: { 'q-table': { 'c-phone': '010-1111-2222', 'c-age': '마흔' }, 'q-name': { x: '홍' } },
    };
    const local = { __optTexts__: { 'q-table': { 'c-age': '마흔하나' }, 'q-color': { 'opt-1': '기타' } } };
    expect(overlayLocalDraftAnswers(server, local, QUESTIONS)).toEqual({
      __optTexts__: {
        'q-table': { 'c-age': '마흔하나', 'c-phone': '010-1111-2222' },
        'q-color': { 'opt-1': '기타' },
        'q-name': { x: '홍' },
      },
    });
  });

  it('개인정보가 없는 문항은 사본 값 그대로', () => {
    expect(overlayLocalDraftAnswers({ 'q-color': 'opt-2' }, { 'q-color': 'opt-1' }, QUESTIONS)).toEqual({
      'q-color': 'opt-1',
    });
  });
});

describe('보기형 표(radio)의 개인정보 입력 칸 (Codex 재리뷰)', () => {
  it('사이드카에서 빠지고 메모 칸은 남으며, 되살릴 때 서버의 전화번호를 지킨다', () => {
    const key = localDraftKey(SURVEY);
    writeLocalDraft(
      key,
      input({ pending: { __optTexts__: { 'q-choice': { 'cc-phone': '010-5555-6666', 'cc-note': '저녁에' } } } }),
    );
    expect(window.localStorage.getItem(key) ?? '').not.toContain('010-5555-6666');
    const saved = readLocalDraft(key, NOW);
    expect(saved?.answers).toEqual({ __optTexts__: { 'q-choice': { 'cc-note': '저녁에' } } });
    expect(saved?.piiPending).toEqual(['q-choice']);
    expect(
      overlayLocalDraftAnswers(
        { __optTexts__: { 'q-choice': { 'cc-phone': '010-1111-2222', 'cc-note': '아침' } } },
        saved!.answers,
        QUESTIONS,
      ),
    ).toEqual({ __optTexts__: { 'q-choice': { 'cc-note': '저녁에', 'cc-phone': '010-1111-2222' } } });
  });
});

describe('usesLocalDraft — 사본을 쓰는 세션인가 (쓰기·읽기 공용 판정, C5)', () => {
  const REAL = {
    isAdminEdit: false,
    isPreview: false,
    isTestSession: false,
    isTargetTestSession: false,
    testToken: null,
  } as const;

  it('실응답(공개 링크·초대 링크)만 쓴다', () => {
    expect(usesLocalDraft(REAL)).toBe(true);
    expect(usesLocalDraft({ ...REAL, testToken: undefined })).toBe(true);
  });

  it.each([
    ['관리자 수정', { isAdminEdit: true }],
    ['미리보기', { isPreview: true }],
    ['유효 테스트 세션', { isTestSession: true }],
    ['테스트 대상자', { isTestSession: true, isTargetTestSession: true }],
    // 화면에서는 생기지 않는 조합이지만 훅이 값을 따로 받으므로 어느 하나만 켜져도 쓰지 않는다.
    ['테스트 대상자 표시만', { isTargetTestSession: true }],
    ['테스트 링크 토큰만', { testToken: 'test-tok' }],
  ])('%s 은 쓰지 않는다', (_label, patch) => {
    expect(usesLocalDraft({ ...REAL, ...patch })).toBe(false);
  });
});
