/**
 * 단건 상세 화면이 **무엇을 그릴지** (ADR-0026, 티켓 08).
 *
 * 폼은 클라이언트 컴포넌트라 capability 집합(`ReadonlySet`)을 그대로 받을 수 없다. 서버가
 * 판정을 불리언으로 풀어 넘기고, **푸는 자리는 한 곳**(`contactDetailPermissions`)이다 —
 * 화면마다 `capabilities.has(...)` 를 흩뿌리면 어느 버튼이 무엇을 요구하는지가 코드 전체에
 * 흩어져, 서버 관문과 어긋나도 아무도 모른다.
 *
 * 각 칸의 요구는 그 동작이 부르는 표면의 관문에서 그대로 옮긴 것이다. 갈리면 「보이는데
 * 누르면 거부」가 되고, 그것이 티켓 02 가 헤더·탭에서 고친 회귀와 같은 종류다.
 */
import type { SurveyCapability } from '@/shared/contracts/workspace';

export interface ContactDetailPermissions {
  /** 명단 관리 — 컬럼 표시 토글, 대상 삭제, 컨택원 (`contacts.manage`). */
  manageContacts: boolean;
  /**
   * 이 대상의 정보 수정 — attrs·PII 입력과 그것을 함께 보내는 「저장」 (`contacts.editInfo`).
   * 외주 링크도 갖는다(2026-12-02) — 명단 관리와 가른 칸이라 삭제·컬럼 토글은 열리지 않는다.
   */
  editInfo: boolean;
  /** 회차 기록과 메모·연락 방법 저장 (`contacts.writeAttempts`). */
  writeAttempts: boolean;
  /** 응답 수정 화면 진입과 편집 이력 (`responses.view`). */
  editResponses: boolean;
  /** 응답 초기화·재응답 허용 (`responses.manage`) — 외주 링크에는 없다(ADR-0027). */
  manageResponses: boolean;
  /**
   * 이 대상의 메일 발송 이력 카드 (`mail.view` 또는 `mail.sendSingle`).
   *
   * 단건만 보내는 주체(외주 링크)도 이력은 본다 — 보낸 메일이 나갔는지·열렸는지를 확인할
   * 자리가 여기뿐이고, 담기는 것은 이 한 사람에게 간 메일이라 메일 탭이 열리지는 않는다.
   */
  viewMail: boolean;
  /** 단건 발송 (`mail.sendSingle`) — 메일 탭 쓰기(`mail.send`)와 다른 칸이다. */
  sendMail: boolean;
  /**
   * 문자 발송 현황 카드와 단건 문자 창 (`mail.send`). 문자는 메일 탭 쓰기 칸을 함께 쓴다(2026-12-04 사용자
   * 결정) — 외주 링크는 `mail.sendSingle` 만 있어 닿지 않고, 문자 procedure 도 내부 계정 전용(`authed`)이다.
   */
  sms: boolean;
  /**
   * 대행 진입점(초대 링크)을 그릴 것인가 — **capability 축이 아니다.**
   *
   * 그 링크는 곧 그 사람의 응답 화면이라, 볼 수 있다는 것과 대신 눌러도 된다는 것이 다르다.
   * 판정은 서버 투영이 하고(`ContactDetailScreen`), 화면은 결과만 받는다 — 여기서 화면이
   * 버튼만 감추면 토큰이 RSC payload 로 나가고 그 주소는 `pub` 경로라 서버가 다시 못 막는다.
   */
  proxyRespond: boolean;
}

export function contactDetailPermissions(
  capabilities: ReadonlySet<SurveyCapability>,
  options: { proxyRespond: boolean },
): ContactDetailPermissions {
  return {
    manageContacts: capabilities.has('contacts.manage'),
    editInfo: capabilities.has('contacts.editInfo'),
    writeAttempts: capabilities.has('contacts.writeAttempts'),
    editResponses: capabilities.has('responses.view'),
    manageResponses: capabilities.has('responses.manage'),
    viewMail: capabilities.has('mail.view') || capabilities.has('mail.sendSingle'),
    sendMail: capabilities.has('mail.sendSingle'),
    sms: capabilities.has('mail.send'),
    proxyRespond: options.proxyRespond,
  };
}
