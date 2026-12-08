# 워크스페이스 서비스 — 설문 그룹 · 옛 계정 모델

> `src/server/workspace/AGENTS.md` 에서 떼어 낸 상세 참조다 — 「설문 그룹」은 `services/survey-groups.ts` 를, 「옛 계정 모델」은
> `services/guests.ts`·`fieldwork.ts`·`fieldwork-orgs.ts` 를 만질 때 읽는다.
> 관문(그룹 구조는 팀 공용 · 설문을 넣고 빼는 것은 설문 권한)과 화면 주소는 그 문서에, 용어와 보이는 규칙은
> CONTEXT.md 「설문 그룹」·「미분류」에, 결정 배경은 ADR-0038 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

## 설문 그룹 — 구조 쓰기와 목록

그룹은 3단계까지 겹친다(`SURVEY_GROUP_MAX_DEPTH`, `shared/contracts/workspace-io`). 표의 제약은
`src/db/schema/workspace.md` 의 `survey_groups`, 표면은 `workspace.surveyGroups.*` 다.

### 구조 쓰기 다섯은 한 줄로 선다

만들기(`createSurveyGroup`) · 이름 바꾸기(`renameSurveyGroup`) · 순서 바꾸기(`reorderSurveyGroups`) ·
옮기기(`relocateSurveyGroup`) · 지우기(`removeSurveyGroup`)는 전부 `inGroupStructureTx` 안에서 돈다.

- **첫 줄에서 팀 키 advisory lock 을 잡는다**(`lockTeamGroupStructure` — 키는 `survey-groups-<teamId>`,
  `groupId` 만 받는 쓰기는 `lockGroupStructureByGroup`). 깊이·이름 겹침·옮길 자리·올라갈 자리의 판정이 전부
  「읽고 나서 쓰기」라, 같은 팀의 구조 쓰기가 겹치면 서로가 읽은 것이 낡는다. 한 줄로 세우면 두 사람이
  서로의 하위로 동시에 옮기거나 동시에 한 단계씩 늘려도 나중 요청이 먼저 끝난 결과를 보고 거부된다.
- **같은 자리에서 `teams` 행을 `FOR SHARE` 로 잡고 active 를 다시 본다.** 관문의 확인은 별도 왕복이라 그
  사이 해산이 커밋되면 감사 계보로 남겨야 할 archived 팀의 그룹 행이 수정·삭제된다.
- **잠금 순서는 하나다 — 팀 키 → 팀 행 → 그룹 행 → 설문 행.** 설문 행을 잠그는 담기·이동
  (`collectSurveysIntoGroup`·`moveSurveyToGroup`)은 팀 키를 잡지 않고 그룹 행 → 설문 행(`FOR UPDATE`,
  설문끼리는 id 오름차순)으로 가므로 방향이 같다. **팀 키를 그룹 행이나 설문 행 뒤에 잡는 경로를 만들지 말 것.**
- 교착(40P01)·직렬화 실패(40001)는 `retryOnTxConflict` 가 처음부터 다시 돌린다. 담기·이동은 재시도하지
  않으므로 그쪽과 잠금 순서가 엇갈리면 오류 화면으로 끝난다.

### 깊이·같은 팀 부모·순환은 DB 도 막는다

0166 의 복합 FK 와 CHECK 가 4단계·다른 팀의 부모·순환(자기 하위 밑으로 옮기기)을 전부 거부한다. 그래도
**서비스가 먼저 판정한다** — DB 의 거부는 CHECK·FK 위반이라 그대로 두면 500 이다. 서비스가 알맞은 도메인
에러(전부 CONFLICT)로 답하고 DB 는 그 판정이 틀렸을 때의 마지막 방어선이다.

쓰는 값은 언제나 **그 그룹 한 행의 `parentGroupId`·`parentDepth` 짝**이다(최상위면 둘 다 null). `depth` 는
계산 칸이라 쓸 수 없고, 하위 그룹의 깊이는 FK 의 `ON UPDATE CASCADE` 가 따라 고친다 — 하위 그룹 행을 직접
고치지 않는다. 이름 겹침은 유일 인덱스(23505)를 `isUniqueViolation` 으로 받아 「이미 있는 이름」으로 답한다.

