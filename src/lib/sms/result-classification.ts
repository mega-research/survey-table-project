/**
 * 문자 결과 분류 — 솔라피 상태코드를 우리 분류로 옮긴다(순수).
 *
 * 원본 코드는 수신자 기록에 그대로 남으므로(`sms_recipients.status_code`) 이 표를 고치면 지난 기록도
 * 다시 분류할 수 있다. 표는 조사 문서(`.scratch/sms-channel/research/solapi-api.md` Q4)의 상태코드
 * 표를 옮긴 것이고, 옆 테스트가 문서의 표를 글자 그대로 적어 두고 전수 대조한다.
 *
 * 접는 규칙:
 *  - 「없는 번호」는 넷뿐이다(3010 · 3031 · 3032 · 3050). 「없는 번호」가 되면 다음 순위 번호로 한 통이
 *    더 나가므로, 이 목록은 결정(티켓 04)으로만 늘린다.
 *  - 시간초과와 일시 실패(단말 꺼짐 · 음영 · 망 오류 · 솔라피 서버 오류)는 한 분류다 — 번호는 살아 있고
 *    다음 순위로 넘기지 않는다.
 *  - 수신거부는 080 거부(1061 · 2061 · 3061)와 신고 차단(1064 · 2064) · 발신 차단 목록(1065 · 2065)이다.
 *  - 그 밖은 전부 「우리 쪽 문제」다 — 요청 형식 · 발신번호(3059 · 3113 포함) · 잔액 · 스팸, 그리고
 *    문서로 판정할 수 없는 코드(3011 · 3014 · 3047 · 3048 · 3051 · 5000)와 RCS 단계 코드(3110 · 3111 ·
 *    3118). 모르는 것을 「없는 번호」나 「수신거부」로 넓히지 않는다 — 앞은 문자를 더 내보내고 뒤는
 *    전사 수신거부 번호 목록에 번호를 넣는다.
 *  - **표에 없는 코드**(카카오 · 네이버 · 팩스 전용 코드, 문서에 없는 코드)도 「우리 쪽 문제」이고,
 *    `isListedSmsStatusCode` 가 false 를 돌려준다 — 결과를 반영하는 자리가 경고 로그를 남긴다.
 *
 * 「결과 미확인」(`unknown`)은 상태코드에서 나오지 않는다 — 73시간 재조정에도 결과가 없는 수신자를
 * 닫을 때만 붙는다(`server/sms/services/recipient-transition` `closeUnconfirmedSmsRecipients`).
 *
 * 접수 단계(메시지 넣기)에서 바로 거부된 수신자는 이 표를 거치지 않고 「우리 쪽 문제」로 닫힌다 —
 * 솔라피 문서의 접수 응답 예시가 리포트 코드표와 다른 뜻으로 같은 번호(3040)를 쓰기 때문이다.
 */
import type { SmsFailureCategory } from '@/shared/contracts/sms';

export type SmsResultClassification =
  /** 아직 결과가 정해지지 않았다(접수 · 이통사 접수) */
  | { kind: 'pending' }
  | { kind: 'delivered' }
  | { kind: 'failed'; category: SmsFailureCategory };

/** 진행 중 — 2000 정상 접수(잔액 · 한도 보류 포함) · 3000 이통사 접수(리포트 대기, 최대 72시간) */
const PENDING_CODES: readonly string[] = ['2000', '3000'];

/** 받음 — 4000 수신 완료 */
const DELIVERED_CODE = '4000';

/**
 * 「없는 번호」로 확정하는 코드 — 수신번호 형식 오류 · 전송할 수 없음 · 미가입자 · 문자를 못 받는 단말 ·
 * 전송경로 없음. 3058 은 2026-12-07 실측에서 통신사에 배정되지 않은 대역(010-0000-0001)이 받은 코드다 —
 * 받을 통신사가 없는 번호라 없는 번호로 본다(사용자 결정, 처음에는 「우리 쪽 문제」였다).
 */
export const SMS_DEAD_NUMBER_CODES: readonly string[] = ['3010', '3031', '3032', '3050', '3058'];

/** 시간초과 · 일시 실패 — 번호는 살아 있다. 다음 순위로 넘기지 않는다 */
const TIMEOUT_CODES: readonly string[] = [
  '1024', // 서버 오류(솔라피)
  '2024', // 서버 오류(솔라피)
  '3012', // 연동처 서버 오류
  '3024', // 서버 오류
  '3040', // 전송시간 초과(LMS 72시간 끝)
  '3041', // 단말기 busy
  '3042', // 음영지역
  '3043', // 단말기 Power off
  '3044', // 단말기 메시지 저장갯수 초과
  '3045', // 단말기 일시 서비스 정지(애매 — 일시 쪽)
  '3046', // 기타 단말기 문제
  '3053', // 서버 메시지 Que Full(이통사)
  '3056', // 전송실패(무선망단)
  '3057', // 전송실패(무선망→단말기단)
  '3062', // 사용자가 응답 없음
];

/** 수신거부 — 080 거부 · KISA 신고 차단 · 우리가 등록한 발신 차단 목록 */
const OPTOUT_CODES: readonly string[] = ['1061', '1064', '1065', '2061', '2064', '2065', '3061'];

