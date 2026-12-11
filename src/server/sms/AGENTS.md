# 문자 발송

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 읽는다.
> 공통 규칙(주의사항·코드 컨벤션·마이그레이션 번호·CI 게이트)은 루트 `AGENTS.md` 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

설문 안내 문자를 솔라피로 보내고 수신자별 결과를 받는다(2026-11-10). 용어는 CONTEXT.md 「문자 발송」, 결정 배경은 ADR-0036(광고 아닌 안내 문자) · ADR-0037(전용 표와 도메인), 스펙은 `.scratch/sms-channel/PRD.md`. 규칙의 상세는 각 서비스 파일의 머리 주석이 정본이고 여기는 **어디에 무엇이 있고 무엇을 어기면 안 되는가**만 적는다.

## 자리

- **`server/sms`** — domain(계약 재수출 · 게이트웨이 계약 `sms-gateway.ts`) · procedures · services. **메일 도메인(`server/mail`)을 import 하지 않는다**(ADR-0037). 두 채널이 같이 쓰는 것은 순수 계산뿐이고 그 집은 `src/lib`, 모양은 `src/shared/contracts`(`sms.ts` 어휘 · `sms-io.ts` 경계 모양)다. 메일 쪽 코드는 본보기로 읽기만 한다.
- **순수 규칙 `src/lib/sms/`** — `euc-kr`(바이트 수 · 못 보내는 글자) · `message`(한 통의 모양 · 치환) · `template-validation` · `send-number`(번호 판정) · `send-exclusion`(제외 이유 일곱) · `send-availability`(발송 가능 판정) · `result-classification`(상태코드 → 분류) · `fallback-number`(다음 번호) · `fallback-gate`(막힘 이유별 보류 / 하지 않음) · `single-send` · `optout-number` · `phone-redaction` · `fake-result` · `sender-number`(발신번호 판정 · 입력 정리 · 서식 · 만료). 문자 발송 순서 해석은 `src/lib/contacts/sms-mobile-order.ts` 의 `resolveSmsMobileOrder`.
- **번호 재료 `server/read-models/sms-send-number.ts`** — 순서 · 수신거부 번호 · 없는 번호를 읽는 유일한 얼굴(`loadSendNumberMaterials`).
- **잡 넷 `server/workflows/jobs/sms-*.ts`** — 루트 「백그라운드 잡」 표. 넷 다 새 Inngest 함수라 **배포 뒤 대시보드 수동 Resync**.
- **웹훅** `POST /api/webhooks/solapi`(`services/solapi-webhook.ts`).
- **화면** — 설문 안은 전부 `app/(internal)/surveys/(survey)/[id]/operations/sms/**`(그 폴더의 `layout.tsx` 는 연결 전 안내만 붙인다), 전사 수신거부 목록은 `/sms-optout`(`app/(internal)/sms-optout`). 주소는 `utils/operations-paths` 의 `sms*` · `smsOptoutPath()` 로만 만든다. 컴포넌트는 `features/operations/sms-{template,campaign,optout}` 와 조사 대상 상세의 `contacts/send-single-sms-dialog` · `contact-sms-history-card`.
- **표** — `sms_templates`(0180) · `sms_campaigns` · `sms_send_batches` · `sms_recipients`(0182) · `sms_optout_numbers`(0183) + 파기 스윕(0184) · `sms_settings` · `sms_team_sender_numbers`(0187, 아래 「발신번호」). 열은 아래 「표와 열」. 문자 달 정산 확정 표 셋은 `src/db/schema/sms-billing.ts`(0186), 옛 회차 0원 확정 채우기는 0185.

- **env** — `SOLAPI_API_KEY` · `SOLAPI_API_SECRET` · `SOLAPI_WEBHOOK_SECRET`(결과 webhook 의 secret 헤더 — 없으면 webhook 은 401, 발송도 열리지 않는다) 셋이 다 있어야 실제로 나간다. 발신번호는 env 가 아니라 DB 다(아래 「발신번호」 — 옛 `SOLAPI_SENDER_NUMBER` 는 읽지 않는다). 하나라도 비면 「연결 전」(운영 실 파티션은 막힘, 그 밖은 가짜 발송). `SOLAPI_RCS_BRAND_ID`(선택)가 있으면 RCS LMS + LMS 대체, 없으면 LMS. `SMS_FAKE_*`(QUOTA_REMAINING · BALANCE · UNIT_PRICE · NIGHT)는 가짜 발송의 막힘 화면 연습 값이다.
- **고정 IP 중계** — 솔라피는 발송 권한이 있는 키에 고정 공인 IP 를 강제하고(리전 대역 · `0.0.0.0/0` 불가) Vercel 은 나가는 IP 가 고정이 아니다. `SOLAPI_RELAY_URL` · `SOLAPI_RELAY_TOKEN`(짝, https)이 있으면 발송 키로 서명한 호출이 Cloud Run 중계(`workers/solapi-relay` — Cloud NAT 예약 고정 IP)를 거친다. `SOLAPI_READ_API_KEY` · `SOLAPI_READ_API_SECRET`(짝, 조회 전용 키 — 허용 IP 비움)이 있으면 조회는 그 키로 솔라피에 바로 간다. **발송(그룹 만들기 · 메시지 넣기 · 발송)과 조회(그 밖 전부)는 `gateway-solapi` 의 `RequestOptions.kind` 가 가른다 — 솔라피 호출을 새로 더하면 이 칸을 정할 것.** 짝 중 하나만 있으면 「연결 전」이다. 중계 없이는 솔라피로 바로(사무실 IP 를 등록한 로컬 시험). 세팅은 `workers/solapi-relay/README.md`.

