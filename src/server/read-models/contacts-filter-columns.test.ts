import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import { buildClauseSql } from '@/lib/operations/contacts-filter-sql.server';
import {
  CONTACT_COLUMN_DEFINITIONS,
  FILTER_NONE_VALUE,
  FILTER_NOT_NONE_VALUE,
  contactColumnKindOf,
  type ContactColumnDefinition,
  type ContactColumnKind,
  HEADER_FILTER_MODES,
  HEADER_FILTER_VALUE_SEPARATOR as SEP,
  defaultFilterValueForSource,
  type FilterCondition,
  type HeaderFilterMode,
} from '@/lib/operations/filter-shared';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import {
  CONTACT_SYSTEM_COLUMN_SOURCES,
  type ContactColumnScheme,
  type ContactResultCode,
} from '@/shared/contracts/contacts';

import { loadContactFilterContext } from './contact-filter-resolution';
import { buildColumnCandidates } from './contacts';
import {
  parseClausesFromUrl,
  parseHeaderFiltersFromUrl,
  type ColumnCandidate,
} from './contacts-filter-parse';

/**
 * 조사 대상 목록의 열 전체를 한 표로 훑는다 — 열 종류(시스템 열 여섯 · 명단 열 · 개인정보 열)마다
 * 조건 줄 파서가 받는 값 · 열 머리 파서가 받는 모드 · SQL 술어 · 고른 직후 값 · 후보에 서는 조건.
 *
 * 기대 표는 이 파일이 손으로 적는다(구현 상수를 다시 읽어 비교하지 않는다 — 그러면 구현이 스스로를
 * 채점한다). 열을 하나 더하면 `COLUMNS` 에 한 줄을 더해야 이 파일이 그 열을 본다.
 */

vi.mock('./contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./contacts')>()),
  getContactColumnScheme: vi.fn(async () => SCHEME),
  getContactResultCodes: vi.fn(async () => RESULT_CODES),
}));
vi.mock('./contact-assignment-options', () => ({
  listAssignmentOptions: vi.fn(async () => [{ id: OWNER_ID, name: '10차', order: 1 }]),
}));

const OWNER_ID = '11111111-1111-4111-8111-111111111111';

const RESULT_CODES: ContactResultCode[] = [
  { code: '01', label: '01.응답 완료', status: 'positive' },
  { code: '13.수신거부', label: '13.수신거부', status: 'neutral' },
] as ContactResultCode[];

const SCHEME: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
    { key: '지역', label: '지역', source: 'attrs.지역', order: 2 },
    { key: '이메일', label: '이메일', source: 'pii.이메일', order: 3, piiType: 'email' },
    { key: 'contact_result', label: '컨택결과', source: 'system.contact_result', order: 4 },
    { key: 'email_count', label: '메일', source: 'system.email_count', order: 5 },
    { key: 'link_click', label: '링크 클릭', source: 'system.link_click', order: 6 },
    { key: 'web', label: 'web', source: 'system.web', order: 7 },
    { key: 'contact_owner', label: '컨택원', source: 'system.contact_owner', order: 8 },
    { key: 'sms_status', label: '문자', source: 'system.sms_status', order: 9 },
  ],
};

const ALL_SOURCES = SCHEME.columns.map((c) => c.source);

interface ColumnExpectation {
  /** 조건 줄 — 받는 값과 그 절의 모드 */
  clauseAccepts: Array<{ value: string; mode: FilterCondition['mode'] }>;
  /** 조건 줄 — 버리는 값 */
  clauseRejects: string[];
  /** 열 머리 — 받는 모드와 값 하나 */
  headerAccepts: Array<{ mode: HeaderFilterMode; hv: string }>;
  /** 고른 직후 값 */
  defaultValue: string;
}

