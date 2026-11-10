import { describe, expect, it } from 'vitest';

import type { SendNumberCell, SendNumberExclusions } from './send-number';
import { resolveSendNumber } from './send-number';
import {
  SINGLE_SMS_CONTACT_RESULT_WARNING,
  SINGLE_SMS_NUMBER_STATE_LABEL,
  SINGLE_SMS_REJECT_MESSAGE,
  decideSingleSmsNumber,
  listSingleSmsNumberOptions,
  resolveSingleSmsContactResult,
} from './single-send';

const OPTED_OUT = '01000170009';
const DEAD = '01000170003';

const exclusions: SendNumberExclusions = {
  isOptedOut: (number) => number === OPTED_OUT,
  isDead: (number) => number === DEAD,
};

const cell = (columnKey: string, value: string | null): SendNumberCell => ({ columnKey, value });

describe('listSingleSmsNumberOptions — 단건 창의 번호 선택지', () => {
  it('선택지는 열 키와 가린 번호뿐이다 — 번호 평문이 없다', () => {
    const { options } = listSingleSmsNumberOptions([cell('휴대폰', '010-0017-0001')], {});
    expect(options).toEqual([
      { columnKey: '휴대폰', phoneMask: '010-****-0001', state: 'ok', selectable: true },
    ]);
    expect(JSON.stringify(options)).not.toContain('0017');
  });

  it('기본 선택은 번호 판정의 결과다 — 없는 번호 · 수신거부 번호를 건너뛴 다음 순위', () => {
    const cells = [
      cell('휴대폰1', DEAD),
      cell('휴대폰2', OPTED_OUT),
      cell('휴대폰3', '010-0017-0001'),
    ];
    const { options, defaultColumnKey } = listSingleSmsNumberOptions(cells, exclusions);
    expect(defaultColumnKey).toBe('휴대폰3');
    // 단체 발송 · 사전 점검과 같은 판정이다
    const resolved = resolveSendNumber(cells, exclusions);
    expect(resolved).toMatchObject({ kind: 'send', columnKey: defaultColumnKey });
    expect(options.map((o) => [o.columnKey, o.state, o.selectable])).toEqual([
      ['휴대폰1', 'dead', true],
      ['휴대폰2', 'opted_out', false],
      ['휴대폰3', 'ok', true],
    ]);
  });

  it('없는 번호는 고를 수 있고 수신거부 번호 · 휴대폰 번호가 아닌 칸은 고를 수 없다', () => {
    const { options } = listSingleSmsNumberOptions(
      [cell('a', DEAD), cell('b', OPTED_OUT), cell('c', '02-123-4567')],
      exclusions,
    );
    expect(options.find((o) => o.columnKey === 'a')).toMatchObject({ state: 'dead', selectable: true });
    expect(options.find((o) => o.columnKey === 'b')).toMatchObject({
      state: 'opted_out',
      selectable: false,
    });
    expect(options.find((o) => o.columnKey === 'c')).toMatchObject({
      state: 'not_mobile',
      selectable: false,
      phoneMask: '',
    });
  });

  it('없는 번호뿐이면 기본 선택이 없다 — 담당자가 직접 골라야 한다', () => {
    const result = listSingleSmsNumberOptions([cell('휴대폰', DEAD)], exclusions);
    expect(result.defaultColumnKey).toBeNull();
    expect(result.options).toEqual([
      { columnKey: '휴대폰', phoneMask: '010-****-0003', state: 'dead', selectable: true },
    ]);
  });

  it('빈 칸 · 복호화하지 못한 칸은 선택지에 없다', () => {
    const { options, defaultColumnKey } = listSingleSmsNumberOptions(
      [cell('a', ''), cell('b', '   '), cell('c', null)],
      exclusions,
    );
    expect(options).toEqual([]);
    expect(defaultColumnKey).toBeNull();
  });

  it('재료(수신거부 · 없는 번호)를 넘기지 않으면 휴대폰 번호는 모두 고를 수 있다', () => {
    const { options, defaultColumnKey } = listSingleSmsNumberOptions(
      [cell('a', OPTED_OUT), cell('b', DEAD)],
      {},
    );
    expect(options.every((o) => o.state === 'ok' && o.selectable)).toBe(true);
    expect(defaultColumnKey).toBe('a');
  });

  it('고를 수 없는 이유는 글자로 있다', () => {
    expect(SINGLE_SMS_NUMBER_STATE_LABEL).toEqual({
      ok: '',
      dead: '없는 번호',
      opted_out: '수신거부 번호',
      not_mobile: '휴대폰 번호 아님',
    });
  });
});