## 권한

- **문자는 메일 탭의 capability 를 함께 쓴다**(2026-12-04 사용자 결정 — 따로 칸을 두지 않았다): 보기 `mail.view` · 쓰기(템플릿 · 회차 · 사전 점검 · 대상 고르기 · 단건) `mail.send`. 그래서 소유자 · 소유 팀 팀장 · 슈퍼어드민 · 정식 참여자가 보내고, 팀원 · 제한 참여자는 못 보낸다. 문자만 좁히고 싶어지면 그때 `sms.*` 칸을 새로 세운다.
- 설문 안 RPC(`sms.templates` · `sms.campaigns` · `sms.single`)는 **`authed`(내부 계정 전용) + 핸들러 첫 줄 `assertSurveyCapabilityRpc(context.user, surveyId, 'mail.send')`** 다. 외주 링크는 `mail.sendSingle` 이 있어도 문자에 닿지 않는다 — 베이스가 링크 세션을 들이지 않고, 링크 열에 `mail.send` 가 없다. 파티션(실 / 테스트)은 베이스가 아니라 서비스의 `lockWriteScope` · `loadOperationsDataScope`(브라우저 쿠키)가 정한다. 전부 IDOR 인벤토리(`tests/integration/cross-team-idor-rpc.test.ts`)에 올라 있다.
- `sms.optout.{list, import, remove}` 는 설문에 묶이지 않아 `authed` 만이다 — **내부 계정이면 누구나**(2026-12-04 사용자 결정). 페이지 `/sms-optout` 도 `requireAdminPage`(같은 판정)이고, 1차 게이트 루트 목록(`lib/auth/protected-paths` · `proxy.ts` matcher)에 올라 있다.
- RSC 는 서비스를 직접 부르므로 procedure 의 권한 확인을 거치지 않는다 — **문자 페이지마다 `assertSurveyConsolePageAccess(surveyId, 'mail.view' | 'mail.send')`** 를 둔다(레이아웃은 소프트 내비게이션에서 다시 돌지 않는다). 조사 대상 상세의 문자 기록 · 단건 창은 공용 본문 `app/_operations/contact-detail-screen` 이 `permissions.sms`(`mail.send`)일 때만 읽고 내린다 — 외주 링크 트리도 그 본문을 쓰지만 그 칸이 없다.

## 한 통의 모양

- 최종 본문 = 템플릿 본문(일반 명단 값 치환, 평문) + 빈 줄 + 「<버튼 이름>」 줄 + 「<개인 링크>」 줄(2026-12-07 — 링크는 혼자 한 줄) + 빈 줄 + 「무료수신거부 080-500-4233」. 링크 줄과 수신거부 문구는 시스템이 붙인다 — 템플릿 본문의 링크 토큰은 저장을 막는다.
- 한도는 LMS: 제목 40byte · 최종 본문 2,000byte(EUC-KR). 완성형 밖 글자는 템플릿 저장을 막고, 명단 값에 든 글자는 검사하지 않는다.
- **수신자에게 나갈 글자는 `services/recipient-message.ts` 의 `buildSmsRecipientMessage` 하나가 만든다**. 길이는 이 함수의 **결과**로 잰다(`isSmsMessageTooLong`) — 넘는 대상은 잘라 보내지 않고 「길이 초과」로 뺀다. 테스트 회차도 제목을 쓴 그대로 보낸다 — 머리(`[TEST]`)를 붙이지 않으므로 한도는 실제 회차와 같은 40byte 다(2026-12-07 사용자).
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

## 발신번호

2026-12-11, PRD `.scratch/sms-team-sender/PRD.md`, 용어는 CONTEXT.md 「문자 발신번호」.