const COLUMNS: Record<string, ColumnExpectation> = {
  'system.resid': {
    clauseAccepts: [
      { value: '1-3, 7', mode: 'idlist' },
      { value: '짝수', mode: 'idlist' },
      // 비숫자 입력은 text 절로 남고 SQL 이 FALSE 다(정수 열이라) — 아래 SQL 표에서 따로 본다.
      { value: '가나', mode: 'text' },
    ],
    clauseRejects: [],
    headerAccepts: [],
    defaultValue: '',
  },
  'system.contact_result': {
    clauseAccepts: [
      { value: '01', mode: 'enum' },
      { value: FILTER_NONE_VALUE, mode: 'enum' },
      { value: `${SEP}01${SEP}${FILTER_NONE_VALUE}${SEP}`, mode: 'in' },
    ],
    clauseRejects: ['99'],
    headerAccepts: [{ mode: 'in', hv: `01${SEP}${FILTER_NONE_VALUE}` }],
    defaultValue: '',
  },
  'system.web': {
    clauseAccepts: [
      { value: 'completed', mode: 'boolean' },
      { value: 'none', mode: 'boolean' },
      { value: 'false', mode: 'boolean' },
    ],
    clauseRejects: ['응답'],
    headerAccepts: [{ mode: 'in', hv: `completed${SEP}drop` }],
    defaultValue: 'completed',
  },
  'system.email_count': {
    clauseAccepts: [
      { value: 'opened', mode: 'boolean' },
      { value: 'none', mode: 'boolean' },
    ],
    clauseRejects: ['열람'],
    headerAccepts: [{ mode: 'in', hv: `opened${SEP}none` }],
    defaultValue: 'delivered',
  },
  'system.link_click': {
    clauseAccepts: [
      { value: 'clicked', mode: 'boolean' },
      { value: 'not_clicked', mode: 'boolean' },
      { value: 'none', mode: 'boolean' },
    ],
    clauseRejects: ['있음'],
    headerAccepts: [{ mode: 'in', hv: `clicked${SEP}none` }],
    defaultValue: 'not_clicked',
  },
  'system.contact_owner': {
    clauseAccepts: [
      { value: OWNER_ID, mode: 'enum' },
      { value: FILTER_NONE_VALUE, mode: 'enum' },
    ],
    clauseRejects: ['99999999-9999-4999-8999-999999999999'],
    headerAccepts: [{ mode: 'in', hv: `${OWNER_ID}${SEP}${FILTER_NONE_VALUE}` }],
    defaultValue: '',
  },
  'system.sms_status': {
    clauseAccepts: [
      { value: 'failed', mode: 'boolean' },
      { value: 'none', mode: 'boolean' },
      { value: `${SEP}failed${SEP}optout${SEP}`, mode: 'in' },
    ],
    clauseRejects: ['실패', `${SEP}failed${SEP}bogus${SEP}`],
    headerAccepts: [{ mode: 'in', hv: `pending${SEP}optout` }],
    defaultValue: 'failed',
  },
  'attrs.지역': {
    clauseAccepts: [
      { value: '서울', mode: 'text' },
      { value: '3', mode: 'idlist' },
      { value: '홀수', mode: 'idlist' },
      { value: `${SEP}서울${SEP}부산${SEP}`, mode: 'in' },
    ],
    clauseRejects: [],
    headerAccepts: [
      { mode: 'in', hv: `서울${SEP}${FILTER_NONE_VALUE}` },
      { mode: 'in', hv: FILTER_NOT_NONE_VALUE },
      { mode: 'text', hv: '서' },
    ],
    defaultValue: '',
  },
  'pii.이메일': {
    clauseAccepts: [{ value: 'a@example.com', mode: 'exact' }],
    clauseRejects: [],
    headerAccepts: [
      { mode: 'exact', hv: 'a@example.com' },
      { mode: 'in', hv: FILTER_NONE_VALUE },
      { mode: 'in', hv: FILTER_NOT_NONE_VALUE },
    ],
    defaultValue: '',
  },
};

const CANDIDATES: ColumnCandidate[] = buildColumnCandidates(SCHEME, {
  includeContactOwner: true,
  includeLinkClick: true,
});
const HOOKS = { assignmentIds: new Set([OWNER_ID]), smsMobileOrder: null };
const dialect = new PgDialect();

function parseClause(source: string, value: string) {
  return parseClausesFromUrl([source], [value], [''], CANDIDATES, RESULT_CODES, HOOKS)[0];
}
function parseHeader(source: string, mode: string, hv: string) {
  return parseHeaderFiltersFromUrl([source], [mode], [hv], CANDIDATES, RESULT_CODES, HOOKS)[0];
}
function sqlText(cond: FilterCondition): string {
  return dialect.sqlToQuery(buildClauseSql(cond)).sql.trim();
}

