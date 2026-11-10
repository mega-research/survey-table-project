/**
 * 다음 순위로 보내기 — 없는 번호로 확정된 수신자에게 다음에 보낼 번호를 고른다(순수, DB · 암호화 없음).
 * 메일의 `lib/mail/fallback-address` 에 대응한다.
 *
 * 후보는 번호 판정과 같은 칸들(문자 발송 순서대로)이고, 방금 없는 번호가 된 수신자가 쓴 열의
 * **다음** 열부터 번호 판정과 같은 규칙(`resolveSendNumber`)으로 고른다. 건너뛰는 것은
 *  - 대체 발송 사슬에서 이미 보낸 번호(`isTried`) — 다른 열에 같은 번호가 적혀 있어도 다시 가지 않는다
 *  - 문자 수신거부 번호 · 이 설문에서 없는 번호(`exclusions`)
 *  - 빈 칸 · 못 읽은 칸 · 휴대폰 번호 모양이 아닌 칸
 * 앞 순위 열로는 돌아가지 않으므로 사슬의 깊이는 문자 발송 순서의 열 수를 넘지 않는다.
 *
 * 쓴 열이 지금 순서에 없으면(컬럼 설정에서 순위를 뺐다) 처음부터 본다 — 이미 보낸 번호는 `isTried`
 * 로 빠지므로 같은 번호로 다시 가지 않는다.
 */
import {
  type SendNumberCell,
  type SendNumberExclusion,
  type SendNumberExclusions,
  resolveSendNumber,
} from './send-number';

export interface PickedFallbackNumber {
  /** 번호를 꺼낸 명단 휴대폰 열 */
  columnKey: string;
  /** 보낼 번호(숫자만) */
  number: string;
}

export function pickFallbackNumber(args: {
  /** 번호 후보 칸 — 문자 발송 순서대로 */
  cells: readonly SendNumberCell[];
  /** 없는 번호가 된 수신자가 쓴 열 */
  usedColumnKey: string;
  /** 사슬에서 이미 보낸 번호인가(숫자만 남긴 번호를 받는다) — 호출부가 blind index 로 판정한다 */
  isTried?: SendNumberExclusion;
  exclusions?: SendNumberExclusions;
}): PickedFallbackNumber | null {
  const { cells, usedColumnKey, isTried, exclusions = {} } = args;
  const start = cells.findIndex((cell) => cell.columnKey === usedColumnKey);
  const resolution = resolveSendNumber(cells.slice(start + 1), {
    ...(exclusions.isOptedOut ? { isOptedOut: exclusions.isOptedOut } : {}),
    // 이미 보낸 번호는 「없는 번호」와 같은 자리에서 건너뛴다 — 이유를 가르지 않는다(고르지 못하면 null).
    isDead: (number) => (isTried?.(number) ?? false) || (exclusions.isDead?.(number) ?? false),
  });
  return resolution.kind === 'send'
    ? { columnKey: resolution.columnKey, number: resolution.number }
    : null;
}
