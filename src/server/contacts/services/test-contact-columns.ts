import type { ContactColumnDef, ContactColumnScheme } from '@/shared/contracts/contacts';
import { RESID_DEFAULT_LABEL } from '@/lib/operations/contacts-format';

type ContactColumnSchemeInput = Omit<ContactColumnScheme, 'columns'> & {
  readonly columns: readonly ContactColumnDef[];
};

const DEFAULTS: readonly ContactColumnDef[] = [
  { key: 'test_name', label: '이름', source: 'pii.test_name', piiType: 'name', order: 0 },
  { key: 'test_company', label: '회사', source: 'attrs.test_company', order: 0 },
  { key: 'test_region', label: '지역', source: 'attrs.test_region', order: 0 },
  {
    key: 'test_phone',
    label: '전화번호',
    source: 'pii.test_phone',
    piiType: 'phone',
    order: 0,
  },
  // 테스트 문자 회차를 받을 번호 자리. 일반 전화 열(가짜 전화번호)과 따로다 — 문자 번호 후보는
  // 휴대폰으로 암호화된 열뿐이라, 가짜 전화번호가 휴대폰 열에 들어가면 문자 후보가 된다.
  {
    key: 'test_mobile',
    label: '휴대폰',
    source: 'pii.test_mobile',
    piiType: 'mobile',
    order: 0,
  },
  {
    key: 'test_email',
    label: '이메일',
    source: 'pii.test_email',
    piiType: 'email',
    order: 0,
  },
];

/** 테스트 대상자 목록에도 실제 목록과 동일한 운영용 시스템 컬럼을 표시한다. */
const TEST_SYSTEM_COLUMNS: readonly ContactColumnDef[] = [
  { key: 'resid', label: RESID_DEFAULT_LABEL, source: 'system.resid', order: 0 },
  { key: 'contact_result', label: '컨택결과', source: 'system.contact_result', order: 0 },
  { key: 'email_count', label: '메일', source: 'system.email_count', order: 0 },
  { key: 'web', label: 'web', source: 'system.web', order: 0 },
  { key: 'contact_owner', label: '컨택원', source: 'system.contact_owner', order: 0 },
];

function isCompanyAttrsColumn(column: ContactColumnDef): boolean {
  return (
    column.source.startsWith('attrs.') &&
    /회사|기업|company/i.test(`${column.key} ${column.label}`)
  );
}

function isRegionAttrsColumn(column: ContactColumnDef): boolean {
  return (
    column.source.startsWith('attrs.') &&
    /지역|region/i.test(`${column.key} ${column.label}`)
  );
}

export function ensureTestContactColumns(
  real: ContactColumnSchemeInput | null,
  saved: ContactColumnSchemeInput | null,
): ContactColumnScheme {
  const base = structuredClone(
    saved ?? real ?? { version: 1, headerRow: 1, columns: [] },
  ) as ContactColumnScheme;
  const hasCompany = base.columns.some(isCompanyAttrsColumn);
  const hasRegion = base.columns.some(isRegionAttrsColumn);
  const missing = DEFAULTS.filter((column) => {
    if (column.piiType === 'name') {
      return !base.columns.some(
        (candidate) => candidate.piiType === 'name' || candidate.piiType === 'representative',
      );
    }
    if (column.piiType === 'phone') {
      return !base.columns.some(
        (candidate) => candidate.piiType === 'phone' || candidate.piiType === 'mobile',
      );
    }
    if (column.piiType === 'mobile') {
      return !base.columns.some((candidate) => candidate.piiType === 'mobile');
    }
    if (column.piiType === 'email') {
      return !base.columns.some((candidate) => candidate.piiType === 'email');
    }
    if (column.source === 'attrs.test_company') return !hasCompany;
    if (column.source === 'attrs.test_region') return !hasRegion;
    return false;
  });

  const existingSources = new Set(base.columns.map((column) => column.source));
  const missingSystemColumns = TEST_SYSTEM_COLUMNS.filter(
    (column) => !existingSources.has(column.source),
  );

  const columns = [...base.columns, ...missing, ...missingSystemColumns].map((column, index) => ({
    ...column,
    order: index + 1,
  }));
  return { ...base, columns };
}