### 옮기기 — `relocate`

표면 이름은 `workspace.surveyGroups.relocate` 다. **`move` 는 설문 한 건의 그룹 이동**이라 다른 표면이다.
입력의 `parentGroupId` 는 기본값 없는 필수이고 null 이 최상위다.

- 팀 키 아래서 **그 팀의 구조 전부**를 읽어 `utils/survey-group-tree` 의 `judgeSurveyGroupRelocation` 으로
  판정한다. 화면의 옮기기 창이 쓰는 것과 같은 함수다 — 화면은 요청자에게 보이는 그룹만 알고 서버는 전부를 안다.
- 거부: 없는 그룹·다른 팀의 그룹(같은 NOT_FOUND) · 자기 자신·자기 하위 밑 · 「새 부모의 깊이 + 옮기는 가지의
  높이」가 3을 넘는 자리 · 그 자리에 같은 이름.
- **지금 있는 자리로 옮기는 요청은 아무것도 쓰지 않고 성공한다**(맨 뒤로 다시 붙이지도 않는다). 그 밖에는
  새 부모의 맨 뒤에 붙는다.
- 담긴 설문의 소속 그룹은 바뀌지 않는다. 설문 관문도 묻지 않는다 — 구조는 팀 공용이다.

### 지우기 — 내용물을 한 단계 위로

하위 그룹은 지운 그룹의 부모 밑으로(최상위였으면 최상위로, 그 자리의 맨 뒤), 직접 담긴 설문은 그 부모
그룹으로(최상위였으면 미분류) 간다. **순서가 계약이다.**

1. 지우는 그룹 행 `FOR UPDATE`, 이어서 **올라갈 자리(부모) 행 `FOR KEY SHARE`**(`lockLiftDestination`).
   설문을 부모 그룹에 다시 매달면 FK 가 그 부모 행을 잠그는데, 설문 행을 쥔 뒤에 그 잠금을 기다리면
   순서가 「설문 행 → 그룹 행」으로 뒤집혀 담기·이동과 교착한다. 그래서 설문 행보다 먼저 잡는다.
2. 하위 그룹 올리기(`liftSubgroups`). 올라갈 자리에 같은 이름의 그룹이 있으면 **아무것도 쓰기 전에**
   거부한다(아래 「이름 겹침을 알리는 법」). 지우는 그룹과 이름이 같은 하위 그룹(「2026 › 2026」)은 겹침이
   아니라 그 자리를 물려받는다.
3. 설문 올리기(`liftDirectSurveys` — id 오름차순 `FOR NO KEY UPDATE`). 휴지통의 설문도 함께 올린다.
4. 그룹 삭제.

2 를 건너뛰고 지우면 FK(`ON DELETE NO ACTION`)가 막고, 3 을 건너뛰면 `surveys.survey_group_id` 의
`ON DELETE SET NULL` 이 설문을 부모가 아니라 미분류로 떨어뜨린다. 요청자가 편집할 수 없는 설문이 담겨
있어도 지운다. 같은 삭제를 두 번 보내면 두 번째는 「없는 그룹」이다.

**이름 겹침을 알리는 법** — `removeSurveyGroup(user, groupId)` 가 요청자를 받는 이유가 이것 하나다.

- 트랜잭션 안에서는 겹침 전부(겹치는 두 그룹의 id 와 이름)를 파일 안 전용 `LiftNameCollision` 으로 던지고,
  **되돌아간 뒤 트랜잭션 밖에서** `describeLiftNameCollision` 이 요청자에게 알릴 모양으로 바꾼다 →
  `SurveyGroupLiftNameConflictError` → CONFLICT + `data`(`SurveyGroupRemoveConflict`).
