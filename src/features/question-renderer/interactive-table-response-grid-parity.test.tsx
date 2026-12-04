import { useState } from 'react';

import { fireEvent, render } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TableColumn, TableRow } from '@/types/survey';

import { InteractiveTableResponse } from './interactive-table-response';

/**
 * 보통 본문과 가상화 본문(보이는 행 100개 이상)이 같은 칸 규칙으로 그리는가 — 같은 표를 99행 · 100행으로 그려
 * 견준다(2026-12-03 아키텍처 리뷰 D1). 두 본문이 칸 규칙을 따로 갖던 동안 가상화 본문에만 행 완료 초록 배경이
 * 남고 같은 행 라디오 묶음 · 오류 링이 빠졌다. 칸 규칙 자체(초록 배경을 칠하지 않는다 포함)는
 * `utils/table-body-cell.test.ts` 가 본다 — 이 하네스에는 응답 저장소가 없어 행 완료가 서지 않는다.
 */

// 가상화 본문의 행 높이 추정은 canvas 로 글자를 잰다 — jsdom 에는 canvas 가 없어 고정 높이로 바꿔 둔다.
// 이 함수가 불렸는지로 가상화 본문이 섰는지 확인한다.
const { rowHeightsMock } = vi.hoisted(() => ({
  rowHeightsMock: vi.fn(({ displayRows }: { displayRows: readonly unknown[] }) =>
    displayRows.map(() => 44),
  ),
}));
vi.mock('@/features/question-renderer/hooks/use-row-heights', () => ({
  useRowHeights: rowHeightsMock,
}));

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
});

beforeEach(() => {
  rowHeightsMock.mockClear();
});

const radioColumns: TableColumn[] = [
  { id: 'item', label: '항목', width: 200 },
  { id: 'yes', label: '예', width: 100 },
  { id: 'no', label: '아니오', width: 100 },
];

/** 행마다 「예 · 아니오」 라디오 칸 둘이 같은 묶음(paid)인 표 */
const radioRows = (count: number): TableRow[] =>
  Array.from({ length: count }, (_, n) => ({
    id: `r${n}`,
    label: `${n + 1}) 항목`,
    cells: [
      { id: `r${n}-item`, type: 'text', content: `${n + 1}) 항목` },
      {
        id: `r${n}-yes`,
        type: 'radio',
        content: '',
        radioGroupName: 'paid',
        radioOptions: [{ id: `r${n}-o-yes`, label: '예', value: '1' }],
      },
      {
        id: `r${n}-no`,
        type: 'radio',
        content: '',
        radioGroupName: 'paid',
        radioOptions: [{ id: `r${n}-o-no`, label: '아니오', value: '2' }],
      },
    ],
  }));


function drawRadioTable(count: number) {
  // 행 객체는 한 번만 만든다 — 다시 그릴 때마다 새로 만들면 가상화 행의 메모 비교가 늘 「바뀜」이라
  // 비교 함수에서 빠진 prop 을 테스트가 잡지 못한다.
  const rows = radioRows(count);
  let latest: Record<string, unknown> = {};
  function Harness({ errorCellIds }: { errorCellIds?: Set<string> }) {
    const [value, setValue] = useState<Record<string, unknown>>({});
    return (
      <InteractiveTableResponse
        questionId="q1"
        columns={radioColumns}
        rows={rows}
        value={value}
        onChange={(next) => {
          latest = next;
          setValue(next);
        }}
        errorCellIds={errorCellIds}
      />
    );
  }
  const utils = render(<Harness />);
  const radioOf = (cellId: string) =>
    utils.container.querySelector(`[data-cell-id="${cellId}"] input[type="radio"]`) as HTMLInputElement;
  const cellClass = (cellId: string) =>
    utils.container.querySelector(`[data-cell-id="${cellId}"]`)!.className;
  return {
    ...utils,
    radioOf,
    cellClass,
    latest: () => latest,
    setErrors: (ids: Set<string>) => utils.rerender(<Harness errorCellIds={ids} />),
  };
}

describe.each([99, 100])('보통 본문과 가상화 본문이 같은 칸 규칙을 쓴다 — %s행 표', (count) => {
  const virtualized = count >= 100;

  it('가상화 본문은 행이 100개 이상일 때만 선다', () => {
    drawRadioTable(count);
    expect(rowHeightsMock.mock.calls.length > 0).toBe(virtualized);
  });

  it('같은 행 라디오 묶음은 하나를 고르면 다른 하나가 풀린다 — 한 묶음에 답이 둘 남지 않는다', () => {
    const { radioOf, latest } = drawRadioTable(count);
    expect(radioOf('r57-yes').name).toBe(radioOf('r57-no').name);

    fireEvent.click(radioOf('r57-yes'));
    expect(latest()['r57-yes']).toBe('1');
    fireEvent.click(radioOf('r57-no'));
    expect(latest()['r57-no']).toBe('2');
    expect(latest()['r57-yes']).toBe('');
  });

  it('차단형 검증 위반 칸은 칸 링으로 강조되고, 같은 행 객체로 오류만 바뀌어도 링이 따라 옮겨 간다', () => {
    const { cellClass, setErrors } = drawRadioTable(count);
    expect(cellClass('r57-yes')).not.toContain('ring-red-300');

    setErrors(new Set(['r57-yes']));
    expect(cellClass('r57-yes')).toContain('ring-red-300');
    expect(cellClass('r57-no')).not.toContain('ring-red-300');

    setErrors(new Set(['r57-no']));
    expect(cellClass('r57-yes')).not.toContain('ring-red-300');
    expect(cellClass('r57-no')).toContain('ring-red-300');
  });
});
