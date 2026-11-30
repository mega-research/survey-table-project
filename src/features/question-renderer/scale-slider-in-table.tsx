'use client';

import { Check } from 'lucide-react';
import React from 'react';

import {
  type ScaleSliderCoreProps,
  useScaleSlider,
} from '@/features/question-renderer/hooks/use-scale-slider';
import {
  SCALE_SLIDER_LOCKED_CLASS,
  SCALE_SLIDER_SIDE_STYLE,
  SCALE_SLIDER_WRAP_CLASS,
} from '@/features/question-renderer/scale-slider-style';
import type { ScaleSliderOffScaleChoice } from '@/features/question-renderer/utils/scale-slider';
import { resolveScaleSliderTickByColumns } from '@/features/question-renderer/utils/scale-slider-drag';
import { cn } from '@/lib/utils';

/**
 * 척도 슬라이더의 「표 안 트랙」 얼굴 — 원본 표의 병합 칸 안에서 눈금 열과 척도 밖 열에 맞춰 트랙을 그린다
 * (CONTEXT.md 「표 안 슬라이더」). 타일 줄 · 머리 줄 제목 · 고른 값 표시는 없다 — 머리글이 이름을 보인다.
 *
 * ── 배선과 규칙 ──
 * - **규칙은 타일 줄 얼굴과 같은 구현이다.** 상태 · 손짓 · 키보드 · 라디오 묶음 · 잠금 · 낭독 이름은 훅
 *   `hooks/use-scale-slider` 가 맡고, 그 규칙의 정본은 `scale-slider.tsx` 머리 주석이다. 이 파일은 모양과
 *   「포인터 자리 → 눈금」만 정한다. 색은 `scale-slider-style` 의 쪽 색 그대로다(새 색을 만들지 않는다).
 * - **병합 칸은 호스트가 그린다.** 호스트(표 문항 격자 · 보기 소스 표 격자)는 묶음의 칸 전체(눈금 열 + 척도 밖
 *   열)를 걸친 격자 아이템 하나를 그리고 — 자리(`gridColumn: 시작 / span 칸 수`) · 테두리 · 격자 역할(gridcell ·
 *   열 걸침 수) · 고정 열은 호스트 몫이다 — 거기에 `SCALE_SLIDER_IN_TABLE_CELL_CLASS` 를 준다. 이 컴포넌트는
 *   그 칸의 **유일한 자식**으로 칸을 꽉 채운다. 병합 칸이 걸친 열 수는 「눈금 수 + 척도 밖 보기 수」와 같아야
 *   한다(다르면 눈금이 열과 어긋난다). 어느 칸을 합칠지는 병합 계획(utils/scale-slider-row-merge)이 정하고,
 *   병합 칸 요소는 `scale-slider-merged-cell` 이 그린다.
 * - **열 선을 물려받는다**(subgrid): 병합 칸 → 이 컴포넌트 → 트랙이 차례로 부모 격자의 열 선을 잇는다. 눈금은
 *   제 열 한가운데, 척도 밖 체크도 제 열 한가운데에 선다. subgrid 를 모르는 브라우저는 칸 수만큼 같은 폭으로
 *   나눈다(`@supports` — 열 폭이 서로 다른 표에서만 눈금이 조금 어긋나고 고르기는 같다).
 * - **열 단위로 그린다.** 눈금 열마다 제 왼쪽 반 · 오른쪽 반 트랙 조각과 눈금 점을 그린다. 채움은 고른 눈금
 *   열의 오른쪽 반과 그 뒤 눈금 열 전체다 — 가로 자리를 비율로 계산하지 않아 열 폭이 달라도 맞는다. 채움은
 *   끝 눈금 열에서 끝난다(척도 밖 열은 트랙이 아니다). 손잡이는 고른(미리보기) 눈금 열 가운데에 선다.
 * - **줄도 물려받는다**: 트랙 줄(눈금 점 · 손잡이 · 체크)과 그 아래 글자 줄을 모든 열이 함께 쓴다. 눈금 글자가
 *   한 열에서만 두 줄로 접혀도 트랙이 열마다 다른 높이에 서지 않는다. 위아래 남는 자리는 똑같이 나눠
 *   (행이 다른 칸 때문에 높아져도) 트랙이 칸 가운데에 선다.
 * - **눈금 글자**는 모델의 칸 글자(`tick.text`)다 — 타일이 없어 타일 이름과 같아도 적는다. 글자가 제 칸이
 *   아니라 머리에서 온 것(`model.headerSourcedChoiceIds`)은 **머리글이 화면에 그려질 때만** 적지 않는다(머리글에
 *   이미 있다). 척도 밖 체크도 같다 — 머리 이름을 쓴 보기는 체크만 그리고, 제 칸에 글자가 있는 보기는 체크
 *   아래에 적는다. 머리글이 없는 표(열 라벨 숨김 — 호스트가 `headerShown={false}` 를 넘긴다)는 그 글자가 유일한
 *   이름이라 전부 적는다. 낭독 이름은 어느 경우에도 그대로다. 고른 눈금의 글자는 굵고 쪽 색이다(색을 못 봐도
 *   굵기로 구별된다).
 * - **세로선**은 표의 것 그대로 눈금 열과 척도 밖 열 사이, 척도 밖 열끼리에만 긋는다. 눈금 열끼리는 긋지
 *   않는다(트랙이 한 줄로 이어진다). 병합 칸의 바깥 선은 호스트가 긋는다.
 * - **포인터 자리 → 눈금**: 손짓 때마다 눈금 열의 실제 자리(왼쪽 · 오른쪽 끝)를 재서 **포인터가 든 열**의
 *   눈금을 고른다(같은 폭 전제를 쓰지 않는다 — utils/scale-slider-drag 의 `resolveScaleSliderTickByColumns`).
 *   「가장 가까운 열 가운데」가 아니다 — 열 폭이 서로 다른 표에서 넓은 열의 가장자리를 눌러도 옆 열의 눈금이
 *   골라지지 않는다. 누르기와 끌기가 같은 판정을 쓰고, 끌기만 누를 수 없는 눈금을 건너뛴다(열 가운데 거리로
 *   가장 가까운 누를 수 있는 눈금). 척도 밖 열은 트랙 밖이라 손짓을 받지 않고 체크(라벨)가 받는다.
 * - **눈금 앞의 척도 밖 보기**(`leadingOffScaleCount`): 모델의 `offScale` 은 행 순서라 앞에 붙었는지 뒤에
 *   붙었는지를 싣지 않는다. 호스트가 「눈금 앞에 선 수」를 주면 그만큼을 앞 열에 그리고 화살표 순서도 따른다.
 * - **바탕은 흰색이다.** 저작한 칸 배경색 · 글자색은 트랙 칸에 적용하지 않는다(쪽 색과 섞이면 답의 색을 읽을
 *   수 없다) — 호스트가 병합 칸에 배경을 줘도 이 컴포넌트가 덮는다.
 * - **필수 강조**(`invalid`): 칸 전체에 붉은 테(격자의 오류 칸과 같은 색)를 outline 으로 그리고 묶음을 오류
 *   상태로 둔다. 문구는 문항 단위 안내가 낸다.
 * - **포커스 테**는 손잡이에 선다(포커스 선 라디오가 고른 눈금일 때). 답하기 전이나 답을 푼 뒤에는 트랙
 *   전체에, 척도 밖 체크는 제 열에 선다. 전부 outline 이다.
 * - **누르는 자리의 크기**: 손가락으로 누르는 기기(`pointer: coarse`)에서는 트랙 줄이 44px 까지 높아진다.
 *   가로 간격은 표의 열 폭이다(넓힐 수 없다).
 * - 고정 문구가 없다. 모든 글자는 모델에서 오고 명단 토큰·인용만 훅이 푼다.
 */

