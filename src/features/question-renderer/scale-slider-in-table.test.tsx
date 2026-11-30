import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SCALE_SLIDER_IN_TABLE_CELL_CLASS,
  ScaleSliderInTable,
  type ScaleSliderInTableProps,
} from '@/features/question-renderer/scale-slider-in-table';
import type {
  ScaleSliderModel,
  ScaleSliderSide,
} from '@/features/question-renderer/utils/scale-slider';

import { ariaReferenceTexts } from '../../../tests/helpers/aria-references';

/**
 * 척도 슬라이더의 「표 안 트랙」 얼굴 — 호스트가 준 격자 칸(병합 칸) 안에서 눈금 열과 척도 밖 열에 맞춰 그리고,
 * 누르기 · 끌기 · 다시 눌러 풀기 · 키보드 · 잠금은 타일 줄 얼굴과 같은 규칙으로 동작한다
 * (CONTEXT.md 「표 안 슬라이더」). 타일 줄 얼굴은 scale-slider.test.tsx 가, 「포인터가 든 열」의 눈금 판정은
 * utils/scale-slider-drag-columns.test.ts 가 지킨다. 여기서는 바깥에서 보이는 동작만 본다.
 *
 * jsdom 은 배치를 계산하지 않으므로 눈금 열의 자리는 테스트가 준다. 표의 열 폭이 서로 다른 경우를 기본으로
 * 둔다 — 60 · 60 · 200 · 60 · 60px 다섯 열이 100px 에서 시작한다(열 경계 100 · 160 · 220 · 420 · 480 · 540,
 * 눈금은 열 가운데 130 · 190 · 320 · 450 · 510 에 선다).
 */

const attrs = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => attrs.value,
  useAnswerQuotes: () => ({}),
}));

afterEach(() => {
  cleanup();
  attrs.value = {};
});

const FIVE_NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];
const RIGHT: ScaleSliderSide[] = ['negative', 'negative', 'neutral', 'positive', 'positive'];
const CIRC = ['①', '②', '③', '④', '⑤'];

/** 5점 — 칸에는 번호(① … ⑤), 머리글에 이름. 표 안에서는 번호가 눈금 글자다 */
const fiveMarked: ScaleSliderModel = {
  tileKind: 'point',
  ticks: FIVE_NAMES.map((name, n) => ({
    choiceId: `c${n}`,
    text: CIRC[n]!,
    name,
    mark: CIRC[n]!,
    side: RIGHT[n]!,
    bandIndex: null,
  })),
  bands: [],
  offScale: [],
  showsSelectionLabel: false,
  bandsCoverAllTicks: false,
};

/** 5점 + 끝에 척도 밖 보기 하나 — 칸은 비고 머리글에만 「모름」이 있다 */
const withOffScale: ScaleSliderModel = {
  ...fiveMarked,
  offScale: [{ choiceId: 'dk', label: '모름' }],
  headerSourcedChoiceIds: ['dk'],
};

/** 5점에 구간 셋 — 타일 줄 얼굴이면 구간 타일과 고른 값 표시가 붙는 모델 */
const fiveBands: ScaleSliderModel = {
  tileKind: 'band',
  ticks: CIRC.map((mark, n) => ({
    choiceId: `c${n}`,
    text: mark,
    mark,
    side: RIGHT[n]!,
    bandIndex: n < 2 ? 0 : n === 2 ? 1 : 2,
  })),
  bands: [
    { label: '불만족', start: 0, span: 2, side: 'negative' },
    { label: '보통', start: 2, span: 1, side: 'neutral' },
    { label: '만족', start: 3, span: 2, side: 'positive' },
  ],
  offScale: [],
  showsSelectionLabel: true,
  bandsCoverAllTicks: true,
};

/** 눈금 열의 자리 — 열 폭이 서로 다르다 */
const COLUMN_LEFTS = [100, 160, 220, 420, 480];
const COLUMN_WIDTHS = [60, 60, 200, 60, 60];

const rectOf = (left: number, width: number): DOMRect => ({
  left,
  right: left + width,
  width,
  top: 0,
  bottom: 40,
  height: 40,
  x: left,
  y: 0,
  toJSON: () => ({}),
});

interface DrawOptions extends Partial<Omit<ScaleSliderInTableProps, 'onToggleChoice'>> {
  /** 문항을 감싼 fieldset 의 잠금(이월 잠금) — 컴포넌트에는 prop 으로 가지 않는다 */
  fieldsetDisabled?: boolean;
  /** 눈금 열의 자리를 주지 않는다 — 배치 전의 화면 */
  unmeasured?: boolean;
}

