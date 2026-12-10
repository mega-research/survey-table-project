# 앱 라우트 — src/app

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 읽는다.
> 공통 규칙(주의사항·코드 컨벤션·CI 게이트)은 루트 `AGENTS.md` 에, 마이그레이션 번호는 `supabase/AGENTS.md` 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

## 디렉터리 구조

```
src/
├── app/                        # Next.js App Router
│   ├── (internal)/             # 내부 직원 콘솔 — **라우트 그룹이라 괄호는 주소에 없다**
│   │   │                       # `/surveys`·`/users`·… 가 곧 루트다(옛 `/admin` 접두 제거).
│   │   │                       # 그래서 1차 게이트가 접두 하나가 아니라 **루트 목록**을 본다 —
│   │   │                       # 어휘는 `lib/auth/protected-paths`, 완전성은
│   │   │                       # `tests/repo/proxy-matcher-coverage.test.ts` 가 디렉터리에서 확인
│   │   ├── surveys/
│   │   │   ├── create/         # 설문 생성
│   │   │   ├── (list)/         # 설문 목록 — 라우트 그룹, 자기 로딩 경계
│   │   │   └── (survey)/[id]/  # 설문 하나 — 라우트 그룹의 로딩 경계가 [id] 관문 위에 있다(아래 문단)
│   │   │       ├── edit/       # 설문 편집
│   │   │       ├── preview/    # 빌더 미리보기
│   │   │       ├── analytics/  # 설문별 분석
│   │   │       └── operations/ # 운영 콘솔 (아래 라우트 섹션 참조)
│   │   ├── billing/mail-cost/  # 발송 비용 정산(메일 · 문자 탭)
│   │   ├── file-cleanup/       # R2 유예 삭제 큐 관리
│   │   ├── sms-optout/         # 문자 수신거부 번호 — 전사 공통 목록
│   │   ├── login/              # 로그인
│   │   └── profile/            # 프로필
│   ├── api/                    # API 라우트 (아래 "API 엔드포인트" 참조)
│   ├── _operations/            # **두 라우트 트리가 공유하는 페이지 본문** (ADR-0026) — profiles-screen 은 클라이언트 링크도 쓴다(ADR-0047)
│   │                           # overview-screen·report-screen·contact-detail-screen·profiles-screen(+ 주소 해석 profiles-query — 화면·클라이언트 엑셀 공용)
│   │                           # ·response-edit-screen(+ 클라이언트 admin-response-editor) — 조립이
│   │                           # 여러 서버 도메인을 가로질러 읽어(operations+quota+mail+read-models)
│   │                           # 도메인도 UI 도 소유할 수 없다. `_` 접두라 라우팅에서 제외된다
│   │                           # (선례: api/.../export/raw-export-load.ts). 조사 대상 목록은 조립이
│   │                           # read-model 하나로 닫혀 features 로 올라갔다 — 여기 오는 기준은
│   │                           # 「가로질러 읽는가」다
│   ├── _client-console/        # **두 입구가 공유하는 클라이언트 열람 본문** (ADR-0029) — overview·report·contacts
│   │                           # ·quota·preview-screen. 게스트 계정 입구(`/guest/surveys/[surveyId]`)와 클라이언트
│   │                           # 링크 입구(`/client/[token]`)의 page 는 관문과 주소 접두만 준다. **세션을 읽지 않는다** —
│   │                           # 받는 것은 설문 id 뿐이고 파티션은 실데이터 상수다(계정 없는 링크 세션에서도 돈다)
│   ├── _link-entry/            # 두 링크 입구(client·fw)가 함께 쓰는 **직원 바로가기** 조각 — 그 설문의 현황을 볼 수 있는 직원이
│   │                           # 로그인한 채 열면 「담당자 계정 - 현황페이지로 가기」(내부 운영 콘솔로, 링크 세션은 안 만든다).
│   │                           # 그릴지는 서버 `loadStaffConsoleShortcut`(server/page-survey-access) 가 정한다
│   ├── client/[token]/         # 클라이언트 링크 (ADR-0029) — 고객사가 계정 없이 그 설문의 현황을 본다
│   │   ├── page.tsx            # 비밀번호 화면 + 닫힘 안내 (가드 없음). 외주 입구처럼 조사 이름을 보인다(2026-12-02) — 접속된
│   │   │                       # 세션은 허용된 첫 탭(없으면 미리보기)으로 보낸다. 「탭 없는 주소」가 곧 이 화면이다
│   │   └── (console)/          # 셸(화면 머리·탭·나가기) + overview·report·contacts·quota·responses(·[responseId]·export)·preview. 라우트 그룹인
│   │                           # 이유는 입구 화면에 셸이 서면 비밀번호 전에 조사 이름이 그려지기 때문이다.
│   │                           # QueryProvider 는 레이아웃이 아니라 응답 내역 페이지만 연다(헤더 깔때기 값 목록 — RPC 가 아니라 Route Handler)
│   │                           # **얼굴은 운영 콘솔과 한 벌이다** — 화면 머리는 `OperationsPageHeader`(internalShell=false:
│   │                           # 새로고침·설문 보기·나가기 셋), 탭 줄은 같은 모양의 `GuestTabStrip`(판정만 탭 화이트리스트).
│   │                           # 설문 미리보기는 탭이 아니라 「설문 보기」가 연다. 기간·진행 상태는 탭 줄 오른쪽 한 줄.
│   │                           # 쿼터 현황 탭은 칩이 켜져 있어도 쿼터가 있는 설문에서만 선다(탭 줄만 감춘다 — 관문은 그대로)
│   ├── fw/[token]/             # 외주 실사 링크 콘솔 (ADR-0026) — 계정이 아니라 **링크**가 연다
│   │   ├── page.tsx            # 비밀번호 화면 + 닫힘 안내 (가드 없음 — 세션을 만드는 자리)
│   │   ├── preview/            # 설문 보기 — 콘솔 셸 밖의 열람 전용 화면(내부 /surveys/[id]/preview 의 짝)
│   │   └── operations/         # 깎인 헤더·탭 + contacts·contacts/[contactId]·overview·report·quota(읽기 전용 현황판)
│   │                           # ·profiles·profiles/[responseId]/edit (ADR-0027). 레이아웃이 QueryProvider 를 연다
│   ├── survey/[id]/            # 공개 설문 응답 페이지 (?invite=<uuid>)
│   ├── i/[code]/               # 짧은 초대 링크 (inviteCode → 응답 페이지)
│   ├── preview/[token]/        # 토큰 미리보기 (previewToken)
│   ├── analytics/              # 분석 대시보드
│   └── unsubscribe/            # 메일 수신거부 (+ /restored)
│
```