describe('decideSingleSmsNumber — 담당자가 고른 열의 번호로 보내는가', () => {
  const cells = [
    cell('휴대폰1', '010-0017-0001'),
    cell('휴대폰2', DEAD),
    cell('휴대폰3', OPTED_OUT),
    cell('전화', '02-123-4567'),
    cell('빈칸', ''),
    cell('깨짐', null),
  ];

  it('고른 열의 번호를 그대로 쓴다 — 순서상 첫 열이 아니어도', () => {
    expect(decideSingleSmsNumber(cells, '휴대폰1', exclusions)).toEqual({
      kind: 'send',
      columnKey: '휴대폰1',
      number: '01000170001',
    });
  });

  it('없는 번호여도 담당자가 고르면 보낸다', () => {
    expect(decideSingleSmsNumber(cells, '휴대폰2', exclusions)).toEqual({
      kind: 'send',
      columnKey: '휴대폰2',
      number: DEAD,
    });
  });

  it('수신거부 번호는 고를 수 없다', () => {
    expect(decideSingleSmsNumber(cells, '휴대폰3', exclusions)).toEqual({
      kind: 'rejected',
      reason: 'opted_out',
    });
  });

  it('휴대폰 번호 모양이 아닌 칸 · 빈 칸 · 못 읽는 칸 · 후보에 없는 열은 거부한다', () => {
    expect(decideSingleSmsNumber(cells, '전화', exclusions)).toEqual({
      kind: 'rejected',
      reason: 'not_mobile',
    });
    expect(decideSingleSmsNumber(cells, '빈칸', exclusions)).toEqual({
      kind: 'rejected',
      reason: 'missing',
    });
    expect(decideSingleSmsNumber(cells, '깨짐', exclusions)).toEqual({
      kind: 'rejected',
      reason: 'missing',
    });
    expect(decideSingleSmsNumber(cells, '없는열', exclusions)).toEqual({
      kind: 'rejected',
      reason: 'column_not_found',
    });
  });

  it('거부 이유마다 담당자에게 보일 문구가 있다', () => {
    for (const reason of ['column_not_found', 'missing', 'not_mobile', 'opted_out'] as const) {
      expect(SINGLE_SMS_REJECT_MESSAGE[reason]).toBeTruthy();
    }
    expect(SINGLE_SMS_REJECT_MESSAGE.opted_out).toContain('수신거부');
  });

  it('선택지에서 고를 수 있다고 한 열만 실제로 보내진다 — 창과 발송이 같은 판정이다', () => {
    const { options } = listSingleSmsNumberOptions(cells, exclusions);
    for (const option of options) {
      const decision = decideSingleSmsNumber(cells, option.columnKey, exclusions);
      expect(decision.kind === 'send').toBe(option.selectable);
    }
  });
});

describe('resolveSingleSmsContactResult — 단체 발송이면 컨택 결과로 빠지는 대상인가', () => {
  it('컨택 결과가 없으면 경고할 것이 없다', () => {
    expect(resolveSingleSmsContactResult({ contactRefused: false, negativeCode: false })).toBeNull();
  });

  it('최근 컨택 결과가 수신거부면 수신거부, 부정적 결과를 받았으면 부정적 결과다', () => {
    expect(resolveSingleSmsContactResult({ contactRefused: true, negativeCode: false })).toBe(
      'contact_refused',
    );
    expect(resolveSingleSmsContactResult({ contactRefused: false, negativeCode: true })).toBe(
      'negative_code',
    );
  });

  it('둘 다면 수신거부가 앞선다 — 단체 발송의 제외 이유와 같은 순서', () => {
    expect(resolveSingleSmsContactResult({ contactRefused: true, negativeCode: true })).toBe(
      'contact_refused',
    );
  });

  it('경고 문구는 무엇 때문인지와 그래도 보낼 수 있다는 것을 글자로 말한다', () => {
    expect(SINGLE_SMS_CONTACT_RESULT_WARNING.contact_refused).toContain('컨택 결과가 수신거부');
    expect(SINGLE_SMS_CONTACT_RESULT_WARNING.negative_code).toContain('부정적 컨택 결과');
    for (const message of Object.values(SINGLE_SMS_CONTACT_RESULT_WARNING)) {
      expect(message).toContain('단체 문자에서는 빠지는 대상');
      expect(message).toContain('그대로 보낼 수 있습니다');
    }
  });
});
