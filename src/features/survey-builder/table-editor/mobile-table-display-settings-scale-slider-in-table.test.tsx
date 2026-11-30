import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MobileTableDisplaySettings } from '@/features/survey-builder/table-editor/mobile-table-display-settings';

/**
 * 모바일 표시 방식 아래의 「PC 에서는 표 그대로 두기」 스위치 — 표 안 슬라이더(CONTEXT.md 「표 안 슬라이더」).
 *
 * 척도 슬라이더가 켜진 표에서만 보인다(슬라이더 배치 안내와 같은 조건 · 같은 요약 값). 켜고 끄면 참 · 거짓이
 * 그대로 올라간다 — 끄기는 거짓이다(null 이 아니다).
 */

const base = { omitLeadingColumns: 1, columnCount: 8, onChange: vi.fn(), questionType: 'table' as const };
const DRAWN = { enabled: true, hasSliderRow: true };
const SWITCH_NAME = 'PC 에서는 표 그대로 두기';
const inTableSwitch = () => screen.queryByRole('switch', { name: SWITCH_NAME });

describe('MobileTableDisplaySettings — 표 안 슬라이더 스위치가 보이는 조건', () => {
  afterEach(cleanup);

  it('척도 슬라이더가 꺼진 표에는 없다 — 켜도 아무 일 없는 설정을 보이지 않는다', () => {
    const onInTableChange = vi.fn();
    const { rerender } = render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        onScaleSliderInTableChange={onInTableChange}
      />,
    );
    expect(inTableSwitch()).toBeNull();

    rerender(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={{ enabled: false, hasSliderRow: false }}
        onScaleSliderInTableChange={onInTableChange}
      />,
    );
    expect(inTableSwitch()).toBeNull();
  });

  it('슬라이더가 꺼진 표는 값이 켜져 있어도 스위치가 없다 — 값은 남고 스위치만 사라진다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={{ enabled: false, hasSliderRow: false }}
        scaleSliderInTable
        onScaleSliderInTableChange={vi.fn()}
      />,
    );
    expect(inTableSwitch()).toBeNull();
  });

  it.each(['table', 'radio', 'checkbox'] as const)(
    '척도 슬라이더가 켜진 %s 문항의 표에는 있다',
    (questionType) => {
      render(
        <MobileTableDisplaySettings
          mode="auto"
          {...base}
          questionType={questionType}
          hasChoiceGroups
          scaleSlider={DRAWN}
          onScaleSliderInTableChange={vi.fn()}
        />,
      );
      expect(inTableSwitch()).toBeInTheDocument();
    },
  );

  it('슬라이더 배치 안내와 같은 조건이다 — 그릴 수 있는 행이 없다는 안내가 나오는 표에도 있다', () => {
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={{ enabled: true, hasSliderRow: false }}
        onScaleSliderInTableChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('scale-slider-layout-note')).toBeInTheDocument();
    expect(inTableSwitch()).toBeInTheDocument();
  });

  it('값을 받지 않는 호출자에게는 스위치를 그리지 않는다', () => {
    render(<MobileTableDisplaySettings mode="auto" {...base} scaleSlider={DRAWN} />);
    expect(inTableSwitch()).toBeNull();
  });
});

describe('MobileTableDisplaySettings — 표 안 슬라이더 스위치의 값', () => {
  afterEach(cleanup);

  it('값이 없으면 꺼져 있고, 누르면 참을 올린다', () => {
    const onInTableChange = vi.fn();
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        onScaleSliderInTableChange={onInTableChange}
      />,
    );
    expect(inTableSwitch()).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(inTableSwitch()!);
    expect(onInTableChange).toHaveBeenCalledTimes(1);
    expect(onInTableChange).toHaveBeenCalledWith(true);
  });

  it('켜져 있으면 켜진 채로 보이고, 누르면 거짓을 올린다 — 끄기는 null 이 아니다', () => {
    const onInTableChange = vi.fn();
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        scaleSliderInTable
        onScaleSliderInTableChange={onInTableChange}
      />,
    );
    expect(inTableSwitch()).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(inTableSwitch()!);
    expect(onInTableChange).toHaveBeenCalledTimes(1);
    expect(onInTableChange).toHaveBeenCalledWith(false);
  });

  it('스위치를 눌러도 표시 방식 값은 다시 쓰이지 않는다 — 두 값은 따로 흐른다', () => {
    const onChange = vi.fn();
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        onChange={onChange}
        scaleSlider={DRAWN}
        onScaleSliderInTableChange={vi.fn()}
      />,
    );
    fireEvent.click(inTableSwitch()!);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('라벨 글자를 눌러도 켜진다', () => {
    const onInTableChange = vi.fn();
    render(
      <MobileTableDisplaySettings
        mode="auto"
        {...base}
        scaleSlider={DRAWN}
        onScaleSliderInTableChange={onInTableChange}
      />,
    );
    fireEvent.click(screen.getByText(SWITCH_NAME));
    expect(onInTableChange).toHaveBeenCalledWith(true);
  });
});