**내부 화면은 로딩 경계 아래에 둔다** — 동적 렌더라 가까운 `loading.tsx` 가 없으면 Next 가 미리 받지 않고 링크가 서버 렌더 끝까지 멈춘다.
새 화면 폴더는 자기 경계를 두거나 위 경계 아래에 들어가야 한다(`tests/repo/internal-loading-boundaries`, 제외는 사유와 함께).
설문 하나의 화면은 `surveys/(survey)/loading.tsx` 가 주소로 뼈대를 고른다(편집기·콘솔 표/현황·그 밖 — Next 16 은 미리 받은 경계로 이동을 확정할 때 이미 새 주소다).
이 경계가 `[id]` **위**(라우트 그룹)에 있어야 한다 — 미리 받기는 새 하위 트리를 첫 경계까지 렌더하므로, 아래에서야 나오면 목록에 보이는 카드마다
`[id]` 관문과 운영 레이아웃의 조회가 돈다(같은 테스트가 막는다). `surveys/loading.tsx` 는 그 밖(설문 생성)의 경계다.
목록은 `(list)` 라우트 그룹의 자기 경계, 콘솔 탭은 `operations/loading.tsx`(본문만 — 머리·탭은 레이아웃이라 남는다)·조사 대상·응답 내역은 표 모양.

