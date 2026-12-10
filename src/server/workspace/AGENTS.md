# 워크스페이스 — 팀·소유권·공유·링크

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 읽는다.
> 공통 규칙(주의사항·코드 컨벤션·마이그레이션 번호·CI 게이트)은 루트 `AGENTS.md` 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

## 인증과 권한 — 팀·소유권·공유·링크

> 설문 관문·procedure 베이스·capability 코어는 `src/server/AGENTS.md` 「인증과 권한」에 있다.

- **팀 멤버십은 소속의 단일 정본이다**(ADR-0008, 티켓 06). 팀 관리 표면은 `server/workspace` 가
  담당하고 관문은 두 겹이다 — procedure 의 `assertTeamManager` 가 **입력의 teamId 로** 팀장
  여부를 묻고(어딘가의 팀장이면 통과시키는 순간 A팀 팀장이 B팀 멤버를 만진다), 서비스가
  대상의 소속·상태·유형을 다시 본다. 특히 직책 수정은 **대상이 그 팀 소속인지** 확인해야
  한다 — 확인이 빠지면 팀장이 userId 만 갈아끼워 타 팀·미배치·슈퍼어드민의 직책을 바꾼다.
  팀 목록·생성·이름 변경은 조직 구조를 다루므로 `superadmin` 전용이고, 상세는 `authed` 로
  열되 **슈퍼어드민·그 팀 팀장**이 아니면 NOT_FOUND(존재를 알려주지 않는다). 팀원 추가는
  **pull 모델**이라 미배치 internal active 만 검색·추가되며, 타 팀 active 멤버를 당기는
  겸직 생성은 슈퍼어드민만 할 수 있다. 판정 경합은 팀 키 advisory lock(같은 사람을 두
  팀에서 동시에 당기는 경합은 사용자 키)으로 직렬화하고, 멤버 추가·역할 변경·제외는
  `team_lifecycle_events` 에 감사 행을 남긴다.
- **소유권 이전은 소유자·팀·그룹을 한 번에 움직인다**(티켓 19, 스펙 §4·§7, .pen FLOW 4-4·9-3).
  수동 이전(`workspace.ownership.transfer`, `survey.transferOwnership`)과 퇴사 승계가 같은
  `transferOwnershipInTx` 를 쓴다 — 불변식이 하나라서다: **소유자는 소유 팀 사람이어야 하고**
  (티켓 13 revocation), 팀이 움직이면 **그룹은 미분류로** 내려간다(0117 계약). 그래서 타 팀
  참여자에게 넘기면 설문이 그 사람 팀으로 따라가고, 활성 팀이 없거나 둘 이상이면 거부한다
  (시스템이 고르면 설문이 엉뚱한 팀 목록에 나타난다). 목적지 팀은 `lockTeamMembers` +
  `teams FOR SHARE` 로 **잠근 채** 확인한다 — 무잠금이면 그 사이 커밋된 해산을 못 보고
  archived 팀으로 옮긴다.
  **동시 이전은 기대 소유자 토큰(`expectedOwnerUserId`)이 막는다.** `FOR UPDATE` 는 두 요청을
  줄 세울 뿐이라 서로 다른 후임을 지목한 둘이 모두 성공하고 나중 것이 이긴다 — 잠긴 값과
  대조해야 「하나만 성공」이 참이 된다.
  **제안 규칙은 순수 함수다**(`proposeSuccessor`) — 참여자 **초대순** → 소유 팀 팀장 → 없으면
  승계 대기. 초대 시각이 같으면 userId 로 갈라 답이 흔들리지 않게 한다. **무확인 자동 이전은
  없다**: 미리보기는 아무것도 바꾸지 않고, 확정 입력은 **소유 설문 전수**를 요구한다(빠뜨린
  설문을 조용히 승계 대기로 흘려보내면 화면이 보여준 것과 결과가 달라진다).
  퇴사는 재입사와 같은 워크플로 층(`server/workflows/user-departure`)이 잇는다 — 상태 전이
  (auth)와 승계(workspace)가 한 트랜잭션이어야 하고 도메인끼리는 서로를 못 부른다. **전역 전이
  키를 트랜잭션 첫 줄에서 잡는다** — 재입사가 적어둔 「전역 키를 뒤에 잡는 경로는 없다」를
  지키기 위해서다(advisory xact 락은 재진입이 안전하다). 승계 루프는 **id 오름차순**으로 돈다
  (재배치·해산·담기와 같은 순서 — 입력 순서로 잠그면 사이클이 생긴다).
  **승계 대기는 재배치 인박스가 배치 대기와 같은 목록에서 받는다** — 처리자가 하는 일이 같다
  (새 소유자 지정). 해소할 때 그룹은 **팀이 실제로 바뀐 설문만** 미분류가 된다.
  **소유 설문이 남은 사람은 팀에서 제외되지 않는다**(`MemberOwnsSurveysError`). 그냥 빼면 그
  설문은 소유자조차 못 열고, 소유자가 살아 있어 승계 대기로도 안 잡혀 인박스에도 안 뜬다.
  스펙 §4 의 「팀 이탈 처리 모달 자동 제안」 화면은 아직 없어 **막고 안내하는** 쪽을 골랐다.
  **퇴사는 `team_members` 를 지우지 않는다** — 팀 상세가 비활성 멤버를 표식과 함께 보여줘야
  하고, 접근을 막는 것은 유효 소속이 아니라 계정 상태다.
