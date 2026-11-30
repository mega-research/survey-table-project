import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ScaleSliderModel,
  ScaleSliderSide,
} from '@/features/question-renderer/utils/scale-slider';

import {
  SCALE_SLIDER_IN_TABLE_CELL_CLASS,
  ScaleSliderInTable,
  type ScaleSliderInTableProps,
} from './scale-slider-in-table';

/**
 * 표 안 트랙 얼굴 — **머리글이 화면에 그려지는가**(`headerShown`)에 따른 글자.
 *
 * 글자가 제 칸이 아니라 머리에서 온 눈금 · 척도 밖 보기는 머리글이 보일 때만 트랙 아래에 다시 적지 않는다.
 * 열 라벨을 숨긴 표는 머리글이 없으므로 그 글자가 유일한 이름이다 — 적지 않으면 점과 체크만 남는다.
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

afterEach(cleanup);

const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];
const RIGHT: ScaleSliderSide[] = ['negative', 'negative', 'neutral', 'positive', 'positive'];

/** 칸에는 컨트롤만 두고 머리에만 이름을 적은 5점 + 「모름」 — 글자 전부가 머리에서 왔다 */
const headOnly: ScaleSliderModel = {
  tileKind: 'point',
  ticks: NAMES.map((name, n) => ({
    choiceId: `c${n}`,
    text: name,
    name,
    side: RIGHT[n]!,
    bandIndex: null,
  })),
  bands: [],
  offScale: [{ choiceId: 'dk', label: '모름' }],
  showsSelectionLabel: false,
  bandsCoverAllTicks: false,
  headerSourcedChoiceIds: ['c0', 'c1', 'c2', 'c3', 'c4', 'dk'],
};

function draw(props: Partial<ScaleSliderInTableProps> = {}) {
  render(
    <div role="row">
      <div id="row-title" role="rowheader">
        1) 주차/접근성
      </div>
      <div role="gridcell" className={SCALE_SLIDER_IN_TABLE_CELL_CLASS}>
        <ScaleSliderInTable
          questionId="q1"
          sliderId="g1"
          model={headOnly}
          label=""
          ariaLabelledBy="row-title"
          selectedChoiceId={undefined}
          onToggleChoice={() => {}}
          {...props}
        />
      </div>
    </div>,
  );
}

const slider = () => screen.getByTestId('scale-slider-g1');
/** 화면에 보이는 글자(낭독 전용 글자는 뺀다) — 눈금 열 순서, 그다음 척도 밖 열 */
const tickMarks = () =>
  [...slider().querySelectorAll('[data-scale-slider-tick] [data-scale-slider-mark]')].map(
    (mark) => mark.textContent,
  );
const offScaleMarks = () =>
  [...slider().querySelectorAll('[data-scale-slider-off-scale] [data-scale-slider-mark]')].map(
    (mark) => mark.textContent,
  );

describe('머리글이 보이는 표(기본)', () => {
  it('머리에서 온 글자는 트랙 아래에 다시 적지 않는다 — 글자 줄도 없다', () => {
    draw();
    expect(tickMarks()).toEqual([]);
    expect(offScaleMarks()).toEqual([]);
  });

  it('headerShown 을 참으로 넘겨도 같다', () => {
    draw({ headerShown: true });
    expect(tickMarks()).toEqual([]);
    expect(offScaleMarks()).toEqual([]);
  });
});

describe('머리글이 없는 표(열 라벨 숨김)', () => {
  it('머리에서 온 눈금 글자를 눈금마다 적는다', () => {
    draw({ headerShown: false });
    expect(tickMarks()).toEqual(NAMES);
  });

  it('머리에서 온 척도 밖 보기의 글자를 체크 아래에 적는다', () => {
    draw({ headerShown: false });
    expect(offScaleMarks()).toEqual(['모름']);
  });

  it('낭독 이름은 한 번만 읽힌다 — 보이는 글자와 낭독 전용 글자가 겹치지 않는다', () => {
    draw({ headerShown: false });
    const group = within(slider());
    for (const name of NAMES) expect(group.getByRole('radio', { name })).toBeInTheDocument();
    expect(group.getByRole('radio', { name: '모름' })).toBeInTheDocument();
    expect(slider().querySelector('[data-scale-slider-off-scale] .sr-only:not(input)')).toBeNull();
  });

  it('고른 눈금의 글자가 굵다 — 머리글이 없어도 색 외의 단서가 남는다', () => {
    draw({ headerShown: false, selectedChoiceId: 'c3' });
    const marks = [
      ...slider().querySelectorAll<HTMLElement>('[data-scale-slider-tick] [data-scale-slider-mark]'),
    ];
    expect(marks.map((mark) => mark.className.split(/\s+/).includes('font-bold'))).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
  });
});