- **이름은 요청자에게 보이는 것만 싣는다.** 겹치는 두 그룹(올라갈 하위 그룹 · 그 자리에 이미 있는 그룹) 중
  하나라도 요청자의 그룹 목록(`listSurveyGroups` 그대로 — 가시성 규칙의 사본을 두지 않는다)에 있으면
  `conflictingNames` 에 싣고, 둘 다 없으면 빼고 `hasHiddenConflicts` 를 참으로 둔다. 그래서 이름 목록은
  빌 수 있다 — 화면이 「보이지 않는 그룹과 이름이 겹쳐 지울 수 없습니다」로 알린다.
- **에러 메시지에는 이름이 없다.** RPC 실패 로그가 메시지를 통째로 남기고 그룹 이름에는 직원 이름이
  들어갈 수 있다. 실패 로그는 에러의 `data` 도 옮기므로 `lib/logger/redact` 가 `err.data.conflictingNames`
  를 가린다 — 이름은 응답으로만 간다. 화면은 메시지가 아니라 값으로 문구를 짓는다.
- 목록 조회를 트랜잭션 안에서 부르지 말 것 — 공용 연결을 쓰는 조회라 연결을 쥔 채 하나를 더 기다린다.

### 순서 바꾸기 — 한 부모의 형제만

입력의 `parentGroupId`(없거나 null 이면 최상위끼리)가 가리키는 부모의 하위 그룹만 다시 매긴다. UPDATE 를
팀과 부모로 함께 좁히므로 타 팀·다른 부모의 id 가 섞여 와도 그 행에는 닿지 않는다.

### 목록 — 관문 대신 조회 조건이 좁힌다

`listSurveyGroups` 는 내 팀 줄(`listOwnTeamGroups`)과 협업 그룹 줄(`listCollaboratingGroups`)을 이어 붙인
평평한 목록이고 트리는 화면이 묶는다(`buildSurveyGroupTree`).

- **내 팀 줄**: 건수는 하위 그룹까지 합친, 요청자가 볼 수 있는 설문 수다. 아래에 설문이 있는데 볼 수 있는
  것이 없으면 행이 나오지 않고, 아래 전체가 비면 나오며, **위쪽 그룹 중 하나라도 숨으면 함께 숨는다.**
  그래서 내 팀 줄의 `parentGroupId` 는 언제나 목록 안의 줄을 가리킨다 — 목록에 깊이 칸을 따로 두지 않는다.
- **협업 그룹 줄**: 요청자가 볼 수 있는 설문이 **직접** 담긴 타 팀 그룹만, `parentGroupId` 는 언제나 null,
  건수도 직접 담긴 것만. 타 팀 사람에게 위쪽·아래쪽 그룹 이름을 내지 않는다(ADR-0038).
  **예외는 실사팀 범위의 멤버**(2026-11-30 사용자 결정) — 위쪽 그룹 이름만 `foreignAncestors` 칸에 싣는다.
  줄·`parentGroupId` 는 그대로라 그룹 화면·옮기기 창은 바뀌지 않고, 실사팀 사이드바만 읽는다.
- **보이는 술어는 설문 목록(`buildSurveyScopeFilter`)과 같은 조각이다**(`participatesInSurvey`·
  `leadsParticipantTeam`). 사본을 두면 「그룹은 보이는데 안이 비었거나, 설문은 보이는데 폴더가 없는」
  상태가 된다.
- 「아래 전체」는 재귀 없이 자기 조인으로 편다(`isWithinGroupSubtree` — 자기 · 바로 밑 · 그 밑). **깊이
  상한을 늘리면 이 술어와 설문 목록의 `inGroupSubtreeSql` 이 한 단계를 놓친다.**
- 그룹 화면의 검색 범위(검색어가 있으면 아래 전체, 협업 그룹은 직접 담긴 설문만)는 설문 목록 read-model 이
  정한다 — `src/server/survey-builder/AGENTS.md` 「설문 목록 조회」.

### 그 밖의 계약