- **참여자는 팀 경계를 넘는 유일한 접근 경로다**(티켓 18, 스펙 §4·§8, .pen FLOW 4-2).
  `survey_participants`(0119) 행 하나가 타 팀 사람을 **그 설문 하나에만** 들인다 — 팀 멤버십은
  만들지 않고 소유 팀의 다른 설문·그룹은 그대로다. 판정 코어가 참여 행을 **설문 행과 같은
  쿼리에서 LEFT JOIN** 으로 읽는다(따로 조회하면 관문이 도는 모든 표면에서 왕복이 하나씩 늘고,
  아끼려 캐시를 두면 초대를 뺀 직후에도 통과하는 창이 생긴다). 목록은 팀 조건과 **OR** 로
  잇되 **배치 대기를 함께 뺀다** — 코어가 `assignment_pending` 을 참여자 분기보다 먼저 막으므로
  목록만 넓히면 열리지 않는 카드가 그려진다.
  **관문이 표면마다 다르다**(스펙 §7·§11-5) — 조회·검색·추가는 `survey.invite`(그 설문에
  접근 가능한 내부인 누구나: 소유자·팀장·참여자·팀 공개면 팀원), 제외는 `survey.manageAccess`
  (소유자·소유 팀 팀장·슈퍼어드민). **검색이 관문을 지는 것이 특히 중요하다** — 후보 목록은
  조직의 내부 계정 명부라 관문 없이 열면 설문 id 하나로 전사 사용자 검색이 된다.
  대상 자격은 서비스가 본다: **internal + active 만**(guest·fieldwork 를 member 로 초대하면
  코어가 어차피 거부하지만 「추가는 됐는데 아무것도 안 되는」 유령 행이 남는다), 그리고
  **소유자는 참여자로 추가 불가**(이미 전권이라 행만 유령이고 목록에 「제외」 버튼이 생긴다 —
  티켓의 「소유자는 누구도 제외 불가」를 입구에서 지킨다). `kind` 와 `users.userType` 의 정합을
  DB CHECK 로 못 거는 이유는 두 테이블에 걸친 조건이라서다.
  화면은 공유 설정 모달의 참여자 블록이고 **제외 버튼만 서버가 준 `canRemove` 로 잠근다**.
  카드 노출 근사 셋이 여기서 처음 갈렸다 — 참여자는 `canEditSurveyCard`·
  `canViewSurveyAnalyticsCard` 는 통과하고 `canManageSurveyAccessCard` 는 못 넘는다(티켓 16 이
  예고한 분기점). 목록 행의 `isParticipant` 가 그 입력이다.
  음성 검증은 `tests/integration/survey-participants.realdb.test.ts` — 판정 입력을 조인으로
  읽고 목록은 exists 서브쿼리라 목으로는 무엇이든 통과한다.
- **공개 범위를 바꾸는 유일한 경로는 `workspace.sharing.setVisibility` 다**(티켓 16, .pen FLOW 4-2).
  요구는 `survey.edit` 이 아니라 **`survey.manageAccess`** — 편집은 팀 공개 설문의 팀원도 갖지만
  범위 변경은 소유자·소유 팀 팀장·슈퍼어드민뿐이다(스펙 §7). 같은 이유로 `UpdateSurveyDataSchema`
  의 allowlist 에 `visibility` 가 없다: 두 표면 중 하나만 조이면 다른 쪽이 우회로가 된다. 서비스는
  `updatedAt` 을 건드리지 않는다 — 공개 범위는 설문 내용이 아니고, 건드리면 「최신 수정순」 기본
  정렬이 공유 한 번에 뒤집힌다(그룹 이동과 같은 계약). 감사 행도 남기지 않는다:
  `survey_ownership_events` 의 어휘는 소유 **이동**이라 이 축이 아니다. 화면은
  `features/survey-builder/sharing` 의 공유 설정 모달이고, 여는 것은 막지 않고 **범위 세그먼트만**
  잠근다(추가는 접근 내부인 누구나가 스펙 §7). 노출 근사는 `canManageSurveyAccessCard` —
  오늘은 `canViewSurveyAnalyticsCard` 와 판정이 같지만 이유가 달라(참여자는 responses.view 는
  갖고 manageAccess 는 못 갖는다) 티켓 18 에서 갈린다. 음성 검증 둘:
  `tests/integration/invite-only-visibility.test.ts`(전환 전 열려 있었음 ↔ 전환 후 전 표면
  NOT_FOUND — 짝으로 물어야 관문 유무를 갈라낸다)와 `survey-sharing.realdb.test.ts`(목록 SQL·
  updatedAt 보존은 목으로는 증명되지 않는다).
- **설문 그룹은 접근 권한이 아니라 정리용 묶음이고 3단계까지 겹친다**(.pen FLOW 2, ADR-0038).
  관문이 두 갈래다 — **그룹 구조**(`list`·`create`·`rename`·`reorder`·`relocate`·`remove`·담기 후보)는
  팀 공용이라 슈퍼어드민 또는 그 팀 active 멤버면 팀장·팀원을 가리지 않고, **설문을 넣고 빼는 것**
  (`collect`·`move`)만 그 설문의 `survey.edit` + `surveyGroup.manage` 를 함께 요구한다
  (`assertSurveyCapabilityBatchRpc` 한 왕복 — 담기는 최대 200건, 전부 아니면 전무). 전자만 보면
  참여자가 남의 팀 폴더를 재배치하고, 후자만 보면 팀원이 못 고치는 설문을 옮긴다. `groupId` 만 받는
  표면은 **타 팀 그룹을 없는 그룹과 같은 NOT_FOUND 로 접고**(사유가 갈리면 id 스캔으로 존재가
  확인된다), 상위 그룹을 받는 `create`·`relocate` 는 그 상위가 같은 팀 것인지 따로 묻는다.
  **구조 쓰기 다섯(만들기·이름 바꾸기·순서 바꾸기·옮기기·지우기)은 팀 키 advisory lock 한 줄에 서고,
  잠금 순서는 팀 키 → 팀 행 `FOR SHARE` → 그룹 행 → 설문 행 하나다**(담기·이동은 팀 키 없이 그룹 행 →
  설문 행). 깊이 3·같은 팀 부모·순환은 DB 도 막지만(0166) 그 거부는 500 이라 서비스가 먼저 판정한다.
  옮기기·지우기의 순서, 목록의 가시성 조각, `updatedAt` 계약은 **`services/AGENTS.md`** 에 있다.
  화면 쪽은 그룹 화면이 목록의 다른 상태가 아니라 **주소**(`/surveys?group=<id>`)이며 사이드바 그룹
  트리가 입구다. 지목한 그룹이 없으면(삭제됨·타 팀 id·시스템 범위) 화면이 주소를 정리한다 — 서버는
  그 그룹으로 좁혀 0건을 주므로 두면 빈 화면에 갇힌다.