- **판정은 `lib/sms/sender-number` 의 `resolveSmsSender` 하나다** — 설문의 지금 팀(`loadSurveyTeam`, 비용 정산과 같은 축)의 번호 → 대표 발신번호 → 막힘. 솔라피에서 ACTIVE 가 아닌 번호는 건너뛰고, 솔라피 목록을 받지 못했으면(`null`) 저장된 번호를 확인 없이 쓴다. 재료 읽기는 `services/sender-numbers.ts`(`resolveSurveySmsSender`), 솔라피 ACTIVE 목록 미리 읽기는 `send-availability` 의 `preloadSmsActiveSenders`(쓰기 트랜잭션 **전** · 연결 전과 야간에는 묻지 않음). 단체 만들기 · 재발송 · 단건 발송 · 사전 점검 · 단건 창이 같이 부르고, **문자를 만드는 길을 새로 만들면 이것을 거칠 것.** 막힘은 `SmsSendBlockReason` 이 아니다(대체 회차는 부모 번호를 물려받아 판정하지 않는다) — 회차 만들기는 입력 오류, 화면은 `sender` 칸으로 그린다.
- **회차에는 번호만 적는다**(`sender_number_snapshot` — 가짜 발송은 빈 글자). 팀 번호였는지 · 대표였는지 · 팀 이름은 적지도 보이지도 않는다(D19). 발송 잡은 회차 번호를 `from` 으로 싣고, 게이트웨이는 빈 `from` 을 다른 번호로 메우지 않고 오류를 낸다.
- **쓰는 길은 `services/sender-settings.ts` 둘뿐**(`setDefaultSmsSender` · `setTeamSmsSender`, procedure `sms.senders.*` 슈퍼어드민) — 입력을 숫자로 정리(`normalizeSenderNumberInput`)한 뒤 솔라피 목록(`listSenderNumbers`, `kind: 'read'`)과 대조해 미등록 · 만료 · 조회 실패를 거부한다(`data.reason`). 연결 전에는 대조 없이 받는다. 팀 번호는 빈 칸이면 행을 지운다. 변경 이력 없음.
- 화면: 팀 관리 「메가리서치」 카드의 대표 발신번호 줄 · 팀 카드 「발신」 줄 · 팀 설정 창 입력칸(`features/workspace/team-management`), 발송 확인 창 · 단건 창의 「발신: 번호」(`features/operations/sms-sender-line`), 회차 목록 「보낸 번호」 · 상세 「보낸 문구」 카드. 만료 경고는 30일 전부터(`senderExpiryDaysLeft`).
- 감수한 한계: 사전 점검 뒤 「발송 시작」 전에 번호가 바뀌면 바뀐 번호로 나간다 · 발송 중 만료 · 팀 설정 창의 이름과 번호는 두 요청(번호 먼저) · RCS 대화방은 번호마다 따로라 RCS 를 켤 때 모든 발신번호에 대화방을 만들어 둘 것.

## 결과

- **결과를 적는 자리는 `services/recipient-transition.ts` 의 `applySmsRecipientResult` 하나다**(안쪽 `settle`). 웹훅과 재조정이 같이 쓴다. 잠금 순서 **회차(`FOR UPDATE`) → 수신자 → 수신거부 목록 삽입**. 대체 발송은 부모 회차 → 출처 수신자(id 순) → 대체 회차로 같은 방향이다 — 자식 회차를 쥔 채 부모 회차를 잡는 길을 만들지 말 것.
- 같은 결과가 두 번 와도, 순서가 뒤바뀌어 와도 건수는 한 번만 움직인다. **받음 · 실패는 한 번 정해지면 웹훅으로 바뀌지 않고, 조회(`source: 'lookup'`)만 덮는다**(건수를 옮기고 경고 로그).
- 분류(`lib/sms/result-classification.ts`)는 다섯 — `dead_number`(3010 · 3050 · 3031 · 3032 · 3058 — 3058 전송경로 없음은 2026-12-07 실측 뒤 사용자 결정) · `timeout` · `optout`(1061 · 2061 · 3061 + KISA 신고 차단 1064 · 2064 + 발신 차단 1065 · 2065) · `platform`(우리 쪽 문제) · `unknown`(결과 미확인). 표에 없는 코드는 「우리 쪽 문제」로 두고 경고 로그 — 대체 발송이 넓어지지 않게. 원본 코드를 저장하므로 분류를 고치면 지난 기록도 다시 분류된다.
- **웹훅** — secret 헤더가 맞으면 200 을 먼저 주고 반영은 응답 뒤. 수신자 id(`customFields` 의 `SMS_GATEWAY_RECIPIENT_FIELD`)와 솔라피 메시지 id 가 둘 다 맞을 때만 반영하고, 안 맞아도 200 으로 받고 버린다(8번 실패하면 솔라피가 웹훅을 끈다). secret 이 없는 서버는 401.
- **재조정 잡** — 발송 뒤 5분 · 1시간 · 24시간 · 73시간에 결과 없는 수신자만 조회. 73시간에도 없으면 「결과 미확인」 실패로 닫고(`closeUnconfirmedSmsRecipients`) 묶음의 과금 합계로 회차의 실제 비용을 확정한다(`campaign-cost.ts` — 그 전에는 「잠정」). 전부 종결이면 일찍 끝난다. 가짜 회차는 발송 잡 안에서 바로 한 번 돈다. 비용 확정이 실패하면(과금 합계 조회 오류) 스위퍼가 75시간 뒤부터 14일까지 다시 확정한다.

## 다음 순위로 보내기

- 없는 번호로 확정되고 회차의 스위치(`fallback_enabled`, 기본 켜짐)가 켜져 있으면 전이가 수신자에 `fallback_pending_at` 표식을 찍고, **커밋 뒤** `services/campaign-fallback.ts` 가 부모 아래 `kind='fallback'` 회차(부모당 하나 — 부분 유일 인덱스, 스냅샷 · 스위치 · 가짜 표식을 물려받음)에 수신자를 넣고 요청마다 묶음 하나를 만든다.
- **대체 발송은 조회로 확인된 없는 번호에만 낸다.** 웹훅은 본문 서명이 없는 공유 토큰이라 웹훅만으로 정해진 없는 번호는 표식만 남는다 — **웹훅 처리에서 대체 발송을 부르지 말 것.**
- 다음 번호(`lib/sms/fallback-number.ts`)는 쓴 열의 다음 순위 열 — 사슬에서 이미 보낸 번호 · 같은 번호 · 수신거부 번호 · 없는 번호는 건너뛴다. 시간초과 · 수신거부 · 우리 쪽 문제는 대체 발송을 일으키지 않는다.
- **스위퍼**(`services/fallback-sweep.ts`, 한국 시간 8~21시 매시 — 2026-12-04 Inngest 한도로 10분마다에서 줄였다)가 넷을 메운다 — 표식이 남은 수신자의 묶음을 한 번 조회 · 「만듦」에 2분 ~ 24시간 머문 묶음을 다시 큐에 · 「메시지 넣음」에 10분 넘게 머문 묶음을 다시 큐에(그룹 확인과 닫기는 발송 잡의 발송 단계가 한다 — 위 「발송」) · 75시간이 지났는데 결과를 기다리는 묶음을 한 번 조회한 뒤 「결과 미확인」으로 닫기(조회하지 못하면 닫지 않는다)와 수신자는 다 정해졌는데 실제 비용이 미확정인 묶음의 비용 확정.
- 메일 쪽 스위치는 `mail_campaigns.fallback_enabled`(0181) — 메일 영역 문서.