- 담기·이동·옮기기·지우기 어느 것도 `surveys.updatedAt` 을 건드리지 않는다. 폴더 정리는 내용 수정이 아니고,
  건드리면 「최신 수정순」 기본 정렬이 담기 한 번에 뒤집힌다.
- 담기 후보(`listUngroupedSurveys`)의 `canMove` 는 근사가 아니라 서버 판정 그대로다(주체 한 번 +
  `resolveSurveyCapabilities` 를 행마다). 볼 수 없는 설문은 후보에 나오지 않는다.
- 옮기기와 지우기는 커밋 뒤에 로그 한 줄을 남긴다(그룹 id · 함께 움직인 하위 그룹 수 · 올린 설문 수).
  **그룹 이름은 성공 로그에도 실패 로그에도 싣지 않는다**(지우기의 이름 겹침 거부 포함 — 위).
- `lockGroupStructureByGroup` 은 팀 키를 잡기 전에 그룹의 팀을 한 번 읽는다 — **READ COMMITTED 를 전제한다.**
  격리 수준을 올리면 그 읽기가 스냅샷을 고정해 잠금 뒤의 판정이 기다리는 사이 커밋된 구조를 못 본다.
- 음성 검증은 실DB 다 — `tests/integration/survey-groups.realdb.test.ts`(중첩·가시성·지우기·동시성)와
  `survey-groups-relocate.realdb.test.ts`(옮기기). 조인·잠금·제약은 목으로는 무엇이든 통과한다.

## 옛 계정 모델 — 게스트 계정 · 실사 초대 · 실사 콘솔 · 실사 업체

> 입구가 닫힌 옛 모델이다(ADR-0029 — 클라이언트·외주는 설문별 **링크**로 바뀌었다). 이미 부여된 행은 유효하고 철거는 별도 스펙이다.
> 링크 모델·닫힘 표는 `src/server/workspace/AGENTS.md` 에 있다.