function draw(model: ScaleSliderModel, options: DrawOptions = {}) {
  const { fieldsetDisabled, unmeasured, ...props } = options;
  const onToggleChoice = vi.fn<(choiceId: string) => void>();
  const element = (selectedChoiceId: string | undefined, locked = fieldsetDisabled) => (
    <fieldset data-testid="question-lock" disabled={locked ?? false}>
      <div role="row">
        <div id="row-title" role="rowheader">
          1) 주차/접근성
        </div>
        {/* 호스트가 그리는 병합 칸 — 자리 · 테두리 · 격자 역할은 호스트 몫이다 */}
        <div role="gridcell" data-testid="merged-cell" className={SCALE_SLIDER_IN_TABLE_CELL_CLASS}>
          <ScaleSliderInTable
            questionId="q1"
            sliderId="g1"
            model={model}
            label=""
            ariaLabelledBy="row-title"
            {...props}
            selectedChoiceId={selectedChoiceId}
            onToggleChoice={onToggleChoice}
          />
        </div>
      </div>
    </fieldset>
  );
  const view = render(element(props.selectedChoiceId));
  const track = screen.getByTestId('scale-slider-track');
  if (!unmeasured) {
    tickColumns().forEach((column, n) => {
      vi.spyOn(column, 'getBoundingClientRect').mockReturnValue(
        rectOf(COLUMN_LEFTS[n]!, COLUMN_WIDTHS[n]!),
      );
    });
  }
  return {
    track,
    onToggleChoice,
    unmount: view.unmount,
    /** 호스트가 답을 바꿔 다시 그린다 */
    select: (selectedChoiceId: string | undefined) => view.rerender(element(selectedChoiceId)),
    /** 호스트가 문항을 잠그거나 푼다 */
    lock: (locked: boolean, selectedChoiceId?: string) =>
      view.rerender(element(selectedChoiceId, locked)),
  };
}

const root = () => screen.getByTestId('scale-slider-g1');
const tickColumns = () => [...root().querySelectorAll<HTMLElement>('[data-scale-slider-tick]')];
const offScaleColumns = () =>
  [...root().querySelectorAll<HTMLElement>('[data-scale-slider-off-scale]')];
const thumb = () => screen.queryByTestId('scale-slider-thumb');
/** 손잡이가 선 눈금 열(0부터) — 없으면 -1 */
const thumbColumn = () => tickColumns().findIndex((column) => column.contains(thumb()));
/** 눈금 열마다의 채움 — none(없음) · right(오른쪽 반) · full(열 전체) */
const fills = () => tickColumns().map((column) => column.dataset['fill']);
/** 트랙 아래에 화면으로 보이는 글자(눈금 글자 · 제 글자가 있는 척도 밖 보기) */
const marks = () =>
  [...root().querySelectorAll('[data-scale-slider-mark]')].map((mark) => mark.textContent);

const down = (track: HTMLElement, clientX: number) =>
  fireEvent.pointerDown(track, { pointerId: 1, button: 0, clientX });
const move = (track: HTMLElement, clientX: number) =>
  fireEvent.pointerMove(track, { pointerId: 1, clientX });
const up = (track: HTMLElement, clientX: number) =>
  fireEvent.pointerUp(track, { pointerId: 1, button: 0, clientX });