## 문자 수신거부 번호

- 넣는 길은 `services/optout-numbers.ts` 의 `addSmsOptoutNumbers` 하나(엑셀 들여오기 · 솔라피 080 가져오기 `optout-sync.ts`) + 전이 안의 `addSmsOptoutFromRecipient`(발송 결과의 수신거부). 대조는 `contact_pii` 와 같은 blind index(숫자만 남긴 휴대폰 번호)로 한다 — 평문 비교 없음.
- **080 가져오기는 발신번호마다 돈다** — 솔라피가 거부를 번호마다 따로 적는다. 번호는 솔라피 발신번호 목록(만료 포함) ∪ 대표 · 팀 번호, 하나가 실패해도 나머지는 계속한다(`failedSenderCount`).
- 가져오기는 넣기만 한다(솔라피에서 빠진 번호를 지우지 않는다). 거두는 것은 관리자 페이지의 지우기뿐이다.
- **기한 없이 보관한다** — 파기 스윕이 건드리지 않는다(거부 의사는 설문이 끝나도 지킨다).

## 개인정보

- 번호 평문 열은 없다 — 수신자 · 수신거부 번호 모두 암호문 + blind index + 가린 표시(`010-****-5678`). 평문은 발송 직전 메모리에만 있다. **RSC props · RPC 응답 · 로그 · 테스트 스냅샷에 번호 평문 · 보낸 본문 · 개인 링크를 싣지 않는다** — 로그는 회차 · 묶음 · 수신자 id · 솔라피 메시지 id · 상태코드 · 건수만.
- 파기 스윕 `sweep_expired_pii()`(현행 본문 0184)이 보관기한이 지난 설문의 `sms_recipients` 번호 세 열을 표식으로 바꾼다(암호문 · 가린 표시 = `'[개인정보 파기됨]'`, blind index = NULL). 보낸 글자 · 결과는 남는다. 가린 번호를 그리는 자리는 `lib/sms/phone-redaction` 의 `smsPhoneDisplay` 를 거치고, 표식을 `decryptPii` 에 넣지 않는다(던진다).
- 파기 뒤에는 그 설문의 「없는 번호」 재료가 없다 — 그래서 보관기한이 지난 설문은 발송 자체를 막는다(회차 만들기의 판정 + 발송 잡의 문지기). 파기된 뒤 기한을 다시 늘려도 번호는 돌아오지 않아 그 수신자는 「번호를 읽지 못함」 실패로 닫힌다.

## 테스트

- 테스트 조사 대상자 생성은 받는 이메일에 더해 **받는 휴대폰 번호**(선택, `GenerateTestContactsInput.recipientMobile`)를 받는다 — 테스트 대상 전원의 휴대폰 열(문자 발송 순서의 첫 열, `resolveTestContactFieldBindings` 의 `mobile`)에 같은 번호가 들어가 테스트 회차 문자를 담당자 폰으로 받는다. 가짜 전화번호는 일반 전화 열에만 넣는다. **테스트 회차의 문자도 연결된 뒤에는 실제로 나가고 요금이 든다**(제목은 쓴 그대로) — `src/server/sms/AGENTS.md`.
- 실DB 스위트는 `tests/integration/sms-*.realdb.test.ts`. **`sms_optout_numbers` 는 전사 공통이라 같은 DB 의 다른 스위트와 섞인다** — 스위트마다 자기 번호 대역(`010-00NN-NNNN`)을 쓰고 넣은 번호를 지울 것. 다른 스위트의 대상 번호를 넣으면 그 대상이 발송에서 빠진다.
- 실제 회차를 발송 잡으로 돌리는 테스트는 시각을 넘긴다(`prepareSmsBatchDispatch(batchId, { now })` · `addSmsBatchMessages(batchId, { gateway, now })` · `sendSmsBatch(batchId, { gateway, now })`) — 안 그러면 밤에 빨갛다. 오래 멈춘 묶음은 묶음의 시각 열을 되돌려 만든다(JS 시계만 돌리면 DB 가 찍은 시각과 어긋난다). 스위트의 `dispatchOps` 가 그 자리다.
- 게이트웨이는 `tests/helpers/in-memory-sms-gateway.ts`(호출 기록), 솔라피 HTTP 계약은 MSW(`msw/node`, `onUnhandledRequest: 'error'`) + `tests/fixtures/solapi/api-fixtures.ts` — **픽스처는 문서 기준이고 실측 전이다**(`.scratch/sms-channel/issues/23-live-solapi-trial.md`). 계정이 열려도 실측 전에는 운영에 env 넷을 넣지 않는다.
- 어휘(상태 · kind · 실패 분류 · 받은 방식 · 출처)를 늘리면 배열 · 스키마 `check()` · 새 마이그레이션 · `sms-vocabulary.test.ts` 의 `LATEST_CHECK_MIGRATION` 을 같이 고친다(루트 주의사항 1).
- 로컬에서 `pnpm inngest` 없이 보내면 회차가 「대기」에 머문다(발송 잡이 돌지 않는다).
- **실DB 전역 준비(`tests/realdb-global-setup.ts`)가 대표 발신번호 `0200000000` 을 넣는다** = in-memory 게이트웨이의 기본 ACTIVE 번호(`IN_MEMORY_DEFAULT_SENDER`). 없으면 모든 회차가 「쓸 번호 없음」으로 막힌다. 전사 한 줄이고 스위트는 병렬이라 **다른 값으로 바꾸지 말 것** — 「쓸 번호 없음」은 게이트웨이 목록에서 빼서 만든다. 로컬 개발 DB 에도 이 한 줄이 있어야 문자 화면을 눌러 볼 수 있다(팀 관리 화면에서 등록).