- **즐겨찾기·내 태그는 「개인 표시」 모듈이다**(`personal-marks` 의 domain·services·procedures,
  `workspace.personalMarks.*`, CONTEXT.md). 요청자 한 사람의 행만 쓰고 읽는다 — 쓰기는 `context.user.id`
  로만, 태그는 언제나 `user_id = 요청자` 를 WHERE 에 걸어 **남의 태그 id 는 없는 태그와 같은 NOT_FOUND**
  다. 설문을 받는 표면(`setFavorite`·`setTagLink`·`createTag` 의 `attachToSurveyId`)은 첫 줄에서 `survey.view`
  관문을 지나고, `tagId` 만 받는 `updateTag`·`deleteTag` 는 IDOR 인벤토리 `OTHER_BOUNDARY_SURFACES` 에 있다.
  별·연결은 결과 상태 지정(켜기 = 충돌 무시 삽입, 끄기 = 삭제)이라 멱등이다. 관문 뒤에 설문·태그가 사라져
  켜기가 외래 키(23503)에서 깨지면 `PersonalMarkTargetGoneError` → NOT_FOUND 다(500 이 아니다). 300개 한도와 이름 충돌은
  `createTag`·`updateTag` 가 사용자 advisory lock(`lockPersonalTags`) 아래서 본다 — 만들기는 같은 이름이면
  있던 태그를 돌려주고, 이름 바꾸기는 CONFLICT(유일 인덱스 위반도 같은 에러로 접는다). 새 태그 색은
  서버가 내 태그에서 가장 덜 쓴 색으로 정한다(`shared/contracts/workspace` 의 `pickPersonalTagColor` — 태그 창 「만들기」 미리보기도 같은 함수). 목록이 이 표들을 읽는 자리는
  `src/server/survey-builder/AGENTS.md` 「설문 목록 조회」.
- **작업 범위는 `server/work-scope.ts` 가 정한다.** 팀 | 시스템 전체 보기(메가리서치) | 없음 셋이며,
  폴백은 마지막 유효 팀 → 첫 active 팀 → 없음이다(.pen FLOW 6-1). 화면이 보내는 값은 편의일 뿐이라
  서버가 멤버십으로 다시 해석한다 — 내 팀이 아닌 teamId 는 **접고**(쿠키에 남은 해산 팀으로 화면이
  잠기지 않게), 일반 사용자의 `system` 요청은 **거부한다**(조용히 접으면 부분 목록을 전체로 착각한다).
  요청이 범위를 지목하지 않으면 `work_scope` 쿠키를 읽는다(이름 SSOT 는 `shared/contracts/workspace.ts`).
  설문 목록 응답은 **해석된 범위**를 함께 돌려준다 — 요청과 다를 수 있어 화면이 그것을 정답으로 삼는다.
  화면 쪽은 사이드바 팀 스위처(티켓 08)가 담당한다 — `app/(internal)/layout.tsx` 가 같은 판정 코어로 초기
  범위를 해석해 `AdminShell` 에 넘기고(무효 쿠키는 거부가 아니라 기본 범위로 접는다 — 쿠키는 편의값),
  전환은 쿠키 기록 + 전체 쿼리 캐시 무효화 + `router.refresh` 로 처리한다. 목록 쿼리 키에는 항상
  해석된 범위가 들어가 팀 간 캐시가 섞이지 않고, 팀 미배치는 조회 자체를 하지 않는다(.pen FLOW 9-1).
  **거부는 `server/rpc-work-scope.ts` 의 `toRpcWorkScopeError` 가 FORBIDDEN 으로 옮긴다**(티켓 15) —
  매핑이 없던 동안 그 「거부」는 실제로 500 이었다(rpc-error-policy 가 미지의 예외를 마스킹한다).
  지는 표면은 설문 목록과 생성 경로 넷이다. **거부와 접기를 가르는 것은 값의 출처다** —
  입력이 명시한 범위는 거부하고, **쿠키에서 온 범위는 `resolveWorkScope` 가 접는다**(티켓 15).
  화면(admin 셸·분석 목록)이 이미 접고 있었는데 쓰기 경로만 거부해서, 강등된 슈퍼어드민에게
  「스위처엔 팀이 보이는데 설문 생성만 막힌다」가 생겼다. 접는 쪽은 언제나 더 좁아 새지 않는다.