- **[옛 모델 — 발급 입구 닫힘, 철거 전] 게스트(클라이언트)는 계정이고, 자격은 설문 단위 부여 하나다**(티켓 21, 스펙 §5·§8, .pen FLOW 4-2).
  `survey_participants` 의 `kind='guest'` 행이 그 설문 **하나만** 열고 팀 멤버십은 만들지 않는다.
  판정은 코어의 게스트 분기이며 **팀·소유권 사슬을 타지 않는다** — 팀도 소유권도 없는 계정이라
  그 분기들이 무의미하고, 함께 막는 것은 배치 대기뿐이다(팀이 정해지기 전에는 아무도 못 연다).
  공개 범위도 관여하지 않는다: 부여가 유일한 자격이다.
  - **열리는 것은 둘뿐**이다 — `survey.view`(프리뷰) + `operations.view`(허용 탭). 게스트 열에
    없는 것이 곧 **「항상 차단」의 정본**이다: 분석·내보내기·응답 상세·컨택 원본·메일·편집.
    설문마다 달라지는 것은 이 집합이 아니라 `guest_tabs` 라, **탭을 전부 켜도 capability 는
    늘지 않는다**. 탭을 capability 로 쪼개면 매트릭스 열이 설문마다 갈려 판정이 프리셋이 아니게 된다.
  - **탭 화이트리스트**(`overview`·`progressReport`·`contactsMasked`·`quota`)는 설문마다 독립이고
    기본값은 **응답 현황 하나**다. 어휘·기본값·정규화 SSOT 는 `shared/contracts/workspace.ts`
    (`surveyGuestTabValues`·`DEFAULT_SURVEY_GUEST_TABS`·`normalizeSurveyGuestTabs`). 컬럼이 비어
    있으면 기본값, 객체인데 키가 없으면 false — 나중에 탭이 늘어도 옛 부여가 새 탭을 자동으로 얻지
    않는다. 판정은 `resolveSurveyAccess`/`loadSurveyAccess` 가 capability 와 **함께** 돌려주며
    `guestTabs === null` 은 「탭 축이 없는 주체」(내부·실사)다 — 전부 false 인 객체와 갈라 둔 이유는
    내부 계정에게 「모든 탭이 닫혔다」를 주면 콘솔이 자기 탭을 스스로 숨기기 때문이다.
  - **관문은 두 축**이다(스펙 §7·§11-5). 조회·검색·추가는 `survey.invite`, **해제와 탭 저장**은
    `survey.manageAccess`. 탭이 관리 쪽에 서는 것은 §11-5 의 「**초대** 제거·범위 변경」이 이
    둘이기 때문이다 — 새 부여는 언제나 기본 탭으로 서므로 「추가는 누구나」와 어긋나지 않지만,
    이미 선 부여를 넓히면 조사 대상(마스킹)·쿼터가 외부인에게 열린다. 화면도 같은 값
    (`canManage`)으로 칩과 「제외」를 함께 잠그되 칩은 **보여준다**(지금 무엇이 열려 있는지는
    초대한 사람도 알아야 한다). 검색이 관문을 지는 것이
    특히 중요하다 — 후보 목록은 발급된 클라이언트 계정 명부라 관문 없이 열면 설문 id 하나로 전
    고객사 계정을 훑을 수 있다. 대상 자격은 서비스가 본다: **guest + active 만**.
  - 서비스의 WHERE 에 `kind='guest'` 를 함께 거는 것이 칸막이다 — 참여자·게스트가 같은 테이블에
    살아, 조건이 빠지면 한 블록의 「제외」가 다른 블록의 목록을 비운다.
  - **env grant 모델은 은퇴했다**(`GUEST_SURVEY_GRANTS`·`lib/auth/guest-grants`·`/logout`).
    그 축이 사라지면서 scoped 어댑터 3형제의 게스트 분기도 함께 걷혔다 — 판정은 코어 하나다.
    env 값 자체는 **옛 주소 다리의 허용 목록**으로만 남아 있다(`lib/auth/legacy-guest-link` —
    설문 id 만 읽고 권한은 아무것도 주지 않는다. `src/lib/auth/AGENTS.md` 「게이트는 2단이다」 참조).
  - 부여 화면 조각은 `features/survey-builder/sharing/guests-block` 인데 **지금 여는 화면이 없다**
    (클라이언트 블록이 링크 패널만 그린다 — 이미 부여된 행은 그대로 유효하다),
    **게스트가 보는 콘솔은 `/guest` 다**(티켓 22). 그 관문이 `server/page-guest-access.ts` 의
    `assertGuestSurveyPageAccess` — capability(`operations.view`)를 지난 뒤 **탭 축을 다시 묻는다**.
    `tab` 을 생략하면 탭을 묻지 않는다(미리보기는 화이트리스트 밖). **거부는 전부 notFound 이고
    사유를 갈라 말하지 않는다** — 「부여 안 됨」과 「탭 안 열림」이 다른 응답을 주면 주소 조작으로
    부여 사실과 탭 구성이 확인된다. 화면도 같은 판정을 하되(탭 바가 허용 탭만 그린다) 강제는
    서버가 한다.
  - **게스트 콘솔의 조사 대상은 서버에서 투영을 끝낸다**(`read-models/guest-contacts`). 운영 콘솔의
    `ContactsRow` 에는 `inviteToken`(그 사람의 응답 링크)과 컨택 id 가 실려 있어, 게스트에게 가면
    **열람이 대리 응답**이 된다 — 표시 문자열만 남긴 새 행을 만든다. 마스킹 단위는 컬럼 스킴의
    `piiType` 이고 **PII 로 매핑하지 않은 attrs 컬럼은 마스킹 대상이 아니다**(업로드 시점의 결정이
    곧 무엇이 개인정보인가의 정의다). 메일 컬럼은 아예 뺀다.
  - 현황·진척·쿼터는 **운영 콘솔 위젯을 그대로** 쓴다(게스트와 담당자가 같은 숫자를 봐야 한다).
    조립은 app 층이 한다 — 기능 묶음끼리는 서로 import 하지 않지만 라우트는 어느 묶음이든 쓴다.
    컨택 표만 새로 짠 이유는 저쪽 표의 헤더 필터 팝오버가 RPC 를 당기고(게스트에게 닫힌 표면)
    PII 컬럼 필터가 마스킹본 위에서도 오라클이 되기 때문이다.
  - 음성 검증 넷: `tests/integration/guest-account-denial.test.ts`(라우터를 열거해 authed·superadmin
    전수가 게스트에게 FORBIDDEN, 부여 설문에서 열리는 capability 가 정확히 둘 — 나머지 어휘 전수는
    관문 거부)와 `survey-guests.realdb.test.ts`(부여 왕복·설문별 탭 독립·대상 자격·권한 축 —
    조인과 WHERE 는 목으로 증명되지 않는다). 콘솔 축은 `guest-console.realdb.test.ts`
    (홈 목록·탭 관문·마스킹 투영 — 「초대 토큰과 컨택 id 가 직렬화 결과에 없다」를 직접 본다).
    **cross-survey 축은 `guest-cross-survey.realdb.test.ts`**(티켓 23) — scoped 전수에 미부여
    설문 id 를 넣고 **사유의 대비**를 본다: 부여=FORBIDDEN, 미부여·남의 부여=NOT_FOUND.
    갈리지 않으면 거부는 같아도 게스트 계정 하나가 조사 목록의 존재 확인 창구가 된다.
