import { piiKeyOf } from '@/lib/operations/contacts-format';
import type { ContactColumnDef, ContactColumnScheme } from '@/shared/contracts/contacts';

/**
 * 문자 발송 순서 — 명단에 휴대폰 열이 여럿일 때 어느 열의 번호로 먼저 보낼지.
 * 메일의 발송 주소 순서(`mail-email-order`)에 대응하지만 **따로** 정한다(ADR-0037) — 저장 필드도
 * 따로(`smsOrder`)이고 한쪽을 바꿔도 다른 쪽이 움직이지 않는다.
 *
 * 서버(번호 판정 · 저장 검증 · 교체 업로드)와 클라이언트(컬럼 설정)가 같이 쓰는 순수 모듈 —
 * 'server-only' 금지.
 */

/**
 * 번호 후보 열의 contact_pii.column_key 를 순위대로 늘어놓은 것.
 * null = 순위 지정 없음 — 휴대폰 열 전부가 후보이고 열 키 오름차순이다.
 * 배열이면 거기 든 열만 후보다. 빈 배열은 만들지 않는다.
 */
export type SmsMobileOrder = readonly string[] | null;

/** 문자 발송 순위를 걸 수 있는 열인지 — 휴대폰으로 암호화된 열만. 일반 전화(`phone`) 열은 안 된다. */
export function canOrderSmsMobile(col: Pick<ContactColumnDef, 'source' | 'piiType'>): boolean {
  return col.piiType === 'mobile' && piiKeyOf(col.source) !== null;
}

function isValidSmsOrder(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * 컬럼 스킴 → 문자 발송 순서.
 * 순위가 같으면 컬럼 설정의 표시 순서(order)가 앞선 열이 먼저다. 순위 사이의 빈 번호는 무시한다.
 */
export function resolveSmsMobileOrder(
  scheme: Pick<ContactColumnScheme, 'columns'> | null | undefined,
): SmsMobileOrder {
  const columns = scheme?.columns;
  if (!Array.isArray(columns)) return null;
  const ranked = columns
    .filter((c) => canOrderSmsMobile(c) && isValidSmsOrder(c.smsOrder))
    .sort((a, b) => (a.smsOrder as number) - (b.smsOrder as number) || a.order - b.order)
    .map((c) => piiKeyOf(c.source) as string);
  const unique = [...new Set(ranked)];
  return unique.length > 0 ? unique : null;
}

/**
 * 저장 전 검사 — 문제가 있으면 사용자에게 보일 문구, 없으면 null.
 * 순위는 휴대폰으로 암호화된 열에만, 1 이상의 정수로, 열마다 다른 값이어야 한다.
 * 스킴은 JSONB 라 DB 가 막지 못한다 — 이 함수가 유일한 문이다.
 */
export function validateSmsMobileOrder(columns: readonly ContactColumnDef[]): string | null {
  const ordered = columns.filter((c) => c.smsOrder != null);
  if (ordered.some((c) => !canOrderSmsMobile(c))) {
    return '문자 발송 순서는 휴대폰으로 암호화된 열에만 지정할 수 있습니다.';
  }
  if (ordered.some((c) => !isValidSmsOrder(c.smsOrder))) {
    return '문자 발송 순서는 1 이상의 정수여야 합니다.';
  }
  const ranks = ordered.map((c) => c.smsOrder);
  if (new Set(ranks).size !== ranks.length) {
    return '같은 문자 발송 순서를 여러 열에 지정할 수 없습니다.';
  }
  return null;
}

/**
 * 한 열의 순위를 바꾼 새 컬럼 목록. rank=null 이면 순위를 지운다.
 * 그 순위를 이미 쓰던 열은 바꾼 열의 이전 순위를 넘겨받는다(맞바꿈) — 이전 순위가 없었으면 순위를 잃는다.
 */
export function assignSmsOrder(
  columns: readonly ContactColumnDef[],
  index: number,
  rank: number | null,
): ContactColumnDef[] {
  const previous = columns[index]?.smsOrder;
  return columns.map((c, i) => {
    if (i === index) {
      const { smsOrder: _drop, ...rest } = c;
      return rank != null ? { ...rest, smsOrder: rank } : rest;
    }
    if (rank != null && c.smsOrder === rank) {
      const { smsOrder: _drop, ...rest } = c;
      return previous != null ? { ...rest, smsOrder: previous } : rest;
    }
    return c;
  });
}

/**
 * 교체 업로드로 스킴을 다시 만들 때 이전 순위를 옮긴다.
 * 열 이름이 같고 여전히 휴대폰으로 암호화된 열만 이어받는다 — 옮기지 않으면 재업로드 한 번에
 * 순서가 조용히 열 키 오름차순으로 돌아가 엉뚱한 번호로 문자가 나간다.
 */
export function carryOverSmsOrder(
  next: ContactColumnScheme,
  previous: Pick<ContactColumnScheme, 'columns'> | null | undefined,
): ContactColumnScheme {
  const prevColumns = previous?.columns;
  if (!Array.isArray(prevColumns)) return next;
  const rankByKey = new Map<string, number>();
  for (const c of prevColumns) {
    if (canOrderSmsMobile(c) && isValidSmsOrder(c.smsOrder)) rankByKey.set(c.key, c.smsOrder);
  }
  if (rankByKey.size === 0) return next;
  return {
    ...next,
    columns: next.columns.map((c) => {
      const rank = rankByKey.get(c.key);
      return rank != null && canOrderSmsMobile(c) ? { ...c, smsOrder: rank } : c;
    }),
  };
}

/**
 * 처음 만든 스킴(새 업로드 · 교체 업로드)에 순위를 미리 채운다 — 휴대폰 열이 둘 이상인데 순위가 하나도 없으면
 * 표시 순서대로 1순위부터. 담당자가 「지정 안 함」 칸을 보고 순서를 다시 고를 일이 없게 한다(2026-12-07 사용자).
 * 이어받은 순위가 하나라도 있으면 손대지 않는다. 휴대폰 열이 하나뿐이면 채우지 않는다 — 순위를 준 열만 후보라,
 * 나중에 추가 업로드로 둘째 휴대폰 열이 붙었을 때 그 열이 조용히 후보에서 빠진다.
 */
export function seedSmsOrder(scheme: ContactColumnScheme): ContactColumnScheme {
  const columns = scheme.columns;
  if (columns.some((c) => c.smsOrder != null)) return scheme;
  const mobiles = columns.filter((c) => canOrderSmsMobile(c)).sort((a, b) => a.order - b.order);
  if (mobiles.length < 2) return scheme;
  const rankByKey = new Map(mobiles.map((c, i) => [c.key, i + 1]));
  return {
    ...scheme,
    columns: columns.map((c) => {
      const rank = rankByKey.get(c.key);
      return rank != null ? { ...c, smsOrder: rank } : c;
    }),
  };
}