/** 우리 쪽 문제 — 요청 형식 · 발신번호 · 잔액 · 스팸. 다음 번호로 보내도 똑같이 실패한다 */
const PLATFORM_CODES: readonly string[] = [
  // 접수 중 오류(1xxx)
  '1010', // 필수 입력 값 미입력
  '1011', // Format Error
  '1013', // SMS 에 제목 사용 불가
  '1014', // 제목 40byte 초과
  '1020', // 계정 없음 · 패스워드 틀림
  '1021', // 메시지 없음
  '1022', // 그룹 없음
  '1023', // 이미지 없음
  '1025', // 잘못된 메시지 타입
  '1026', // 중복 수신번호
  '1027', // UTF-8 아님
  '1028', // 출력 불가 문자
  '1029', // EUC-KR 범위 밖 문자
  '1030', // 잔액 부족
  '1031', // 길이 초과
  '1032', // customFields 형식
  '1035', // customFields 10개 초과
  '1037', // RCS 버튼 오류
  '1039', // RCS 값 오류
  '1058', // 전송경로 없음(애매 — 계정 · 라우팅 설정으로 보인다)
  '1060', // 차단된 발신번호
  '1062', // 발신번호 미등록
  '1070', // 예약취소
  '1159', // RCS 템플릿 variables
  // 플랫폼 내부 오류(2xxx)
  '2011', // Format Error
  '2012', // 대체 발송 시 해외 발송 불가
  '2025', // 잔액 차감 실패
  '2062', // 발신번호 미등록
  '2230', // 잔액 부족
  '2254', // 플랫폼 내부 스팸 처리
  // 이통사 처리 중 오류(3xxx)
  '3013', // 발신번호 형식 오류(세칙 위반)
  '3052', // 이통사 서버 운영자 삭제(애매 — 플랫폼 쪽)
  '3054', // SPAM
  '3055', // SPAM(nospam.or.kr 등록 번호 — 애매, 플랫폼 쪽)
  '3059', // 변작된 발신번호 — 우리 발신번호의 문제다
  '3063', // 중복 메시지 차단
  '3109', // 잘못된 파라미터 요청
  '3112', // 발신번호 변작으로 등록된 발신번호 사용
  '3113', // 번호도용문자차단서비스에 가입된 발신번호 — 우리 발신번호의 문제다
  '3117', // 변수값의 길이 초과
  // 문서로 판정할 수 없는 코드 — 넓히지 않는 쪽으로 접는다
  '3011', // Format Error(번호 문제인지 요청 문제인지 알 수 없다)
  '3014', // 알 수 없는 메시지 상태
  '3047', // 착신거절(수신거부 쪽으로 보이나 확실하지 않다 — 수신거부 목록에 넣지 않는다)
  '3048', // Unknown Code
  '3051', // 착신측의 호불가 상태
  '5000', // 수신 실패(웹훅 문서에만 있다)
  // RCS 단계 — 최종 코드로 남는지 실측 전이다(LMS 만 보내는 동안에는 오지 않는다)
  '3110', // RCS 이통사 발송실패
  '3111', // RCS 서비스 미오픈
  '3118', // 단말기로 RCS 메시지를 전송할 수 없음
];

const TABLE: ReadonlyMap<string, SmsResultClassification> = new Map<string, SmsResultClassification>([
  ...PENDING_CODES.map((code) => [code, { kind: 'pending' }] as const),
  [DELIVERED_CODE, { kind: 'delivered' }] as const,
  ...SMS_DEAD_NUMBER_CODES.map((code) => [code, { kind: 'failed', category: 'dead_number' }] as const),
  ...TIMEOUT_CODES.map((code) => [code, { kind: 'failed', category: 'timeout' }] as const),
  ...OPTOUT_CODES.map((code) => [code, { kind: 'failed', category: 'optout' }] as const),
  ...PLATFORM_CODES.map((code) => [code, { kind: 'failed', category: 'platform' }] as const),
]);

/** 상태코드 하나의 분류. 표에 없는 코드는 「우리 쪽 문제」다(`isListedSmsStatusCode` 로 가른다). */
export function classifySmsStatusCode(statusCode: string): SmsResultClassification {
  const listed = TABLE.get(statusCode);
  if (listed) return { ...listed };
  return { kind: 'failed', category: 'platform' };
}

/** 분류표에 든 코드인가. false 면 문서에 없거나 문자에 해당하지 않는 코드다 — 경고 로그를 남길 재료. */
export function isListedSmsStatusCode(statusCode: string): boolean {
  return TABLE.has(statusCode);
}

/** 분류표에 든 코드 전부 — 문서의 표와 전수 대조하는 테스트가 쓴다. */
export function listedSmsStatusCodes(): string[] {
  return [...TABLE.keys()];
}

/** 실패 이유 글자 — 회차 상세 · 조사 대상 상세가 같이 쓴다. */
export const SMS_FAILURE_CATEGORY_LABEL: Record<SmsFailureCategory, string> = {
  dead_number: '없는 번호',
  timeout: '시간초과',
  optout: '수신거부',
  platform: '우리 쪽 문제',
  unknown: '결과 미확인',
};
