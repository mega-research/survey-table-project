import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useRetryCountdownSeconds, useSaveRetry, useSubmitRetryBoxState } from './use-save-retry';

const middle = () => 0.5; // 흔들기 0 — 간격이 표 그대로

function setup(enabled = true) {
  const onRetry = vi.fn();
  const hook = renderHook((props: { enabled: boolean }) =>
    useSaveRetry({ enabled: props.enabled, onRetry, random: middle }),
  { initialProps: { enabled } });
  return { onRetry, ...hook };
}

describe('useSaveRetry — 다시 보내기 채널 하나', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('재시도 대상 실패면 2초 뒤 다시 보내고, 실패가 이어지면 5·10초 간격으로 늘린다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    expect(result.current.failures).toBe(1);
    act(() => vi.advanceTimersByTime(1_999));
    expect(onRetry).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onRetry).toHaveBeenCalledTimes(1);

    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(5_000));
    expect(onRetry).toHaveBeenCalledTimes(2);

    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(9_999));
    expect(onRetry).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(1));
    expect(onRetry).toHaveBeenCalledTimes(3);
  });

  it('다음 시도 시각을 알려 준다 — 화면 카운트다운 재료', () => {
    const { result } = setup();
    act(() => result.current.reportRetryable());
    expect(result.current.nextAttemptAt).toBe(Date.now() + 2_000);
  });

  it('성공하면 실패 기록과 예약을 모두 지운다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => result.current.reportSuccess());
    expect(result.current).toMatchObject({ failures: 0, stopped: false, nextAttemptAt: null });
    act(() => vi.advanceTimersByTime(60_000));
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('처음 실패부터 10분이 지나면 자동 재시도를 멈춘다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(10 * 60 * 1000));
    const before = onRetry.mock.calls.length;
    act(() => result.current.reportRetryable());
    expect(result.current.stopped).toBe(true);
    expect(result.current.nextAttemptAt).toBeNull();
    act(() => vi.advanceTimersByTime(10 * 60 * 1000));
    expect(onRetry.mock.calls.length).toBe(before);
  });

  it('멈춘 뒤에도 연결이 돌아오면(online) 한 번 보낸다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(10 * 60 * 1000));
    act(() => result.current.reportRetryable());
    const before = onRetry.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(onRetry.mock.calls.length).toBe(before + 1);
  });

  it('멈춘 뒤 화면으로 돌아오면(visibilitychange → visible) 한 번 보낸다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(10 * 60 * 1000));
    act(() => result.current.reportRetryable());
    const before = onRetry.mock.calls.length;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(onRetry.mock.calls.length).toBe(before + 1);
  });

  it('실패가 없으면 online·화면 복귀에 아무것도 보내지 않는다', () => {
    const { onRetry } = setup();
    act(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('저장 불가는 예약을 지우고 다시 보내지 않는다 — online 에도', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => result.current.reportUnsavable());
    expect(result.current.unsavable).toBe(true);
    act(() => {
      vi.advanceTimersByTime(60_000);
      window.dispatchEvent(new Event('online'));
    });
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('꺼지면(완료·차단·미리보기) 예약을 지우고 상태를 비운다', () => {
    const { result, onRetry, rerender } = setup();
    act(() => result.current.reportRetryable());
    rerender({ enabled: false });
    expect(result.current.failures).toBe(0);
    act(() => vi.advanceTimersByTime(60_000));
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('처음 멈출 때와 처음 저장 불가가 될 때 한 번씩 알린다(Sentry 보고 자리)', () => {
    const onGiveUp = vi.fn();
    const { result } = renderHook(() =>
      useSaveRetry({ enabled: true, onRetry: () => {}, onGiveUp, random: middle }),
    );
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(10 * 60 * 1000));
    act(() => result.current.reportRetryable());
    act(() => result.current.reportRetryable());
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(onGiveUp).toHaveBeenLastCalledWith('stopped', expect.any(Number));

    act(() => result.current.reportUnsavable());
    act(() => result.current.reportUnsavable());
    expect(onGiveUp).toHaveBeenCalledTimes(2);
    expect(onGiveUp).toHaveBeenLastCalledWith('unsavable', expect.any(Number));
  });

  it('마지막 예약도 10분 마감을 넘지 않는다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(9 * 60 * 1000 + 50 * 1000)); // 9분 50초
    for (let i = 0; i < 6; i += 1) act(() => result.current.reportRetryable());
    const at = result.current.nextAttemptAt;
    expect(at).not.toBeNull();
    expect(at! - Date.now()).toBeLessThanOrEqual(10_000);
    const before = onRetry.mock.calls.length;
    act(() => vi.advanceTimersByTime(10_000));
    expect(onRetry.mock.calls.length).toBe(before + 1);
    act(() => result.current.reportRetryable()); // 마감에 보낸 시도도 실패
    expect(result.current.stopped).toBe(true);
  });

  it('연결 복구와 화면 복귀가 잇달아 와도 결과를 기다리는 동안은 한 번만 보낸다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    act(() => result.current.reportRetryable()); // 그 시도의 결과가 오면 다시 당길 수 있다
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('cancel 은 실패 기록과 예약을 버린다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => result.current.cancel());
    expect(result.current).toMatchObject({ failures: 0, nextAttemptAt: null });
    act(() => {
      vi.advanceTimersByTime(60_000);
      window.dispatchEvent(new Event('online'));
    });
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('changeMark — 보낼 때 받은 변경 번호 뒤에 cancel(답·쪽 변경)이 있었으면 늦은 실패 보고는 예약하지 않는다', () => {
    const { result, onRetry } = setup();
    // 보내기 시작 — 변경 번호를 받는다
    const mark = result.current.changeMark();
    // 결과를 기다리는 사이 응답자가 답을 고쳤다
    act(() => result.current.cancel());
    // 그 뒤 첫 요청이 429 로 돌아왔다
    act(() => result.current.reportRetryable({ since: mark }));
    expect(result.current).toMatchObject({ failures: 0, nextAttemptAt: null });
    act(() => {
      vi.advanceTimersByTime(60_000);
      window.dispatchEvent(new Event('online'));
    });
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('changeMark — 변경이 없었으면 지금처럼 예약하고, 다시 보낸 재시도의 결과도 같은 번호로 이어진다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable({ since: result.current.changeMark() }));
    expect(result.current.failures).toBe(1);
    act(() => vi.advanceTimersByTime(2_000));
    expect(onRetry).toHaveBeenCalledTimes(1);
    // 재시도가 보내며 받은 번호 — 성공·실패 보고는 cancel 이 아니라 번호를 바꾸지 않는다
    const mark = result.current.changeMark();
    act(() => result.current.reportRetryable({ since: mark }));
    expect(result.current.failures).toBe(2);
    // 재시도가 나가 있는 사이 고쳤으면 그 재시도의 늦은 실패도 예약하지 않는다
    act(() => vi.advanceTimersByTime(5_000));
    const mark3 = result.current.changeMark();
    act(() => result.current.cancel());
    act(() => result.current.reportRetryable({ since: mark3 }));
    act(() => vi.advanceTimersByTime(60_000));
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('changeMark — 저장 불가는 번호와 상관없이 남긴다(답을 바꿔도 다시 보내면 안 되는 것은 그대로다)', () => {
    const { result } = setup();
    act(() => result.current.cancel());
    act(() => result.current.reportUnsavable());
    expect(result.current.unsavable).toBe(true);
  });

  it('changeMark — 번호를 싣지 않은 보고(중간 저장 채널)는 cancel 뒤에도 지금처럼 예약한다', () => {
    const { result } = setup();
    act(() => result.current.cancel());
    act(() => result.current.reportRetryable());
    expect(result.current.failures).toBe(1);
  });

  it('settleAttempt — 보낸 재시도가 보고 없이 끝나면 그 재시도를 닫는다(순번 밀림): 띠 재료를 비우고 연결 복구에도 보내지 않는다', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable({ network: true }));
    act(() => vi.advanceTimersByTime(2_000));
    expect(onRetry).toHaveBeenCalledWith(1);
    act(() => result.current.settleAttempt(1));
    expect(result.current).toMatchObject({ failures: 0, networkDown: false, nextAttemptAt: null });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    // 닫힌 뒤의 새 실패는 처음부터 다시 센다
    act(() => result.current.reportRetryable());
    expect(result.current.failures).toBe(1);
  });

  it('settleAttempt — 그 재시도 뒤 다른 보고가 왔으면 아무것도 하지 않는다(예약·응답 시작 재시도를 지우지 않는다)', () => {
    const { result, onRetry } = setup();
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(2_000));
    expect(onRetry).toHaveBeenCalledWith(1);
    // 다른 저장(또는 응답 시작)의 실패가 먼저 와 새로 예약됐다
    act(() => result.current.reportRetryable());
    act(() => result.current.settleAttempt(1));
    expect(result.current.failures).toBe(2);
    act(() => vi.advanceTimersByTime(5_000));
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenLastCalledWith(2);
  });

  it('settleAttempt — 예전 번호는 무시한다, 저장 불가는 남긴다', () => {
    const { result } = setup();
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(2_000));
    act(() => result.current.reportRetryable());
    act(() => vi.advanceTimersByTime(5_000));
    // 2번째 재시도가 나가 있는 중 — 1번의 늦은 정리는 무시
    act(() => result.current.settleAttempt(1));
    expect(result.current.failures).toBe(2);
    act(() => result.current.reportUnsavable());
    act(() => result.current.settleAttempt(2));
    expect(result.current.unsavable).toBe(true);
  });

  it('꺼진 채널에 늦게 온 실패 보고는 무시한다 — 관리자 수정·차단 뒤 요청을 되살리지 않는다', () => {
    const { result, onRetry, rerender } = setup();
    rerender({ enabled: false });
    act(() => result.current.reportRetryable());
    expect(result.current.failures).toBe(0);
    act(() => vi.advanceTimersByTime(60_000));
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('언마운트 뒤에 늦게 온 실패 보고도 타이머를 만들지 않는다', () => {
    const { result, onRetry, unmount } = setup();
    const report = result.current.reportRetryable;
    unmount();
    report();
    vi.advanceTimersByTime(60_000);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('언마운트하면 예약을 지운다', () => {
    const { result, onRetry, unmount } = setup();
    act(() => result.current.reportRetryable());
    unmount();
    vi.advanceTimersByTime(60_000);
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe('useSubmitRetryBoxState — 제출 자리 상자 상태', () => {
  const base = { failures: 0, stopped: false, unsavable: false, nextAttemptAt: null };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('실패가 없으면 숨김', () => {
    const { result } = renderHook(() => useSubmitRetryBoxState(base, false, null));
    expect(result.current).toEqual({ kind: 'hidden' });
  });

  it('예약이 있으면 다음 시도 시각을 싣는다 — 1초마다 다시 그리지 않는다', () => {
    // 카운트다운 시계는 상자 안(useRetryCountdownSeconds)이 구독한다. 이 훅은 응답 화면 뿌리가 부르므로
    // 여기서 시계를 구독하면 재시도를 기다리는 동안 응답 화면 전체가 매초 다시 그려진다(2026-12-04 —
    // 10분 대기 테스트가 전체 렌더 약 600번으로 5초를 넘던 원인).
    const at = Date.now() + 5_000;
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useSubmitRetryBoxState({ ...base, failures: 1, nextAttemptAt: at }, false, null);
    });
    expect(result.current).toEqual({ kind: 'retrying', nextAttemptAt: at, sending: false });
    const before = renders;
    act(() => vi.advanceTimersByTime(3_000));
    expect(renders).toBe(before);
  });

  it('보내는 중이면 다음 시도 시각 대신 null', () => {
    const { result } = renderHook(() =>
      useSubmitRetryBoxState({ ...base, failures: 2, nextAttemptAt: Date.now() + 5_000 }, true, null),
    );
    expect(result.current).toEqual({ kind: 'retrying', nextAttemptAt: null, sending: true });
  });

  it('멈춤·저장 불가', () => {
    expect(
      renderHook(() => useSubmitRetryBoxState({ ...base, failures: 9, stopped: true }, false, null))
        .result.current,
    ).toEqual({ kind: 'stopped', sending: false });
    expect(
      renderHook(() =>
        useSubmitRetryBoxState({ ...base, unsavable: true }, false, 'help@example.com'),
      ).result.current,
    ).toEqual({ kind: 'unsavable', contactEmail: 'help@example.com' });
  });
});

describe('useRetryCountdownSeconds — 제출 자리 상자의 카운트다운', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('남은 초를 세고 1초마다 줄인다', () => {
    const at = Date.now() + 5_000;
    const { result } = renderHook(() => useRetryCountdownSeconds(at));
    expect(result.current).toBe(5);
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(4);
  });

  it('예약이 없거나 시각이 지났으면 null', () => {
    expect(renderHook(() => useRetryCountdownSeconds(null)).result.current).toBeNull();
    expect(renderHook(() => useRetryCountdownSeconds(Date.now() - 1_000)).result.current).toBeNull();
  });
});