---

## API 엔드포인트

```
POST   /api/rpc/[[...rest]]                    # oRPC 핸들러 — 전체 query/mutation (메인 경로)
*      /api/v1/[[...rest]]                     # OpenAPI 핸들러 (ENABLE_PUBLIC_API 게이트, 기본 비활성)
POST   /api/upload/image                       # 이미지 업로드 (multipart, 내부 전용, 삭제는 media.deleteImages RPC)
POST   /api/upload/avatar                      # 아바타 업로드 (세 계정 유형 공통, 정사각 WebP 로 깎아 저장)
POST   /api/upload/mail-attachment             # 메일 첨부 업로드 (삭제는 media.* RPC)
POST   /api/upload/notice-attachment           # 공지 첨부 업로드 (삭제는 media.* RPC)
POST   /api/upload/survey-document             # 조사표 PDF 업로드 (tmp 로 받고 쪽 수 판독, promote 는 attach RPC)
GET    /api/surveys/[surveyId]/export          # SPSS(.sav)/엑셀 export (인증 + export.download 관문, 파일 스트림). raw/raw-split 은 `includeNonRespondents=1` 로 미응답 조사 대상 행 포함 (sav/sps 는 무시, 꺼도 컨택결과코드 1 은 포함). `includePriorAnswers=1` 은 이번 회차에 키가 없는 문항을 이월 응답으로 채운다 — 숨은 문항 strip 뒤에 병합하고 조건 판정은 하지 않되, 「이월값 불러오기」를 끈 문항(`priorAnswerDisabled`)은 현재 빌더 설정 기준으로 비워 둔다. 조사 대상 명단 열은 파라미터 없이 응답 내역 컬럼 설정(`profileColumns`)의 표시 attrs·pii 열을 항상 붙인다 (pii 열이 있으면 PII 평문 → no-store). — Raw 행 조립은 라우트 폴더 로컬 raw-export-load.ts (contacts·operations 를 함께 읽어 한 도메인에 못 둔다. 순수 조각은 lib/analytics/raw-export-rows.ts)
GET    /api/surveys/[surveyId]/export/split-preview  # 분할 export 미리보기 (basis 없으면 `hasContacts` — 다이얼로그가 Raw Data 옵션 영역을 그릴지 판단. basis + `includeNonRespondents=1` 이면 `totalRows`·`nonRespondentRows` 를 더해 반환). 변수 수 · 「분할 불가」는 실제 분할 워크북과 같은 행(`includeNonRespondents`·`includePriorAnswers` 반영)으로 안 쓴 벌 · 열을 빼고 센다 — 행 반복 · 「안 쓰면 뺀다」가 없는 설문은 행을 읽지 않는다
GET    /api/surveys/[surveyId]/contacts/export # 조사 대상 목록 엑셀 다운로드 (contacts.export — 외주 링크 짝은 /fw/[token]/operations/contacts/export, 본문 buildContactsExportFile 공유)
GET    /api/surveys/[surveyId]/demand-summary  # 문항 수요 집계표 엑셀 (화면의 정렬·필터를 쿼리로 받음)
GET    /api/billing/mail-cost/export           # 메일 비용 정산 엑셀 `?cycle=<cycleKey>` (내부 계정 — 아니면 404, 확정 주기는 스냅샷, no-store)
GET    /api/billing/sms-cost/export            # 문자 비용 정산 엑셀 `?month=YYYY-MM` (내부 계정 — 아니면 403, 보낸 달 목록 밖은 404, 확정 달은 고정 숫자, no-store)
POST   /api/response/segment                   # 구간 응답 저장 (sendBeacon — REST 유지)
POST   /api/response/draft                     # 이탈 시점 임시 저장 (sendBeacon — REST 유지)
*      /api/inngest                            # Inngest 핸들러
POST   /api/webhooks/resend                    # Resend webhook (svix 검증) — 상태 알림은 수신자 전이, `email.clicked` 는 링크 클릭 기록, `email.received` 는 회신 전달(`src/server/mail/AGENTS.md`)
POST   /api/webhooks/solapi                    # 솔라피 문자 결과 webhook (secret 헤더 검증 — 맞으면 200 을 먼저 주고 반영은 응답 뒤, 짝이 안 맞는 결과도 200 으로 받고 버린다)
GET    /api/legacy-guest-link/[surveyId]/[[...rest]]  # 옛 게스트 주소 다리 — 옛 운영 콘솔 주소를 직원은 내부 콘솔로, 옛 게스트는 외주 링크(/fw/<token>)로(외주 링크가 발급된 적 없는 설문은 클라이언트 링크 /client/<token>) — 외주 링크가 여럿이면 브라우저 세션 또는 비밀번호 화면(/fw/legacy/<surveyId>)이 고른다 (307, 전환기 장치)
*      /api/auth/[...all]                      # Better Auth 핸들러 (민감 POST 경로는 auth-sensitive IP rate limit 선적용)
```

