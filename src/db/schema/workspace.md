# 워크스페이스 표 — 팀·멤버십·그룹·참여자·링크·담당 범위·소유 이동·개인 표시

> `src/db/schema/AGENTS.md`(이 폴더를 만지면 자동으로 실린다)에서 떼어 낸 표 상세다. **`workspace.ts` 의 표·열을 더하거나 바꾸기 전에 읽는다** —
> 열마다 붙은 결정·함정(2단계 배포·CHECK 사본·배타 칸 등)이 여기 있다. 각 스키마 파일 맨 위 주석이 이 문서를 가리킨다.

## 워크스페이스 도메인 (workspace.ts — 팀·멤버십)

```
teams                      # 팀 = 설문 소유·접근 경계 (0115)
├── id, name (전체 조직 경로 포함 표시명), order
├── status                 # active | archived — 해산은 삭제가 아니라 archived (ADR-0011, 티켓 13)
├── kind                   # standard | fieldwork (0139, CHECK) — 실사팀 사이드바 표시 + 협업 그룹 위쪽 이름 싣기, 권한 판정은 안 읽는다
├── archivedBy, archivedAt
└── createdAt, updatedAt   (UNIQUE partial(name) WHERE status='active')

team_members               # 소속의 단일 정본 (ADR-0008)
├── id, teamId (FK restrict), userId (FK restrict)
├── role                   # leader | member
└── createdAt              (UNIQUE(teamId, userId) — 서로 다른 팀 겸직은 허용)

team_lifecycle_events      # 팀 감사 (append-only) — 팀 자체 + 멤버 구성
├── id, teamId (FK restrict)
├── action                 # create|rename|dissolve|kind_change | member_add|member_role|member_remove
├── targetUserId           # 멤버 사건의 대상 (팀 자체 사건은 NULL)
├── changedBy (FK restrict), metadata (JSONB — 사건 시점 팀 이름·역할)
└── createdAt

survey_groups              # 팀 공용 설문 그룹 = 정리용 폴더 (0117). 3단계까지 겹친다 (0166, ADR-0038)
├── id, teamId (FK restrict), name, order   # order = 같은 상위 그룹 안에서의 표시 순서
├── parentGroupId, parentDepth   # 상위 그룹(NULL = 최상위)과 그 깊이 1~2. 앱이 **짝으로** 쓴다(함께 NULL 이거나 함께 값 — CHECK)
├── depth   # GENERATED: COALESCE(parent_depth, 0) + 1 (1 = 최상위)
├── createdBy (FK restrict), createdAt, updatedAt
├── FK (teamId, parentGroupId, parentDepth) → (teamId, id, depth)  ON UPDATE CASCADE · ON DELETE NO ACTION
│     # 깊이 3 초과·다른 팀의 부모·순환을 함께 막는다(0166 머리 주석). 옮기면 하위의 깊이가 따라오고,
│     # 하위 그룹이 남은 그룹은 지워지지 않는다
└── UNIQUE partial (teamId, name) WHERE 상위 없음 · (parentGroupId, name) WHERE 상위 있음 · INDEX (parentGroupId, order)

fieldwork_orgs             # 실사 업체 = 외주 실사 인력의 소속 경계 (0120, 티켓 24)
├── id, name, status       # active | archived — 종료도 삭제가 아니라 archived (ADR-0019)
├── memo                   # 운영 메모 (판정에 안 쓴다)
├── archivedBy, archivedAt, createdBy (FK restrict)
└── createdAt, updatedAt   (UNIQUE partial(name) WHERE status='active')

survey_participants        # 설문 단위 부여 — 참여자·게스트·실사 통합 (0119, 티켓 18·21)
├── id, surveyId (FK **cascade**), userId (FK restrict)
├── kind                   # member | guest | fieldwork — users.user_type 과의 정합은 서비스가 지킨다
│                          # (두 테이블에 걸친 조건이라 CHECK 불가)
├── guestTabs (JSONB)      # kind=guest 전용 현황 탭 화이트리스트 (티켓 21) — NULL 이면 기본값(응답 현황만)
├── accessLevel            # kind=member 전용 full|limited (0123) — 초대자가 참여자 열 전부를 갖지 않으면 limited.
│                          # limited = 참여자 열 ∩ 팀원 열(열람·편집·초대·현황·분석). 팀원이 자기·동료를 초대해 응답 원문을 얻던 우회 차단
├── addedBy (FK restrict), createdAt
└── UNIQUE(surveyId, userId)  # 한 사람이 한 설문에 두 자격으로 서지 않는다

survey_access_links        # 링크 = 설문 하나를 여는 **접속 수단 하나** (0126 → 0134 개명, ADR-0026·0029). 구 survey_fieldwork_links
├── id, surveyId (FK **cascade**), token (UNIQUE, 16자 이상 URL-safe — 재발급 경로 없음)
├── kind                    # fieldwork(외주 실사 링크) | client(클라이언트 링크) — NOT NULL default 'fieldwork' + CHECK (0134).
│                           # 어휘 SSOT 는 shared/contracts/workspace 의 accessLinkKindValues. **종류가 입구·열·닫히는 조건을 정한다**
├── clientTabs (JSONB)      # kind=client 전용 탭 화이트리스트(SurveyGuestTabs 와 같은 모양) — 외주에서는 NULL 이어야 한다(CHECK).
│                           # NULL 이면 기본값(응답 현황만). **쿠키가 아니라 매 요청 이 컬럼에서 읽는다**
├── passwordCipher          # **가역 암호화**(해시가 아니다) — 공유 출입 암호라 연구원이 다시 읽는다. 키는 컨택 PII 와 같은 것
├── passwordUpdatedAt       # **세션 폐기 표식** — 쿠키가 이 값을 들고 다니고 매 요청 대조한다(시각의 대소가 아니라 값의 일치)
├── passwordUpdatedBy, createdBy (FK restrict)
├── closedAt, closedBy      # 종료는 행 삭제가 아니라 상태 전환 — 귀속 FK 가 restrict 이라 하드 삭제가 막힌다
│                           # 외주 링크 종료는 같은 트랜잭션에서 그 링크의 fieldwork_link_shares 를 지운다
├── label                   # 연구원용 이름표 (0159) — **외주 전용** 1~40자(CHECK), NULL 이면 화면이 「링크 N」. 외주 화면에 싣지 않는다
├── shareAppliedAt, shareClauses (JSONB)  # 담당 범위 「나눈 적 있음」·마지막 조건 (0160) — 외주 전용, 함께 서고 함께 빈다(CHECK).
│                           # NULL 이면 설문 전체를 보고, 값이 있으면 아래 표의 행만 본다(0명이어도 0명)
└── createdAt  (UNIQUE partial(surveyId) WHERE kind='client' AND closed_at IS NULL — **클라이언트만** 설문당 하나(0159).
                            #  외주 링크는 업체별로 여럿이다. 종료된 행은 계보)

fieldwork_link_shares      # 담당 범위 = 「이 조사 대상은 지금 이 외주 링크에 맡겨져 있다」 (0160, ADR-0035) — 컨택원과 다른 층
├── linkId (FK no action — 링크 행은 지우지 않는다), contactTargetId (FK **cascade** — 명단 교체 업로드가 범위를 푼다)
├── createdAt
└── PK(linkId, contactTargetId) · INDEX(contactTargetId)  # 같이 맡기기가 있어 다대다. 외주 링크만·같은 설문·실데이터 대상만은
                           # 교차 테이블 조건이라 DB 로 걸지 않고 행을 넣는 유일한 자리(contacts/services/fieldwork-shares 적용)가 잠근 행에서 본다

survey_ownership_events    # 설문 소유 팀·소유자 이동 감사 (0118, 티켓 14 — append-only)
├── id, surveyId (FK **cascade**)
├── action                 # unassign(해산) | assign(재배치 센터) | transfer(승계·티켓 19)
├── fromOwnerId, toOwnerId, fromTeamId, toTeamId (전부 FK restrict, nullable)
├── changedBy (FK restrict), metadata (JSONB — 사건 시점 설문 제목·팀 이름·공개 범위)
└── createdAt              (INDEX (surveyId, createdAt DESC))

survey_favorites           # 즐겨찾기 = 한 사람이 설문 하나에 켜는 개인 표시 (0149, 설문 즐겨찾기·태그 티켓 06)
├── userId (FK **cascade**), surveyId (FK **cascade**), createdAt
└── PK(userId, surveyId) · INDEX(surveyId)  # 행 있음 = 켜짐. 쓰기는 결과 상태 지정(충돌 무시 삽입 / 삭제).
                           # 읽기는 언제나 user_id = 요청자. soft delete 는 행을 남긴다(복구하면 별이 돌아온다)

personal_survey_tags       # 내 태그 = 한 사람이 만든 키워드 이름 + 색 (0150, 티켓 07). 만든 사람만 본다
├── id, userId (FK **cascade**), name, color, createdAt, updatedAt
└── UNIQUE(userId, lower(btrim(name))) · CHECK(char_length(btrim(name)) 1~20) · CHECK(color 8색)
                           # 색 어휘는 shared/contracts/workspace 배열 · 스키마 check · 0150 CHECK 세 사본(대조 테스트 있음)
                           # 300개 한도는 코드 — 만들기(createTag)가 사용자 advisory lock 아래서 센다

personal_survey_tag_links  # 내 태그 연결 (0150) — 행 있음 = 붙음, 쓰기는 결과 상태 지정
├── tagId (FK **cascade**), surveyId (FK **cascade**), createdAt
└── PK(tagId, surveyId) · INDEX(surveyId)  # soft delete 는 행을 남긴다
```