- **팀 종류(`teams.kind`, 0139)는 사이드바 표시 하나만 가른다.** `fieldwork` 인 팀 범위에서만 사이드바가
  「설문 목록」·그룹 트리 대신 「참여 중」 → 소유 팀 → 폴더를 그린다(`features/workspace/admin-shell`).
  서버는 그룹 목록만 읽는다(협업 줄의 `foreignAncestors`).
  **capability 코어·작업 범위·관문은 이 값을 읽지 않는다** — 실사원이 다른 팀 설문을 여는 길은 여전히
  참여자 초대 하나다. 지정·해제는 `workspace.teams.setKind`(슈퍼어드민, 팀 관리 카드 케밥)이고 모양은
  이름 변경과 같다 — 같은 값이면 무동작(감사 없음), UPDATE 에 `status='active'` 를 걸어 해산과 겹친 창에서
  archived 팀을 바꾸지 않고, 감사 행 `kind_change` 가 전후 종류를 남긴다. 두 슈퍼어드민의 반대 동시 지정은
  나중 커밋이 이긴다(표시 플래그라 막지 않는다). 종류는 레이아웃이 RSC props 로 내려주는 스위처 팀 목록에
  실리므로 화면 쪽 mutation 은 해산처럼 `router.refresh()` 를 함께 부른다.
- **설문을 만드는 경로 넷(빌더 자동 생성·명시 생성·복제·전체 저장 생성 모드)은 전부
  `resolveNewSurveyOwnership` 로 소유·배치 컬럼을 채운다.** 시스템 전체 보기는 teams 행이 아니라
  조회 범위라 소유 목적지가 될 수 없고(.pen 6-2), 팀 미배치도 만들 수 없다 — 서버가
  `SurveyOwnershipRequiredError` 로 막고 화면은 버튼을 비활성으로 둔다. 복제본은 원본의
  팀·공개 범위를 잇는다(팀을 잇지 않으면 배치 대기로 떨어져 만든 사람조차 목록에서 못 본다).
  복제·기존 행 ensure 는 원본에 **survey.edit** 을 요구한다 — 열람만 가진 주체가 사본의 전권을
  얻거나 타 팀 설문의 존재를 확인하는 우회를 막는다.
- **팀 해산은 확정 즉시, 한 트랜잭션, 되돌릴 수 없다**(ADR-0011, 티켓 13, .pen FLOW 8-1).
  `workspace.teams.dissolve`(superadmin 전용, 팀 관리 목록의 카드 케밥이 유일한 진입점)가
  팀 `archived` + 소속 설문 배치 대기(`teamId=null`·`assignment_pending`·`surveyGroupId=null`)
  - 감사 행을 함께 쓴다. **`team_members` 행은 지우지 않는다** — 유효 소속 판정
    (`getActiveTeamMemberships`)이 active 팀만 조인하므로 팀원은 그 순간 자동으로 미배치가 되고,
    행을 지우면 "해산 시점 명부" 가 어디에도 안 남는다. 확인 문구(팀 이름 재입력) 대조는 화면과
    **서버 양쪽**에 있다 — 화면만 검사하면 raw RPC 한 번으로 팀이 사라진다. 잠금은 멤버 변경과
    **같은 팀 키**(`lockTeamMembers`)를 쓰고 최종 UPDATE 에 `status='active'` 조건을 함께 건다:
    잠금만으로는 앞선 해산 뒤에 락을 받은 두 번째가 감사 행을 더 쓰고 archivedBy 를 덮는다.
    **해산 취소 procedure 를 만들지 말 것** — 확인 모달의 "되돌릴 수 없습니다" 가 거짓이 되고
    정식 복구 경로는 재배치 센터(티켓 14)다. 해산 뒤에도 **공개 응답·예약 메일·Inngest 잡은
    계속 돈다**(그 경로들이 팀 컬럼을 읽지 않는 것이 근거다 — 새 응답 게이트를
    만들 때 `teamId`·`assignmentStatus` 를 끌어들이면 그 약속이 깨진다). 게스트·실사 계정과 외부
    링크는 반대로 **닫힌다** — 해산된 설문은 배치 대기라 `resolveSurveyCapabilities` 의 배치 대기 분기와
    「닫힘 표」가 막는다. 「해산이 끝이어야
    하는데 열려 있던」 경로 셋도 함께 닫혔다 — 슈퍼어드민은 관문을 소속 조회 없이 통과하므로
    archived 팀의 **멤버 명부**(members 3종에 `requireActiveTeam`)·**그룹 쓰기**
    (`getSurveyGroupTeamId` 가 active 팀만)·**새 설문 귀속**(`resolveNewSurveyOwnership` 이
    쓰기 직전 재확인)에 계속 닿을 수 있었다.