## 최근 문자 상태 · 문자 달 정산

2026-12-10, PRD `.scratch/sms-display-and-billing/PRD.md`, ADR-0048, 용어는 CONTEXT.md 「최근 문자 상태」·「문자 달 정산」.

- **최근 문자 상태** 식은 `lib/operations/contacts-filter-sql.server` 의 `latestSmsStatusExpr(order)` 하나다 — 가짜 회차를 뺀 가장 최근 한 통(단건 · 대체 포함), 대상의 발송 후보 번호(그 파티션의 문자 발송 순서)가 **모두** 수신거부면 `optout`. 조사 대상 목록 「문자」 열(`system.sms_status`)과 문자 위저드 「최근 문자」 칸 · 깔때기가 같이 쓴다. 어휘 · 정렬 순서는 계약 `smsLatestStatusValues`, 글자는 `lib/operations/filter-shared` 의 `SMS_LATEST_STATUS_LABEL`. 위저드 머리글 조건은 조사 대상 필터 해석 앞에서 떼어 낸다(`lib/sms/latest-status-filter`). 감수한 한계: 후보가 「거부 번호 + 없는 번호」로만 된 대상은 발송에서는 수신거부로 빠지지만 열은 최근 상태를 보인다(없는 번호 판정이 SQL 밖).
- **문자 두 화면의 표시 열**은 메일과 같은 `resolveMailDisplayColumns` 다 — 개인정보는 가린 값(`lib/crypto/contact-pii-repo` 의 `getPiiMasksForTargets`), 컨택원은 `contactAssignmentNameExpr`. 컬럼 설정 칸 이름은 「발송 표 표시」(저장 키 `showInMail` 그대로).
- **잠정 판정은 `services/charge-state.ts` 한 곳** — 과금 대상 묶음(가짜 아님 · 나간 문자 있음) · 잠정(과금 합 빔) · 과금 미정(잠정 중 14일 넘음). 점검(`closeOverdueSmsBatches`)과 달 정산이 같이 부른다. 나간 문자 없이 끝난(완료 · 접수 실패) 실제 회차는 그 트랜잭션에서 0원 확정한다(`confirmSmsCampaignZeroCostIfUnsent`, 옛 회차는 0185).
- **문자 달 정산** — 순수 `domain/sms-month-settlement.ts`(`summarizeSmsMonth` · 한국 시간 달 `smsMonthRange`), 읽기 `services/month-summary.ts`(`computeSmsMonthSummary` — 확정 달은 확정 표, 아니면 `computeLiveSmsMonth`), 쓰기 `services/settlements.ts` + procedure `sms.billing.confirm` · `cancel`(`superadmin`). 묶음은 `sent_at` 의 달, 금액은 묶음 과금 합(잠정 묶음은 나간 통수 × 회차 예상 단가 — 대체 회차는 부모 회차 단가), 팀은 메일과 공용인 `read-models/billing-team-source`. 확정: advisory `hashtext('sms-billing-settlement')` → 달 끝 · 잠정 0 · 과금 미정 0 을 **트랜잭션 안에서 다시 계산** → 세 표 INSERT(같은 달 활성 확정 하나 — 부분 유일). 취소: 같은 잠금 → 가장 최근 활성 확정만. 확정 표는 쓴 팀만 · 미배정은 한 줄. 화면은 `/billing/mail-cost?channel=sms`(`features/operations/mail-cost/sms-cost-tab.tsx`), 엑셀은 `GET /api/billing/sms-cost/export?month=YYYY-MM`(`services/month-workbook.ts` — 「그중 과금 실패」(3054)는 엑셀에만, 확정 뒤 지운 설문은 읽을 때 `deleted_at` 으로 「지운 설문」).
- **과금 미정이 생기면**(정상 흐름에선 없다 — 솔라피 이상 · 긴 장애 · 점검 정지) 화면이 아니라 일회성 스크립트로 채운다: 그룹을 다시 조회해 `confirmSmsBatchCost(batchId)` 를 다시 부르고, 그래도 금액이 없으면 솔라피 이용 내역의 금액을 `charged_amount` 에 넣고 회차 실제 비용을 묶음 합으로 다시 맞춘다.

## 표와 열 (`src/db/schema/sms.ts`)