---

## 운영 콘솔 라우트

```
/surveys/[id]/operations/
├── (탭 없는 주소)                # 응답 현황으로 리다이렉트 — 없으면 404 다(옛 /admin 북마크가 접두를 걷고 닿는 자리)
├── overview                      # 응답 현황 (slice 1)
├── profiles                      # 응답 내역 (slice 2)
│   ├── [responseId]/edit         # 응답 상세/수정
│   └── columns                   # 응답 내역 컬럼 픽커
├── contacts                      # 조사 대상 = 컨택리스트 (slice 3)
│   ├── [contactId]               # 컨택 상세 (메일 · 문자 발송 현황 카드와 단건 발송 창 — 문자 쪽은 mail.send 가 있을 때만 읽고 내린다)
│   ├── columns                   # 컬럼 스킴 편집 (메일 발송 주소 순서 · 문자 발송 순서 — 각각 이메일 · 휴대폰 열이 둘 이상일 때만)
│   ├── new                       # 컨택 수동 추가
│   ├── result-codes              # 결과코드 설정
│   ├── assignments               # 컨택원 관리 → [assignmentId] 컨택원 수정(교체 적용) — 내부 계정·contacts.manage 전용, src/server/contacts/AGENTS.md 「컨택원 배정」
│   ├── shares                    # 외주 담당 범위 → [linkId] 링크 하나의 범위 수정(겹침 처리 선택·범위 없애기) — 내부 계정·survey.manageAccess 전용,
│   │                             # 실데이터 고정. 컨택원과 다른 층이다 — src/server/contacts/AGENTS.md 「외주 담당 범위」
│   ├── prior-answers             # 이월 응답 임포트 (추적조사) — src/server/contacts/AGENTS.md 참조
│   ├── upload                    # 업로드 이력
│   └── upload/new                # 엑셀 업로드 마법사
├── report                        # 전시회/그룹별 진척률 리포트 (slice 4)
│   └── columns                   # 리포트 컬럼 픽커
├── quota                         # 쿼터 플랜 + 실시간 달성 현황
├── scale-mean                    # 척도 평균 — 「문항 선택」으로 고른 문항의 완료 응답 평균·응답수 (내부 콘솔만, 「실사 현황」 드롭다운 세 번째)
├── demand                        # 문항 수요 집계 (조사표가 붙은 설문에서만 탭이 나온다)
├── mail/                         # 메일 캠페인
│   ├── templates                 # 템플릿 목록 → new, [mid]/edit
│   └── campaigns                 # 캠페인 목록 → new, [cid]
└── sms/                          # 문자 발송 — 메일 탭의 칸을 함께 쓴다(보기 mail.view · 쓰기 mail.send, 페이지마다 관문). layout.tsx 는 연결 전 안내만. `src/server/sms/AGENTS.md`
    ├── templates                 # 문자 템플릿 목록 → new, [tid]/edit
    └── campaigns                 # 문자 회차 목록(단체) → new(단체 발송 마법사), [cid](수신자별 결과 · 대체 회차 사슬)

/surveys?group=<groupId>    # 그룹 화면 — 어느 단계의 그룹이든 같은 주소. 브레드크럼(뿌리 → 지금 그룹) + 제목·하위 포함 건수
                            # + 「그룹 관리 · 새 하위 그룹(1·2단계만) · 설문 담기」 + 하위 그룹 폴더 줄 + 직접 담긴 설문 카드.
                            # 검색어를 넣으면 그 그룹 아래 전체에서 찾는다. 협업 그룹 화면은 읽기 전용이고 폴더 줄이 없다
/users                      # 사용자 관리 (슈퍼어드민 전용 — 유형·상태 필터 + 계정 직접 생성 + 행 케밥의 상태 전이·비밀번호 재설정)
                                  # 만들 수 있는 유형은 **내부 하나**다 — 실사·게스트는 설문별 링크로 바뀌어 발급 입구를 닫았고
                                  # 「실사 업체」 탭도 걷었다(ADR-0029). 목록의 유형 필터와 기존 계정의 상태 전이·재설정은 그대로다
/teams                      # 팀 관리 (슈퍼어드민 전용 — 메가리서치 카드 + 팀 카드 + 새 팀)
/teams/[teamId]             # 팀 상세 (슈퍼어드민 + 그 팀 소속 — 멤버 표·직책 인라인·역할·제외·팀원 추가)
/reassignment               # 재배치 센터 (슈퍼어드민 전용 — 미배치 사용자 / 배치 대기 설문 두 탭 + 일괄 배치 바)
/reassignment/surveys/[surveyId]  # 단건 설문 재배치 (새 소유자·목적지 팀·공개 범위 원자 확정)
/profile                    # 내 프로필 — **세 계정 유형 공통**. 내부 콘솔 트리에 있지만 내부 전용이 아니다(ACCOUNT_PAGES)
/billing/mail-cost          # 발송 비용 정산 — 탭 둘. 문자 탭 `?channel=sms`(달별 팀 사용량 · 확정 · 엑셀, `src/server/sms/AGENTS.md`). 메일 탭은 주기마다 팀별 정산 표·정산 확정·엑셀, 「팀 몫」 창. 보기는 내부 계정, 쓰기는 슈퍼어드민 (`src/server/mail/AGENTS.md` 「메일 비용 팀별 정산」)
/file-cleanup               # R2 유예 삭제 큐 (대기/이력/취소)
/sms-optout                 # 문자 수신거부 번호 — 전사 공통 목록 · 엑셀 들여오기 · 지우기 (내부 계정)

/guest                            # 게스트 홈 — 부여 설문 카드 (티켓 22, .pen FLOW 5-2)
/guest/surveys/[surveyId]         # 탭 없는 주소 — 첫 화면으로 리다이렉트(허용 탭 없으면 미리보기)
/guest/surveys/[surveyId]/preview   # 설문지 미리보기 — 화이트리스트 밖(부여됐으면 언제나)
/guest/surveys/[surveyId]/overview  # 응답 현황  · report 진척 보고 · contacts 조사 대상(마스킹) · quota 쿼터 현황
                                  # 넷은 전부 탭 화이트리스트가 연다 (.pen FLOW 5-3)
/client/[token]                   # 클라이언트 링크의 입구 — 비밀번호 화면 + 닫힘 안내 (ADR-0029). 가드가 없는 것이 정의다.
                                  # 조사 이름을 보인다(외주 입구와 같다, 2026-12-02 ADR-0029 덧붙임). 닫힘은 링크 종료·설문 종료·삭제·배치 대기 —
                                  # **설문 중단은 닫힘이 아니다.** 접속된 세션은 허용된 첫 탭(없으면 미리보기)으로 보낸다
/client/[token]/overview          # 응답 현황 · report 진척 보고 · contacts 조사 대상(마스킹) · quota 쿼터 현황 —
                                  # 연구원이 켠 탭만 열린다. 게스트 콘솔과 **같은 본문**(app/_client-console)
/client/[token]/preview           # 설문지 미리보기 — 「설문 보기」 칩이 연다
/client/[token]/responses         # 응답 내역 — 「응답 내역」 칩. **직원 응답 내역과 같은 본문**(profiles-screen, ADR-0047): 직원 컬럼 설정 그대로(개인정보 열 포함)
                                  # · 검색·조건·헤더 필터·정렬 같음 · 관리 칸 없음. 행의 응답 id·조사 대상 id 는 불투명 값으로 바꿔 나간다
                                  # (projectProfilesForClientLink). 딸린 칩 둘이 아래 둘을 연다(부모 AND, isClientLinkTabOpen)
/client/[token]/responses/attr-values  # 헤더 깔때기의 명단 열 값 목록(Route Handler, ?key=) — 쿠키가 /api/rpc 에 안 실려 RPC 대신 이것.
                                  # 직원 RPC 보다 좁다: 응답 내역에 보이는 명단 열만, 응답이 있는 대상의 값만(respondedOnly). 401·404·403
/client/[token]/responses/[responseId]  # 응답 조회 — 「응답 조회」 칩. 주소 값은 응답 id 가 아니라 링크에 묶인 조회 키. 응답 수정 본문을 readOnly·externalViewer 로
/client/[token]/responses/export  # 응답 내역 엑셀(Route Handler) — 「엑셀 다운로드」 칩. 화면의 열·조건 그대로(resolveProfilesQuery → loadResponseListTable), no-store
                                  # 관문은 assertClientLinkPageAccess(token, tab?) — 접속 전·닫힘은 입구로, 탭 밖은 notFound
/fw/[token]                       # 외주 실사 링크의 입구 — 비밀번호 화면 + 닫힘 안내 (ADR-0026)
                                  # 가드가 **없는 것이 정의**다(세션을 만드는 자리). 없는 토큰과 틀린
                                  # 비밀번호가 같은 화면이고, 닫힘(중단·종료·삭제·배치 대기)만 갈라 말한다
/fw/[token]/preview               # 설문 보기 — 배포 스냅샷을 열람 전용으로(응답이 남지 않는다). 콘솔 헤더의 「설문 보기」가 연다.
                                  # 미리보기 링크 복사는 없다 — previewToken 주소는 링크를 닫아도 열리는 pub 경로다
/fw/[token]/operations            # 탭 없는 주소 — 조사 대상으로 리다이렉트
/fw/[token]/operations/contacts   # 조사 대상 목록 — **내부 콘솔과 같은 화면 정의**(ContactsListView)
                                  # 이월 임포트·컬럼 설정은 그려지지 않고, 다운로드는 링크 전용 주소 contacts/export(Route
                                  # Handler, contacts.export — 자기 담당 범위·보이는 열·실데이터, 2026-12-03)
                                  # 메일 열은 열·필터 후보·정렬 셋이 로더에서 함께 닫힌다
/fw/[token]/operations/contacts/new  # 조사 대상 한 명 추가(contacts.append) — 내부 추가 화면과 같은 본문, 컬럼 설정에 있는 열만 저장
/fw/[token]/operations/contacts/upload/new  # 엑셀 업로드 — 같은 마법사를 appendOnly 로(교체·병합 없음, 없는 열은 「저장 안 됨」)
                                  # 넣은 대상은 added_by_link_id 로 남고 나눈 링크면 자기 범위에 든다(0178)
/fw/[token]/operations/contacts/[contactId]  # 단건 상세 — 연락처 복호 평문 + 회차·메모(저장 버튼이 다르다)
                                  # + 응답 수정 진입·편집 이력(연구원 이메일은 걷는다)·단건 메일·그 사람의 발송 이력 (ADR-0027)
                                  # + 이 대상의 정보 수정(명단 값·개인정보 열 — contacts.editInfo, 2026-12-02, 「외주」로 기록)
                                  # 삭제·컬럼 표시 토글·컨택원·응답 초기화·재응답 허용은 없고, 그리지 않는 것은 읽지도 않는다
/fw/[token]/operations/profiles   # 응답 내역 — 내부 콘솔과 같은 본문(profiles-screen). 삭제·복원·초기화·휴지통 보기·
                                  # 컬럼 설정은 없다 · [responseId]/edit 응답 수정 (ADR-0027). 브라우저 ID·기기 사양 열도 컬럼 설정대로 보인다(ADR-0047)
/fw/[token]/operations/overview   # 응답 현황 · report 진척 보고 — 운영 위젯을 그대로 쓰되 숫자는 그 링크의 **담당 범위 대상** 기준이다
                                  # (나누지 않은 링크는 설문 전체 — 연구원과 같은 숫자). 응답 현황의 쿼터 조각은 아래 투영과 같다
/fw/[token]/operations/quota      # 쿼터 현황 — **읽기 전용 현황판 하나**(2026-10-12). 플랜 편집은 없다(`survey.edit` 축).
                                  # 나눈 링크는 셀마다 **내 달성 수 + 설문 전체 기준 마감 여부**만 싣는다(전체 목표·달성은 RSC payload 에도
                                  # 없다), 나누지 않은 링크는 전체 현황이다 — 갈래는 getQuotaViewForShare 하나. 관문은 operations.view —
                                  # 새 capability 를 세우지 않았다(링크의 여섯 칸 그대로). 탭 이름은 「쿼터 현황」이고
                                  # **쿼터가 없는 설문에서는 탭이 서지 않는다**(`hasQuotaPlan` — 현황 화면의 빈 상태와 같은 술어)
                                  # 관문은 assertFieldworkLinkPageAccess 이고 leaf 마다 자기 capability 를 준다
                                  # 조사 대상·상세·응답 내역·수정·현황·쿼터는 전부 담당 범위로 거른다(나눈 링크는 0명도 0명)
/fw/legacy/[surveyId]             # 옛 주소 다리의 비밀번호 화면 — 외주 링크가 여럿인 설문에서 이 브라우저의 세션으로 링크를
                                  # 못 고를 때(fieldwork-multi-company 티켓 10). 맞는 비밀번호의 링크 세션을 심고 그 콘솔로 보낸다.
                                  # 업체 목록·이름표·조사 이름을 그리지 않는다. 판정은 src/lib/auth/AGENTS.md 「게이트는 2단이다」

/fieldwork                        # 실사 홈 — 초대 설문 목록 (.pen FLOW 10-1, 티켓 25)
                                  # 실사원은 초대 설문만, 실사 팀장은 「업체 전체」 세그먼트로 소속원 초대까지
/fieldwork/surveys/[surveyId]     # 탭 없는 주소 — 조사 대상으로 리다이렉트
/fieldwork/surveys/[surveyId]/contacts   # 조사 대상 — 원본 전체(복호 PII)·결과 기록·메모 (티켓 26, .pen 10-2)
/fieldwork/surveys/[surveyId]/overview   # 응답 현황 — 운영 위젯 그대로
                                  # 탭은 **고정**이다(게스트의 화이트리스트 축이 없다). 관문은
                                  # assertFieldworkSurveyPageAccess 이고 leaf 마다 자기 capability 를 준다
```

