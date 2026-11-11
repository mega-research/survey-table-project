# 문자 발송

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 읽는다.
> 공통 규칙(주의사항·코드 컨벤션·마이그레이션 번호·CI 게이트)은 루트 `AGENTS.md` 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

설문 안내 문자를 솔라피로 보내고 수신자별 결과를 받는다(2026-11-10). 용어는 CONTEXT.md 「문자 발송」, 결정 배경은 ADR-0036(광고 아닌 안내 문자) · ADR-0037(전용 표와 도메인), 스펙은 `.scratch/sms-channel/PRD.md`. 규칙의 상세는 각 서비스 파일의 머리 주석이 정본이고 여기는 **어디에 무엇이 있고 무엇을 어기면 안 되는가**만 적는다.

## 자리

- **`server/sms`** — domain(계약 재수출 · 게이트웨이 계약 `sms-gateway.ts`) · procedures · services. **메일 도메인(`server/mail`)을 import 하지 않는다**(ADR-0037). 두 채널이 같이 쓰는 것은 순수 계산뿐이고 그 집은 `src/lib`, 모양은 `src/shared/contracts`(`sms.ts` 어휘 · `sms-io.ts` 경계 모양)다. 메일 쪽 코드는 본보기로 읽기만 한다.
- **순수 규칙 `src/lib/sms/`** — `euc-kr`(바이트 수 · 못 보내는 글자) · `message`(한 통의 모양 · 치환 · `[TEST]` 머리) · `template-validation` · `send-number`(번호 판정) · `send-exclusion`(제외 이유 일곱) · `send-availability`(발송 가능 판정) · `result-classification`(상태코드 → 분류) · `fallback-number`(다음 번호) · `fallback-gate`(막힘 이유별 보류 / 하지 않음) · `single-send` · `optout-number` · `phone-redaction` · `fake-result`. 문자 발송 순서 해석은 `src/lib/contacts/sms-mobile-order.ts` 의 `resolveSmsMobileOrder`.
- **번호 재료 `server/read-models/sms-send-number.ts`** — 순서 · 수신거부 번호 · 없는 번호를 읽는 유일한 얼굴(`loadSendNumberMaterials`).
- **잡 넷 `server/workflows/jobs/sms-*.ts`** — 루트 「백그라운드 잡」 표. 넷 다 새 Inngest 함수라 **배포 뒤 대시보드 수동 Resync**.
- **웹훅** `POST /api/webhooks/solapi`(`services/solapi-webhook.ts`).
- **화면** — 설문 안은 전부 `app/admin/surveys/[id]/operations/sms/**`(그 폴더의 `layout.tsx` 가 게스트를 막고 연결 전 안내를 붙인다), 전사 수신거부 목록은 `/admin/sms-optout`. 컴포넌트는 `features/operations/sms-{template,campaign,optout}` 와 조사 대상 상세의 `contacts/send-single-sms-dialog` · `contact-sms-history-card`.
- **표** — `sms_templates`(0156) · `sms_campaigns` · `sms_send_batches` · `sms_recipients`(0158) · `sms_optout_numbers`(0159) + 파기 스윕(0160). 열은 `src/db/schema/AGENTS.md`.

## 권한

- 설문 안 RPC(`sms.templates` · `sms.campaigns` · `sms.single`)는 **`scoped` + 접근 단언 + 그다음 줄에서 `assertSmsNotGuest(userId)`** 다. `authed` 로 바꾸지 않는다 — `scoped` 가 주는 파티션(테스트 모드) 판정이 문자 회차에 필요하다. 읽기는 `orpc-scoped-write-guard.test.ts` 의 `READ_ONLY` 에 등재한다.
- `sms.optout.{list, import, remove}` 는 설문에 묶이지 않아 `authed`(게스트 거부)이고 페이지도 같은 판정이다.
- RSC 는 서비스를 직접 부르므로 procedure 의 권한 확인을 거치지 않는다 — **문자 화면은 전부 `operations/sms/` 아래에 둔다**(레이아웃이 그 자리다). 조사 대상 상세의 문자 기록 · 단건 창은 그 페이지가 게스트에게 내리지 않는다.