describe('조사 대상 열 대조 표', () => {
  it('표가 스킴의 열 전부를 덮는다', () => {
    expect(Object.keys(COLUMNS).sort()).toEqual([...ALL_SOURCES].sort());
  });

  describe.each(Object.entries(COLUMNS))('%s', (source, exp) => {
    it('조건 줄이 받는 값은 그 모드의 절이 되고, SQL 은 FALSE 가 아니다', () => {
      for (const { value, mode } of exp.clauseAccepts) {
        const clause = parseClause(source, value);
        expect(clause, `${source} ← ${value}`).toBeDefined();
        expect(clause!.condition.mode).toBe(mode);
        expect(clause!.condition.source).toBe(source);
        // 시스템ID 의 비숫자 입력만 FALSE 다(정수 열 — 「없는 번호」).
        const isResidText = source === 'system.resid' && mode === 'text';
        expect(sqlText(clause!.condition) === 'FALSE', `${source} ← ${value}`).toBe(isResidText);
      }
    });

    it('조건 줄이 버리는 값', () => {
      for (const value of exp.clauseRejects) {
        expect(parseClause(source, value), `${source} ← ${value}`).toBeUndefined();
      }
    });

    it('열 머리 파서가 받는 모드만 받고, SQL 은 FALSE 가 아니다', () => {
      for (const { mode, hv } of exp.headerAccepts) {
        const parsed = parseHeader(source, mode, hv);
        expect(parsed, `${source} ${mode} ${hv}`).toBeDefined();
        expect(sqlText(parsed!.condition)).not.toBe('FALSE');
      }
      const accepted = new Set(exp.headerAccepts.map((h) => h.mode));
      for (const mode of HEADER_FILTER_MODES) {
        if (accepted.has(mode)) continue;
        expect(parseHeader(source, mode, 'x'), `${source} ${mode}`).toBeUndefined();
      }
    });

    it('조건 줄에서 고른 직후 값', () => {
      expect(defaultFilterValueForSource(source)).toBe(exp.defaultValue);
    });
  });
});

describe('조사 대상 열 대조 표 — 후보에 서는 조건', () => {
  async function candidates(opts: {
    isExternal: boolean;
    surface: 'contacts' | 'mail' | 'assignments';
    canViewMail?: boolean;
  }) {
    const ctx = await loadContactFilterContext('s1', 'real', {
      ...opts,
      share: FIELDWORK_SHARE_ALL,
    });
    return {
      column: ctx.columnCandidates.map((c) => c.source),
      header: ctx.headerCandidates.map((c) => c.source),
      scheme: ctx.scheme?.columns.map((c) => c.source) ?? [],
      assignmentOptions: ctx.assignmentOptions.length,
    };
  }

  it('내부 조사 대상 목록은 열 전부를 받는다', async () => {
    const r = await candidates({ isExternal: false, surface: 'contacts' });
    expect(r.column).toEqual(['system.all', ...ALL_SOURCES]);
    expect(r.header).toEqual(r.column);
    expect(r.scheme).toEqual(ALL_SOURCES);
    expect(r.assignmentOptions).toBe(1);
  });

  it('컨택원 수정 화면은 링크 클릭 · 문자만 후보에서 뺀다(열은 남는다)', async () => {
    const r = await candidates({ isExternal: false, surface: 'assignments' });
    expect(r.column).toEqual([
      'system.all',
      ...ALL_SOURCES.filter((s) => s !== 'system.link_click' && s !== 'system.sms_status'),
    ]);
    expect(r.scheme).toEqual(ALL_SOURCES);
  });

  it('외부 주체는 컨택원 열 · 후보 · 선택지가 없다', async () => {
    const r = await candidates({ isExternal: true, surface: 'contacts' });
    const without = ALL_SOURCES.filter((s) => s !== 'system.contact_owner');
    expect(r.scheme).toEqual(without);
    expect(r.column).toEqual(['system.all', ...without]);
    expect(r.assignmentOptions).toBe(0);
  });

  it('메일 축을 못 보면 메일 · 링크 클릭 · 문자 열이 빠진다', async () => {
    const r = await candidates({ isExternal: true, surface: 'contacts', canViewMail: false });
    const without = ALL_SOURCES.filter(
      (s) =>
        ![
          'system.contact_owner',
          'system.email_count',
          'system.link_click',
          'system.sms_status',
        ].includes(s),
    );
    expect(r.scheme).toEqual(without);
    expect(r.column).toEqual(['system.all', ...without]);
  });

  it('단체 메일 위저드는 열 머리 후보에 미리보기 고정 열을 덧붙인다(이미 있는 열은 그대로)', async () => {
    const r = await candidates({ isExternal: false, surface: 'mail' });
    expect(r.header).toEqual(r.column);
  });

  it('단체 메일 위저드 — 스킴에 없는 고정 열은 열 머리 후보에만 붙는다', async () => {
    const contacts = await import('./contacts');
    vi.mocked(contacts.getContactColumnScheme).mockResolvedValueOnce({
      ...SCHEME,
      columns: SCHEME.columns.filter((c) => !c.source.startsWith('system.') || c.source === 'system.resid'),
    } as never);
    const r = await candidates({ isExternal: false, surface: 'mail' });
    expect(r.column).toEqual(['system.all', 'system.resid', 'attrs.지역', 'pii.이메일']);
    expect(r.header).toEqual([
      ...r.column,
      'system.web',
      'system.email_count',
      'system.link_click',
      'system.contact_result',
    ]);
  });
});