- **재배치 센터는 팀 경계로 좁힐 수 없는 목록이라 슈퍼어드민 전용이다**(티켓 14, .pen FLOW
  8-2~8-4·9-2). `/reassignment` 는 팀 관리의 「메가리서치」 카드가 유일한 입구고
  사이드바 항목도 `teamId` 딥링크도 없다 — 여기 있는 사람과 설문은 **어느 팀에도 속하지
  않아** 팀장에게 하나라도 열면 그 순간 전사 열람이 된다. `workspace.reassignment` 5종
  (`inbox`·`pendingSurvey`·`ownerCandidates`·`assignUser`·`assignSurveys`)이 전부 superadmin
  베이스이며, 페이지도 `requireSuperadminPage` 라 두 경로의 권한 축이 같다.
  - **새 소유자는 목적지 팀의 활성 멤버여야 한다**(`OwnerNotInTeamError`). 이것이 이 티켓의
    핵심 불변식이다 — `resolveSurveyCapabilities` 의 소유자 분기는 **소유 팀 소속일 때만**
    전권을 주므로(티켓 13 하드닝), 팀 밖 사람을 앉히면 배치는 성공하는데 그 소유자가 자기
    설문을 못 여는 설문이 만들어지고 화면에는 아무 경고도 뜨지 않는다. 후보 목록
    (`listOwnerCandidates`)과 서버 검증이 **같은 모집단**을 보는 것이 그 계약이다.
  - **단건(8-4)과 일괄(9-2)은 같은 RPC** 다. 단건은 목록 길이가 1 인 경우일 뿐이라 나누면
    「전부 아니면 전무」 규칙이 두 벌이 된다. 없는 id 와 「배치 대기가 아닌」 id 는 **같은
    사유**로 접는다 — 갈라 말하면 재배치 주소가 전체 설문의 존재 확인 창구가 된다.
  - 잠금 순서는 **팀 멤버 → 팀 행 `FOR SHARE` → 설문 id 오름차순**으로 해산·담기와 같다.
    맞추는 것이 목적이 아니라 배치가 해산의 **정확히 반대 방향 이동**이라 서로를 기다려야 한다.
    배치는 `survey_group_id` 를 NULL 로 둔다(그룹은 팀 소유물 — 새 팀에서는 미분류).
  - **소유 이동은 `surveys.updatedAt` 을 건드리지 않는다** — 배치·이전·승계 대기·해산 넷 다.
    공개 범위·그룹 이동과 같은 계약이다(누가 보고 책임지는가는 설문 내용이 아니다). 건드리면
    0116 백필의 배치 대기를 정리하는 날 전 설문의 수정일이 그날로 바뀌고 「최신 수정순」이
    배치 순서가 된다. `reassignment.realdb`·`survey-ownership.realdb` 가 넷을 고정한다.
  - 인박스 목록은 **200건 상한, 지표는 전체 수**다. 0116 백필이 팀 도입 이전 설문 전부를
    배치 대기로 세워 초기 운영에서 수천 건일 수 있다 — 화면이 「상위 N건」임을 말한다.
  - **배치 취소 표면을 만들지 말 것.** 인박스는 처리하는 곳이지 되돌리는 곳이 아니다(해산에
    취소가 없는 것과 같은 이유). 되돌리려면 정식 이전(티켓 19)을 쓴다.
- **배치 대기 설문의 「출신 팀」은 `survey_ownership_events` 에만 남는다**(0118, 티켓 14).
  해산이 `surveys.team_id` 를 NULL 로 내리므로 설문 행에는 출처가 없고, 팀 쪽 `dissolve`
  감사는 **규모**(surveyCount)만 적을 뿐 어느 설문인지 적지 않는다. 그래서 `dissolveTeam` 이
  설문별 `unassign` 행을 함께 쓴다 — 이 행이 없으면 .pen 8-4 의 「현재 소유 팀 · 해산됨」도,
  "누가 이 설문을 저 팀으로 옮겼는가" 도 답할 수 없다. 티켓 19 승계가 `transfer` 로 이어 쓴다.
- **재입사는 상태 전이와 팀 배정이 한 트랜잭션이다**(티켓 14, .pen FLOW 9-4). 퇴사가 유효
  소속을 끊어놓았으므로 상태만 되돌리면 로그인만 되는 미배치로 되살아나 재배치 센터로 다시
  흘러간다 — 「새 소속으로 다시 시작합니다」라고 말하는 화면이 목적지를 안 받으면 그 문장이
  거짓이 된다. 두 도메인의 쓰기라 `server/workflows/user-rehire` 가 묶는다(도메인끼리는 서로를
  못 부른다). **순서가 계약이다** — ① 상태 전이 ② **옛 활성 소속 정리** ③ 새 소속 배정.
  - ①이 먼저인 이유: 배정의 `assertMemberAssignable` 이 대상의 재직 여부를 본다. 뒤집으면
    재입사가 자기 자신의 재직 검사(퇴사 상태)에 걸린다.
  - ②가 **없으면 기능이 통째로 죽는다**: 퇴사는 `team_members` 행을 지우지 않으므로(팀 상세가
    비활성 멤버를 표식과 함께 계속 보여줘야 한다) 팀이 있던 사람은 전원 「이미 다른 팀에
    소속됨」으로 막힌다. 정리는 `clearActiveMembershipsInTx` 가 `member_remove` 감사와 함께
    한다. **마지막 팀장 가드는 부르지 않는다** — 세는 것이 활성 팀장인데 대상은 이미 퇴사라,
    부르면 유일한 팀장이 퇴사한 팀에서 재입사가 영구히 막힌다.
  - `teamId`·`teamRole` 은 계약상 **nullable** 이고 **유형별로** 강제된다. guest·fieldwork 는
    멤버십이 금지고(스펙 §1) 슈퍼어드민은 팀 소속과 무관하므로, 필수로 두면 그 계정들은 한 번
    퇴사한 뒤 영영 돌아올 수 없다. 화면도 그 계정에는 두 칸을 아예 감춘다.
  - 배정 실패는 워크플로가 `RehireTeamAssignmentError` 로 **사유 문구만 보존해** 감싼다 —
    워크스페이스 도메인 에러를 그대로 올리면 auth procedure 가 그 도메인을 import 해야 한다.
- **마지막 팀장 가드가 지키는 것은 "관리자가 남는가" 이지 "leader 행이 남는가" 가 아니다.**
  세는 것은 **활성** 팀장이고, **대상이 비활성이면 아예 묻지 않는다** — 그러지 않으면 유일한
  팀장이 퇴사한 순간 강등도 제외도 거부되어(활성 팀장 0명) 팀이 유령 팀장에 잠긴다.
