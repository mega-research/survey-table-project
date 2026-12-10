import { describe, expect, it } from 'vitest';

import type { ContactColumnScheme } from '@/shared/contracts/contacts';
import {
  buildDownloadCandidates,
  fieldworkLinkDownloadOptions,
  INVITE_URL_SOURCE,
  resolveExportColumns,
  formatExportCell,
  type ContactExportRowData,
} from '@/lib/operations/contacts-export-format';

function makeScheme(): ContactColumnScheme {
  return {
    version: 1,
    headerRow: 1,
    columns: [
      { key: 'resid', label: '번호', source: 'system.resid', order: 0 },
      { key: 'contact_result', label: '컨택결과', source: 'system.contact_result', order: 1 },
      { key: 'email_count', label: '메일', source: 'system.email_count', order: 2 },
      { key: 'web', label: 'web', source: 'system.web', order: 3 },
      { key: 'contact_owner', label: '면접원', source: 'system.contact_owner', order: 4 },
      { key: '회사명', label: '회사명', source: 'attrs.회사명', order: 5 },
      { key: '비고', label: '비고', source: 'attrs.비고', order: 6, hidden: true },
      { key: '이메일', label: '이메일', source: 'pii.이메일', order: 7, piiType: 'email' },
    ],
  };
}

describe('buildDownloadCandidates', () => {
  it('스킴 순서 유지 + hidden 포함 + contact_owner 제외 + 초대링크 끝에 추가', () => {
    const candidates = buildDownloadCandidates(makeScheme());
    expect(candidates.map((c) => c.source)).toEqual([
      'system.resid',
      'system.contact_result',
      'system.email_count',
      'system.web',
      'attrs.회사명',
      'attrs.비고',
      'pii.이메일',
      // 스킴에 없는 「링크 클릭」은 폴백 후보로 뒤에 붙는다(읽기 보정을 거친 스킴이면 「메일」 뒤에 선다).
      'system.link_click',
      'system.sms_status',
      INVITE_URL_SOURCE,
    ]);
  });

  it('기본 체크는 non-hidden 스킴 컬럼만, 초대링크는 미체크', () => {
    const candidates = buildDownloadCandidates(makeScheme());
    const bySource = new Map(candidates.map((c) => [c.source, c.defaultChecked]));
    expect(bySource.get('attrs.회사명')).toBe(true);
    expect(bySource.get('attrs.비고')).toBe(false);
    expect(bySource.get(INVITE_URL_SOURCE)).toBe(false);
  });

  it('스킴에 없는 시스템 특수 컬럼은 폴백 라벨로 뒤에 추가된다', () => {
    const scheme: ContactColumnScheme = {
      version: 1,
      headerRow: 1,
      columns: [{ key: 'resid', label: '번호', source: 'system.resid', order: 0 }],
    };
    const candidates = buildDownloadCandidates(scheme);
    expect(candidates.map((c) => c.source)).toEqual([
      'system.resid',
      'system.contact_result',
      'system.email_count',
      'system.link_click',
      'system.sms_status',
      'system.web',
      INVITE_URL_SOURCE,
    ]);
    const invite = candidates.find((c) => c.source === INVITE_URL_SOURCE);
    expect(invite?.label).toBe('초대링크');
    expect(invite?.defaultChecked).toBe(false);
  });
});

/**
 * 외주 실사 링크의 후보 (2026-12-03) — 목록에 보이는 열만, 메일 축(메일 상태·링크 클릭)은 `mail.view` 가
 * 있을 때만. 다이얼로그와 라우트가 같은 규칙을 지나므로 주소의 cols 로 숨긴 열·메일 열을 받아 가지 못한다.
 */
describe('외주 실사 링크의 다운로드 후보', () => {
  const linkOptions = fieldworkLinkDownloadOptions(new Set(['contacts.view', 'contacts.export']));

  it('숨긴 열·메일 열·링크 클릭이 후보에 없다', () => {
    const sources = buildDownloadCandidates(makeScheme(), linkOptions).map((c) => c.source);
    expect(sources).not.toContain('attrs.비고');
    expect(sources).not.toContain('system.email_count');
    expect(sources).not.toContain('system.link_click');
    expect(sources).not.toContain('system.contact_owner');
    expect(sources).toEqual(
      expect.arrayContaining(['system.resid', 'attrs.회사명', 'pii.이메일', INVITE_URL_SOURCE]),
    );
  });

  it('주소의 cols 로 숨긴 열·메일 열을 요청해도 서버가 버린다', () => {
    const cols = resolveExportColumns(
      ['attrs.회사명', 'attrs.비고', 'system.email_count', 'system.link_click'],
      makeScheme(),
      linkOptions,
    );
    expect(cols.map((c) => c.source)).toEqual(['attrs.회사명']);
  });

  it('mail.view 가 있으면 메일 축은 돌아온다 — 숨긴 열은 그대로 빠진다', () => {
    const options = fieldworkLinkDownloadOptions(new Set(['contacts.export', 'mail.view']));
    const sources = buildDownloadCandidates(makeScheme(), options).map((c) => c.source);
    expect(sources).toContain('system.email_count');
    expect(sources).not.toContain('attrs.비고');
  });

  it('내부 계정 기본값은 종전 그대로 — 숨긴 열도 고를 수 있다', () => {
    const sources = buildDownloadCandidates(makeScheme()).map((c) => c.source);
    expect(sources).toContain('attrs.비고');
    expect(sources).toContain('system.email_count');
  });
});

