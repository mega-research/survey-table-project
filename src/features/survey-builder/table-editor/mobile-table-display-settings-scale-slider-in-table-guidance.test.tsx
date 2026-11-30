import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveRenderedTableDisplayWithSliderShape } from '@/features/question-renderer/utils/scale-slider-table-layout';
import {
  SCALE_BAR_FALLBACK_MESSAGES,
  type ScaleBarIssue,
} from '@/features/survey-builder/lib/scale-bar-diagnostics';
import { MobileTableDisplaySettings } from '@/features/survey-builder/table-editor/mobile-table-display-settings';
import {
  MOBILE_TABLE_DISPLAY_MODES,
  type MobileTableDisplayMode,
} from '@/types/mobile-table-display';

/**
 * 표 안 슬라이더(「PC 에서는 표 그대로 두기」)의 빌더 안내 — 스위치 설명 줄, 켰을 때 바뀌는 배치 안내, 켠 표에만
 * 나오는 경고 둘(휴대폰 막대 폴백 · 좌측 고정 열)(CONTEXT.md 「표 안 슬라이더」).
 *
 * 안내 문구는 응답 화면과 같은 표 배치 판정의 결과(넓음 · 좁음의 배치 × 모양)를 따른다. 꺼진 표의 문구는
 * 기존 안내 테스트(`mobile-table-display-settings-scale-slider.test.tsx`)가 그대로 지킨다.
 */

const base = {
  omitLeadingColumns: 1,
  columnCount: 8,
  onChange: vi.fn(),
  questionType: 'radio' as const,
  hasChoiceGroups: true,
  onScaleSliderInTableChange: vi.fn(),
};
const DRAWN = { enabled: true, hasSliderRow: true };
const note = () => screen.getByTestId('scale-slider-layout-note');
const inTableSwitch = () => screen.getByRole('switch', { name: 'PC 에서는 표 그대로 두기' });

const IN_TABLE_LEAD =
  'PC 에서는 표를 그대로 두고 척도 칸만 슬라이더로, 휴대폰에서는 척도 막대로 그립니다.';
const NARROW_ROW_WISE = '휴대폰의 막대는 행 단위로 그려집니다.';
const NARROW_GROUP_CARDS = '휴대폰의 막대는 「행 단위 그룹 카드」 안에서 그려집니다.';
const BAR_ALERT = /휴대폰에서는 척도 막대로 그릴 수 없는 행이 있어 .*원본 표 조각으로 그려집니다/;
const STICKY_ALERT = /PC 에서 슬라이더가 아니라 원본 칸으로 그려지는 행이 있습니다/;

const barIssues: ScaleBarIssue[] = [
  {
    reason: 'cell-count',
    message: SCALE_BAR_FALLBACK_MESSAGES['cell-count'],
    rowLabels: ['추천 의향', '재이용 의향'],
  },
];

afterEach(cleanup);

describe('MobileTableDisplaySettings — 표 안 슬라이더 스위치의 설명 줄', () => {
  it.each([false, true])('켜짐=%s: 끄면 어떻게 그려지는지가 스위치의 설명으로 이어져 있다', (on) => {
    render(
      <MobileTableDisplaySettings mode="auto" {...base} scaleSlider={DRAWN} scaleSliderInTable={on} />,
    );
    expect(inTableSwitch()).toHaveAccessibleDescription(
      '끄면 PC 에서도 행마다 타일 줄과 트랙으로 그립니다.',
    );
    expect(screen.getByText('끄면 PC 에서도 행마다 타일 줄과 트랙으로 그립니다.')).toBeVisible();
  });
});