## 한 통의 모양

- 최종 본문 = 템플릿 본문(일반 명단 값 치환, 평문) + 빈 줄 + 「<버튼 이름>: <개인 링크>」 + 빈 줄 + 「무료수신거부 080-500-4233」. 링크 줄과 수신거부 문구는 시스템이 붙인다 — 템플릿 본문의 링크 토큰은 저장을 막는다.
- 한도는 LMS: 제목 40byte · 최종 본문 2,000byte(EUC-KR). 완성형 밖 글자는 템플릿 저장을 막고, 명단 값에 든 글자는 검사하지 않는다.
- **수신자에게 나갈 글자는 `services/recipient-message.ts` 의 `buildSmsRecipientMessage` 하나가 만든다**(`isTest` 필수 — 테스트 회차면 치환 뒤 제목 머리에 `[TEST] ` 7byte). 길이는 이 함수의 **결과**로 잰다(`isSmsMessageTooLong`) — 넘는 대상은 잘라 보내지 않고 「길이 초과」로 뺀다. 그래서 테스트 회차의 제목은 33byte 까지다(편집 화면이 알린다).
- 치환 재료는 일반 명단 값(attrs)과 개인 링크뿐이다. **암호화된 명단 열 값을 본문에 넣지 않는다.**
- 문자는 평문이다 — 어느 화면도 HTML 로 그리지 않는다(미리보기도 텍스트 노드).

## 번호 판정 (메일의 「발송 주소」에 대응)

- 후보는 **휴대폰으로 암호화된 명단 열**(`contact_pii.field_type='mobile'`)을 문자 발송 순서(`columns[].smsOrder`)대로. 순위를 준 열만 후보이고, 어느 열에도 순위가 없으면 휴대폰 열 전부를 열 키 오름차순으로 본다.
- 해석은 다섯: 보냄 · 번호 없음 · 휴대폰 번호 아님 · 수신거부 번호 · 없는 번호뿐. 보낼 칸이 없을 때 이유의 우선순위는 수신거부 번호 > 없는 번호뿐 > 휴대폰 번호 아님 > 번호 없음.
- 「없는 번호」 = **이 설문에서** 그 번호(blind index)로 간 **가장 최근** 문자의 실패 분류가 `dead_number` 인 것. 파티션 · 조사 대상과 무관하다. 「우리 쪽 문제」 · 「결과 미확인」으로 끝난 문자는 번호에 대해 말해 주지 않으므로 세지 않는다.
- 단체 발송 · 사전 점검(`services/recipient-plan.ts` 의 `planSmsRecipients` — 둘이 같이 부른다) · 대체 발송 · 단건 창의 기본 선택이 같은 판정을 쓴다. **「이 대상의 휴대폰 번호」를 읽는 자리를 새로 만들면 `field_type` 을 직접 거르지 말고 이 모듈을, `smsOrder` 를 직접 읽지 말고 `resolveSmsMobileOrder` 를 쓸 것.**
- 단체 발송은 컨택 결과(최근 결과코드가 수신거부 · 부정적 결과코드)가 있는 대상을 뺀다(메일과 같은 두 축). 대체 발송은 거기에 응답 완료를 더해 뺀다. **단건은 빼지 않는다** — 창이 경고 한 줄만 보인다(`resolveSingleSmsContactResult`). 단건 창에서 수신거부 번호는 고를 수 없고 「없는 번호」는 담당자가 직접 골라 보낼 수 있다.
- **메일 수신거부(조사 대상 단위)와 문자 수신거부 번호(번호 단위 · 전사 공통)를 섞지 않는다.** 메타테스트 `tests/repo/sms-mail-optout-separation.test.ts` 가 문자 쪽 소스에 메일 수신거부 열 이름이 **주석으로도** 나오지 않게 막는다.