describe('resolveExportColumns', () => {
  it('화이트리스트 매칭 컬럼만 라벨과 함께 반환하고 순서는 요청 순서를 따른다', () => {
    const cols = resolveExportColumns(
      ['attrs.회사명', INVITE_URL_SOURCE, 'system.resid'],
      makeScheme(),
    );
    expect(cols).toEqual([
      { source: 'attrs.회사명', label: '회사명' },
      { source: INVITE_URL_SOURCE, label: '초대링크' },
      { source: 'system.resid', label: '번호' },
    ]);
  });

  it('스킴에 없는 source·contact_owner·중복은 무시한다', () => {
    const cols = resolveExportColumns(
      ['attrs.없는키', 'system.contact_owner', 'system.resid', 'system.resid'],
      makeScheme(),
    );
    expect(cols).toEqual([{ source: 'system.resid', label: '번호' }]);
  });

  it('빈 입력이면 빈 배열', () => {
    expect(resolveExportColumns([], makeScheme())).toEqual([]);
  });
});

function makeRow(overrides: Partial<ContactExportRowData> = {}): ContactExportRowData {
  return {
    resid: 7,
    attrs: { 회사명: '메가리서치' },
    piiPlain: { 이메일: 'a@b.co' },
    latestResultCode: null,
    latestAttemptNo: null,
    latestMailStatus: null,
    linkClick: null,
    progressPct: null,
    responseStatus: null,
    inviteCode: 'abc123',
    ...overrides,
  };
}

describe('formatExportCell', () => {
  const base = 'https://s.example.com';

  it('system.resid 는 숫자 그대로', () => {
    expect(formatExportCell('system.resid', makeRow(), base)).toBe(7);
  });

  it('attrs 는 키 값, 없으면 빈 문자열', () => {
    expect(formatExportCell('attrs.회사명', makeRow(), base)).toBe('메가리서치');
    expect(formatExportCell('attrs.없음', makeRow(), base)).toBe('');
  });

  it('pii 는 복호화 평문, 없으면 빈 문자열', () => {
    expect(formatExportCell('pii.이메일', makeRow(), base)).toBe('a@b.co');
    expect(formatExportCell('pii.전화', makeRow(), base)).toBe('');
  });

  it('회차결과는 [회차] 코드 형태, 없으면 빈 문자열', () => {
    const row = makeRow({ latestResultCode: '부재', latestAttemptNo: 2 });
    expect(formatExportCell('system.contact_result', row, base)).toBe('[2] 부재');
    expect(formatExportCell('system.contact_result', makeRow(), base)).toBe('');
  });

  it('메일 상태는 한국어 라벨, 없으면 빈 문자열', () => {
    const row = makeRow({ latestMailStatus: 'delivered' });
    expect(formatExportCell('system.email_count', row, base)).toBe('전달 완료');
    expect(formatExportCell('system.email_count', makeRow(), base)).toBe('');
  });

  it('링크 클릭은 있음 / 없음, 발송 이력이 없으면 빈 문자열', () => {
    expect(formatExportCell('system.link_click', makeRow({ linkClick: 'clicked' }), '')).toBe('있음');
    expect(formatExportCell('system.link_click', makeRow({ linkClick: 'not_clicked' }), '')).toBe('없음');
    expect(formatExportCell('system.link_click', makeRow(), '')).toBe('');
  });

  it('web 은 목록 표와 같은 상태 어휘 — 완료는 라벨만, 미완료는 진행율 부속, 응답없음은 빈 문자열', () => {
    expect(
      formatExportCell('system.web', makeRow({ responseStatus: 'completed', progressPct: 100 }), base),
    ).toBe('완료');
    expect(
      formatExportCell('system.web', makeRow({ responseStatus: 'in_progress', progressPct: 45 }), base),
    ).toBe('진행중 45%');
    expect(
      formatExportCell('system.web', makeRow({ responseStatus: 'drop', progressPct: 0 }), base),
    ).toBe('이탈 0%');
    // 첫 답변 전이라 진행율이 아직 없는 미완료 행은 라벨만
    expect(
      formatExportCell('system.web', makeRow({ responseStatus: 'drop' }), base),
    ).toBe('이탈');
    expect(formatExportCell('system.web', makeRow(), base)).toBe('');
  });

  it('web 자격 미달은 rawdata 엑셀과 같은 완료 계열 표기, 진행율 부속은 유지', () => {
    expect(
      formatExportCell(
        'system.web',
        makeRow({ responseStatus: 'screened_out', progressPct: 62 }),
        base,
      ),
    ).toBe('완료(자격 미달) 62%');
    expect(
      formatExportCell('system.web', makeRow({ responseStatus: 'screened_out' }), base),
    ).toBe('완료(자격 미달)');
  });

  it('초대링크는 baseUrl/i/inviteCode', () => {
    expect(formatExportCell('system.invite_url', makeRow(), base)).toBe(
      'https://s.example.com/i/abc123',
    );
  });
});