- **클라이언트(고객사)는 계정이 아니라 링크로 들어온다**(ADR-0029, 2026-10-12). 연구원이 공유 설정
  모달의 클라이언트 블록에서 이 설문 전용 **`/client/<token>` 주소 + 공유 비밀번호**를 발급하고
  볼 화면을 칩으로 고른다. 외주 실사 링크와 **같은 테이블·같은 관리 표면**이고(`survey_access_links`
  의 `kind='client'`, `workspace.accessLinks` — 입력의 `kind` 는 기본값 없는 필수) 갈리는 것은 넷이다.
  - **열이 둘뿐이다** — `survey.view` + `operations.view`. 옛 게스트 열(`services/AGENTS.md` 「옛 계정 모델」)과 같은 집합이고
    (`CLIENT_LINK_CAPS`, 상수는 따로 — 두 모델의 수명이 다르다) 여기 없는 것이 「항상 차단」의
    정본이다. 탭 화이트리스트(`client_tabs`, 어휘·기본값·정규화는 `SurveyGuestTabs` 그대로)는
    capability 가 아니라 별도 축이라 **전부 켜도 열은 늘지 않는다**. 탭 저장은
    `accessLinks.setClientTab`(`survey.manageAccess`, 종류를 받지 않는다 — 서비스 WHERE 가
    클라이언트로 못 박혀 있다). **칩 하나와 그 값만 받는다** — 네 값을 통째로 받으면 화면이
    낡은 연구원의 저장이 남이 방금 끈 탭을 되살린다(넓어지는 쪽으로 조용히 틀린다, 2026-10-12
    리뷰). 서비스가 행을 `FOR UPDATE` 로 잠그고 나머지 셋을 잠근 행에서 읽는다. 옛 게스트
    계정의 탭 저장은 통째로 받는 모양 그대로다(입구가 닫힌 철거 대상이라 고치지 않았다).
  - **닫히는 조건이 다르다** — 아래 「닫힘 표」.
  - **입구에 조사 이름이 보인다**(외주와 같다, ADR-0029 덧붙임). 입구는 `noindex`, 콘솔은 `(console)` 아래.
  - **쿠키가 자기 콘솔에만 실린다** — `cl_<token>`, path `/client/<token>`
    (`accessLinkCookieName`·`accessLinkCookiePath`). 외주 쿠키가 `/` 인 근거(대리 응답이
    `/survey/…` 로 나간다)가 클라이언트에게는 없다. RPC 주소에 실리지 않으므로 **scoped 표면에
    닿는 길이 capability 판정 이전에 없다**. 지울 때도 **심을 때와 같은 경로**를 줘야 한다.
  - **탭은 매 요청 링크 행에서 읽는다**(주체 `LinkActor` 의 `clientTabs` — 세션 판정이 싣는다).
    쿠키에 싣지 않으므로 연구원이 탭을 끄면 클라이언트의 다음 화면 이동에서 닫힌다.
    `LinkActor`·`LinkAccessSubject` 는 종류 유니온(`LinkKindFacet`)이라 「외주인데 탭이 있는」
    조합이 타입상 만들어지지 않는다. **`linkKind` 는 필수다** — 「없으면 외주」로 접으면 종류를
    빠뜨린 클라이언트 링크가 외주의 여섯 칸을 얻는다.
  - **종류가 어긋난 토큰은 없는 토큰이다.** `loadLinkRow` 가 종류를 WHERE 에 걸어, 클라이언트에게
    준 주소의 접두만 `/fw` 로 바꿔 넣어도 비밀번호 화면까지만 보이고 어떤 비밀번호도 통하지
    않는다(반대 방향도 같다). 닫힘 화면조차 보이지 않는 것이 요점이다 — 닫힘은 「이 주소가 한때
    링크였다」를 알려 준다.
  - 콘솔 관문은 `assertClientLinkPageAccess(token, tab?)` — **설문 id 를 받지 않고 돌려준다.**
    접속 전·끊김·닫힘·없는 토큰은 입구로 redirect, **탭 밖은 사유 구분 없이 notFound**(주소
    조작으로 탭 구성이 확인되면 안 된다).
    판정만 뗀 `checkClientLinkAccess` 를 Route Handler 가 같이 쓴다. 딸린 칩은 부모 AND
    (`isClientLinkTabOpen`·`CLIENT_LINK_TAB_PARENT`).
  - **응답 내역은 직원 화면과 한 벌**(ADR-0047, 개인정보 열 포함). 단 **응답 id·대상 id 는 밖에 내주지 않는다**(공개 답 저장의 쓰기 권한) — 불투명 값·조회 키로.
  - 음성 검증: `client-link.realdb`(세션 — 종류 칸막이·중단 중 열림·종료 닫힘·세션 폐기·탭 반영·
    scoped 전수 위조)와 `client-console.realdb`(관문 — 탭·거부의 두 갈래·
    마스킹 투영), `capability-matrix-spec` 의 클라이언트 링크 열.
- **닫힘 표 — 무엇이 어느 문을 닫는가**(ADR-0029·0030). 세션 판정(`server/access-link` 의
  `isClosed`)과 capability 판정(`resolveLinkCapabilities`)이 **같은 표를 따로 본다** — 한쪽만
  닫히면 선 세션이 계속 움직인다.

  | 사유                  | 외주 실사 링크 | 클라이언트 링크 | 내부 콘솔 |
  | --------------------- | -------------- | --------------- | --------- |
  | 설문 **중단**         | 닫힘           | **열림**        | 열림      |
  | 설문 **종료**         | 닫힘           | 닫힘            | 열림      |
  | 설문 삭제 · 배치 대기 | 닫힘           | 닫힘            | 닫힘      |
  | 그 링크의 종료        | 닫힘           | (자기 것만)     | —         |

  중단은 「실사를 멈춘다」이고 종료는 「조사가 끝나 외부를 전부 닫는다」다. 클라이언트가 결과를
  가장 보고 싶어 하는 시점이 응답이 멈춘 뒤라 중단에는 열어 둔다. **넷 다 링크 행을 건드리지
  않는다**(자기 링크 종료만 `closed_at` + 그 링크의 담당 범위 해제) — 재개·종료 취소·재발행이 같은 주소·같은 비밀번호·같은
  쿠키로 다시 연다.