메일 표를 같이 쓰지 않는다(ADR-0037) — 채널 무관 열은 메일과 같은 이름 · 같은 뜻이다. 어휘는 `shared/contracts/sms.ts`, CHECK 는 0182 · 0183(값을 늘리면 배열 · `check()` · 새 마이그레이션 셋을 같이). 규칙은 `src/server/sms/AGENTS.md`.

```
sms_templates              # 문자 템플릿 (0180)
├── id, surveyId, name, title, body, buttonLabel
├── variablesUsed (JSONB), deletedAt     # 늘 소프트 삭제 — 행을 지우는 경로는 없다
└── createdAt, updatedAt

sms_campaigns              # 문자 회차 (0182)
├── id, surveyId, smsTemplateId (ON DELETE SET NULL), runNumber, isTest
├── kind                   # bulk(단체 1~) | single(단건 1000001~) | fallback(대체 2000001~) — 번호는 메일 회차와 따로, 발번 함수 next_sms_campaign_run_number
├── parentCampaignId       # 대체 회차의 원래 회차 (부모마다 대체 회차 하나 — 부분 유일 인덱스)
├── clientRequestId        # 발송 요청의 식별자 (부분 유일) — 같은 요청이 다시 오면 새 회차를 만들지 않는다
├── titleSnapshot, bodySnapshot, buttonLabelSnapshot, senderNumberSnapshot, filterSnapshot  # 발송 시점 스냅샷 (테스트 회차도 템플릿 제목 그대로)
├── createdBy, fallbackEnabled (기본 켜짐)
├── simulated              # 가짜 발송 표식 — 만들 때 한 번 정해지고 바뀌지 않는다
├── status                 # queued|sending|completed|rejected(접수 실패)|cancelled, rejectReason
├── recipientCount, sentCount, deliveredCount, failedCount, skippedUnsubscribedCount,
│   deliveredRcsCount, deliveredLmsCount   # 전이가 상태가 실제로 바뀐 행에 한해 같은 트랜잭션에서 증감
├── estimatedCost, actualCost, costConfirmedAt   # 예상(발송 직전 인원 × 단가) · 실제(묶음 과금 합계) · 확정 전에는 「잠정」
├── startedAt, completedAt
└── createdAt, updatedAt  (UNIQUE surveyId+isTest+runNumber)

sms_send_batches           # 발송 묶음 = 솔라피 그룹 하나 (0182). 단체 · 단건 회차는 하나, 대체 회차는 대체 발송마다 하나
├── id, campaignId, solapiGroupId (UNIQUE)   # 그룹을 버리면 비워진다 — 아래
├── stage                  # created(만듦) → messages_added(메시지 넣음) → sent(발송함) | rejected(접수 실패), rejectReason
│                          #   메시지를 넣은 뒤 수신거부 · 보관기한 등에 걸린 수신자가 있으면 그 그룹은 보내지 않고 버린다 — 묶음이 「만듦」으로 되돌아가고 그룹 id 가 비워진 채 새 그룹으로 다시 돈다(`src/server/sms/AGENTS.md` 「발송」)
├── chargedAmount          # 솔라피가 준 과금 합계 — 비용 확정 때 적는다
└── sentAt, createdAt, updatedAt

sms_recipients             # 문자 수신자 — 한 통과 그 결과 (0182)
├── id, campaignId, batchId, contactTargetId (대상이 지워지면 NULL), sourceRecipientId (대체의 출처 수신자)
├── inviteTokenSnapshot
├── phoneCipher, phoneBlindIndex, phoneMask, phoneColumnKey   # 번호 평문 열은 없다. 보관기한이 지나면 스윕(0184)이 암호문 · 가린 표시를 '[개인정보 파기됨]', blind index 를 NULL 로 바꾼다
├── sentTitle, sentBody    # 보낸 글자 고정 (파기 뒤에도 남는다 — 암호화된 명단 값은 들어가지 않는다)
├── status                 # queued|sending|sent|delivered|failed|skipped_unsubscribed
├── solapiMessageId (UNIQUE), statusCode (솔라피 원본), failureCategory (dead_number|timeout|optout|platform|unknown), deliveryChannel (rcs|lms), errorReason
├── fallbackPendingAt      # 다음 순위 발송 처리 대기 — 없는 번호 전이와 같은 트랜잭션이 찍고 대체 발송 처리가 지운다
├── sentAt, deliveredAt, failedAt
└── createdAt, updatedAt  (UNIQUE campaignId+contactTargetId)

sms_optout_numbers         # 문자 수신거부 번호 — 전사 공통, 설문에 묶이지 않는다 (0183). 기한 없이 보관(스윕 대상 아님)
├── id, phoneBlindIndex (UNIQUE), phoneCipher, phoneMask
├── source                 # import(엑셀) | solapi_080(080 목록 가져오기) | send_result(발송 결과) — 처음 넣은 쪽이 남는다
└── registeredAt, registeredBy, createdAt

sms_settings               # 문자 설정 한 줄 (0187) — id 는 늘 true(CHECK). 행이 없으면 대표 발신번호 없음(실제 발송이 막힌다)
└── defaultSenderNumber (숫자 8~12, CHECK), updatedBy, updatedAt

sms_team_sender_numbers    # 팀 발신번호 (0187) — 팀마다 하나(teamId PK → teams CASCADE), 팀끼리 같은 번호 허용, 지우면 대표로
└── teamId, senderNumber (숫자 8~12, CHECK), updatedBy, updatedAt
```