응답 페이지 진입 경로: `/survey/[id]?invite=<uuid>` 또는 짧은 링크 `/i/<inviteCode>`. 외주 대행도 같은 주소이고 표시가 없다 — 옛 `&fw=1` 힌트는 대행 배너와 함께 걷었다(ADR-0026). 귀속·담당 범위 밖 거부는 서버가 세션 쿠키로 판정한다(`server/fieldwork-proxy`). invite 해석 → contact_targets lookup → survey_responses.contactTargetId 매칭. 토큰 무효 시 안내 화면 + 익명 응답 폴백. **수신거부(unsubscribed_at)·부정 결과코드는 초대 링크 응답을 막지 않는다** (2026-09-01 결정 — 수신거부는 메일 채널 해지일 뿐; 단체 메일 제외·모수 제외는 각자 경로가 담당). 살아 있는 완료 응답이 있는 토큰만 `token_already_used` 로 차단 — 대상의 완료 응답이 전부 휴지통에 있으면 완료 표식(respondedAt)이 남아 있어도 새 응답으로 다시 시작한다(`server/survey-response/domain/duplicate` 의 `isInviteSpent`, 12/04). surveyId가 UUID인 경우 private_token fallback 필요. 빌더 미리보기는 `/preview/<previewToken>`. 내부 「설문 보기」(`/surveys/[id]/preview`, 저장본)는 그 파티션(콘솔과 같은 `loadOperationsDataScope`)에서 resid 가 가장 작은 조사 대상의 명단 값·이월 응답으로 연다(`server/contacts/services/preview-contact` — 개인정보 열은 설문이 읽는 열만, 2026-11-04). 외부 공유용 `/preview/<token>`(배포본)도 같은 규칙으로 첫 번째 조사 대상의 값을 싣는다 — 링크를 받은 사람이 그 대상의 명단 값을 보게 되는 것을 알고 고른 결정이다(2026-11-04). 로그인 없는 방문자는 실데이터 파티션이다. 빌더(설문 편집) 미리보기는 `surveyBuilder.testSample` 이 같은 첫 대상의 명단 값·이월 응답을 싣고, 이월 값은 `survey-builder/lib/preview-prior-seeds` 가 응답 화면과 같은 규칙으로 테스트 응답에 깐다. 대상 id 로 이월 응답을 읽는 함수는 `server/read-models/contact-prior-answers`(빌더가 contacts 서비스를 부를 수 없어 읽기 경계를 read-model 이 소유한다).