const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
const press = (name: string, key: string) => {
  radio(name).focus();
  return fireEvent.keyDown(radio(name), { key });
};
/** 포커스가 선 라디오의 이름 — 눈금은 aria-label, 척도 밖 체크는 제 라벨 글자 */
const focusedName = () => {
  const focused = document.activeElement as HTMLInputElement | null;
  return focused?.getAttribute('aria-label') ?? focused?.labels?.[0]?.textContent;
};
const classesOf = (element: Element) =>
  (element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

describe('ScaleSliderInTable — 라디오 묶음과 낭독 이름', () => {
  it('눈금 수만큼의 라디오와 척도 밖 라디오가 같은 이름의 묶음 하나다', () => {
    draw(withOffScale);
    const group = screen.getByRole('radiogroup');
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(6);
    expect(new Set(radios.map((input) => input.name)).size).toBe(1);
    expect(radios[0]!.name).not.toBe('');
    expect(radios.map((input) => input.type)).toEqual(Array.from({ length: 6 }, () => 'radio'));
  });

  it('묶음 이름은 받은 제목 요소를 가리킨다 — 낭독용 글자는 쓰지 않는다', () => {
    draw(withOffScale, { ariaLabel: '다른 글자' });
    const group = screen.getByRole('radiogroup');
    expect(ariaReferenceTexts(group, 'aria-labelledby')).toEqual(['1) 주차/접근성']);
    expect(group).not.toHaveAttribute('aria-label');
    expect(screen.getByRole('radiogroup', { name: '1) 주차/접근성' })).toBe(group);
  });

  it('묶음 이름 글자까지 받으면 「받은 제목, 묶음 이름」 순서로 함께 가리킨다 — 화면에는 그리지 않는다', () => {
    draw(withOffScale, { label: '만족도' });
    const group = screen.getByRole('radiogroup');
    expect(ariaReferenceTexts(group, 'aria-labelledby')).toEqual(['1) 주차/접근성', '만족도']);
    expect(group).not.toHaveAttribute('aria-label');
    // 머리 줄 제목은 표 안에서 보이지 않는다 — 낭독 전용 글자다
    expect(classesOf(within(group).getByText('만족도'))).toContain('sr-only');
  });

  it('제목 요소를 받지 못하면 글자로 이름을 받는다 — 묶음 이름 글자, 없으면 낭독용 글자', () => {
    const { unmount } = draw(withOffScale, { ariaLabelledBy: undefined, ariaLabel: '주차/접근성' });
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-label', '주차/접근성');
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-labelledby');
    unmount();
    draw(withOffScale, { ariaLabelledBy: undefined, label: '만족도', ariaLabel: '주차/접근성' });
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-label', '만족도');
    expect(within(screen.getByRole('radiogroup')).queryByText('만족도')).toBeNull();
  });

  it('설명 요소의 id 를 받으면 묶음의 설명으로 잇고, 안 받으면 속성이 없다', () => {
    const { unmount } = draw(withOffScale);
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-describedby');
    unmount();
    draw(withOffScale, { ariaDescribedBy: 'row-error' });
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-describedby', 'row-error');
  });

  it('눈금마다 이름이 읽힌다 — 칸 글자와 머리 이름', () => {
    draw(fiveMarked);
    expect(radio('① 매우 불만족')).toBeInTheDocument();
    expect(radio('⑤ 매우 만족')).toBeInTheDocument();
  });

  it('척도 밖 체크는 글자를 그리지 않아도 이름이 읽힌다', () => {
    draw(withOffScale);
    expect(radio('모름')).toBeInTheDocument();
    expect(marks()).not.toContain('모름');
  });

  it('낭독기가 라디오를 직접 누르면 그것으로 토글이 불린다', () => {
    const { onToggleChoice } = draw(withOffScale);
    fireEvent.click(radio('④ 만족'));
    fireEvent.click(radio('모름'));
    expect(onToggleChoice.mock.calls).toEqual([['c3'], ['dk']]);
  });

  it('같은 문항이 여러 번 그려져도 입력 id 가 겹치지 않는다', () => {
    render(
      <div>
        {['a', 'b'].map((scope) => (
          <ScaleSliderInTable
            key={scope}
            questionId="q1"
            sliderId="g1"
            model={fiveMarked}
            label=""
            ariaLabel="주차/접근성"
            selectedChoiceId={undefined}
            onToggleChoice={vi.fn()}
            inputIdScope={scope}
          />
        ))}
      </div>,
    );
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(new Set(radios.map((input) => input.id)).size).toBe(10);
    expect(new Set(radios.map((input) => input.name)).size).toBe(2);
  });

  it('글자의 명단 토큰은 치환한 값으로 보이고 읽힌다', () => {
    attrs.value = { 회사: '메가' };
    draw({
      ...fiveMarked,
      ticks: fiveMarked.ticks.map((tick, n) =>
        n === 0 ? { ...tick, text: '{{회사}} ①', mark: '{{회사}} ①' } : tick,
      ),
    });
    expect(marks()[0]).toBe('메가 ①');
    expect(radio('메가 ① 매우 불만족')).toBeInTheDocument();
  });
});

describe('ScaleSliderInTable — 누르기와 끌기', () => {
  it('트랙을 누르면 포인터가 든 열의 눈금으로 토글이 정확히 한 번 불린다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    down(track, 455);
    up(track, 455);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
    expect(onToggleChoice).toHaveBeenCalledWith('c3');
  });

  it('열 폭이 달라도 실제 열로 판정한다 — 같은 폭으로 나눈 칸이 아니다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    // 440px 을 다섯으로 같게 나누면 370 은 넷째 칸이지만, 실제로는 셋째 열(220~420) 안이다
    down(track, 370);
    up(track, 370);
    expect(onToggleChoice).toHaveBeenCalledWith('c2');
  });

  it('넓은 열의 가장자리를 누르면 그 열의 눈금이다 — 더 가까운 옆 열의 눈금으로 넘어가지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    // 셋째 열(220~420)의 왼쪽 가장자리 — 둘째 눈금(190)이 셋째 눈금(320)보다 가깝지만 셋째 열이다
    down(track, 230);
    expect(thumbColumn()).toBe(2);
    up(track, 230);
    // 오른쪽 가장자리 — 넷째 눈금(450)이 더 가깝다
    down(track, 410);
    up(track, 410);
    expect(onToggleChoice.mock.calls).toEqual([['c2'], ['c2']]);
  });

  it('끌기도 포인터가 든 열을 따른다 — 넓은 열 안에서는 어디서든 그 열의 눈금에 선다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    down(track, 130);
    move(track, 225);
    expect(thumbColumn()).toBe(2);
    move(track, 415);
    expect(thumbColumn()).toBe(2);
    move(track, 425);
    expect(thumbColumn()).toBe(3);
    up(track, 425);
    expect(onToggleChoice.mock.calls).toEqual([['c3']]);
  });

  it('누르는 동안에는 그 눈금이 미리보기로 보이고 아직 토글은 불리지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    down(track, 455);
    expect(thumbColumn()).toBe(3);
    expect(thumb()!.dataset['state']).toBe('preview');
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('고른 눈금을 끌지 않고 누르면 그 눈금으로 토글이 한 번 불린다 — 풀기는 호스트 몫이다', () => {
    const { track, onToggleChoice, select } = draw(fiveMarked, { selectedChoiceId: 'c3' });
    down(track, 450);
    up(track, 450);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
    expect(onToggleChoice).toHaveBeenCalledWith('c3');
    select(undefined);
    expect(thumb()).toBeNull();
  });

  it('문턱에 못 미치게 흔들린 손짓은 누르기다 — 누른 자리의 눈금으로 한 번', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    // 둘째·셋째 열의 경계(220) 바로 왼쪽을 누르고 3px 움직여 넘었다 — 끌기가 아니다
    down(track, 218);
    move(track, 221);
    up(track, 221);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
    expect(onToggleChoice).toHaveBeenCalledWith('c1');
  });

  it('끄는 동안 토글이 0번이고 손잡이만 따라간다. 다른 눈금에서 놓으면 그 눈금으로 1번', () => {
    const { track, onToggleChoice } = draw(fiveMarked, { selectedChoiceId: 'c3' });
    down(track, 450);
    move(track, 330);
    expect(thumbColumn()).toBe(2);
    move(track, 120);
    expect(thumbColumn()).toBe(0);
    expect(thumb()!.dataset['state']).toBe('preview');
    expect(onToggleChoice).not.toHaveBeenCalled();
    // 끄는 중에도 실제로 고른 것은 그대로다
    expect(radio('④ 만족').checked).toBe(true);
    up(track, 120);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
    expect(onToggleChoice).toHaveBeenCalledWith('c0');
  });

  it('끌다가 고른 눈금에 다시 놓으면 토글이 불리지 않는다 — 답이 풀리지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked, { selectedChoiceId: 'c3' });
    down(track, 450);
    move(track, 120);
    move(track, 451);
    up(track, 451);
    expect(onToggleChoice).not.toHaveBeenCalled();
    expect(thumbColumn()).toBe(3);
    expect(thumb()!.dataset['state']).toBe('selected');
  });

  it('고른 것이 없을 때 끌다가 누른 눈금에 다시 놓으면 그 눈금으로 한 번 불린다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    down(track, 450);
    move(track, 120);
    move(track, 450);
    up(track, 450);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
    expect(onToggleChoice).toHaveBeenCalledWith('c3');
  });

  it('트랙 밖으로 끌어도 양끝 눈금에 붙는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    down(track, 320);
    move(track, 900);
    expect(thumbColumn()).toBe(4);
    up(track, 900);
    expect(onToggleChoice).toHaveBeenCalledWith('c4');
  });

  it('취소되면 미리보기를 버리고 토글이 불리지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked, { selectedChoiceId: 'c3' });
    down(track, 450);
    move(track, 120);
    fireEvent.pointerCancel(track, { pointerId: 1 });
    expect(thumbColumn()).toBe(3);
    expect(thumb()!.dataset['state']).toBe('selected');
    // 취소 뒤에 늦게 온 놓기는 무시한다
    up(track, 120);
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('고른 것이 없을 때 취소되거나 포인터 붙잡기를 잃으면 손잡이가 남지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    down(track, 450);
    expect(thumb()).not.toBeNull();
    fireEvent.pointerCancel(track, { pointerId: 1 });
    expect(thumb()).toBeNull();
    down(track, 450);
    fireEvent.lostPointerCapture(track, { pointerId: 1 });
    expect(thumb()).toBeNull();
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('끄는 중에 화면에서 사라지면 토글이 불리지 않는다', () => {
    const { track, onToggleChoice, unmount } = draw(fiveMarked);
    down(track, 450);
    move(track, 120);
    unmount();
    fireEvent.pointerUp(document.body, { pointerId: 1, button: 0, clientX: 120 });
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('다른 포인터와 마우스 오른쪽 단추는 받지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked);
    fireEvent.pointerDown(track, { pointerId: 1, button: 2, clientX: 450 });
    expect(thumb()).toBeNull();
    down(track, 450);
    fireEvent.pointerMove(track, { pointerId: 2, clientX: 120 });
    fireEvent.pointerUp(track, { pointerId: 2, button: 0, clientX: 120 });
    expect(thumbColumn()).toBe(3);
    expect(onToggleChoice).not.toHaveBeenCalled();
    up(track, 450);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
  });

  it('열 자리를 알 수 없으면 그 포인터는 아무 눈금도 고르지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked, { unmeasured: true });
    down(track, 450);
    up(track, 450);
    expect(thumb()).toBeNull();
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('끌기가 된 동안에만 트랙이 끄는 중으로 표시된다 — 누르기는 아니다', () => {
    const { track } = draw(fiveMarked);
    down(track, 450);
    expect(track.dataset['dragging']).toBeUndefined();
    move(track, 320);
    expect(track.dataset['dragging']).toBe('true');
    up(track, 320);
    expect(track.dataset['dragging']).toBeUndefined();
  });

  it('트랙을 눌러 고른 뒤에는 포커스가 그 눈금에 있어 화살표가 거기서 이어진다', () => {
    const { track } = draw(fiveMarked);
    down(track, 320);
    up(track, 320);
    expect(focusedName()).toBe('③ 보통');
  });

  it('척도 밖 열은 트랙이 아니다 — 체크를 누르면 그 보기로 토글이 한 번 불린다', () => {
    const { track, onToggleChoice } = draw(withOffScale);
    const [check] = offScaleColumns();
    expect(track.contains(check!)).toBe(false);
    fireEvent.click(check!);
    expect(onToggleChoice.mock.calls).toEqual([['dk']]);
  });
});

describe('ScaleSliderInTable — 키보드', () => {
  it('화살표로 옮길 때마다 토글이 그 눈금으로 불리고 포커스가 따라간다', () => {
    const { onToggleChoice, select } = draw(withOffScale, { selectedChoiceId: 'c2' });
    press('③ 보통', 'ArrowRight');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c3');
    expect(focusedName()).toBe('④ 만족');
    select('c3');
    press('④ 만족', 'ArrowLeft');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c2');
    select('c2');
    press('③ 보통', 'ArrowDown');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c3');
    press('③ 보통', 'ArrowUp');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c1');
    expect(onToggleChoice).toHaveBeenCalledTimes(4);
  });

  it('끝 눈금 다음은 척도 밖 체크이고, 거기서 왼쪽은 다시 끝 눈금이다', () => {
    const { onToggleChoice, select } = draw(withOffScale, { selectedChoiceId: 'c4' });
    press('⑤ 매우 만족', 'ArrowRight');
    expect(onToggleChoice).toHaveBeenLastCalledWith('dk');
    expect(focusedName()).toBe('모름');
    select('dk');
    press('모름', 'ArrowLeft');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c4');
    expect(focusedName()).toBe('⑤ 매우 만족');
  });

  it('양끝에서는 멈춘다 — 반대편으로 돌지 않고 답도 풀리지 않는다', () => {
    const { onToggleChoice, select } = draw(withOffScale, { selectedChoiceId: 'c0' });
    expect(press('① 매우 불만족', 'ArrowLeft')).toBe(false);
    expect(focusedName()).toBe('① 매우 불만족');
    select('dk');
    expect(press('모름', 'ArrowRight')).toBe(false);
    expect(focusedName()).toBe('모름');
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('척도 밖 보기가 없으면 끝 눈금에서 멈춘다', () => {
    const { onToggleChoice } = draw(fiveMarked, { selectedChoiceId: 'c4' });
    press('⑤ 매우 만족', 'ArrowRight');
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('Home 은 첫 눈금, End 는 끝 눈금이다 — 척도 밖 체크가 아니다', () => {
    const { onToggleChoice } = draw(withOffScale, { selectedChoiceId: 'c2' });
    press('③ 보통', 'End');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c4');
    expect(focusedName()).toBe('⑤ 매우 만족');
    press('③ 보통', 'Home');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c0');
    expect(focusedName()).toBe('① 매우 불만족');
  });

  it('Delete · Backspace 는 고른 것으로 토글을 부른다 — 풀기는 호스트 몫이다', () => {
    const { onToggleChoice } = draw(withOffScale, { selectedChoiceId: 'c2' });
    press('③ 보통', 'Delete');
    press('③ 보통', 'Backspace');
    expect(onToggleChoice.mock.calls).toEqual([['c2'], ['c2']]);
  });

  it('고른 것이 없으면 Delete · Backspace 는 아무것도 부르지 않는다', () => {
    const { onToggleChoice } = draw(withOffScale);
    press('③ 보통', 'Delete');
    press('③ 보통', 'Backspace');
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('조합 키와 다른 키는 건드리지 않는다', () => {
    const { onToggleChoice } = draw(withOffScale, { selectedChoiceId: 'c2' });
    radio('③ 보통').focus();
    expect(fireEvent.keyDown(radio('③ 보통'), { key: 'ArrowRight', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(radio('③ 보통'), { key: 'a' })).toBe(true);
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('눈금 앞에 선 척도 밖 보기는 화살표 순서에서도 눈금 앞이다 — 화면 순서를 따른다', () => {
    const model: ScaleSliderModel = {
      ...fiveMarked,
      offScale: [
        { choiceId: 'na', label: '해당 없음' },
        { choiceId: 'dk', label: '모름' },
      ],
      headerSourcedChoiceIds: ['na', 'dk'],
    };
    const { onToggleChoice, select } = draw(model, {
      selectedChoiceId: 'c0',
      leadingOffScaleCount: 1,
    });
    // 화면 순서: 해당 없음 | ① … ⑤ | 모름
    const names = (screen.getAllByRole('radio') as HTMLInputElement[]).map(
      (input) => input.getAttribute('aria-label') ?? input.labels?.[0]?.textContent,
    );
    expect(names[0]).toBe('해당 없음');
    expect(names[6]).toBe('모름');
    press('① 매우 불만족', 'ArrowLeft');
    expect(onToggleChoice).toHaveBeenLastCalledWith('na');
    select('na');
    expect(press('해당 없음', 'ArrowLeft')).toBe(false);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
    press('해당 없음', 'ArrowRight');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c0');
    // Home · End 는 여전히 척도의 양끝 눈금이다
    press('해당 없음', 'End');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c4');
    select('c4');
    press('⑤ 매우 만족', 'Home');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c0');
    press('⑤ 매우 만족', 'ArrowRight');
    expect(onToggleChoice).toHaveBeenLastCalledWith('dk');
  });
});

describe('ScaleSliderInTable — 잠긴 묶음과 비활성 눈금', () => {
  it('fieldset disabled 안에서는 누르기 · 끌기 · 키보드 · 체크가 토글을 부르지 않는다 — prop 없이', () => {
    const { track, onToggleChoice } = draw(withOffScale, {
      selectedChoiceId: 'c2',
      fieldsetDisabled: true,
    });
    down(track, 455);
    expect(thumbColumn()).toBe(2);
    up(track, 455);
    down(track, 450);
    move(track, 120);
    up(track, 120);
    fireEvent.keyDown(radio('③ 보통'), { key: 'ArrowRight' });
    fireEvent.keyDown(radio('③ 보통'), { key: 'Delete' });
    fireEvent.click(radio('모름'));
    fireEvent.click(radio('④ 만족'));
    expect(onToggleChoice).not.toHaveBeenCalled();
    // 잠긴 묶음의 손잡이는 고른 자리에 그대로 선다
    expect(thumbColumn()).toBe(2);
  });

  it('잠긴 묶음의 회색과 포인터 차단은 안쪽 라디오의 비활성 상태에서 온다 — prop 도 스크립트 상태도 아니다', () => {
    draw(withOffScale, { fieldsetDisabled: true });
    const classes = classesOf(root());
    expect(classes).toContain('[&:not(:has(input:enabled))]:grayscale');
    expect(classes).toContain('[&:not(:has(input:enabled))]:pointer-events-none');
    expect(screen.getAllByRole('radio').every((input) => input.matches(':disabled'))).toBe(true);
  });

  it('그려진 뒤에 잠기거나 풀려도 따라간다. 끄는 중에 잠기면 놓아도 토글이 불리지 않는다', () => {
    const { track, onToggleChoice, lock } = draw(fiveMarked);
    down(track, 450);
    move(track, 120);
    lock(true);
    up(track, 120);
    expect(onToggleChoice).not.toHaveBeenCalled();
    lock(false);
    down(track, 450);
    up(track, 450);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
  });

  it('비활성 눈금은 누를 수 없다 — 옆 눈금으로 떨어뜨리지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked, { disabledChoiceIds: new Set(['c2']) });
    down(track, 320);
    expect(thumb()).toBeNull();
    up(track, 320);
    fireEvent.click(radio('③ 보통'));
    expect(onToggleChoice).not.toHaveBeenCalled();
    expect(radio('③ 보통').disabled).toBe(true);
  });

  it('끌기는 비활성 눈금에 서지 않는다 — 가장 가까운 누를 수 있는 눈금으로 붙는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked, { disabledChoiceIds: new Set(['c2']) });
    down(track, 130);
    move(track, 300);
    expect(thumbColumn()).toBe(1);
    move(track, 340);
    expect(thumbColumn()).toBe(3);
    up(track, 340);
    expect(onToggleChoice).toHaveBeenCalledTimes(1);
    expect(onToggleChoice).toHaveBeenCalledWith('c3');
  });

  it('화살표와 Home · End 는 비활성 눈금을 건너뛴다', () => {
    const { onToggleChoice } = draw(withOffScale, {
      selectedChoiceId: 'c1',
      disabledChoiceIds: new Set(['c0', 'c2', 'c4']),
    });
    press('② 불만족', 'ArrowRight');
    expect(onToggleChoice).toHaveBeenLastCalledWith('c3');
    press('④ 만족', 'ArrowRight');
    expect(onToggleChoice).toHaveBeenLastCalledWith('dk');
    press('④ 만족', 'End');
    press('② 불만족', 'Home');
    // 누를 수 있는 양끝 눈금은 c1 · c3 이다 — 이미 거기 서 있으면 아무 일도 없다
    expect(onToggleChoice).toHaveBeenCalledTimes(2);
    expect(press('② 불만족', 'ArrowLeft')).toBe(false);
    expect(onToggleChoice).toHaveBeenCalledTimes(2);
  });

  it('비활성인 척도 밖 체크는 눌리지 않고 화살표도 건너뛴다', () => {
    const { onToggleChoice } = draw(withOffScale, {
      selectedChoiceId: 'c4',
      disabledChoiceIds: new Set(['dk']),
    });
    fireEvent.click(radio('모름'));
    press('⑤ 매우 만족', 'ArrowRight');
    expect(onToggleChoice).not.toHaveBeenCalled();
  });

  it('전부 비활성이면 잠긴 묶음과 같다 — 손짓을 받지 않는다', () => {
    const { track, onToggleChoice } = draw(fiveMarked, {
      disabledChoiceIds: new Set(['c0', 'c1', 'c2', 'c3', 'c4']),
    });
    down(track, 450);
    up(track, 450);
    expect(thumb()).toBeNull();
    expect(onToggleChoice).not.toHaveBeenCalled();
  });
});

describe('ScaleSliderInTable — 모양', () => {
  it('답하기 전에는 손잡이도 채움도 없다', () => {
    draw(withOffScale);
    expect(thumb()).toBeNull();
    expect(fills()).toEqual(['none', 'none', 'none', 'none', 'none']);
  });

  it('고른 눈금 열에 손잡이가 서고, 채움은 그 열의 오른쪽 반과 뒤 눈금 열 전체다', () => {
    draw(withOffScale, { selectedChoiceId: 'c1' });
    expect(thumbColumn()).toBe(1);
    expect(thumb()!.dataset['state']).toBe('selected');
    expect(fills()).toEqual(['none', 'right', 'full', 'full', 'full']);
  });

  it('끝 눈금을 고르면 채움은 그 열의 오른쪽 반뿐이다 — 척도 밖 열로 넘어가지 않는다', () => {
    draw(withOffScale, { selectedChoiceId: 'c4' });
    expect(fills()).toEqual(['none', 'none', 'none', 'none', 'right']);
    expect(offScaleColumns()[0]!.querySelector('[data-fill]')).toBeNull();
    expect(offScaleColumns()[0]!.dataset['fill']).toBeUndefined();
  });

  it('척도 밖 보기를 고른 상태에서는 손잡이도 채움도 없고 체크만 선다', () => {
    draw(withOffScale, { selectedChoiceId: 'dk' });
    expect(thumb()).toBeNull();
    expect(fills()).toEqual(['none', 'none', 'none', 'none', 'none']);
    expect(radio('모름').checked).toBe(true);
    expect(offScaleColumns()[0]!.dataset['checked']).toBe('true');
  });

  it('고른 것이 이 척도의 것이 아니면 손잡이가 없다', () => {
    draw(withOffScale, { selectedChoiceId: 'elsewhere' });
    expect(thumb()).toBeNull();
    expect(fills()).toEqual(['none', 'none', 'none', 'none', 'none']);
  });

  it('색은 고른(미리보기) 눈금의 쪽이다 — 손잡이와 채운 열이 같은 쪽을 싣는다', () => {
    const { track } = draw(fiveMarked, { selectedChoiceId: 'c0' });
    expect(thumb()!.dataset['side']).toBe('negative');
    expect(tickColumns().map((column) => column.dataset['fillSide'])).toEqual([
      'negative',
      'negative',
      'negative',
      'negative',
      'negative',
    ]);
    down(track, 450);
    expect(thumb()!.dataset['side']).toBe('positive');
    expect(tickColumns().map((column) => column.dataset['fillSide'])).toEqual([
      undefined,
      undefined,
      undefined,
      'positive',
      'positive',
    ]);
  });

  it('눈금 글자는 칸 글자다 — 눈금 아래에 한 번씩 적는다', () => {
    draw(fiveMarked);
    expect(marks()).toEqual(CIRC);
  });

  it('칸 글자가 타일 이름과 같은 눈금도 표 안에서는 칸 글자를 적는다 — 타일이 없다', () => {
    draw({
      ...fiveMarked,
      ticks: FIVE_NAMES.map((name, n) => ({
        choiceId: `c${n}`,
        text: name,
        name,
        side: RIGHT[n]!,
        bandIndex: null,
      })),
    });
    expect(marks()).toEqual(FIVE_NAMES);
  });

  it('칸 글자가 머리 이름에서 온 눈금은 눈금 글자를 그리지 않는다 — 머리글에 이미 있다', () => {
    draw({ ...fiveMarked, headerSourcedChoiceIds: ['c0', 'c1', 'c2', 'c3', 'c4'] });
    expect(marks().filter(Boolean)).toEqual([]);
    // 낭독 이름은 그대로다
    expect(radio('① 매우 불만족')).toBeInTheDocument();
  });

  it('일부 눈금만 머리에서 온 글자면 그 눈금만 비운다', () => {
    draw({ ...fiveMarked, headerSourcedChoiceIds: ['c1', 'c3'] });
    expect(marks()).toEqual(['①', '', '③', '', '⑤']);
  });

  it('고른(미리보기) 눈금의 글자만 강조된다', () => {
    const { track } = draw(fiveMarked, { selectedChoiceId: 'c1' });
    const states = () => tickColumns().map((column) => column.dataset['state']);
    expect(states()).toEqual(['idle', 'selected', 'idle', 'idle', 'idle']);
    down(track, 450);
    expect(states()).toEqual(['idle', 'idle', 'idle', 'preview', 'idle']);
  });

  it('타일 줄 · 머리 줄 제목 · 고른 값 표시는 그리지 않는다 — 구간이 있는 척도도 같다', () => {
    draw(fiveBands, { selectedChoiceId: 'c3', label: '만족도' });
    expect(screen.queryByTestId('scale-slider-tiles')).toBeNull();
    expect(screen.queryByTestId('scale-slider-band-names')).toBeNull();
    expect(screen.queryByTestId('scale-slider-selection')).toBeNull();
    expect(root().querySelector('[data-tile]')).toBeNull();
    expect(screen.queryByText('불만족')).toBeNull();
    expect(marks()).toEqual(CIRC);
  });

  it('척도 밖 보기의 글자가 그 칸의 것이면 체크 아래에 적는다 — 머리글에 없을 수 있다', () => {
    draw({ ...fiveMarked, offScale: [{ choiceId: 'dk', label: '잘 모르겠음' }] });
    expect(marks()).toEqual([...CIRC, '잘 모르겠음']);
    expect(radio('잘 모르겠음')).toBeInTheDocument();
  });

  it('필수 강조 — 묶음이 오류 상태가 되고 칸 전체에 표시가 선다. 꺼지면 없다', () => {
    const { unmount } = draw(withOffScale, { invalid: true });
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-invalid', 'true');
    expect(root().dataset['invalid']).toBe('true');
    unmount();
    draw(withOffScale);
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-invalid');
    expect(root().dataset['invalid']).toBeUndefined();
  });
});

describe('ScaleSliderInTable — 격자 칸 안의 자리', () => {
  it('병합 칸의 열 선을 물려받고, 모르는 브라우저에서는 칸 수만큼 같은 폭으로 나눈다', () => {
    draw(withOffScale);
    const classes = classesOf(root());
    expect(classes).toContain('supports-[grid-template-columns:subgrid]:grid-cols-subgrid');
    expect(classes).toContain('grid-cols-[repeat(var(--scale-slider-columns),minmax(0,1fr))]');
    // 눈금 다섯 + 척도 밖 하나
    expect(root().style.getPropertyValue('--scale-slider-columns')).toBe('6');
    // 호스트의 병합 칸이 표 격자의 열 선을 잇는다
    expect(SCALE_SLIDER_IN_TABLE_CELL_CLASS.split(' ')).toContain('grid-cols-subgrid');
    // 병합 칸을 꽉 채운다
    expect(classes).toContain('col-span-full');
  });

  it('트랙은 눈금 열만 걸치고 눈금마다 열 하나를 쓴다 — 척도 밖 체크는 제 열이다', () => {
    draw(withOffScale);
    const track = screen.getByTestId('scale-slider-track');
    expect(track.style.gridColumn).toBe('1 / span 5');
    expect(track.style.getPropertyValue('--scale-slider-columns')).toBe('5');
    expect(classesOf(track)).toContain('supports-[grid-template-columns:subgrid]:grid-cols-subgrid');
    expect(tickColumns()).toHaveLength(5);
    expect(tickColumns().every((column) => column.parentElement === track)).toBe(true);
    expect(offScaleColumns()).toHaveLength(1);
    expect(offScaleColumns()[0]!.parentElement).toBe(root());
    expect(offScaleColumns()[0]!.style.gridColumn).toBe('6');
  });

  it('눈금 앞에 선 척도 밖 보기는 앞 열에 서고 트랙은 그 뒤에서 시작한다', () => {
    draw(
      {
        ...fiveMarked,
        offScale: [
          { choiceId: 'na', label: '해당 없음' },
          { choiceId: 'dk', label: '모름' },
        ],
      },
      { leadingOffScaleCount: 1 },
    );
    expect(root().style.getPropertyValue('--scale-slider-columns')).toBe('7');
    expect(screen.getByTestId('scale-slider-track').style.gridColumn).toBe('2 / span 5');
    expect(offScaleColumns().map((column) => column.style.gridColumn)).toEqual(['1', '7']);
  });

  it('세로선은 눈금 열과 척도 밖 열 사이, 척도 밖 열끼리에만 긋는다 — 눈금 열끼리는 긋지 않는다', () => {
    draw(
      {
        ...fiveMarked,
        offScale: [
          { choiceId: 'na', label: '해당 없음' },
          { choiceId: 'dk', label: '모름' },
          { choiceId: 'rf', label: '응답 거부' },
        ],
      },
      { leadingOffScaleCount: 1 },
    );
    const lined = (element: Element) => classesOf(element).includes('border-r');
    // 해당 없음 | ① ② ③ ④ ⑤ | 모름 | 응답 거부  — 마지막 열의 오른쪽 선은 병합 칸(호스트)이 긋는다
    expect(offScaleColumns().map(lined)).toEqual([true, true, false]);
    expect(tickColumns().map(lined)).toEqual([false, false, false, false, true]);
  });

  it('척도 밖 보기가 없으면 안쪽 세로선이 없다', () => {
    draw(fiveMarked);
    expect(tickColumns().some((column) => classesOf(column).includes('border-r'))).toBe(false);
  });
});

describe('ScaleSliderInTable — 화면 밖 규칙(스타일이 계산되지 않는 자리의 구조 확인)', () => {
  const everything = () => {
    draw(withOffScale, { selectedChoiceId: 'c3', invalid: true });
    return [root(), ...root().querySelectorAll('*')];
  };

  it('포커스 테는 outline 으로 그린다 — box-shadow 는 강제 색 모드에서 사라진다', () => {
    const focusClasses = everything()
      .flatMap(classesOf)
      .filter((name) => name.includes('focus-visible'));
    expect(focusClasses.length).toBeGreaterThan(0);
    expect(focusClasses.filter((name) => /:ring/.test(name))).toEqual([]);
    expect(focusClasses.every((name) => /:outline-/.test(name))).toBe(true);
  });

  it('글자 크기를 px 로 못박지 않는다 — 브라우저 글자 크기 설정을 따른다', () => {
    const fixed = everything()
      .flatMap(classesOf)
      .filter((name) => /text-\[[\d.]+px\]/.test(name));
    expect(fixed).toEqual([]);
  });

  it('손가락으로 누르는 자리는 44px 까지 넓어진다 — 눈금 열과 척도 밖 체크', () => {
    everything();
    const grows = (element: Element) =>
      classesOf(element).some((name) => /^pointer-coarse:(min-h-11|h-11)$/.test(name));
    for (const column of [...tickColumns(), ...offScaleColumns()]) {
      expect([...column.querySelectorAll('*')].some(grows)).toBe(true);
    }
  });

  it('보이지 않는 라디오는 낭독 트리에 남는다 — display:none · hidden · aria-hidden 을 쓰지 않는다', () => {
    everything();
    for (const input of screen.getAllByRole('radio')) {
      expect(classesOf(input)).not.toContain('hidden');
      expect(input.hasAttribute('hidden')).toBe(false);
      expect(input.closest('[aria-hidden="true"]')).toBeNull();
    }
  });

  it('트랙은 세로 이동을 브라우저에 맡기고 글자 선택을 막는다', () => {
    everything();
    const classes = classesOf(screen.getByTestId('scale-slider-track'));
    expect(classes).toContain('touch-pan-y');
    expect(classes).toContain('select-none');
  });
});