- **설문 종료는 중단과 별개의 상태다**(ADR-0030). `surveys.status='closed'` — 전이는
  `published ⇄ closed` 뿐이고(`operations.control.setClosed`, **`survey.edit`**, 조건부 UPDATE 라
  그 밖의 상태에서는 CONFLICT) **재발행이 published 로 되돌린다**. `isPaused` 와 독립이라 둘이
  함께 설 수 있다. 종료가 닫는 것은 둘이다 — 외부 링크(위 표)와 **새 응답**(루트 AGENTS.md 주의사항 18).
  내부 콘솔·분석·내보내기는 그대로다. 화면은 운영 헤더의 버튼 하나(`features/operations/survey-status-control`)다 —
  테스트 모드처럼 버튼은 상태(설문 중·설문 중단·설문 종료)만 말하고 메뉴를 열며, 중단과 종료는 그 안의 토글 둘이다. 「발행된 적 있는가」를 `status === 'published'` 로 묻던
  자리는 전부 고쳤고(`status_not_published` 술어·게스트 카드 진행 상태·발행 확인 문구),
  `tests/repo/survey-status-readers.test.ts` 가 `surveys.status` 를 읽는 서버 파일을 목록으로
  고정한다 — **새 독자가 붙으면 그 파일이 빨개지고, 종료를 어떻게 다룰지 정한 뒤 등재한다.**
- **[옛 모델 — 입구 닫힘, 철거 전] 게스트 계정 · 실사 초대 · 실사 콘솔 · 실사 업체** 네 절은 그 코드(`services/guests`·`fieldwork`·`fieldwork-orgs`)
  옆 `services/AGENTS.md` 「옛 계정 모델」로 내렸다 — 여는 화면이 없고, 그 서비스를 만질 때만 필요하다.
- **외주 실사 링크는 계정이 아닌 두 번째 주체다**(ADR-0026·0035). 연구원이 설문마다 **업체당 하나씩**
  전용 URL + 공유 비밀번호를 발급하고(`survey_access_links` 의 `kind='fieldwork'`, 0126·0134·0159 —
  목록만 `survey.invite`(참여자도 본다) · 나머지는 `survey.manageAccess`, 표면은 `workspace.accessLinks`)
  외주는 계정 없이 그 설문의 운영 콘솔에 들어온다. **링크의 종류는 둘이다** — 이 절은 외주 쪽이고
  클라이언트 링크는 위 절이다.
  capability 는 **정확히 아홉** — 실사 초대 열 넷(`survey.view`·`operations.view`·`contacts.view`·
  `contacts.writeAttempts`)에 ADR-0027 이 `responses.view`·`mail.sendSingle` 을, 12/02 덧붙임이
  `contacts.editInfo`(정보 수정)·`contacts.append`(대상 추가)를, 12/03 이 `contacts.export`(명단 받기)를 더했다. 옛 칸을 그대로 주면 딸려 오는 것이 있어 **칸을 쪼갰다** — 응답 삭제·복원·초기화·재응답 허용은
  `responses.manage`, 응답 내보내기는 `export.download`, 메일 탭은 `mail.send`/`mail.view`, 명단 관리(교체·병합·삭제·컬럼)는
  `contacts.manage` 로 남아 링크에게 닫혀 있다. 내부 열은 쪼갠 칸을 함께 얻는다.
  - **외주 링크는 설문당 여럿이다** — 활성 링크 유일 제약(과 `AccessLinkAlreadyIssuedError`)은 클라이언트에만
    남았다. 관리 표면은 종류가 아니라 **링크 id** 로 대상을 집고(`{ surveyId, linkId }`, 서비스 WHERE 는
    `activeLinkById`), 목록은 `list({ surveyId, kind })`(열린 링크, 순번은 종료 포함 발급 순)다. 구별은
    **연구원용 이름표**(`label`, 외주 전용 1\~40자, `setLabel`)이고 외주 콘솔·비밀번호 화면에는 싣지 않는다.
    이름은 `fieldworkLinkName`(이름표 ?? 「링크 N」), 내부 기록 줄은 「외주 · <이름>」(`linkEditorLabel`,
    맵은 `read-models/fieldwork-link-names` — 이름표 칸을 읽는 자리는 `fieldwork-link-names.test.ts` 가
    고정). 지목한 링크는 rpc 로그의 `targetLinkId`(주체와 다른 칸)다.
  - **한 브라우저 = 한 설문당 외주 세션 하나.** 접속 표면은 `replaceFieldworkSession` 을 지나 같은 설문의
    다른 `fw_` 쿠키를 지우고, 주체 판정은 그 설문의 산 세션이 정확히 하나일 때만 선다.
  - **업체가 볼 조사 대상은 담당 범위가 가른다**(`src/server/contacts/AGENTS.md` 「외주 담당 범위」).
    **종료가 그 링크의 범위를 같은 트랜잭션에서 푼다**(`closeAccessLink` → `{ released }`, 잠금 순서·세기는
    나누기 적용과 같다). 「나눈 적 있음」과 귀속 칸은 남는다.
  - **링크에 만료일이 없고 설문의 상태가 그 일을 한다** — 중단과 종료가 닫는다(위 「닫힘 표」).
    재개하거나 종료를 취소하면 **같은 주소·같은 비밀번호**로 다시 열리므로 만료가 아니라
    「중단 중 차단」이다. `isPaused` 는 **링크 주체만 보는 축**이다: 계정 열이 함께 닫히면
    실사 중단이 곧 운영 중단이 된다(연구원은 중단 중에도 콘솔을 쓴다).
  - **비밀번호 변경이 선 세션을 즉시 끊는다.** 쿠키가 `password_updated_at` 을 들고 다니고 매
    요청 DB 값과 **문자열로 대조**한다 — 시각의 대소가 아니라 값의 일치라 앱·DB 시계 오차와
    무관하다(계정 쪽 `sessions_revoked_at` 과 같은 발상).
  - **쿠키 이름이 `fw_<token>` 이다.** 업체가 두 조사를 병행하면 한 브라우저에 세션이 여럿
    서므로 이름이 고정이면 나중 조사가 앞선 조사를 덮는다. path 는 `/` 다 — 대리 응답이
    `/survey/...` 로 나간다.
  - **화면 정의는 내부 콘솔과 한 벌이다.** `/fw/<token>/operations/*` 가 같은 본문을 다른
    접두·capability·파티션으로 렌더한다(`src/app/_operations/` + `features/operations`).
    ADR 의 「화면을 따로 짜면 두 벌이 되어 한쪽만 고쳐진다」가 라우트가 둘이어도 지켜진다.
  - **외주임을 알리는 배지·배너가 없다.** 대리 응답도 응답자와 글자 하나 다르지 않고, 그래서
    `?fw=1` 힌트가 사라졌다 — 그 파라미터의 유일한 목적이 배너였다.
  - **귀속은 옆 칸이다**(0127·0133) — `contact_attempts`·`survey_responses`·`mail_campaigns`·
    `response_edit_logs` 의 `fieldwork_link_id`. 계정 칸과 **배타 CHECK** 로 묶이고, 주체에서
    파생시키는 `attributionOf` 가 잘못된 조합을 타입 단계에서 막는다. 회차·응답·캠페인은 저장만
    하고 화면에는 표시하지 않는다(조사 대상 표에 「기록자」 열을 만들지 않는다). **편집 이력만
    예외**다 — 원래 표시되는 기록이라 링크 행을 「외주」로 읽고, 외주 콘솔로 넘길 때는 연구원
    이메일을 걷는다(`ContactDetailScreen` 의 `hideStaffEmails` — 이력을 볼 자격과 내부 명단을 볼
    자격이 달라 capability 가 아니라 라우트가 정한다).
  - **단건 발송 창의 미리보기는 별도 표면이다**(`mail.preview.contactSample`, `mail.sendSingle`).
    템플릿 편집기의 `mail.preview.sample` 은 「첫 컨택」 폴백이 있는 메일 탭 표면(`mail.view`)이라
    그대로 열면 임의 컨택을 들여다보는 문이 된다 — 대상 지목이 필수인 짝을 세웠다.
  - **사내 실사원은 전용 모델이 아니다** — 설문마다 **전체 권한 참여자**로 초대되어 연구원과
    같은 콘솔에서 일한다. 공유 설정 실사 블록의 「내부 실사원」 세그먼트가 참여자 블록과 같은
    RPC 를 쓰고, 실사팀 소속을 묻지 않는다(실사팀은 그냥 팀이다 — 아래 「팀 종류」는 표시만 가른다).
  - **옛 실사 계정 모델(ADR-0019)은 공존하되 UI 입구를 잃었다** — 초대 블록에 이어 계정 발급과
    업체 관리 탭도 닫혔다(`src/server/auth/AGENTS.md` 「발급 입구는 닫혀 있다」). 철거는 별도 스펙이다.