> 운영 집계·파티션은 `src/server/operations/AGENTS.md`, 메일 발송 주소·대체 발송은 `src/server/mail/AGENTS.md`, 컨택원 배정·조사 대상 필터 해석·ID 목록 검색은 `src/server/contacts/AGENTS.md`, 필터 바 구조는 `src/features/operations/AGENTS.md` 에 있다.

---

## 외주 링크 콘솔이 와이어프레임과 다르게 간 곳

ADR-0026 머리말이 「CONTEXT.md 「외주 실사 링크」 절의 구현 상태」로 넘기던 근거다(CONTEXT.md 를 용어집으로 줄이면서 여기로 옮겼다). **외주 링크 콘솔은 와이어프레임(`pencil/팀_워크스페이스_와이어프레임_v2.pen` FLOW 10·11)과 두 곳에서 다르게 갔다 — 그림에 맞춰 「고치지」 말 것.**

1. 10-4 의 **평문 조사 대상 목록** → 운영 콘솔과 같은 **마스킹 목록**을 쓴다. 그 그림은 옛 실사 콘솔(`read-models/fieldwork-contacts`)의 잔재이고 같은 파일의 11-2(사내 실사, 마스킹)와 어긋나 있었다 — 통화 동선이 어차피 단건 상세를 지나므로(거기서 복호 평문을 본다) 목록 마스킹이 추가 비용을 만들지 않는다.
2. 10-2 의 토큰 예시 `7Kq2xVb9`(8자) → **16자 이상**. 그림은 자리 표시이고 길이는 추측 저항이 정한다.