## 발송

- **발송 가능 판정은 `services/send-availability.ts` 의 `resolveSmsSendAvailability` 하나다** — 회차 만들기 · 사전 점검 · 단건(창 · 발송) · 대체 발송(`resolveSmsFallbackGate`)이 같이 쓴다. **문자를 보내는 길을 새로 만들면 이 함수를 거칠 것.** 보는 순서는 `lib/sms/send-availability.ts` 머리 표: 보관기한 경과(가짜 · 대체도 막음) → 연결 전(운영의 실 파티션은 막음, 그 밖은 가짜 발송) → 야간(21시 ~ 8시 KST) → 한도 · 잔액 조회 실패 → 한도 → 잔액.
- 막힘 이유(`SmsSendBlockReason` 여섯)를 늘리면 `lib/sms/fallback-gate.ts` 의 `SMS_FALLBACK_ON_BLOCK` 이 tsc 로 그 이유의 자리를 묻는다 — 대체 발송을 보류(`hold`, 스위퍼가 다시 본다)할지 하지 않을지(`drop`, 표식을 지운다 — 지금은 보관기한뿐).
- **가짜 발송**(`simulated`) — 연결 전에 운영의 테스트 모드 · 로컬 · staging 에서만. 회차를 만들 때 한 번 정해지고 바뀌지 않는다(나중에 키가 들어와도 가짜 회차는 실제로 나가지 않는다). 한도 · 잔액 · 비용을 보지 않고 세지 않는다. 결과는 번호 끝자리로 정한다(2 → RCS 로 받음 · 3 → 없는 번호 · 4 → 시간초과 · 그 밖 → LMS 로 받음). 실제 게이트웨이를 거는 자리는 `services/gateway.ts` 의 `getRealSmsGateway()` 하나이고 env 넷이 다 있어야 솔라피 구현(`gateway-solapi.ts`, 직접 HTTP · 자동 재시도 없음 · 타임아웃 15초)이 선택된다.
- **회차 만들기**(`services/campaigns.ts`) — 한 트랜잭션(`lockWriteScope`)에서 판정 → 수신자 계획 → 회차 · 수신자(번호 암호문 · 보낸 글자 고정) · 묶음 → **커밋 뒤** `sms/campaign.queued`(`queueCreatedSmsCampaign`). 같은 요청 식별자(`client_request_id`)로 다시 오면 새 회차를 만들지 않는다.
- **발송 잡**(`services/campaign-dispatch.ts`) — 묶음 단위(이벤트 payload `{campaignId, surveyId, batchId}`, 묶음마다 동시 1). 단계 `prepare` → 그룹 만들기 → **그룹을 조회해 아직 없는 수신자만** 넣기 → 발송(「이미 발송됨」은 성공). **어느 단계든 다시 불려도 같은 결과여야 한다.**
- **발송 직전 문지기는 한 곳이고(`evaluateSmsDispatchGate`) `prepare` · 메시지 넣기 · 발송 세 단계가 다 선다** — 잡은 끝난 단계의 결과를 저장해 두므로, 단계 사이에서 실패해 같은 실행이 다시 돌면 앞 단계의 확인이 뒤 단계에 닿지 않는다. 보는 것은 다섯: 설문의 보관기한 경과(가짜 회차도 — 아직 나가지 않은 수신자 전원을 「개인정보 보관기한 경과」로 건너뜀) · 조사 대상 삭제 · 문자 수신거부 번호가 된 수신자 · 대체 회차의 응답 완료 대상 · 야간(실제 회차만 — 아무것도 쓰지 않고 미룸). **보는 것을 늘리면 그 함수만 고치고, 번호를 서비스에 넘기거나 문자를 내보내는 단계를 새로 만들면 그 단계 안에서 이 문지기를 다시 설 것.**
- **단계마다 닿는 수신자가 다르다** — `prepare` 와 넣기는 아직 그룹에 넣지 않은 수신자(대기)만 닫는다. 그룹에 든 수신자는 그 그룹이 이미 발송됐을 수 있어 발송 단계에 맡긴다. 발송 단계는 멈출 까닭이 있으면 **먼저 그룹을 조회한다** — 이미 발송된 그룹은 문지기 밖이라 기한 · 수신거부와 무관하게 기록만 「발송함」으로 맞추고(`already_sent`) 결과를 받는다. 발송 전이면 걸린 수신자를 건너뛴 뒤 **그 그룹을 보내지 않고 버린다**(그룹에서 메시지를 빼는 길이 없다): 남은 수신자를 대기로 되돌리고 묶음에서 그룹 id 를 떼어 「만듦」으로 돌린 다음 같은 묶음을 다시 큐에 올려 새 그룹으로 보낸다(`settleGatedSmsBatch` — 묶음 행은 그대로, 그룹만 새로). 전원이 걸렸으면 묶음을 닫는다.
- **야간** — 「만듦」 묶음은 `prepare` · 넣기가 미루고 스위퍼가 아침에 다시 올린다. 방금 메시지를 넣은 묶음(`SMS_SENDING_STALL_MS` 10분 안)은 야간에도 하던 발송을 마친다(발송 잡의 몇 분짜리 재시도). 그보다 오래 「메시지 넣음」에 머문 묶음은 발송 단계가 밤에 이어 보내지 않고 미룬다.
- **「메시지 넣음」에 멈춘 묶음** — 발송 요청의 타임아웃 · 5xx 나 발송 뒤 우리 쪽 기록 실패가 재시도를 다 쓰면 남는다. 스위퍼는 10분 넘게 머문 묶음을 **다시 큐에 올리기만 한다**(`listStalledSendingSmsBatches`, 14일까지 — 웹훅이 결과를 먼저 다 적어 회차가 이미 완료된 묶음도). 그룹이 이미 발송됐으면 기록을 맞추고 재조정 이벤트를 내고 · 아직이면 문지기를 다시 거쳐 이어 보내고 · 그룹이 서비스에서 사라졌거나 만든 지 24시간이 넘었으면 「접수 실패」로 닫는 일은 전부 발송 단계가 한다. **묶음의 상태를 바꾸는 손은 발송 잡 하나다** — 스위퍼나 화면에서 묶음을 직접 닫거나 발송하면 「발송은 됐는데 접수 실패로 닫힘 → 다시 보내기 → 두 번 나감」이 생긴다.
- **접수 실패** — 서비스가 묶음을 통째로 받지 않았거나(잔액 · 하루 한도 · 그룹 실패) · 발송 전에 그룹이 서비스에서 사라졌거나(`not_found`) · 하루 넘게 멈춘 묶음이면 묶음 · 회차를 `rejected` 로 닫고 수신자 전원을 「우리 쪽 문제」 실패로 적는다(대체 회차는 묶음만 닫는다). 다음 순위로 넘기지 않는다. 단체 회차는 「같은 대상으로 다시 보내기」(`sms.campaigns.resend`)로 새 회차를 만든다.