- **대리 응답은 응답자와 같은 페이지이고, 구별은 귀속 컬럼 하나가 진다**(티켓 27, ADR-0019 → ADR-0026).
  외주가 「응답 대행」으로 여는 것은 응답자와 같은 `/survey/[id]?invite=…` 이고 **글자 하나 다르지 않다** —
  대행 배너와 그것을 물을지 정하던 `?fw=1` 힌트는 ADR-0026 이 걷었다. 판정은 **귀속과 차단에만** 쓰인다.
  - 판정 코어는 **`server/fieldwork-proxy`** — `data-scope`·`survey-access`·`access-link` 와 나란하다.
    판정이 도메인 하나에 속하지 않아서다. RPC 어휘로 옮기는 짝은 `rpc-fieldwork-proxy` 다.
  - **입력은 초대 토큰과 세션 쿠키 둘뿐이다.** 화면이 링크·사용자 id 를 실어 보내면 누구든 남의 이름으로
    귀속을 위조하므로 계약에서 뺐다(`FieldworkProxyContext`). 쿠키가 여럿이면 초대 토큰이 속한 설문 id 가
    고른다. 계정 세션도 링크 쿠키도 없으면 첫 줄에서 끝난다 — 응답자 경로의 비용 0 이 계약이다.
  - **귀속은 행 id 가 확정된 뒤 한 번 찍는다**(`stampFieldworkAttribution`) — 진입 서비스마다 인자로
    흘리면 분기(버전 이관 재개·기존 행 물려받기·대상자 테스트 lane)마다 챙겨야 한다. **컨택 일치를 함께
    건다**(세션 폴백이 남의 행을 돌려줄 수 있다). **null 로 덮어쓰지 않는다** — 외주가 시작한 행을
    응답자가 이어받아도 그 응답은 일부가 대행이다.
  - **차단 둘(`blocked`)** — 담당 범위 밖 대상(`out_of_share` → NOT_FOUND, 완료 여부보다 먼저 판정해 범위
    밖 대상의 상태를 드러내지 않는다)과 **삭제되지 않은 완료 응답**이 있는 대상(`completed` → FORBIDDEN —
    연구원이 불량 응답을 지우고 재실사를 지시하는 동선을 위해 삭제된 것은 세지 않는다). 둘 다 **대행
    세션에만** 걸고 응답자 본인에게는 걸지 않는다(재응답 정책 불변).
  - 음성 검증은 `fieldwork-proxy.realdb.test.ts`(귀속·응답자 null·자격·진입 분기·완료 거부)와
    `fieldwork-share-single-target.realdb`(범위 밖 대행).