export interface ScaleSliderInTableProps extends ScaleSliderCoreProps {
  /**
   * 눈금 줄 **앞**(화면 왼쪽) 열에 선 척도 밖 보기 수 — 모델의 `offScale`(행 순서)에서 앞의 이만큼이 눈금 앞
   * 열이고 나머지는 눈금 뒤 열이다. 기본 0(전부 눈금 뒤)
   */
  leadingOffScaleCount?: number | undefined;
  /**
   * 이 표의 머리글이 화면에 그려지는가 — 기본 참. 거짓이면(열 라벨을 숨긴 표) 머리에서 온 글자도 트랙 아래에
   * 적는다. 호스트가 「머리글을 실제로 그리는가」로 넘긴다(설정 값이 아니라 화면 기준)
   */
  headerShown?: boolean | undefined;
}

/**
 * 호스트가 그리는 **병합 칸**(격자 아이템)에 줄 클래스 — 표 격자의 열 선을 안쪽으로 잇고 안쪽 여백을 없앤다
 * (여백이 있으면 양끝 열이 그만큼 좁아져 눈금이 열 가운데에서 벗어나고, 안쪽 세로선이 칸 끝까지 닿지 않는다).
 * 호스트의 칸 클래스 **뒤에** 붙인다(`cn(..., SCALE_SLIDER_IN_TABLE_CELL_CLASS)`) — 칸의 기본 여백 · 정렬(flex)을
 * 이것이 덮어야 한다.
 */
