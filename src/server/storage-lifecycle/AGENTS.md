# R2 파일 수명주기

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 읽는다.
> 공통 규칙(주의사항·코드 컨벤션·CI 게이트)은 루트 `AGENTS.md` 에, 마이그레이션 번호는 `supabase/AGENTS.md` 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

## R2 파일 수명주기

R2 영구 객체 삭제의 유일한 경로는 유예 삭제 큐다 (`server/storage-lifecycle/`).

- `r2_deletion_candidates` — 등록 후 7일 유예, cron 집행자가 장부·전역 참조를 재확인한 키만 삭제.
- `r2_sent_keys` — 발송된 메일 콘텐츠에서 추출한 키의 append-only 장부. **장부에 오른 키는 참조 유무와 무관하게 영구 보존** (수신함 참조는 DB로 복원 불가).
- `r2_key_refs` — 참조 인덱스. 유지가 아니라 **재생성** 구조(불변 소스는 삽입 시 1회, 가변 소스는 주기 전량 재추출)이며 집행 판정에서 삭제 권한이 없는 사전 필터다.

- **설문 삭제가 등록하는 후보는 사실상 전부 '보존됨' 으로 닫힌다**(티켓 17). soft delete 라
  소멸하는 행이 없어 참조 재확인이 언제나 히트하기 때문이다. 등록 자체는 관행으로 남겼으므로
  `/file-cleanup` 대기 큐에 「지워지지 않을 후보」가 쌓이는 것이 정상이다 — 큐의 길이를
  「지워질 파일 수」로 읽지 말 것.
- **참조 표면(`REFERENCE_SURFACE`)의 `surveys`·`questions` 에는 deletedAt 술어를 달지 말 것**
  (티켓 17). 설문 삭제가 soft delete 라 그 행들은 살아남고, 살아남은 행이 키의 참조를 계속
  주장하는 것이 「설문을 지워도 R2 파일은 지우지 않는다」를 지탱한다. 바로 옆
  `mail_templates` 가 반대 선례(soft delete 된 템플릿은 참조 자격을 잃는다 — 의도된 정책)라
  일관성을 이유로 같은 줄을 달기 쉬운데, 달면 삭제 7일 뒤 집행자가 파일을 지우고 그 뒤의
  복구는 이미지·첨부가 빠진 설문을 되살린다. `reference-surface.test.ts` 가 못 박는다.

관리 UI는 `/file-cleanup`. 결정 배경은 `docs/adr/0015-r2-deferred-deletion-and-sent-ledger.md`.

> **JS 로 R2 객체를 읽는 표면은 버킷 CORS 가 필요하다.** 기존 사용처는 전부 `<img>`·메일 HTML 이라
> CORS 없이 동작했고, 그래서 버킷에 정책이 없어도 아무도 몰랐다. 조사표 뷰어(pdf.js)가 `fetch` 로
> 읽는 첫 표면이고, 정책이 없으면 브라우저가 `Failed to fetch` 한 줄만 남긴 채 막는다 —
> 서버에서 `curl` 하면 200 이라 파일 문제로 오해하기 쉽다. 새 버킷·새 공개 도메인을 붙일 때는
> `AllowedMethods: GET/HEAD`, `AllowedHeaders: range`, `ExposeHeaders: content-range·accept-ranges`
> 를 함께 넣을 것 (pdf.js 는 부분 요청을 쓴다).

## 실패 보관함 버킷 — 이 수명주기 밖

응답 유실 방지 2단계(CONTEXT.md 「실패 보관함」, `.scratch/response-loss-guard/PRD-stage2.md`). 위 유예 삭제 큐·참조 인덱스와 **무관한 별도 버킷**이다.

- 버킷 `survey-response-rescue`(운영)·`survey-response-rescue-staging`, 공개 주소 없음, 환경마다 전용 토큰(그 버킷 하나만 Object Read & Write).
  변수 `CLOUDFLARE_R2_RESCUE_BUCKET`·`_ACCESS_KEY`·`_SECRET_KEY` — 없으면 보관을 건너뛴다(로컬·테스트. `tests/setup.ts` 가 지운다).
  클라이언트는 `lib/r2-client.ts` 의 `getRescueBucket`(이미지 버킷 `r2Client` 와 키가 다르다).
- 파기는 **버킷 수명주기 규칙 30일**(Cloudflare 화면에서 설정)이 한다. 파기 스윕(DB)·이 디렉터리의 집행자는 돌지 않는다. 설문의 개인정보 보유기한은 파일에 걸지 않고, 복구 스크립트가 기한 지난 설문의 파일을 버린다.
- 쓰는 곳: `server/survey-response/services/response-rescue.ts` 하나 — 응답 시작·중간 저장(RPC·이탈 beacon)·완료 제출이 서버 오류·저장 불가로 실패할 때(테스트 세션·코드 있는 거부는 안 씀 — 운영자가 지운 응답은 응답 초기화 신호 `RESPONSE_RESET` 이라 남기지 않는다. 남겼다가 복원 뒤 되살리면 최신 답을 덮는다). 파일 전체 `encryptPii`, 키 `<설문>/<응답 id | session-세션 지문>/<종류>-<seq>-<시각>-<꼬리>.bin` — 세션 id 원문은 공개 이어하기 열쇠라 키·로그·Sentry 에 두지 않고 지문(`sessionFingerprint`)만 쓴다. 보관마다 Sentry(응답마다 이슈 하나 → 잔디). 설문 확인 조회까지 합쳐 3초 상한.
- 되살리기: `pnpm rescue:check [--survey <id>] [--skip <응답 id,…>] [--env-file .env.production]` 미리보기 → `rescue:check:live` 적용.
  판정은 `judgeRescue`(domain/response-rescue) — 열린 상태는 `isOpenResponseStatus`(3시간 유휴 `drop` 포함), 행의 실제 설문이 다르거나 테스트 응답이면 버림. 「행 없음」은 원래 안 생긴 것과 관리자 초기화를 가르지 못한다 — 미리보기를 보고 살리지 않을 묶음은 찍힌 이름(응답 id·`session-…`) 그대로 `--skip`(맞는 묶음이 없으면 적용하지 않고 멈춘다). 행 다시 만들기는 완료 게이트(미배포·중단·초대 필수)를 지나야 하고 마감은 보지 않는다. 되살린 행은 `metadata.rescueRestoredAt` 이 붙고 활동 시각이 마지막 보관 시각이라, 중간에 멈춘 실행은 다음 실행이 이어 간다. 중간 저장 답을 먼저 쓰고 완료한다. 오류는 이름·SQLSTATE 만 찍는다(메시지에 바인딩 값이 실릴 수 있다). 운영 복구는 운영 보관함 토큰을 그 env 파일에 넣어야 한다.
- 감수한 한계: 미리보기·판정과 적용 사이(밀리초)에 응답자가 저장하면 옛 답이 들어갈 수 있다 · 응답 시작만 실패하고 탭을 닫은 공개 링크 응답자는 되살린 행을 같은 기기에서 이어 가지 못한다(화면이 생성 성공 뒤에만 세션을 기억) · 실사 대행 귀속은 되살린 행에 없다.