export interface TestContactFieldBindings {
  name: { columnKey: string; fieldType: 'name' | 'representative' };
  company: { columnKey: string };
  region: { columnKey: string };
  /** 가짜 전화번호(000-0000-NNNN)를 넣을 일반 전화 열. 명단에 휴대폰 열만 있으면 없다(null) */
  phone: { columnKey: string; fieldType: 'phone' } | null;
  /** 받는 휴대폰 번호를 넣을 열 — 문자 발송 순서가 가장 앞선 휴대폰 열 */
  mobile: { columnKey: string; fieldType: 'mobile' };
  email: { columnKey: string; fieldType: 'email' };
}

/**
 * 컬럼 설정의 문자 발송 순서(`columns[].smsOrder`, 1부터). 순위를 준 열만 문자 번호 후보가 된다.
 * 필드를 여기서 직접 읽는다 — 순서 해석 모듈이 생기면 그것으로 바꾼다.
 */
function smsOrderOf(column: ContactColumnDef): number | null {
  const rank = (column as { smsOrder?: unknown }).smsOrder;
  return typeof rank === 'number' && Number.isInteger(rank) && rank >= 1 ? rank : null;
}

/**
 * 받는 휴대폰 번호를 넣을 열 — 문자가 실제로 꺼내 쓸 첫 열이어야 한다.
 * 순위를 준 휴대폰 열이 있으면 순위가 가장 앞선 열(순위 없는 열에 넣으면 후보가 아니라 「번호 없음」),
 * 없으면 휴대폰 열 전부가 후보이므로 스킴에서 처음 나오는 열.
 */
function findRecipientMobileColumn(scheme: ContactColumnScheme): ContactColumnDef | undefined {
  const mobiles = scheme.columns.filter(
    (column) => column.piiType === 'mobile' && column.source.startsWith('pii.'),
  );
  const ranked = mobiles
    .filter((column) => smsOrderOf(column) !== null)
    .sort((a, b) => (smsOrderOf(a) ?? 0) - (smsOrderOf(b) ?? 0) || a.order - b.order);
  return ranked[0] ?? mobiles[0];
}

export function resolveTestContactFieldBindings(
  scheme: ContactColumnScheme,
): TestContactFieldBindings {
  const name = scheme.columns.find(
    (column) => column.piiType === 'name' || column.piiType === 'representative',
  );
  const company = scheme.columns.find(isCompanyAttrsColumn);
  const region = scheme.columns.find(isRegionAttrsColumn);
  // 가짜 전화번호는 일반 전화 열에만 넣는다. 휴대폰 열에 넣으면 문자 번호 후보가 된다.
  const phone = scheme.columns.find((column) => column.piiType === 'phone');
  const mobile = findRecipientMobileColumn(scheme);
  const email = scheme.columns.find((column) => column.piiType === 'email');

  if (!name || (name.piiType !== 'name' && name.piiType !== 'representative')) {
    throw new Error('테스트 이름 컬럼을 찾을 수 없습니다.');
  }
  if (!company) throw new Error('테스트 회사 컬럼을 찾을 수 없습니다.');
  if (!region) throw new Error('테스트 지역 컬럼을 찾을 수 없습니다.');
  if (!mobile || mobile.piiType !== 'mobile') {
    throw new Error('테스트 휴대폰 컬럼을 찾을 수 없습니다.');
  }
  if (!email || email.piiType !== 'email') {
    throw new Error('테스트 이메일 컬럼을 찾을 수 없습니다.');
  }

  return {
    name: { columnKey: name.source.slice(4), fieldType: name.piiType },
    company: { columnKey: company.source.slice(6) },
    region: { columnKey: region.source.slice(6) },
    phone:
      phone?.piiType === 'phone'
        ? { columnKey: phone.source.slice(4), fieldType: phone.piiType }
        : null,
    mobile: { columnKey: mobile.source.slice(4), fieldType: mobile.piiType },
    email: { columnKey: email.source.slice(4), fieldType: email.piiType },
  };
}