describe('MobileTableDisplaySettings — 표 안 슬라이더를 켠 표의 배치 안내', () => {
  it('PC 는 표 + 척도 칸만 슬라이더, 휴대폰은 척도 막대라고 알린다', () => {
    render(
      <MobileTableDisplaySettings mode="auto" {...base} scaleSlider={DRAWN} scaleSliderInTable />,
    );
    expect(note()).toHaveTextContent(IN_TABLE_LEAD);
    expect(note()).toHaveTextContent(NARROW_ROW_WISE);
    // 끈 표의 문구는 나오지 않는다
    expect(note()).not.toHaveTextContent('웹과 모바일 모두 행 단위로 그려집니다');
  });

  it('「행 단위 그룹 카드」를 고른 표는 휴대폰의 막대가 그 카드 안에 선다고 알린다', () => {
    render(
      <MobileTableDisplaySettings
        mode="row-group-cards"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
      />,
    );
    expect(note()).toHaveTextContent(IN_TABLE_LEAD);
    expect(note()).toHaveTextContent(NARROW_GROUP_CARDS);
    expect(note()).not.toHaveTextContent(NARROW_ROW_WISE);
    expect(note()).not.toHaveTextContent('고른 표시 방식 대신');
  });

  it('스위치를 끄면 지금의 문구로 돌아간다', () => {
    const { rerender } = render(
      <MobileTableDisplaySettings mode="auto" {...base} scaleSlider={DRAWN} scaleSliderInTable />,
    );
    expect(note()).toHaveTextContent(IN_TABLE_LEAD);

    rerender(<MobileTableDisplaySettings mode="auto" {...base} scaleSlider={DRAWN} />);
    expect(note()).toHaveTextContent('척도 슬라이더가 켜져 있어 웹과 모바일 모두 행 단위로 그려집니다.');
    expect(note()).not.toHaveTextContent('표를 그대로 두고');
  });

  it('PC 의 표에는 표 설정이 그대로 적용된다고 알리고, 웹의 행 단위 배치 이야기는 하지 않는다', () => {
    render(
      <MobileTableDisplaySettings mode="auto" {...base} scaleSlider={DRAWN} scaleSliderInTable />,
    );
    expect(note()).toHaveTextContent(
      'PC 의 표에는 좌측 고정 열 · 화면 폭에 맞춰 표 줄이기 같은 표 설정이 그대로 적용되고',
    );
    expect(note()).toHaveTextContent('슬라이더로 그릴 수 없는 행은 그 행만 원본 칸으로 보입니다');
    expect(note()).not.toHaveTextContent('웹의 행 단위 배치에는');
  });

  it('휴대폰이 고른 표시 방식 대신 「행별 척도」처럼 그려진다는 안내는 끈 표와 같은 조건이다', () => {
    const { rerender } = render(
      <MobileTableDisplaySettings mode="original" {...base} scaleSlider={DRAWN} scaleSliderInTable />,
    );
    expect(note()).toHaveTextContent('고른 표시 방식 대신 「행별 척도」처럼 그려져');

    rerender(
      <MobileTableDisplaySettings
        mode="row-wise-scale"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
      />,
    );
    expect(note()).not.toHaveTextContent('고른 표시 방식 대신');
  });

  it('슬라이더로 그릴 수 있는 행이 없으면 켜 두어도 화면이 바뀌지 않는다는 지금 문구 그대로다', () => {
    const nothing = { enabled: true, hasSliderRow: false };
    const { rerender } = render(
      <MobileTableDisplaySettings mode="auto" {...base} scaleSlider={nothing} />,
    );
    const off = note().textContent;
    rerender(
      <MobileTableDisplaySettings mode="auto" {...base} scaleSlider={nothing} scaleSliderInTable />,
    );
    expect(note().textContent).toBe(off);
    expect(note()).toHaveTextContent('슬라이더로 그릴 수 있는 행이 없어 화면이 바뀌지 않습니다');
  });

  it('안내는 경고 상자가 아니다 — 켜도 문제가 없으면 경고가 없다', () => {
    render(
      <MobileTableDisplaySettings mode="auto" {...base} scaleSlider={DRAWN} scaleSliderInTable />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('MobileTableDisplaySettings — 배치 안내는 표 배치 판정의 결과와 맞는다', () => {
  const cases = MOBILE_TABLE_DISPLAY_MODES.flatMap((mode) =>
    [false, true].map((inTable): [MobileTableDisplayMode, boolean] => [mode, inTable]),
  );

  it.each(cases)('표시 방식 %s · 켜짐=%s', (mode, inTable) => {
    render(
      <MobileTableDisplaySettings
        mode={mode}
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable={inTable}
      />,
    );
    const judge = (narrow: boolean) =>
      resolveRenderedTableDisplayWithSliderShape({
        hasSliderRow: true,
        narrow,
        mobileMode: mode,
        inTable,
      });
    const wide = judge(false);
    const narrow = judge(true);

    // 넓은 화면 — 격자의 표 안 트랙이면 「표를 그대로」, 행 단위 배치의 슬라이더면 「웹은 행 단위」
    if (wide.sliderGroupShape === 'in-table-track') {
      expect(wide.layout).toBe('grid');
      expect(note()).toHaveTextContent('PC 에서는 표를 그대로 두고 척도 칸만 슬라이더로');
      expect(note()).not.toHaveTextContent('웹의 행 단위 배치에는');
    } else {
      expect(wide.layout).toBe('row-wise');
      expect(note()).not.toHaveTextContent('표를 그대로 두고');
      expect(note()).toHaveTextContent('웹의 행 단위 배치에는');
    }

    // 좁은 화면의 모양 — 척도 막대일 때만 막대를 말한다
    if (narrow.sliderGroupShape === 'scale-bar') {
      expect(note()).toHaveTextContent('휴대폰에서는 척도 막대로 그립니다');
    } else {
      expect(narrow.sliderGroupShape).toBe('slider');
      expect(note()).not.toHaveTextContent('척도 막대로 그립니다');
    }

    // 좁은 화면의 배치 — 그룹 카드 안인가, 행 단위인가
    if (narrow.layout === 'row-group-cards') {
      expect(note()).toHaveTextContent('「행 단위 그룹 카드」 안에서');
      expect(note()).not.toHaveTextContent('고른 표시 방식 대신');
    } else {
      expect(narrow.layout).toBe('row-wise');
      expect(note()).not.toHaveTextContent('「행 단위 그룹 카드」 안에서');
      // 고른 표시 방식이 실제로 그려지는 방식과 다를 때만 「대신」을 말한다
      if (narrow.activeMode === mode) expect(note()).not.toHaveTextContent('고른 표시 방식 대신');
      else expect(note()).toHaveTextContent('고른 표시 방식 대신 「행별 척도」처럼 그려져');
    }
  });
});

describe('MobileTableDisplaySettings — 표 안 슬라이더를 켠 표의 행 단위 배치 설정 입력', () => {
  it.each<MobileTableDisplayMode>(['auto', 'original', 'row-cards', 'row-wise-scale'])(
    '표시 방식 %s: 휴대폰의 행 단위 배치가 읽으므로 입력 칸을 숨기지 않는다',
    (mode) => {
      render(
        <MobileTableDisplaySettings mode={mode} {...base} scaleSlider={DRAWN} scaleSliderInTable />,
      );
      expect(screen.getByLabelText('상세에서 제외할 앞쪽 열 수')).toHaveValue(1);
      expect(screen.getByLabelText('상세에서 반복할 헤더 행')).toBeInTheDocument();
      expect(screen.getByText('휴대폰의 행 단위 배치도 이 두 값을 읽습니다.')).toBeInTheDocument();
      // PC 는 격자라 「웹 포함」이라고 하지 않는다
      expect(screen.queryByText(/웹 포함/)).toBeNull();
    },
  );

  it('「행 단위 그룹 카드」: 어느 폭도 행 단위 배치가 아니라 입력 칸이 없다', () => {
    render(
      <MobileTableDisplaySettings
        mode="row-group-cards"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
      />,
    );
    expect(screen.queryByLabelText('상세에서 제외할 앞쪽 열 수')).toBeNull();
    expect(screen.queryByLabelText('상세에서 반복할 헤더 행')).toBeNull();
  });
});

describe('MobileTableDisplaySettings — 휴대폰 막대 폴백 경고', () => {
  it('켠 표: 「휴대폰에서는 원본 표 조각」 맥락과 함께 이유 · 행 이름을 보인다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
        sliderBarIssues={barIssues}
      />,
    );
    const alert = screen.getByText(BAR_ALERT).closest('[role="alert"]') as HTMLElement;
    expect(alert).toBeInTheDocument();
    expect(within(alert).getByText(SCALE_BAR_FALLBACK_MESSAGES['cell-count'], { exact: false }))
      .toBeInTheDocument();
    expect(alert).toHaveTextContent('(행: 추천 의향, 재이용 의향)');
  });

  it('경고는 배치 안내 아래에 선다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
        sliderBarIssues={barIssues}
      />,
    );
    const alert = screen.getByText(BAR_ALERT);
    expect(
      note().compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('끈 표에는 나오지 않는다 — 휴대폰도 슬라이더다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        sliderBarIssues={barIssues}
      />,
    );
    expect(screen.queryByText(BAR_ALERT)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('슬라이더로 그려지는 행이 없는 표에는 나오지 않는다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={{ enabled: true, hasSliderRow: false }}
        scaleSliderInTable
        sliderBarIssues={barIssues}
      />,
    );
    expect(screen.queryByText(BAR_ALERT)).toBeNull();
  });

  it('「행 단위 그룹 카드」에서도 나온다', () => {
    render(
      <MobileTableDisplaySettings
        mode="row-group-cards"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
        sliderBarIssues={barIssues}
      />,
    );
    expect(screen.getByText(BAR_ALERT)).toBeInTheDocument();
  });
});

describe('MobileTableDisplaySettings — 좌측 고정 열 경고', () => {
  const rows = ['주차 편의', '추천 의향'];

  it('켠 표: 고정 열이 척도 열까지 들어와 PC 에서 원본 칸으로 그려지는 행을 알리고 고칠 곳을 적는다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
        stickyBlockedTrackRows={rows}
      />,
    );
    const alert = screen.getByText(STICKY_ALERT).closest('[role="alert"]') as HTMLElement;
    expect(alert).toHaveTextContent('좌측 고정 열이 척도 열까지 들어와 있습니다');
    expect(alert).toHaveTextContent('수를 줄여 주세요');
    expect(alert).toHaveTextContent('(행: 주차 편의, 추천 의향)');
  });

  it('끈 표에는 나오지 않는다 — PC 가 행 단위 배치라 고정 열을 쓰지 않는다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        stickyBlockedTrackRows={rows}
      />,
    );
    expect(screen.queryByText(STICKY_ALERT)).toBeNull();
  });

  it('해당 행이 없으면 나오지 않는다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
        stickyBlockedTrackRows={[]}
      />,
    );
    expect(screen.queryByText(STICKY_ALERT)).toBeNull();
  });
});
