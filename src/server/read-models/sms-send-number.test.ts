import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import { encryptPii } from '@/lib/crypto/aes';

import {
  loadMobileMaskHints,
  orderMobileRows,
  resolveSendNumbers,
  selectMobilePiiRows,
} from './sms-send-number';

// 행 함수는 주입된 executor 만 쓴다 — 전역 db 는 로드만 막는다.
vi.mock('@/db', () => ({ db: {} }));

const dialect = new PgDialect();

/** select(...).from(contactPii).where(...).orderBy(...) 체인 stub — where 인자를 잡는다. */
function makeExecutor(rows: Array<Record<string, unknown>>) {
  const captured: { where: unknown } = { where: null };
  const executor = {
    select: vi.fn(() => ({
      from: () => ({
        where: (where: unknown) => {
          captured.where = where;
          return { orderBy: async () => rows };
        },
      }),
    })),
  };
  return { executor: executor as never, captured };
}

const whereSql = (where: unknown) => dialect.sqlToQuery(where as never);

const row = (contactTargetId: string, columnKey: string) => ({ contactTargetId, columnKey });

describe('orderMobileRows — 후보 행을 문자 발송 순서로', () => {
  it('순서가 없으면 받은 그대로다(열 키 오름차순으로 읽은 것)', () => {
    const rows = [row('t1', '가'), row('t1', '나'), row('t2', '가')];
    expect(orderMobileRows(rows, null)).toEqual(rows);
    expect(orderMobileRows(rows, [])).toEqual(rows);
  });

  it('순위 밖 열은 빼고 대상 안에서 순위 오름차순으로 세운다', () => {
    const rows = [row('t1', '가'), row('t1', '나'), row('t1', '다'), row('t2', '가'), row('t2', '다')];
    expect(orderMobileRows(rows, ['다', '나'])).toEqual([
      row('t1', '다'),
      row('t1', '나'),
      row('t2', '다'),
    ]);
  });

  it('순위가 열 개를 넘어도 숫자 순서다 — 글자 순서(10 < 2)로 세우지 않는다', () => {
    const order = Array.from({ length: 12 }, (_, i) => `열${i + 1}`);
    const rows = [row('t1', '열10'), row('t1', '열2'), row('t1', '열11'), row('t1', '열1')];
    expect(orderMobileRows(rows, order).map((r) => r.columnKey)).toEqual(['열1', '열2', '열10', '열11']);
  });
});

describe('selectMobilePiiRows — 번호 후보 행', () => {
  it('휴대폰 열만 읽는다 — 일반 전화 열은 후보가 아니다', async () => {
    const { executor, captured } = makeExecutor([]);
    await selectMobilePiiRows(executor, ['t1'], null);
    const { sql, params } = whereSql(captured.where);
    expect(sql).toContain('"field_type" = ');
    expect(params).toContain('mobile');
    expect(params).not.toContain('phone');
    expect(sql).not.toContain('"column_key" in');
  });

  it('순서가 지정되면 순위에 든 열만 읽는다 — 열이 하나여도 값마다 바인딩한다', async () => {
    const { executor, captured } = makeExecutor([]);
    await selectMobilePiiRows(executor, ['t1'], ['담당 휴대폰']);
    const { sql, params } = whereSql(captured.where);
    expect(sql).toContain('"column_key" in ($');
    expect(params).toContain('담당 휴대폰');
  });

  it('대상이 없으면 조회하지 않는다', async () => {
    const { executor } = makeExecutor([]);
    expect(await selectMobilePiiRows(executor, [], null)).toEqual([]);
    expect((executor as { select: ReturnType<typeof vi.fn> }).select).not.toHaveBeenCalled();
  });
});

describe('resolveSendNumbers — 대상들의 번호 해석', () => {
  it('문자 발송 순서대로 보낼 수 있는 첫 칸을 쓰고, 후보 행이 없는 대상은 번호 없음이다', async () => {
    const { executor } = makeExecutor([
      { contactTargetId: 't1', columnKey: '가', cipher: encryptPii('010-0000-0011') },
      { contactTargetId: 't1', columnKey: '나', cipher: encryptPii('010-0000-0022') },
      { contactTargetId: 't2', columnKey: '가', cipher: encryptPii('010-0000-0033') },
      { contactTargetId: 't2', columnKey: '나', cipher: '깨진-암호문' },
    ]);
    const result = await resolveSendNumbers(executor, ['t1', 't2', 't3'], {
      order: ['나', '가'],
      exclusions: {},
    });
    expect(result.get('t1')).toEqual({ kind: 'send', columnKey: '나', number: '01000000022' });
    // 1순위 칸을 복호화하지 못하면 다음 순위로
    expect(result.get('t2')).toEqual({ kind: 'send', columnKey: '가', number: '01000000033' });
    expect(result.get('t3')).toEqual({ kind: 'missing' });
  });
});

describe('loadMobileMaskHints — 마법사 대상 표의 휴대폰 칸', () => {
  it('문자 발송 순서상 첫 칸의 가린 값만 준다', async () => {
    const { executor } = makeExecutor([
      { contactTargetId: 't1', columnKey: '가', maskHint: '011-00...' },
      { contactTargetId: 't1', columnKey: '나', maskHint: '010-00...' },
      { contactTargetId: 't2', columnKey: '가', maskHint: null },
    ]);
    const hints = await loadMobileMaskHints(executor, ['t1', 't2', 't3'], ['나', '가']);
    expect([...hints]).toEqual([
      ['t1', '010-00...'],
      ['t2', ''],
    ]);
  });
});