## 용어별 배선

CONTEXT.md 「문자 발송」 절의 용어마다 붙어 있던 구현 사실이다(용어집은 뜻만 적는다 — `tests/repo/agent-docs-size.test.ts`). 날짜는 그 사실을 정한 날이다.

### 문자 발송

(2026-11-10): 첫 출시는 LMS 뿐이다 — RCS 는 브랜드 심사가 끝나면 env 하나(`SOLAPI_RCS_BRAND_ID`)로 켠다. 받은 방식은 처음부터 저장한다. **한 통의 모양**: 템플릿 본문(일반 명단 값 치환) + 빈 줄 + 「버튼 이름」 줄 + 「개인 링크」 줄 + 빈 줄 + 「무료수신거부 080-500-4233」 — 링크 줄과 수신거부 문구는 시스템이 붙이고 담당자가 지울 수 없다. 한도는 제목 40byte · 최종 본문 2,000byte(EUC-KR)이고, 명단 값을 넣은 뒤 넘는 대상은 잘라 보내지 않고 「길이 초과」로 뺀다. **지금 보낼 수 있는가**(발송 가능 판정)는 회차 만들기 · 사전 점검 · 단건 · 대체 발송이 같은 판정을 쓴다 — 위에서 먼저 걸린 것이 이유다:

| 조건                                            | 결과                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| 설문의 개인정보 보관기한이 지났다               | 막음 — 가짜 발송 · 대체 발송도 (대체 발송은 보류가 아니라 하지 않는다) |
| 연결 전 + 운영의 실제 조사 대상                 | 막음 「문자 발송이 설정되지 않았습니다」                               |
| 연결 전 + (운영의 테스트 모드 · 로컬 · staging) | 가짜 발송 — 아래 줄을 보지 않는다                                      |
| 밤 9시 ~ 아침 8시                               | 막음 「아침에 보내세요」. 대체 발송은 보류                             |
| 한도 · 잔액을 읽지 못함                         | 막음 「솔라피에 연결하지 못했습니다」. 대체 발송은 보류                |
| 인원 > 오늘 남은 한도                           | 막음 「오늘은 N건까지」. 대체 발송은 보류                              |
| 예상 비용 > 잔액                                | 막음 「N원이 더 필요합니다」. 대체 발송은 보류                         |

발송 잡도 번호를 서비스에 넘기기 직전에 보관기한과 야간을 다시 본다(회차를 만든 뒤 잡이 늦게 돌 수 있다) — 기한이 지났으면 수신자를 건너뛰고, 야간이면 아침으로 미룬다. 결과는 웹훅과 조회(발송 뒤 5분 · 1시간 · 24시간 · 73시간)로 들어오고, **받음 · 실패는 한 번 정해지면 웹훅으로 바뀌지 않으며 조회만 덮는다.** 실패 이유는 다섯 — 없는 번호 · 시간초과 · 수신거부 · 우리 쪽 문제 · 결과 미확인(73시간에도 결과가 없음).

### 문자 회차

(2026-11-10): 회차 하나는 **발송 묶음**(문자 서비스의 그룹 하나에 대응)으로 나간다 — 단체 · 단건 회차는 묶음 하나, 대체 회차는 대체 발송이 나갈 때마다 묶음 하나다. 서비스가 묶음을 통째로 받지 않으면(잔액 · 하루 한도) 회차는 **접수 실패**로 닫히고 수신자 전원이 「우리 쪽 문제」 실패가 된다 — 다음 순위로 넘기지 않고, 단체 회차는 「같은 대상으로 다시 보내기」로 새 회차를 만든다. 비용은 **잠정**(발송 직전 인원 × 단가)으로 보이다가 결과가 다 정해지면 서비스가 과금한 금액으로 확정된다. 테스트 회차도 제목을 쓴 그대로 보내 제목 한도는 40byte 다(머리 `[TEST]` 를 붙이지 않는다 — 2026-12-07). 단건 회차는 회차 목록에 나오지 않고 조사 대상 상세의 「문자 발송 현황」에 보인다.

발송 직전 확인 (2026-11-11): 발송 잡은 준비 · 메시지 넣기 · 발송 세 단계마다 같은 확인(조사 대상이 지워졌는가 · 문자 수신거부 번호인가 · 대체 회차인데 응답을 끝냈는가 · 개인정보 보관기한이 지났는가 · 야간인가)을 다시 거친다 — 단계 사이에서 실패해 다시 도는 잡은 끝난 단계를 건너뛰므로, 앞 단계의 확인만으로는 그사이 등록된 수신거부 번호나 지난 기한을 놓친다. 메시지를 문자 서비스의 그룹에 넣은 **뒤** 걸린 수신자가 있으면 그 그룹은 보내지 않고 버리고, 남은 수신자를 새 그룹으로 다시 보낸다(걸린 수신자는 건너뜀). 메시지를 넣은 채 멈춘 묶음은 복구 잡이 다시 올린다 — 이미 나갔으면 기록만 맞추고, 아직이면 확인을 거쳐 이어 보내고, 그룹이 사라졌거나 만든 지 하루가 넘었으면 접수 실패로 닫는다.

### 문자 수신자