export const SCALE_SLIDER_IN_TABLE_CELL_CLASS = 'grid grid-cols-subgrid p-0';

/**
 * 열 틀 — 부모 격자의 열 선을 물려받는다. subgrid 를 모르는 브라우저는 칸 수(`--scale-slider-columns`)만큼
 * 같은 폭으로 나눈다.
 */
const COLUMNS_CLASS =
  'grid grid-cols-[repeat(var(--scale-slider-columns),minmax(0,1fr))] supports-[grid-template-columns:subgrid]:grid-cols-subgrid';

/** 줄 틀 — 위 남는 자리 · 트랙 줄 · 글자 줄 · 아래 남는 자리. 남는 자리를 똑같이 나눠 트랙이 칸 가운데에 선다 */
const ROWS_CLASS = 'grid-rows-[1fr_auto_auto_1fr]';

/**
 * 열 하나(눈금 열 · 척도 밖 열)와 트랙 — 줄 틀 전체를 걸치고 그 줄 선을 물려받는다. 모든 열의 트랙 줄 · 글자 줄이
 * 같은 높이에 선다. subgrid 를 모르는 브라우저는 열마다 같은 줄 틀을 따로 쓴다.
 */
const ROWS_SUBGRID_CLASS = cn(
  'row-span-full grid',
  ROWS_CLASS,
  'supports-[grid-template-columns:subgrid]:grid-rows-subgrid',
);

/** 안쪽 세로선 — 표의 칸 선과 같은 색 · 같은 쪽(칸의 오른쪽) */
const LINE_CLASS = 'border-r border-gray-400';

/** 트랙 줄의 높이 — 손잡이(20px)가 들어가고, 손가락 기기에서는 44px */
const RAIL_ROW_CLASS = 'row-start-2 h-8 pointer-coarse:h-11';

/** 트랙 아래 글자(눈금 글자 · 제 글자가 있는 척도 밖 보기) */
const MARK_CLASS = cn(
  'row-start-3 min-w-0 px-0.5 pb-1.5 text-center text-[0.8125rem] leading-tight tabular-nums',
  SCALE_SLIDER_WRAP_CLASS,
);

/** 트랙 조각 — 눈금 열의 왼쪽 반 · 오른쪽 반 */
const RAIL_PIECE_CLASS =
  'absolute top-1/2 h-1.5 -translate-y-1/2 transition-colors duration-150 ease-out motion-reduce:transition-none';

/** 눈금 열 하나의 채움 — 없음 / 오른쪽 반(손잡이가 선 열) / 열 전체(손잡이 뒤) */
type TickFill = 'none' | 'right' | 'full';