> `survey_id` 만 CASCADE 인 이유: 현행 설문 삭제가 하드 삭제라(`deleteSurvey` → `tx.delete`)
> RESTRICT 로 걸면 감사 행 하나가 설문 삭제를 영구히 막는다. 형제 감사인 `response_edit_logs`
> 도 같은 이유로 CASCADE 다. 나머지 FK 는 RESTRICT — 사람과 팀은 하드 삭제되지 않는다.
> 개인 표시 세 표(`survey_favorites`·`personal_survey_tags`·`personal_survey_tag_links`)는 예외로 FK 가
> 전부 CASCADE 다 — 감사 기록이 아니라 그 사람·설문에 딸린 표시라 함께 사라지는 것이 맞다.

> 멤버 제외는 `team_members` 행을 지운다 — "누가 언제 누구를 뺐는가" 는 감사 행에만 남는다.
> 「메가리서치」(시스템 전체 보기)는 팀이 아니라 슈퍼어드민의 가상 범위라 `teams` 에 행이 없다(ADR-0006).
> archived 팀의 멤버십 행은 감사용으로 남지만 **유효 소속이 아니다** — 조회는 `server/read-models/team-memberships.ts`
> 의 `getActiveTeamMemberships` 하나로 모은다(팀 관리와 설문 접근 판정이 함께 보므로 도메인이 아니라 read-model 이다).
> **`survey_participants` 만 팀 축 밖이다** — 초대는 `team_members` 에 아무것도 쓰지 않고 그 설문 하나만 연다.
> **그룹은 접근 권한이 아니라 정리용 묶음이다** — 담겼다는 사실이 판정에 들어가지 않는다.
> `surveys.survey_group_id` 의 FK 는 `ON DELETE SET NULL` 이지만 **그룹 삭제가 설문을 미분류로 내리는 것은
> 최상위 그룹뿐이다** — 서비스가 지우기 전에 하위 그룹과 직접 담긴 설문을 한 단계 위로 올린다
> (`src/server/workspace/services/AGENTS.md`). 그룹은 팀 소유물이므로 **설문이 팀을 옮기면 `survey_group_id` 도 NULL 로
> 내려야 한다** — 복합 FK 로 강제하지 못한 이유(MATCH SIMPLE 은 team_id NULL 을 건너뛰고
> MATCH FULL 은 그룹 없는 정상 설문을 위반으로 만든다)는 0117 헤더에 있고, 지키는 것은
> 서비스(잠긴 값 재검증)와 조회(team_id 동시 일치 조인)다. 팀 해산·재배치·승계(티켓 13·14·19)의 계약이다.