/**
 * 열 정의 표(`CONTACT_COLUMN_DEFINITIONS`) = 위 대조 표가 확인한 동작. 표의 칸을 바꾸면 여기와 위 동작 단언이
 * 함께 움직여야 한다 — 칸만 바꾸고 동작이 따라가지 않거나 그 반대면 둘 중 하나가 빨개진다.
 */
describe('조사 대상 열 정의 표', () => {
  const ON = {
    mailAxis: false,
    internalOnly: false,
    inAssignmentEditor: true,
    hiddenInGuestConsole: false,
    hiddenInFieldworkAccountConsole: false,
  };
  const EXPECTED_DEFINITIONS: Record<ContactColumnKind, ContactColumnDefinition> = {
    'system.resid': {
      filterMode: 'idlist',
      headerFilter: false,
      choices: null,
      emptyChoiceValue: null,
      defaultValue: '',
      sortKey: 'resid',
      ...ON,
    },
    'system.contact_result': {
      filterMode: 'choices',
      headerFilter: true,
      choices: 'resultCodes',
      emptyChoiceValue: FILTER_NONE_VALUE,
      defaultValue: '',
      sortKey: null,
      ...ON,
    },
    'system.web': {
      filterMode: 'choices',
      headerFilter: true,
      choices: 'web',
      emptyChoiceValue: 'none',
      defaultValue: 'completed',
      sortKey: 'webActivity',
      ...ON,
    },
    'system.email_count': {
      filterMode: 'choices',
      headerFilter: true,
      choices: 'mail',
      emptyChoiceValue: 'none',
      defaultValue: 'delivered',
      sortKey: 'mailStatus',
      ...ON,
      mailAxis: true,
      hiddenInGuestConsole: true,
      hiddenInFieldworkAccountConsole: true,
    },
    'system.link_click': {
      filterMode: 'choices',
      headerFilter: true,
      choices: 'linkClick',
      emptyChoiceValue: 'none',
      defaultValue: 'not_clicked',
      sortKey: null,
      ...ON,
      mailAxis: true,
      inAssignmentEditor: false,
      hiddenInGuestConsole: true,
      hiddenInFieldworkAccountConsole: true,
    },
    'system.sms_status': {
      filterMode: 'choices',
      headerFilter: true,
      choices: 'smsStatus',
      emptyChoiceValue: 'none',
      defaultValue: 'failed',
      sortKey: 'smsStatus',
      ...ON,
      mailAxis: true,
      inAssignmentEditor: false,
      hiddenInGuestConsole: true,
      hiddenInFieldworkAccountConsole: true,
    },
    'system.contact_owner': {
      filterMode: 'choices',
      headerFilter: true,
      choices: 'assignments',
      emptyChoiceValue: FILTER_NONE_VALUE,
      defaultValue: '',
      sortKey: 'owner',
      ...ON,
      internalOnly: true,
      hiddenInFieldworkAccountConsole: true,
    },
    attrs: {
      filterMode: 'values',
      headerFilter: true,
      choices: null,
      emptyChoiceValue: null,
      defaultValue: '',
      sortKey: 'byColumn',
      ...ON,
    },
    pii: {
      filterMode: 'exact',
      headerFilter: true,
      choices: null,
      emptyChoiceValue: null,
      defaultValue: '',
      sortKey: null,
      ...ON,
    },
  };

  it('정의 표가 기대 표와 같다', () => {
    expect(CONTACT_COLUMN_DEFINITIONS).toEqual(EXPECTED_DEFINITIONS);
  });

  it('열 종류는 계약의 시스템 열 전부 + 명단 열 + 개인정보 열이다', () => {
    expect(Object.keys(CONTACT_COLUMN_DEFINITIONS).sort()).toEqual(
      [...CONTACT_SYSTEM_COLUMN_SOURCES, 'attrs', 'pii'].sort(),
    );
    expect(ALL_SOURCES.map((s) => contactColumnKindOf(s))).toEqual([
      'system.resid',
      'attrs',
      'pii',
      'system.contact_result',
      'system.email_count',
      'system.link_click',
      'system.web',
      'system.contact_owner',
      'system.sms_status',
    ]);
    expect(contactColumnKindOf('system.all')).toBeNull();
    expect(contactColumnKindOf('answer.q1')).toBeNull();
  });
});