## 결과

- **결과를 적는 자리는 `services/recipient-transition.ts` 의 `applySmsRecipientResult` 하나다**(안쪽 `settle`). 웹훅과 재조정이 같이 쓴다. 잠금 순서 **회차(`FOR UPDATE`) → 수신자 → 수신거부 목록 삽입**. 대체 발송은 부모 회차 → 출처 수신자(id 순) → 대체 회차로 같은 방향이다 — 자식 회차를 쥔 채 부모 회차를 잡는 길을 만들지 말 것.
- 같은 결과가 두 번 와도, 순서가 뒤바뀌어 와도 건수는 한 번만 움직인다. **받음 · 실패는 한 번 정해지면 웹훅으로 바뀌지 않고, 조회(`source: 'lookup'`)만 덮는다**(건수를 옮기고 경고 로그).
- 분류(`lib/sms/result-classification.ts`)는 다섯 — `dead_number`(3010 · 3050 · 3031 · 3032) · `timeout` · `optout`(1061 · 2061 · 3061 + KISA 신고 차단 1064 · 2064 + 발신 차단 1065 · 2065) · `platform`(우리 쪽 문제) · `unknown`(결과 미확인). 표에 없는 코드는 「우리 쪽 문제」로 두고 경고 로그 — 대체 발송이 넓어지지 않게. 원본 코드를 저장하므로 분류를 고치면 지난 기록도 다시 분류된다.
- **웹훅** — secret 헤더가 맞으면 200 을 먼저 주고 반영은 응답 뒤. 수신자 id(`customFields` 의 `SMS_GATEWAY_RECIPIENT_FIELD`)와 솔라피 메시지 id 가 둘 다 맞을 때만 반영하고, 안 맞아도 200 으로 받고 버린다(8번 실패하면 솔라피가 웹훅을 끈다). secret 이 없는 서버는 401.
- **재조정 잡** — 발송 뒤 5분 · 1시간 · 24시간 · 73시간에 결과 없는 수신자만 조회. 73시간에도 없으면 「결과 미확인」 실패로 닫고(`closeUnconfirmedSmsRecipients`) 묶음의 과금 합계로 회차의 실제 비용을 확정한다(`campaign-cost.ts` — 그 전에는 「잠정」). 전부 종결이면 일찍 끝난다. 가짜 회차는 발송 잡 안에서 바로 한 번 돈다. 비용 확정이 실패하면(과금 합계 조회 오류) 스위퍼가 75시간 뒤부터 14일까지 다시 확정한다.