- **[옛 모델 — 입구 닫힘, 철거 전] 실사 초대는 개인 단위이고, 팀장의 업체 시야는 파생이다**(티켓 25, 스펙 §6, ADR-0019,
  .pen FLOW 4-2 실사 블록·10-1). `survey_participants` 의 `kind='fieldwork'` 행 하나가 그
  설문 하나를 연다 — 업체 단위 초대도, 업체 측 배정 UI 도 없다(MVP 무게로 기각).
  - **초대 열**은 `survey.view` · `operations.view` · `contacts.view` · `contacts.writeAttempts`
    넷이다. **조사 대상 원본**에 닿는 것이 게스트의 마스킹 원칙과 갈리는 지점이고, 근거는
    대리 실사라는 업무 자체가 연락처를 전제한다는 것이다. `contacts.manage` 가 없어 명단은
    못 고치고, 편집·메일·export·응답 상세·분석은 항상 차단이다.
  - **팀장의 파생 시야**는 그 열에서 `contacts.writeAttempts` 하나만 뺀다. 그 한 칸이
    「본인이 초대돼야 기록한다」의 전부이고, 두 칸 이상 갈리기 시작하면 파생 시야가 별개
    역할이 된 것이라 열을 새로 세워야 한다. **초대 판정이 파생보다 먼저 선다** — 뒤집으면
    본인이 초대된 팀장이 자기 설문에서 결과코드를 못 쓴다.
  - 파생 시야의 축은 **참여 행 밖**이다(`SurveyAccessRelation.fieldworkOrgInvited`). 주어가
    다르기 때문이다: 저쪽은 「내 초대 행」, 이쪽은 「내 업체 사람이 초대돼 있다」. 로더의
    EXISTS 는 **팀장에게만** 켜지고(관문은 전 요청이 지나는 자리라 남의 축의 비용을 지우면
    안 된다) 조인 조건이 **업체**인 것이 그 경계다 — 빼면 타 업체 설문이 그대로 넘어온다.
    소속원의 `status='active'` 도 함께 본다: 초대 행은 계정 상태를 따라 지워지지 않으므로,
    조건이 없으면 아무도 뛰지 않는 설문이 팀장 시야에 계속 선다.
  - **관문은 두 축**이다 — 조회·검색·추가는 `survey.invite`, 해제는 `survey.manageAccess`.
    게스트 블록과 같되 **탭 저장이 없다**: 실사에는 설문마다 고르는 화면 축이 없다.
    검색이 관문을 지는 이유는 후보 목록이 **협력사 인력 명부**라서다.
  - **주체의 소속·역할은 세션이 아니라 DB 에서** 읽고 **활성 업체일 때만** 채운다
    (`loadAccessSubject`). 업체가 종료되면 판정이 통째로 닫힌다.
  - **배치 로더는 파생 시야를 세우지 않는다** — 좁은 쪽으로 틀리고(거부), 오늘 도달 경로가
    없다. 실사가 지나는 배치 표면이 생기면 그 자리에 축을 함께 세울 것.
  - 음성 검증 둘: `fieldwork-account-denial.test.ts`(라우터 열거 — authed·superadmin 전수
    FORBIDDEN, 초대 설문에서 열리는 capability 가 정확히 넷)와 `fieldwork-invites.realdb.test.ts`
    (**업체 둘을 심는 것이 뼈대** — 업체가 하나뿐인 시드에서는 조인 조건이 있든 없든 결과가
    같아 「타 업체는 안 보인다」를 증명하지 못한다. 대칭까지 함께 잰다).
