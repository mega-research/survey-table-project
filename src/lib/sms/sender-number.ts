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