## 다음 순위로 보내기

- 없는 번호로 확정되고 회차의 스위치(`fallback_enabled`, 기본 켜짐)가 켜져 있으면 전이가 수신자에 `fallback_pending_at` 표식을 찍고, **커밋 뒤** `services/campaign-fallback.ts` 가 부모 아래 `kind='fallback'` 회차(부모당 하나 — 부분 유일 인덱스, 스냅샷 · 스위치 · 가짜 표식을 물려받음)에 수신자를 넣고 요청마다 묶음 하나를 만든다.
- **대체 발송은 조회로 확인된 없는 번호에만 낸다.** 웹훅은 본문 서명이 없는 공유 토큰이라 웹훅만으로 정해진 없는 번호는 표식만 남는다 — **웹훅 처리에서 대체 발송을 부르지 말 것.**
- 다음 번호(`lib/sms/fallback-number.ts`)는 쓴 열의 다음 순위 열 — 사슬에서 이미 보낸 번호 · 같은 번호 · 수신거부 번호 · 없는 번호는 건너뛴다. 시간초과 · 수신거부 · 우리 쪽 문제는 대체 발송을 일으키지 않는다.
- **스위퍼**(`services/fallback-sweep.ts`, 10분마다)가 넷을 메운다 — 표식이 남은 수신자의 묶음을 한 번 조회 · 「만듦」에 2분 ~ 24시간 머문 묶음을 다시 큐에 · 「메시지 넣음」에 10분 넘게 머문 묶음을 다시 큐에(그룹 확인과 닫기는 발송 잡의 발송 단계가 한다 — 위 「발송」) · 75시간이 지났는데 결과를 기다리는 묶음을 한 번 조회한 뒤 「결과 미확인」으로 닫기(조회하지 못하면 닫지 않는다)와 수신자는 다 정해졌는데 실제 비용이 미확정인 묶음의 비용 확정.
- 메일 쪽 스위치는 `mail_campaigns.fallback_enabled`(0157) — 메일 영역 문서.

## 문자 수신거부 번호