- **[옛 모델 — 입구 닫힘, 철거 전] 실사 콘솔은 초대가 여는 화면 둘이고 탭은 고정이다**(티켓 26, 스펙 §6, ADR-0019,
  .pen FLOW 10-2). `/fieldwork/surveys/[surveyId]` 아래 조사 대상·응답 현황이며, 게스트의
  탭 화이트리스트에 해당하는 축이 **없다** — 초대되면 둘 다 열린다. 관문
  `assertFieldworkSurveyPageAccess` 가 그 짝이고 **leaf 마다 자기 capability 를 준다**
  (조사 대상 `contacts.view` · 응답 현황 `operations.view`). 오늘은 실사 열에서 두 칸이 함께
  켜져 결과가 같지만, 물어야 할 것을 묻지 않으면 한쪽이 닫히는 날 원본 연락처가 열린 채로
  남는다. 거부는 전부 notFound 이고 사유를 갈라 말하지 않는다.
  - **조사 대상은 원본 전체**다 — 암호화 PII 를 페이지 단위로 복호해 평문으로 그린다
    (`read-models/fieldwork-contacts`). 게스트 투영이 마스킹 힌트를 주는 자리와 정확히
    대칭이고, 그 차이가 두 콘솔의 정의다. 컬럼 스킴은 **라벨·순서에만** 쓰고 `hidden` 은
    무시한다(「실사용 스킴 없음」은 따로 설정할 스킴을 두지 않는다는 뜻이지 담당 연구원의
    배치를 버린다는 뜻이 아니다). 메일 열은 아예 뺀다. 스킴이 담지 못한 attrs 키는
    **설문 전체**에서 뽑는다 — 페이지 행에서 뽑으면 표 머리가 페이지·검색어마다 흔들린다.
  - **초대 토큰은 본인이 초대된 실사에게만 실린다**(`canProxyRespond`). 팀장의 파생 시야에서는
    투영이 null 로 접고 화면은 판정을 다시 하지 않는다 — 버튼만 감추면 토큰이 RSC payload 로
    나가고, 그 링크는 `pub` 경로라 서버가 다시 못 막는다. ADR-0019 의 「본인이 대리 응답·
    결과코드를 입력하려면 본인도 초대돼야 한다」는 **투영에서만** 강제된다.
  - **메모·연락 방법은 좁은 표면 하나**다(`contacts.targets.setMemo`, 티켓 25 가 넘긴 항목).
    형제 `targets.update` 와 요구 capability 가 다른 것이 존재 이유다 —
    `contacts.writeAttempts` ↔ `contacts.editInfo`(옛 실사 열에는 없다). 두 필드를 `update` 에 옵셔널로
    얹으면 한 표면이 두 자격을 지고 실사에게 명단 수정이 함께 열린다. 서비스도 `attrs`·PII·group_value 를
    건드리지 않는다. 화면의 저장 버튼을 회차와 가른 것도 같은 축이다 — 회차는 누적, 메모는
    덮어쓰기라 한 버튼이면 메모만 고치려다 회차가 쌓인다.
  - 회차 작성자 `contact_attempts.created_by`·`contact_uploads.uploaded_by` 는 `public.users` FK 다(0121).
  - 응답 현황은 **운영 위젯을 그대로** 쓴다(실사와 담당자가 같은 숫자를 봐야 한다). 컨택 표만
    새로 짠 이유는 게스트 콘솔과 같다.
  - 음성 검증은 `fieldwork-contacts.realdb.test.ts` — 복호 평문·작성자·파티션 고정·파생 시야의
    토큰 null·차단 표면. 암호화·INSERT·WHERE 라 목으로는 무엇이든 통과한다.