export const ScaleSliderInTable = React.memo(function ScaleSliderInTable({
  leadingOffScaleCount,
  headerShown = true,
  ...core
}: ScaleSliderInTableProps) {
  const { sliderId, model, label, selectedChoiceId, invalid } = core;
  const { ticks, offScale } = model;
  const count = ticks.length;

  // 규칙(상태 · 손짓 · 키보드 · 라디오 묶음 · 잠금 · 낭독 이름)은 두 얼굴이 함께 쓰는 훅이 맡는다.
  // 이 얼굴이 답하는 것은 포인터 자리의 눈금이다 — 눈금 열의 실제 자리를 재서 포인터가 든 열의 눈금
  const slider = useScaleSlider({
    ...core,
    leadingOffScaleCount,
    locateTick: (track, clientX, isTickEnabled) =>
      resolveScaleSliderTickByColumns({
        x: clientX,
        columns: [...track.querySelectorAll('[data-scale-slider-tick]')].map((column) => {
          const { left, right } = column.getBoundingClientRect();
          return { left, right };
        }),
        isTickEnabled,
      }),
  });
  const { text, shownIndex, shownTick, previewing, dragging, leadingOffScale, trailingOffScale } =
    slider;

  const leadingCount = leadingOffScale.length;
  const columnCount = count + offScale.length;
  // 글자가 머리에서 온 것은 트랙 아래에 다시 적지 않는다 — 머리글이 제자리에 있다. 머리글이 없는 표(열 라벨
  // 숨김)는 그 글자가 화면의 유일한 이름이라 전부 적는다
  const headerSourced = new Set(model.headerSourcedChoiceIds);
  const drawsText = (choiceId: string) => !headerShown || !headerSourced.has(choiceId);
  // 글자 줄은 적을 글자가 하나라도 있을 때만 둔다 — 없으면 트랙만 칸 가운데에 선다
  const hasMarkRow =
    ticks.some((tick) => drawsText(tick.choiceId)) ||
    offScale.some((choice) => drawsText(choice.choiceId));

  const shownSide = shownTick ? SCALE_SLIDER_SIDE_STYLE[shownTick.side] : undefined;
  const filledClass = cn(
    previewing ? shownSide?.fillPreview : shownSide?.fill,
    'forced-colors:bg-[Highlight]',
  );
  const emptyClass = 'bg-gray-200 group-hover/track:bg-gray-300 forced-colors:bg-[GrayText]';

  /** 척도 밖 열 하나 — 제 열 한가운데의 체크. `column` 은 병합 칸 안의 열 자리(1부터) */
  const renderOffScale = (choice: ScaleSliderOffScaleChoice, column: number) => {
    const checked = choice.choiceId === selectedChoiceId;
    const enabled = slider.isEnabled(choice.choiceId);
    const ownText = drawsText(choice.choiceId);
    return (
      <label
        key={choice.choiceId}
        htmlFor={slider.inputIdOf(choice.choiceId)}
        data-scale-slider-off-scale=""
        data-checked={checked || undefined}
        className={cn(
          // relative — 숨긴 라디오와 낭독 전용 글자가 이 열 안에 머문다(포커스가 갈 때 화면이 튀지 않는다)
          'relative min-w-0 outline-blue-500 -outline-offset-2 select-none has-[:focus-visible]:outline-2',
          ROWS_SUBGRID_CLASS,
          // 마지막 열의 오른쪽 선은 병합 칸(호스트)이 긋는다
          column < columnCount && LINE_CLASS,
          enabled ? 'cursor-pointer' : 'cursor-default',
        )}
        style={{ gridColumn: column }}
      >
        <input {...slider.radioProps(choice.choiceId)} className="sr-only" />
        <span
          className={cn('flex items-center justify-center', RAIL_ROW_CLASS, slider.dimClass(enabled))}
        >
          <span
            aria-hidden
            className={cn(
              'flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors',
              checked
                ? 'border-gray-900 bg-gray-900 text-white forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]'
                : 'border-gray-500 bg-white',
            )}
          >
            {checked && <Check className="size-3.5" strokeWidth={3} />}
          </span>
        </span>
        {ownText ? (
          <span
            data-scale-slider-mark=""
            className={cn(
              MARK_CLASS,
              checked ? 'font-bold text-gray-900' : 'text-gray-500',
              slider.dimClass(enabled),
            )}
          >
            {text(choice.label)}
          </span>
        ) : (
          // 머리글이 이름을 보인다 — 화면에는 다시 적지 않고 라디오의 낭독 이름으로만 남긴다
          <span className="sr-only">{text(choice.label)}</span>
        )}
      </label>
    );
  };

  return (
    <div
      // 라디오 묶음 — ref · 역할 · 낭독 이름 · 오류 상태 · 설명 · 키보드(훅이 정한다)
      {...slider.groupProps}
      data-testid={`scale-slider-${sliderId}`}
      data-face="in-table"
      data-invalid={invalid || undefined}
      className={cn(
        // 병합 칸을 꽉 채운다 — 호스트 칸에 정렬 클래스가 남아 있어도 늘어나게 제 쪽에서 정한다(안 늘어나면
        // 안쪽 세로선이 칸 끝까지 닿지 않는다). isolate — 손잡이의 겹침 순서가 표의 고정 열 위로 새지 않게 가둔다
        'relative isolate col-span-full min-h-10 min-w-0 self-stretch justify-self-stretch bg-white',
        COLUMNS_CLASS,
        ROWS_CLASS,
        SCALE_SLIDER_LOCKED_CLASS,
        // 미충족 필수 — 격자의 오류 칸과 같은 색의 테. outline 이라 강제 색 모드에서도 남는다
        invalid && 'outline-2 -outline-offset-2 outline-red-300',
      )}
      style={{ '--scale-slider-columns': columnCount } as React.CSSProperties}
    >
      {slider.labelledBy && label && (
        // 묶음 제목 — 표 안에서는 그리지 않고, 호스트가 준 행 제목 뒤에 이어 읽히게만 둔다
        <span id={slider.headerLabelId} className="sr-only">
          {label}
        </span>
      )}

      {leadingOffScale.map((choice, index) => renderOffScale(choice, index + 1))}

      <div
        data-testid="scale-slider-track"
        data-dragging={dragging || undefined}
        className={cn(
          // 포커스 테 — 포커스 선 라디오가 고른 눈금이면 손잡이에(아래), 아니면(답하기 전·푼 뒤) 트랙 전체에 선다
          'group/track min-w-0 touch-pan-y outline-blue-500 -outline-offset-2 select-none has-[input:focus-visible:not(:checked)]:outline-2',
          COLUMNS_CLASS,
          ROWS_SUBGRID_CLASS,
          dragging ? 'cursor-grabbing' : 'cursor-pointer',
        )}
        style={
          {
            gridColumn: `${leadingCount + 1} / span ${count}`,
            '--scale-slider-columns': count,
          } as React.CSSProperties
        }
        {...slider.trackHandlers}
      >
        {ticks.map((tick, index) => {
          const enabled = slider.isTickEnabled(index);
          const active = index === shownIndex;
          const fill: TickFill =
            shownIndex === null || index < shownIndex ? 'none' : active ? 'right' : 'full';
          return (
            <div
              key={tick.choiceId}
              data-scale-slider-tick=""
              data-side={tick.side}
              data-state={slider.stateOf(active)}
              data-fill={fill}
              data-fill-side={fill === 'none' ? undefined : shownTick?.side}
              className={cn(
                'relative min-w-0',
                ROWS_SUBGRID_CLASS,
                // 끝 눈금 열과 척도 밖 열 사이에만 선을 긋는다 — 눈금 열끼리는 트랙이 한 줄로 이어진다
                index === count - 1 && trailingOffScale.length > 0 && LINE_CLASS,
              )}
              style={{ gridColumn: index + 1 }}
            >
              <div className={cn('relative', RAIL_ROW_CLASS)}>
                {/* 왼쪽 반 — 이웃 열과의 이음매가 비치지 않게 1px 겹친다. 첫 열은 칸 끝에서 띄우고 둥글린다 */}
                <span
                  aria-hidden
                  className={cn(
                    RAIL_PIECE_CLASS,
                    'right-1/2',
                    index === 0 ? 'left-2.5 rounded-l-full' : '-left-px',
                    fill === 'full' ? filledClass : emptyClass,
                  )}
                />
                {/* 오른쪽 반 — 채움은 손잡이에서 끝 눈금 열의 끝까지다 */}
                <span
                  aria-hidden
                  className={cn(
                    RAIL_PIECE_CLASS,
                    'left-1/2',
                    index === count - 1 ? 'right-2.5 rounded-r-full' : 'right-0',
                    fill === 'none' ? emptyClass : filledClass,
                  )}
                />
                <span
                  aria-hidden
                  className={cn(
                    'absolute top-1/2 left-1/2 size-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full',
                    // 채움 위의 눈금 점은 흰색이라야 보인다. 누를 수 없는 눈금의 점은 흐리다
                    fill === 'full'
                      ? 'bg-white forced-colors:bg-[HighlightText]'
                      : enabled
                        ? 'bg-gray-500 forced-colors:bg-[CanvasText]'
                        : 'bg-gray-300 forced-colors:bg-[GrayText]',
                  )}
                />
                {active && shownTick && shownSide && (
                  <span
                    aria-hidden
                    data-testid="scale-slider-thumb"
                    data-side={shownTick.side}
                    data-state={slider.shownState}
                    className={cn(
                      'absolute top-1/2 left-1/2 z-10 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[5px] bg-white outline-offset-2 outline-blue-500 transition-[border-color,box-shadow] duration-150 ease-out group-has-[input:checked:focus-visible]/track:outline-2 motion-reduce:transition-none',
                      dragging ? 'cursor-grabbing' : 'cursor-grab',
                      shownSide.thumb,
                      previewing && cn('ring-4', shownSide.thumbHalo),
                    )}
                  />
                )}
              </div>
              {hasMarkRow && (
                <span
                  aria-hidden
                  data-scale-slider-mark=""
                  className={cn(
                    MARK_CLASS,
                    active
                      ? cn('font-bold', SCALE_SLIDER_SIDE_STYLE[tick.side].text)
                      : 'text-gray-500',
                    slider.dimClass(enabled),
                  )}
                >
                  {drawsText(tick.choiceId) ? text(tick.text) : null}
                </span>
              )}
              <input
                {...slider.radioProps(tick.choiceId, slider.tickNameOf(tick))}
                // 제 눈금 열에 겹쳐 두되 포인터는 받지 않는다 — 누르기와 끌기는 트랙이 받아 한 번만 판정한다
                className="pointer-events-none absolute inset-0 m-0 size-full opacity-0"
              />
            </div>
          );
        })}
      </div>

      {trailingOffScale.map((choice, index) =>
        renderOffScale(choice, leadingCount + count + index + 1),
      )}
    </div>
  );
});
