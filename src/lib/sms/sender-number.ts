/**
 * 문자 회차에 적을 발신번호를 정한다(순수) — CONTEXT.md 「문자 발신번호」, PRD `.scratch/sms-team-sender` 표 3.
 *
 * 순서는 하나다: **설문의 지금 팀의 번호 → 대표 발신번호 → 막힘.** 솔라피에서 ACTIVE 가 아닌 번호는
 * 건너뛴다. 솔라피 목록을 받지 못했으면(`active === null`) 확인하지 않고 저장된 번호를 그대로 쓴다
 * — 확인용 조회가 실패했다고 멀쩡한 발송까지 막지 않는다(D10). 그 번호가 실제로 만료됐다면 발송이
 * 접수 실패로 드러난다.
 *
 * 사전 점검 · 단체 회차 만들기 · 재발송 · 단건 창 · 단건 발송이 이 함수 하나를 부른다. 대체 회차는
 * 부모 회차의 번호를 물려받으므로 부르지 않는다.
 *
 * 번호는 모두 숫자만이다(하이픈 없이) — 저장 · 비교 · 솔라피 목록이 같은 모양.
 */

export interface SmsSenderTeamInput {
  /** 화면 안내에만 쓰는 팀 이름 — 회차에는 적지 않는다(D19) */
  name: string;
  /** 그 팀에 등록된 발신번호, 없으면 null */
  number: string | null;
}

export interface ResolveSmsSenderInput {
  /** 설문의 지금 팀 — 팀에 배정되지 않았으면 null */
  team: SmsSenderTeamInput | null;
  /** 대표 발신번호 — 등록돼 있지 않으면 null */
  defaultNumber: string | null;
  /** 솔라피에서 ACTIVE 인 발신번호들 — 조회하지 못했으면 null */
  active: ReadonlySet<string> | null;
}

export type SmsSenderResolution =
  | {
      kind: 'ok';
      number: string;
      /** 팀 번호가 있었지만 솔라피에서 쓸 수 없어 대표 발신번호로 넘어갔을 때만 — 노란 안내 재료 */
      teamNumberUnusable: { teamName: string; teamNumber: string } | null;
    }
  | { kind: 'blocked'; reason: 'no_sender' };

export function resolveSmsSender(input: ResolveSmsSenderInput): SmsSenderResolution {
  const { team, defaultNumber, active } = input;
  const usable = (number: string | null): number is string =>
    number !== null && number !== '' && (active === null || active.has(number));

  const teamNumber = team?.number ?? null;
  if (usable(teamNumber)) return { kind: 'ok', number: teamNumber, teamNumberUnusable: null };

  if (usable(defaultNumber)) {
    const teamNumberUnusable =
      team !== null && teamNumber !== null && teamNumber !== ''
        ? { teamName: team.name, teamNumber }
        : null;
    return { kind: 'ok', number: defaultNumber, teamNumberUnusable };
  }

  return { kind: 'blocked', reason: 'no_sender' };
}

/**
 * 입력칸 글자 → 저장할 발신번호(숫자만). 하이픈 · 공백 · 괄호 · 점만 떼고, 그 밖의 글자가 섞였거나
 * 전화번호 자릿수가 아니면 null — 「전화번호 모양이 아닙니다」. 0 으로 시작하는 8~12자리(지역 · 이동 · 0505)
 * 또는 1 로 시작하는 8자리(15XX 대표번호). DB CHECK(`^[0-9]{8,12}$`)보다 좁다.
 */
export function normalizeSenderNumberInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '' || /[^0-9\-\s().]/.test(trimmed)) return null;
  const digits = trimmed.replace(/[^0-9]/g, '');
  return /^(0[0-9]{8,11}|1[0-9]{7})$/.test(digits) ? digits : null;
}

/** 숫자만인 발신번호 → 화면 글자(하이픈). 모르는 모양은 그대로 둔다. */
export function formatSenderNumber(digits: string): string {
  if (/^1[0-9]{7}$/.test(digits)) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  if (digits.startsWith('02')) {
    if (digits.length === 9) return `02-${digits.slice(2, 5)}-${digits.slice(5)}`;
    if (digits.length === 10) return `02-${digits.slice(2, 6)}-${digits.slice(6)}`;
    return digits;
  }
  if (/^0[0-9]+$/.test(digits)) {
    if (digits.length === 10) return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
    if (digits.length === 11) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
    if (digits.length === 12) return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  return digits;
}

/** 만료 경고를 띄우는 날 수 — 만료 30일 전부터(D8). */
export const SENDER_EXPIRY_WARNING_DAYS = 30;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 만료까지 남은 날 수(한국 날짜 기준) — 경고할 때만. 30일보다 멀거나, 이미 지났거나, 만료일이 없으면 null.
 * 이미 지난 번호는 솔라피 상태가 ACTIVE 가 아니므로 「솔라피에서 만료」 표시가 맡는다.
 */
export function senderExpiryDaysLeft(expiresAt: Date | null, now: Date): number | null {
  if (expiresAt === null || expiresAt.getTime() <= now.getTime()) return null;
  const kstDay = (d: Date) => Math.floor((d.getTime() + KST_OFFSET_MS) / DAY_MS);
  const days = kstDay(expiresAt) - kstDay(now);
  return days <= SENDER_EXPIRY_WARNING_DAYS ? days : null;
}