- **[옛 모델 — 입구 닫힘, 철거 전] 실사 업체는 소속 경계일 뿐 워크스페이스가 아니다**(티켓 24, 스펙 §6, ADR-0019, .pen FLOW 10-4).
  `fieldwork_orgs`(0120)는 이름·상태·메모만 갖고, 설문을 소유하지 않으며(`surveys.team_id` 는 이
  테이블을 가리키지 않는다) 팀 멤버십을 만들지 않고 재배치 목적지가 될 수 없다. 하는 일은
  「이 실사 계정이 어느 업체 사람인가」 하나이며, 그 경계가 없으면 실사 팀장의 파생 시야(티켓 25)가
  타 업체 설문까지 넘친다. 관리 표면 5종(`workspace.fieldworkOrgs`)은 **전부 슈퍼어드민**이다 —
  업체 목록은 협력사 명부라 한 업체 사람에게 열면 경쟁 업체의 존재와 인원이 드러난다. 판정 술어를
  따로 두지 않은 것도 그래서다: 베이스가 곧 정책이라 `canManage*` 가 낄 자리가 없다.
  - **정합은 `users_fieldwork_fields_check` 가 지킨다** — 실사면 소속·역할이 둘 다 있어야 하고,
    아니면 둘 다 NULL 이어야 한다. `survey_participants.kind` 와 달리 **한 행 안의 조건**이라
    CHECK 로 걸 수 있다. 「업체 없는 실사 계정 생성 거부」는 세 겹이다 — 경계(`CreateUserInput`
    유니온) · 서비스(활성 업체 확인) · CHECK.
  - **종료는 재직 중 계정이 0명일 때만 된다.** 팀 해산과 갈리는 지점이다: 팀은 해산해도 팀원이
    「미배치」라는 정의된 상태로 내려가지만(ADR-0011) 실사 계정에는 그런 상태가 없다(소속이
    NOT NULL). 같은 이유로 **종료된 업체의 소속 계정은 복귀·재입사도 막는다** —
    `applyUserStatusChange` 한 자리가 두 전이를 함께 막는다(둘이 같은 문을 지난다).
  - **잠금이 짝을 이룬다** — 발급·재활성화는 업체 행을 `FOR SHARE` 로, 종료는 `FOR UPDATE` 로
    잡는다. 짝이 없으면 「활성으로 읽은 뒤 종료가 커밋」되는 창에서 **활성 계정을 가진 archived
    업체**가 남는다. 전역 전이 키는 도움이 안 된다: 업체 종료는 그 키를 잡지 않고, 종료가 세는
    것은 **재직 중** 계정이라 정지 계정을 되살리는 트랜잭션과 서로를 보지 못한다.
    `fieldwork-orgs.realdb.test.ts` 의 동시 실행 테스트가 그 불변식을 잰다(잠금을 빼면 빨개진다).
  - **이 티켓 자체는 capability 를 하나도 열지 않았다** — 소속 경계만 세웠고, 실사 열을 실제로
    연 것은 티켓 25 의 초대다. **업체가 없는 실사 계정은 지금도 전 칸 차단**이며 그 사실이 여전히
    계약이다 — 로더가 **활성 업체일 때만** 소속을 채우므로 업체가 종료되면 판정이 통째로 닫힌다.
    `capability-matrix-spec.test.ts`(티켓 23)가 열과 파생 시야를 행 단위로 고정한다.