- 넣는 길은 `services/optout-numbers.ts` 의 `addSmsOptoutNumbers` 하나(엑셀 들여오기 · 솔라피 080 가져오기 `optout-sync.ts`) + 전이 안의 `addSmsOptoutFromRecipient`(발송 결과의 수신거부). 대조는 `contact_pii` 와 같은 blind index(숫자만 남긴 휴대폰 번호)로 한다 — 평문 비교 없음.
- 가져오기는 넣기만 한다(솔라피에서 빠진 번호를 지우지 않는다). 거두는 것은 관리자 페이지의 지우기뿐이다.
- **기한 없이 보관한다** — 파기 스윕이 건드리지 않는다(거부 의사는 설문이 끝나도 지킨다).

## 개인정보

- 번호 평문 열은 없다 — 수신자 · 수신거부 번호 모두 암호문 + blind index + 가린 표시(`010-****-5678`). 평문은 발송 직전 메모리에만 있다. **RSC props · RPC 응답 · 로그 · 테스트 스냅샷에 번호 평문 · 보낸 본문 · 개인 링크를 싣지 않는다** — 로그는 회차 · 묶음 · 수신자 id · 솔라피 메시지 id · 상태코드 · 건수만.
- 파기 스윕 `sweep_expired_pii()`(현행 본문 0160)이 보관기한이 지난 설문의 `sms_recipients` 번호 세 열을 표식으로 바꾼다(암호문 · 가린 표시 = `'[개인정보 파기됨]'`, blind index = NULL). 보낸 글자 · 결과는 남는다. 가린 번호를 그리는 자리는 `lib/sms/phone-redaction` 의 `smsPhoneDisplay` 를 거치고, 표식을 `decryptPii` 에 넣지 않는다(던진다).
- 파기 뒤에는 그 설문의 「없는 번호」 재료가 없다 — 그래서 보관기한이 지난 설문은 발송 자체를 막는다(회차 만들기의 판정 + 발송 잡의 문지기). 파기된 뒤 기한을 다시 늘려도 번호는 돌아오지 않아 그 수신자는 「번호를 읽지 못함」 실패로 닫힌다.

## 테스트

- 실DB 스위트는 `tests/integration/sms-*.realdb.test.ts`. **`sms_optout_numbers` 는 전사 공통이라 같은 DB 의 다른 스위트와 섞인다** — 스위트마다 자기 번호 대역(`010-00NN-NNNN`)을 쓰고 넣은 번호를 지울 것. 다른 스위트의 대상 번호를 넣으면 그 대상이 발송에서 빠진다.
- 실제 회차를 발송 잡으로 돌리는 테스트는 시각을 넘긴다(`prepareSmsBatchDispatch(batchId, { now })` · `addSmsBatchMessages(batchId, { gateway, now })` · `sendSmsBatch(batchId, { gateway, now })`) — 안 그러면 밤에 빨갛다. 오래 멈춘 묶음은 묶음의 시각 열을 되돌려 만든다(JS 시계만 돌리면 DB 가 찍은 시각과 어긋난다). 스위트의 `dispatchOps` 가 그 자리다.
- 게이트웨이는 `tests/helpers/in-memory-sms-gateway.ts`(호출 기록), 솔라피 HTTP 계약은 MSW(`msw/node`, `onUnhandledRequest: 'error'`) + `tests/fixtures/solapi/api-fixtures.ts` — **픽스처는 문서 기준이고 실측 전이다**(`.scratch/sms-channel/issues/23-live-solapi-trial.md`). 계정이 열려도 실측 전에는 운영에 env 넷을 넣지 않는다.
- 어휘(상태 · kind · 실패 분류 · 받은 방식 · 출처)를 늘리면 배열 · 스키마 `check()` · 새 마이그레이션 · `sms-vocabulary.test.ts` 의 `LATEST_CHECK_MIGRATION` 을 같이 고친다(루트 주의사항 1).
- 로컬에서 `pnpm inngest` 없이 보내면 회차가 「대기」에 머문다(발송 잡이 돌지 않는다).