(2026-11-10): 번호는 암호문 · blind index · 가린 표시(`010-****-5678`)로만 남고 평문 열이 없다 — 화면 · 기록 어디에도 번호 전체가 보이지 않는다(단건 창의 번호 고르기도 열 이름 + 가린 번호). 단건 문자는 대상 행을 쓰지 않으므로 「대상 정보 수정 현황」에 남지 않는다. 문자 기록은 `mail.send` 가 있는 주체에게만 내린다.

### 문자 발송 순서

(2026-11-10): 컬럼 설정(`contacts/columns`)의 「문자 발송 순서」 — 휴대폰 열이 둘 이상일 때만 칸이 나온다. 저장은 컬럼별 `smsOrder`(1부터)이고 파티션마다 스킴이 따로라 순서도 따로다. **순위를 준 열만 후보**이고, 어느 열에도 순위가 없으면 휴대폰 열 전부를 열 키 오름차순으로 본다(메일과 같은 폴백). 해석은 `lib/contacts/sms-mobile-order.ts` 의 `resolveSmsMobileOrder` 한 곳이고, 이 순서를 타는 자리(수신자 계획 · 사전 점검 · 마법사 표 · 단건 창 · 대체 발송 · 테스트 대상의 받는 휴대폰 열)는 전부 번호 판정 모듈(`lib/sms/send-number` · `server/read-models/sms-send-number`)을 거친다. 교체 업로드는 열 이름이 같은 휴대폰 열에 순서를 이어 붙인다(`carryOverSmsOrder`). **보낼 번호**는 순서대로 훑어 보낼 수 있는 첫 칸이고, 해석은 다섯 — 보냄 · 번호 없음 · 휴대폰 번호 아님 · 수신거부 번호 · 없는 번호뿐. 단체 발송은 컨택 결과가 수신거부이거나 부정적 결과인 대상을 뺀다(메일과 같은 두 축) — 단건은 빼지 않고 창이 경고만 한다.

### 다음 순위로 보내기

문자 (2026-11-10): 없는 번호로 확정되면 수신자에 처리 대기 표식이 서고, 원래 회차 아래 대체 회차(부모당 하나 — 문구 · 스위치 · 가짜 표식을 물려받는다)에 다음 순위 번호로 한 통이 들어간다. 다음 번호는 쓴 열의 다음 순위 열이고 사슬에서 이미 보낸 번호 · 같은 번호 · 수신거부 번호 · 없는 번호는 건너뛴다. **조회로 확인된 없는 번호에만 낸다** — 웹훅만으로 정해진 없는 번호는 표식만 남고, 조회가 같은 결과를 확인한 뒤에 나간다(웹훅은 위조될 수 있다). 응답을 끝냈거나 컨택 결과가 수신거부 · 부정적 결과인 대상에게는 내지 않는다. 시간초과 · 수신거부 · 우리 쪽 문제는 대체 발송을 일으키지 않는다. 발송 가능 판정에 막히면 이유에 따라 **보류**(야간 · 한도 · 잔액 · 조회 실패 · 연결 끊김 — 표식을 남겨 두고 8~21시 매시 도는 점검이 다시 본다)하거나 **하지 않는다**(보관기한 경과 — 표식을 지운다). 같은 점검이 큐에 오르지 못한 회차를 다시 올리고, 사흘 넘게 결과를 기다리는 묶음을 조회해 닫는다. 꺼진 회차는 회차 상세에 「다음 순위로 보내기 꺼짐」이 보인다(메일 · 문자 둘 다).

### 가짜 발송

(2026-11-10): 표식은 회차를 만들 때 한 번 정해지고 바뀌지 않는다 — 나중에 서비스가 연결돼도 가짜 회차는 실제로 나가지 않는다. 결과는 번호 끝자리로 정한다(2 → RCS 로 받음 · 3 → 없는 번호 · 4 → 시간초과 · 그 밖 → LMS 로 받음) — 없는 번호 · 대체 발송까지 눌러 볼 수 있다. 연결 전 운영에서는 문자 탭 머리에 「솔라피 연결 전 — 테스트 모드에서 가짜 발송만 됩니다」가 보인다. 야간 · 한도 · 잔액의 막힘 화면은 연습 값(env `SMS_FAKE_*`, 연결된 서버 · 운영에서는 무시)으로 가짜 발송에서도 눌러 볼 수 있다. 로컬에서는 `pnpm inngest` 가 떠 있어야 회차가 「대기」에서 넘어간다.

### 문자 수신거부 번호

(2026-11-10): 모이는 길은 셋 — 엑셀 들여오기(`/sms-optout`, 여러 번 올려도 겹치지 않는다) · 문자 서비스의 080 거부 목록 가져오기(하루 한 번 새벽) · 발송 결과(080 거부 · 스팸 신고 차단 · 발신 차단 목록 — 즉시). 대조는 번호 평문이 아니라 명단과 같은 blind index 로 한다. 가져오기는 넣기만 하고, 거두는 것은 관리자 페이지의 지우기뿐이다(지워도 서비스의 080 목록에 남아 있으면 서비스가 계속 거른다). 회차를 만든 뒤 수신거부 번호가 된 수신자는 발송 직전 재확인이 건너뛴다. 설문의 개인정보 보관기한과 무관하게 **기한 없이** 보관한다. 컨택 결과코드의 「수신거부」(전화로 밝힌 거부 — 조사 대상 단위)는 이것과 다른 축이고 단체 메일 · 단체 문자 양쪽에서 대상을 뺀다.
