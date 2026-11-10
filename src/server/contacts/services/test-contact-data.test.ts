import { describe, expect, it } from 'vitest';

import type { ContactColumnDef } from '@/shared/contracts/contacts';

import {
  ensureTestContactColumns,
  resolveTestContactFieldBindings,
} from './test-contact-columns';
import { TEST_CONTACT_FIXTURES } from './test-contact-fixtures';

// 문자 발송 순서(`smsOrder`)는 컬럼 설정 JSONB 의 필드다 — 계약 타입에 실리기 전에도 저장된 값을 읽는다.
function withSmsOrder(column: ContactColumnDef, smsOrder: number): ContactColumnDef {
  const ranked = { ...column, smsOrder };
  return ranked;
}

describe('테스트 대상자 기본 데이터', () => {
  it('20개의 명백한 합성 fixture를 제공한다', () => {
    expect(TEST_CONTACT_FIXTURES).toHaveLength(20);
    expect(new Set(TEST_CONTACT_FIXTURES.map((row) => row.name)).size).toBe(20);
    expect(TEST_CONTACT_FIXTURES.every((row) => row.phone.startsWith('000-'))).toBe(true);
    expect(new Set(TEST_CONTACT_FIXTURES.map((row) => row.region))).toEqual(
      new Set(['서울', '부산', '대전', '광주']),
    );
  });

  it('실제 스킴을 변경하지 않고 빠진 네 의미 컬럼만 보충한다', () => {
    const real = {
      version: 1,
      headerRow: 1,
      columns: [
        {
          key: '담당자',
          label: '담당자',
          source: 'pii.담당자',
          piiType: 'name',
          order: 1,
        },
      ],
    } as const;
    const test = ensureTestContactColumns(real, null);
    expect(test).not.toBe(real);
    expect(test.columns.filter((column) => column.piiType === 'name')).toHaveLength(1);
    expect(test.columns.some((column) => column.source === 'attrs.test_company')).toBe(true);
    expect(test.columns.some((column) => column.source === 'attrs.test_region')).toBe(true);
    expect(test.columns.some((column) => column.piiType === 'phone')).toBe(true);
    expect(test.columns.some((column) => column.piiType === 'email')).toBe(true);
    expect(test.columns.map((column) => column.source)).toEqual(
      expect.arrayContaining([
        'system.resid',
        'system.contact_result',
        'system.email_count',
        'system.web',
        'system.contact_owner',
      ]),
    );
    expect(real.columns).toHaveLength(1);
  });

  it('보관된 테스트 스킴이 있으면 실제 스킴을 다시 복사하지 않는다', () => {
    const saved = {
      version: 1,
      headerRow: 1,
      columns: [{ key: 'custom', label: '사용자 컬럼', source: 'attrs.custom', order: 1 }],
    } as const;
    const result = ensureTestContactColumns(null, saved);
    expect(result.columns.map((column) => column.source)).toEqual(
      expect.arrayContaining([
        'attrs.custom',
        'system.resid',
        'system.contact_result',
        'system.email_count',
        'system.web',
        'system.contact_owner',
      ]),
    );
    expect(result).not.toBe(saved);
  });

  it('복사된 의미 컬럼의 실제 저장 key를 해석한다', () => {
    const scheme = ensureTestContactColumns(
      {
        version: 1,
        headerRow: 1,
        columns: [
          {
            key: '담당자',
            label: '담당자',
            source: 'pii.담당자',
            piiType: 'representative',
            order: 1,
          },
          { key: '소속', label: '회사명', source: 'attrs.소속', order: 2 },
        ],
      },
      null,
    );
    expect(resolveTestContactFieldBindings(scheme)).toMatchObject({
      name: { columnKey: '담당자', fieldType: 'representative' },
      company: { columnKey: '소속' },
      region: { columnKey: 'test_region' },
    });
  });

  it('PII와 시스템 회사 라벨은 attrs 회사 컬럼으로 오인하지 않고 기본 컬럼을 보충한다', () => {
    const scheme = ensureTestContactColumns(
      {
        version: 1,
        headerRow: 1,
        columns: [
          {
            key: '회사 담당자',
            label: '회사 담당자',
            source: 'pii.회사 담당자',
            piiType: 'representative',
            order: 1,
          },
          { key: '회사', label: '회사', source: 'system.contact_owner', order: 2 },
        ],
      },
      null,
    );

    expect(scheme.columns.some((column) => column.source === 'attrs.test_company')).toBe(true);
    expect(resolveTestContactFieldBindings(scheme).company).toEqual({
      columnKey: 'test_company',
    });
  });

  // ── 받는 휴대폰 번호(문자 테스트 회차) ──────────────────────────────────────
  it('휴대폰 열이 없는 스킴에는 「휴대폰」 열을 보충한다 — 일반 전화 열과 따로다', () => {
    const scheme = ensureTestContactColumns(null, null);
    const mobile = scheme.columns.filter((column) => column.piiType === 'mobile');
    expect(mobile).toMatchObject([{ key: 'test_mobile', label: '휴대폰', source: 'pii.test_mobile' }]);
    expect(scheme.columns.filter((column) => column.piiType === 'phone')).toHaveLength(1);
    expect(resolveTestContactFieldBindings(scheme)).toMatchObject({
      phone: { columnKey: 'test_phone', fieldType: 'phone' },
      mobile: { columnKey: 'test_mobile', fieldType: 'mobile' },
    });
  });

  it('전에 저장된 테스트 스킴(일반 전화 열뿐)에도 「휴대폰」 열이 붙는다', () => {
    const saved = ensureTestContactColumns(null, null);
    const before = {
      ...saved,
      columns: saved.columns.filter((column) => column.piiType !== 'mobile'),
    };
    const scheme = ensureTestContactColumns(null, before);
    expect(scheme.columns.filter((column) => column.piiType === 'mobile')).toHaveLength(1);
    expect(scheme.columns.filter((column) => column.piiType === 'phone')).toHaveLength(1);
  });

  it('명단에 휴대폰 열이 있으면 그 열이 받는 번호 자리다 — 가짜 전화번호를 넣을 일반 전화 열은 없다', () => {
    const scheme = ensureTestContactColumns(
      {
        version: 1,
        headerRow: 1,
        columns: [
          { key: '담당자', label: '담당자', source: 'pii.담당자', piiType: 'name', order: 1 },
          { key: '휴대폰', label: '휴대폰', source: 'pii.휴대폰', piiType: 'mobile', order: 2 },
        ],
      },
      null,
    );
    expect(scheme.columns.some((column) => column.key === 'test_mobile')).toBe(false);
    expect(scheme.columns.some((column) => column.key === 'test_phone')).toBe(false);
    const bindings = resolveTestContactFieldBindings(scheme);
    expect(bindings.mobile).toEqual({ columnKey: '휴대폰', fieldType: 'mobile' });
    // 가짜 전화번호(000-0000-NNNN)는 휴대폰 열에 넣지 않는다 — 문자 후보가 되면 안 된다.
    expect(bindings.phone).toBeNull();
  });

  it('일반 전화 열만 있는 명단에는 「휴대폰」 열을 보충하고 가짜 전화번호는 일반 전화 열로 간다', () => {
    const scheme = ensureTestContactColumns(
      {
        version: 1,
        headerRow: 1,
        columns: [
          { key: '대표전화', label: '대표전화', source: 'pii.대표전화', piiType: 'phone', order: 1 },
        ],
      },
      null,
    );
    expect(resolveTestContactFieldBindings(scheme)).toMatchObject({
      phone: { columnKey: '대표전화', fieldType: 'phone' },
      mobile: { columnKey: 'test_mobile', fieldType: 'mobile' },
    });
  });

  it('휴대폰 열이 여럿이면 문자 발송 순서가 가장 앞선 열이 받는 번호 자리다', () => {
    const columns = [
      { key: '담당자', label: '담당자', source: 'pii.담당자', piiType: 'name', order: 1 },
      { key: '휴대폰1', label: '휴대폰1', source: 'pii.휴대폰1', piiType: 'mobile', order: 2 },
      { key: '휴대폰2', label: '휴대폰2', source: 'pii.휴대폰2', piiType: 'mobile', order: 3 },
      { key: '휴대폰3', label: '휴대폰3', source: 'pii.휴대폰3', piiType: 'mobile', order: 4 },
    ] as const;
    // 순위를 준 열이 없으면 휴대폰 열 전부가 후보다 — 스킴에서 처음 나오는 열에 넣는다.
    const unranked = ensureTestContactColumns({ version: 1, headerRow: 1, columns }, null);
    expect(resolveTestContactFieldBindings(unranked).mobile.columnKey).toBe('휴대폰1');

    // 순위를 준 열만 후보다 — 순위 없는 첫 열에 넣으면 테스트 대상이 「번호 없음」으로 빠진다.
    const ranked = ensureTestContactColumns(
      {
        version: 1,
        headerRow: 1,
        columns: [
          columns[0],
          columns[1],
          withSmsOrder(columns[2], 2),
          withSmsOrder(columns[3], 1),
        ],
      },
      null,
    );
    expect(resolveTestContactFieldBindings(ranked).mobile.columnKey).toBe('휴대폰3');
  });
});
