# 프론트 기능 묶음 — src/features

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 읽는다.
> 공통 규칙은 루트 `AGENTS.md`, 마이그레이션 번호는 `supabase/AGENTS.md`.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

## 디렉터리 구조

```
src/
├── features/                   # 프론트 기능 묶음 8개 (UI·훅·스토어·query 훅을 기능 단위로 — 레이어 규약 아님, FSD 아님)
│   │                           # 의존 방향(ESLint): survey-builder → survey-response → question-renderer 단방향
│   │                           # operations·analytics·workspace·guest-console·fieldwork-console 은 각각 독립(서로 import 0)
│   │                           # builder → response 는 2건만 남았고 **둘 다 의도된 공유**다(옵션 텍스트 사이드카 저장소).
│   │                           # 인용값 계산이 양쪽에서 같은 입력을 봐야 해서 저장소를 하나로 둔 것 — 떼면 resetResponseState 의 원자적 리셋이 갈린다
│   │                           # UI 가 서버에서 가져올 수 있는 건 없다 — @/server 전면 금지(타입 포함), 모양은 @/shared/contracts 로
│   │                           # 루트 잔류 기준: ① 복수 하위 묶음이 소비하는 공용 조각 ② app 라우트가 직접 여는 진입점만 — 단일 묶음만 소비하면 그 묶음 안으로
│   │                           # 루트 개수는 목표가 아니라 이 기준의 결과다(2026-08-25 전수 실측: 72파일 중 이동 1건). 새 묶음의 진입점은 폴더 안(table-editor 방식), 기존 group-manager·condition-card 는 유지
│   ├── survey-builder/         # 설문 편집기 + 설문 목록 (195개) — importer 그래프의 닫힌 묶음대로 폴더화
│   │                           # 설문 목록(survey-list/groups)·공유 설정(sharing)·질문 목록·조사표 오서링·질문 편집·표 편집기(cell-editor)·조건·LUT·수식 …
│   │                           # 하위 폴더 지도와 폴더 위상(DAG)은 `src/features/survey-builder/AGENTS.md`
│   ├── question-renderer/      # 두 화면(빌더 미리보기·응답 페이지)이 함께 쓰는 렌더 조각 (102개) — 어떤 feature 도 import 하지 않는다
│   │   │                       # 질문 렌더러가 주지만 화면 공용 조각도 여기가 집이다 — 응답 헤더·루트 그룹 배지·검증 배너
│   │   │                       # 셀 본문 cell-text·순위형 클릭 ranking-click-select·보기 소스 표 셀 컨트롤 choice-table-cell-control/gated-cell·상세기재 줄 option-text-row·행 단위 그룹 카드 mobile-row-group-cards 도 여기 (2026-09-15 병합 — 스토어 직접 구독 대신 response-sources 주입 계약으로 옮겨 적었다)
│   │   │                       # pdf-page-view(조사표 한 쪽 렌더, 빌더·응답 공용) 도 루트
│   │   │                       # survey-locale-context(다국어 현재 언어 주입 — SurveyLocaleProvider·useSurveyLocale(미정 null)·useInlineSurveyLocale(미정이면 'ko'), 아래 "다국어 설문") 도 루트
│   │   ├── cells/              # 표 셀 렌더러
│   │   ├── hooks/              # 표 레이아웃·동적 행·응답 쓰기 채널 훅 + 행 반복 use-row-repeat·행 차례로 열기 use-staged-rows·입력 형식 use-input-format-field·포커스 use-field-focus
│   │   └── utils/              # 표 그리드·모바일 표시 순수 계산 + renders-as-table·trailing-coalescer·effective-option-texts + anchor-geometry·anchor-outline(조사표 좌표) + ranking-mobile-sections(순위형 모바일 구간) + 입력 형식 파서 input-format·응답 품질 text-quality/cell-text-quality·단독 선택 exclusive-choice·순위 클릭 ranking-click·보기 그룹 외곽선/섹션 라벨 choice-group-outline/section-label · 모바일 보기 그룹 보기 모양 choice-group-mobile-view/section-view · 원본 한 줄 choice-group-original-line · 척도 막대 투영 choice-group-scale-bar(빌더 진단도 소비)·행별 척도 row-scale-bars (input-format·text-quality/cell-text-quality·exclusive-choice 는 builder·response 도 소비하고 나머지는 렌더러 전용 — 여러 feature 가 쓰는 순수 규칙은 방향상 가장 낮은 renderer 가 소유, 2026-09-15)
│   ├── survey-response/        # 응답 흐름 (flow·lifecycle·step-views) (38개) — 렌더러만 import
│   │   ├── hooks/              # 응답 플로우 훅 + use-client-signals·use-keyboard-open
│   │   ├── lib/                # version-rebase·answer/numeric/required-option-text-validation·admin-edit·quota-gate·hover-follow·split-viewport·format-normalize(제출 전 형식 정규화)·prior-answer-prefill(이월값 프리필·회수)·completion-screen(완료 화면 문구)·localized-survey-texts(언어별 제목·설명·완료 문구 고르기) (순수)
│   │   │                       # system-text.tsx(시스템 글자 안내 화면 — 미정이면 세 언어 세 줄) 도 루트
│   │   │                       # response-document-pane(응답 화면 좌측 조사표)·step-views/demand-checklist(판정 체크리스트) 도 이 묶음
│   │   ├── step-views/         # 스텝 단위 화면
│   │   └── stores/             # survey-response-store(실응답)·live-response-sources — 미리보기용 test-response-store 는 survey-builder/stores
│   ├── operations/             # 운영 콘솔 (88개) — contacts·profiles·report·quota·mail-campaign·mail-template·filters·demand(문항 수요 집계 표)
│   │   ├── hooks/              # use-auto-fade-message·use-search-params-mutator
│   │   └── queries/            # use-contacts·use-campaigns·use-file-cleanup
│   ├── analytics/              # 차트 및 리포팅 (23개)
│   ├── workspace/              # 워크스페이스 관리 (21개, 티켓 03 신설) — 사용자 관리 + 내 프로필 + 팀 관리 + admin 셸
│   │   │                       # + 재배치 센터. 진입점은 폴더 안
│   │   ├── admin-shell/        # admin 공통 셸 (티켓 08, .pen FLOW 6-1) — admin-shell 진입점(레이아웃이 연다)
│   │   │                       # + sidebar(로고·메뉴)·team-switcher(팀 전환+메가리서치)·sidebar-profile(프로필·로그아웃)
│   │   │                       # + sidebar-menu(순수 메뉴 판정 — 미배치는 프로필만)
│   │   │                       # + sidebar-group-tree(설문 그룹 3단계 트리 — 협업 그룹은 아래에 평평하게). 범위 전환 시 쿠키 기록
│   │   │                       # + 전체 캐시 stale 처리(재조회·RSC 갱신 없음)를 한 곳에서 한다
│   │   │                       # + sidebar-participation-tree(**실사팀 범위만** — 「설문 목록」·그룹 트리 대신 「참여 중」 →
│   │   │                       #   소유 팀 줄(?team=) → 폴더·미분류(?ungrouped=1). 수치는 participation-tree 순수 계산이
│   │   │                       #   응답 수 없는 요약 조회 read.listSummaries 에서 센다 — 서버가 목록과 같은 범위 조건, 0139)
│   │   ├── field-styles.ts     # 폼 필드 클래스 — 사용자 관리 모달 3종과 프로필·팀 모달이 함께 쓴다(루트 잔류 기준 ①)
│   │   ├── account-vocabulary.ts # 계정 표시 어휘(유형·상태 라벨·상태 배지) — 사용자 관리·팀 관리·실사 업체 셋이 쓴다
│   │   ├── account-query-keys.ts # 사용자·업체 쿼리 키 — 업체 mutation 이 양쪽 캐시를 접어야 해서 루트에 있다
│   │   ├── segmented-choice.tsx  # 세그먼트 컨트롤 — 계정 정보 편집 모달(user-edit-modal)이 쓴다. 계정 생성 모달의 유형
│   │   │                       # 세그먼트는 발급 유형이 내부 하나로 줄며 사라졌다(ADR-0029)
│   │   ├── fieldwork-orgs/     # 실사 업체 관리 (티켓 24, .pen FLOW 10-4) — **여는 화면이 없다**(ADR-0029: 사용자 관리의
│   │   │                       # 「실사 업체」 탭을 걷었다. 옛 실사 계정 모델의 화면이라 철거 전까지 파일만 남는다) — fieldwork-orgs-view
│   │   │                       # + fieldwork-org-card(카드·계정 명단·종료 확인) + fieldwork-org-form-modal
│   │   │                       # + queries/use-fieldwork-orgs. **사용자 관리를 import 하지 않는다** —
│   │   │                       # 저쪽이 이 묶음을 부르므로 방향이 한쪽이어야 한다(계정 발급 모달은 상위가 연다)
│   │   ├── user-management/    # user-management-view 진입점(20명씩 쪽 나눔 · 이름·이메일·팀 검색 · 소속 필터(활성 팀·미배치) · 유형·직책·상태 열 정렬 · 기본 보기는 퇴사자 제외, 상태 정렬·상태 필터로 포함 — 순수 규칙은 user-list-arrange) + user-create-modal + user-row-actions
│   │   │                       # + user-reset-password-modal · user-rehire-modal
│   │   │                       # + queries/use-users. 어휘·쿼리 키는 루트로 올라갔다(티켓 24)
│   │   │                       # 케밥이 여는 액션은 availableUserStatusActions(전이표)가 정한다 — 화면이 표를 따로 들지 않는다
│   │   ├── profile/            # profile-view 진입점 + queries/use-profile — **세 계정 유형 공통 화면**(.pen FLOW 3-2)
│   │   │                       # 게스트·실사도 여기로 들어오며 이름·아바타·비밀번호만 보인다(이메일·직책은 내부만)
│   │   ├── reassignment/       # 재배치 센터 (티켓 14 — .pen FLOW 8-2~8-4·9-2): reassignment-view 진입점
│   │                       # + survey-reassign-view(단건 8-4) + user-assign-modal(8-3) + survey-assign-bar(9-2)
│   │                       # + assignment-fields(목적지·소유자·공개 범위 공유 필드) + reassignment-vocabulary
│   │                       # + queries/use-reassignment
│   └── team-management/    # team-list-view·team-detail-view 진입점 + team-form-modal(생성·설정 겸용)
│   │                           # + member-add-modal(pull 검색) · team-member-row(직책 인라인·역할·제외)
│   │                           # + queries/use-teams. 목록은 슈퍼어드민, 상세는 팀 소속도 연다(.pen FLOW 7)
│   ├── guest-console/          # 클라이언트 열람 콘솔의 화면 조각 (티켓 22) — **두 입구가 함께 쓴다**(게스트 계정 `/guest` ·
│   │                           # 클라이언트 링크 `/client/<token>`, ADR-0029). 조각은 자기 주소를 모른다: 셸은 homeHref·trailing 을,
│   │                           # 서브헤더는 basePath·backHref 를 주입받는다 — guest-shell(헤더바)·guest-home-view(부여 설문 카드)
│   │                           # ·guest-survey-header(서브헤더+탭, 허용 탭만 그린다)·guest-contacts-table
│   │                           # (마스킹 표 — operations 표를 안 쓰는 유일한 자리)·guest-vocabulary(탭↔주소)
│   │                           # ·guest-tab-strip(클라이언트 링크 콘솔의 탭 줄 — 운영 콘솔 탭 스트립과 같은 얼굴, 허용 탭만).
│   │                           # **guest-shell·guest-survey-header 는 이제 게스트 계정 입구만 쓴다** — 링크 입구의 화면 머리는
│   │                           # 운영 콘솔 헤더로 옮겼다(2026-10-12). 본문(`app/_client-console`)과 어휘·표는 여전히 한 벌이다
│   └── fieldwork-console/      # 실사 콘솔 (티켓 25·26, .pen FLOW 10-1·10-2) — fieldwork-home-view 진입점
│                               # 초대 설문 표 + 팀장 전용 「업체 전체」 세그먼트
│                               # + fieldwork-header-bar(헤더)·fieldwork-survey-header(서브헤더+고정 탭 둘)
│                               # + fieldwork-contacts-table(원본 표 — 복호 평문·결과 기록·메모 저장)
│
```

---

## 질문 유형

| 타입          | 설명               | 주요 속성                                                                                                                                                    |
| ------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `text`        | 단답형 텍스트      | placeholder, defaultValueTemplate, inputType(숫자·형식 5종), emptyDefault, numberFormat, textValidation, inputRows, inputAutoGrow                            |
| `textarea`    | 장문형 텍스트      | textValidation(최소 글자 수·의미 없는 입력 거부), inputRows(기본 4줄), inputAutoGrow                                                                         |
| `radio`       | 단일 선택          | options, choiceGroups, allowOtherOption, optionsAlign, defaultValueTemplate(명단 값 보기로 잠금 — `utils/choice-prefill`), scaleSlider, scaleSliderInTable   |
| `checkbox`    | 복수 선택          | options, choiceGroups, allowOtherOption, minSelections, maxSelections                                                                                        |
| `select`      | 드롭다운 단일 선택 | options, allowOtherOption                                                                                                                                    |
| `multiselect` | 드롭다운 복수 선택 | selectLevels (다단계 — 옵션 리스트는 selectLevels 내부 소유)                                                                                                 |
| `ranking`     | 순위형             | rankingConfig, optionsSource (manual\|table)                                                                                                                 |
| `table`       | 매트릭스/그리드    | tableColumns, tableRowsData, tableHeaderGrid, tableValidationRules, dynamicRowConfigs, rowRepeatConfig, stagedRowsConfig, sumConstraints, scaleSliderInTable |
| `notice`      | 안내문             | noticeContent, noticeBgColor, requiresAcknowledgment                                                                                                         |

공통: `titleHtml`(제목 서식본 — 아래 "셀 본문 부분 강조"와 같은 규칙), `requiredMessage`(필수 미응답 문구), `hideTitle`, `collapseButtonLabel`(문항 접어 두기 — 글자가 있으면 그 버튼을 눌러야 문항이 펼쳐진다, 검증 문제가 있으면 펼침, 0154) · `collapseAttachToPrevious`(그 버튼을 바로 앞 문항 설명 밑에 붙이기, 0155 · 둘 다 CONTEXT.md 「문항 접어 두기」), `pageBreakBefore`(수동 페이지 나눔), `answerQuote*`(이전 응답 인용), `displayCondition`, `distinctGroup`(문항 사이의 중복 불가 묶음 — 같은 이름의 radio·select 문항끼리 같은 보기를 고르면 「다음」에서 막는다. 화면 비활성은 없고 차단 검증만, 0171 · 판정 `question-renderer/utils/distinct-question-group` · 빌더 편집 칸 없음 · CONTEXT.md 「중복 불가 묶음」).

- **언어 문항**: `QuestionOption.locale`(`'ko' | 'zh' | 'en' | 'vi'`, 어휘 `@/types/survey-locale`) — 보기 하나 이상에 언어가 붙은 radio 문항이 그 설문의 언어 문항이다. `options` JSONB 안이라 마이그레이션 없음, 발행 스냅샷에 그대로 실린다. 빌더는 질문 편집 모달의 보기마다 「언어」를 고르고 둘 이상·첫 페이지가 아님을 경고만 한다(`survey-builder/lib/language-question-diagnostics`, 배포는 막지 않음). 동작은 아래 "다국어 설문".
- **그룹별 필수**: `ChoiceGroup.required`/`requiredMessage` (JSONB) — 미설정이면 질문 레벨 `required` 상속. 질문 필수여도 특정 그룹만 해제하거나 그 반대가 가능하며, 문구는 그룹 → 질문 → 기본 순 폴백.
- **최대 선택 개수 연동**: `maxSelectionsSource`(비그룹 checkbox 전용, 0130) — 숫자형 단답 문항의 응답값이 상한이 된다(「담당 팀 수만큼만 선택」). 참조값이 `unlimitedFrom` 이상이면 제한 없음, 못 읽으면(미응답·숨은 문항·1 미만) 고정 `maxSelections` 폴백. 판정은 `features/question-renderer/utils/dynamic-selection-limit.ts` 하나이고, 응답 화면·빌더 미리보기 디스패처가 `withResolvedMaxSelections` 로 상한을 갈아 끼워 렌더러는 고정 숫자만 읽는다. 참조 문항을 나중에 줄여 초과 상태가 되면 선택을 지우지 않고 `NumericIssue.kind: 'selection-max'` 로 「다음」을 막는다(클라이언트 전용). 발행 스냅샷에 실리므로 재발행해야 응답 페이지에 반영된다.
- **단독 선택 보기**: `QuestionOption.exclusiveChoice` · `TableCell.exclusiveChoice`(choice_opt 셀) — 「없음 · 해당 없음 · 모름」류. 체크박스 그룹 안에서 이것을 고르면 나머지가 풀리고 다른 보기를 고르면 이것이 풀린다(대칭, 단독끼리도 배타). 범위는 속한 그룹(일반 체크박스 문항은 문항 전체)이고, `exclusiveScope: 'table'` 이면 그 표의 모든 그룹을 비우고 필수·완료 판정도 표의 그룹 전부를 충족으로 본다(`hasTableExclusiveSelected`). 이 보기 하나로 최소 선택 수를 충족한 것으로 본다. 규칙은 `features/question-renderer/utils/exclusive-choice.ts` 하나이고 세 표면(일반 체크박스 · 레거시 보기 소스 표 · 보기 그룹 표)이 같이 쓴다. 명시 플래그만 동작하며 라벨 추정은 없다. JSONB 라 마이그레이션 없음. 분기 규칙의 `exclusive-check` 와 다른 개념 — CONTEXT.md "단독 선택 보기".
- **따라 선택**(`impliedCellIds`): 보기 칸을 고르면 적어 둔 칸도 함께 골라진다 — `implied-selection.ts`.
- **내용 선택 입력**(`textInputOptional`, 보기·칸): 상세 기재 보기를 고르고 글자를 비워도 필수 검증에 안 걸린다. 판정은 `requiresOptionText` 하나 — CONTEXT.md 「내용 선택 입력」.
- **필수 마스터 전파**: 질문 편집 모달의 "필수 질문" 토글 조작 시 표의 인터랙티브 셀 필수(게이팅 셀은 `requiredWhenEnabled`)와 그룹 오버라이드를 일괄 재설정한다. 상속이 아닌 조작 시점 복사 — `docs/adr/0021` · CONTEXT.md "필수 마스터 전파".
- **입력 형식**: `inputType`(단답형·표 input 셀)·`textInputType`(보기 상세기재)은 `'text' | 'number'` 에 더해 형식 6종(`mobile` · `phone` · `biz_number` · `corp_number` · `email` · `date`)을 받는다. 값 목록은 `@/types/input-type` 이 SSOT 이고 zod 두 곳(`lib/question/schema.ts`, `server/survey-builder/domain/question.ts`)이 그 상수를 쓴다. **형식과 `number` 는 배타** — 형식을 고르면 숫자 서식·초기값·계산 검증이 붙지 않는다. 판정·정규화·실패 사유는 `@/features/question-renderer/utils/input-format` 의 `parseInputFormat` 하나에서 나오고, 차단은 `NumericIssue.kind: 'format'`(클라이언트 전용)이다. 타이핑 단계에서는 번호 형식 4종이 **숫자와 하이픈만** 받는다(전화·휴대전화는 맨 앞 `+` 하나도 — 해외 번호, `filterFormatTyping`, 훅 `useInputFormatField.handleChange` — 세 표면 공용, 이메일은 제외). 정돈(자동 하이픈)은 여전히 blur 때 한 번이다. 날짜(`date`)는 숫자와 `. - /` 를 받고 blur 때 `YYYY.MM.DD` 글자로 정돈하며(키패드 `decimal`), 없는 날짜는 사유 `invalid_date` 로 막는다 — 저장·내보내기는 String. 이메일은 타이핑을 막지 않는 대신 한글·전각 글자를 검사 사유 `non_ascii`(「이메일은 영문·숫자로만 입력해 주세요」)로 blur·다음에서 막는다 — 한글 조합 중 글자를 떨어뜨리면 자판이 고장 난 것처럼 보이고 붙여넣기에서 조용히 다른 주소가 되기 때문이다. **DB 마이그레이션 없음** — `input_type` 은 enum·CHECK 없는 text 컬럼이고 셀·보기 쪽은 JSONB 안이다. 자세한 규약은 CONTEXT.md "입력 형식" · `docs/adr/0023`.
- **순위형 입력 방식** `rankingConfig.inputMode` (JSONB, 마이그레이션 없음): 미지정·`'dropdown'` 이면 **기존처럼 순위마다 드롭다운**, `'click'` 이면 보기를 눌러 순위를 매긴다 — 비어 있는 가장 낮은 순위에 들어가고 다시 누르면 해제(뒤 순위 당김), 요약 줄에 `1순위 [보기번호]` 칩 + 순위초기화, 기타·상세기재 입력칸은 그 보기 행 안에 있고 순위가 매겨져야 활성화. 순수 로직은 `features/question-renderer/utils/ranking-click.ts`, UI 조각은 `features/question-renderer/ranking-click-select.tsx`. 표 소스는 내장 표의 `ranking_opt` 셀을 `TablePreview renderCell` 로 같은 얼굴로 그리고, 그룹별 순위는 그룹마다 요약 줄·표는 하나. 응답 모양(`{rank, optionValue}[]`)은 두 방식이 같아 저장·검증·내보내기 무변경. **표 안 ranking 셀은 항상 드롭다운이고, `allowDuplicateRanks` 가 켜지면 클릭을 골라도 드롭다운**이다(클릭으로는 같은 보기를 두 순위에 둘 수 없다).
- **좌측 고정 열**: `stickyColumnCount` — 표를 그리는 문항(table + 내장 테이블을 쓰는 radio/checkbox/ranking) 공용. NULL=자동 판정(왼쪽부터 연속된 정적 셀 열까지), 0=고정 안 함, 1~3=명시 지정. 기본을 0 이 아니라 NULL 로 둔 것은 회귀 방지다 — 0 이 기본이면 지금 고정된 표가 전부 풀린다. 명시 지정도 "스크롤할 열이 남는가"(지정값 ≥ 전체 열 수면 비활성)·"뷰포트 60% 를 넘지 않는가"(최소 1열 유지) 두 가드는 통과해야 한다. 또 고정 경계는 colspan 셀 한가운데를 자르지 않는다 — 본문이 `cellIndex < stickyColCount` 로 sticky 를 걸어, 여러 열을 덮는 셀이 sticky 가 되면 스크롤 시 뒤쪽 열 위를 덮으며 따라오기 때문이다(척도 응답이 colspan 으로 전 열을 덮는 표는 지정해도 라벨 열까지만 고정된다). 판정은 `features/question-renderer/utils/table-grid-utils.ts` 의 `computeStickyLeftColumns`. 가로(헤더) 고정은 옵션이 아니라 표 길이에 따른 자동 그대로다.
- **화면 폭에 맞춰 표 줄이기**: `fitTableToWidth`(문항별, 기본 꺼짐) — 패드 폭에서만 열 폭을 비율로 줄인다. `question-renderer/AGENTS.md`.
- **척도 평균**: `scaleMeanEnabled` — 운영 콘솔이 켜고 끈다(빌더는 쓰지 않는다). `features/operations/AGENTS.md`.

### 테이블 질문 셀 타입

- `text`: 텍스트 표시 / `image`: 이미지 / `video`: 비디오 링크
- `checkbox` / `radio` / `select`: 선택 입력
- `input`: 텍스트 입력 (inputType `number` 시 숫자만, 형식 5종 지정 시 형식 검사, 평문 모드면 `textValidation` 응답 품질 검사 — 최소 글자 수·의미 없는 입력 거부). `inputRows`(2 이상)면 여러 줄 입력칸이고, `inputAutoGrow` 를 켜면 입력한 만큼 칸과 행이 자란다(줄 수는 최소 높이, 켠 셀만 — 기존 고정 높이 보존, 숫자·형식 칸은 한 줄 고정, `hooks/use-auto-grow-textarea`). `inputWidth`(px)를 주면 셀 폭을 채우지 않고 그 너비로 고정되며 셀 가로 정렬을 따르고 오른쪽 단위 글자가 바로 뒤에 붙는다(레거시 보기 소스 표의 input 셀도 같음. 계산 칸(calc)도 같은 필드를 빌더 계산 탭의 「값 너비」로 따른다 — 같은 열의 입력칸과 너비를 맞추면 값·단위 자리가 맞는다. 세로 카드 — 모바일 행 카드·드릴다운 카드 목록 — 만 `ignoreInputWidth` 로 무시하고, 드릴다운 안 원본 행 표·행별 원본 같은 px 격자는 적용). 셀 공통 `hideRightBorder` 는 응답 화면·미리보기에서 오른쪽 세로선을 안 그려 다음 셀과 한 칸처럼 이어 보이게 한다(빌더 편집 격자는 그대로) — 년 칸 | 월 칸 같은 "한 셀에 입력 둘" 요구는 이 둘로 푼다. 좌측 고정 열의 마지막 셀에 켜면 고정 영역과 스크롤 영역 사이 선도 사라지니 거기엔 쓰지 말 것. 격자선 클래스는 `features/question-renderer/utils/table-grid-utils.ts` 의 `getCellBorderClasses` 하나다. 머리글에도 같은 이름의 옵션이 있다(`HeaderCell`·`TableColumn` 의 `hideRightBorder` — 칸마다 또는 「전체 헤더 스타일」로 한 번에, 클래스는 `getHeaderRightBorderClass`). 표의 마지막 열에 닿는 머리글 칸은 켜도 지우지 않는다. `piiEncrypted` 셀 플래그로 그 셀 응답값만 암호화 저장 (질문 단위 토글과 같은 규칙, 파기 스윕의 현행 본문은 0143)
- `ranking`: 셀 내부 랭킹 (셀별 옵션 + 순위 드롭다운 N개)
- `ranking_opt`: 이 셀이 질문 레벨 ranking 의 옵션 소스
- `choice_opt`: 이 셀이 질문 레벨 radio/checkbox 의 옵션 소스. 칸에 `optionCode`(변수번호, 예 `opt01`)를 적으면 일반 보기처럼 변수명 숫자 자리에 쓴다(`D2_1_opt01`·`D2_1_opt04_text`). 비우면 종전대로 순번 — 빌더 편집 폼에는 칸이 없다(`kept`)
- `calc`: 수식 기반 읽기 전용 계산 셀

> **중복 불가 묶음** (`cell.distinctGroup`, select 셀, 테이블 유형 전용): 같은 묶음 이름의 선택 칸끼리 같은 보기를 두 번 고를 수 없다. 화면 비활성과 검증이 `features/question-renderer/utils/distinct-select-group.ts` 하나를 쓰므로 둘이 넘기는 보이는 칸 범위(`visibleCellIds`)를 같게 유지할 것(`hidden-cell-screen-parity.test.tsx` 가 대조).

> **목록에서 찾기** (`cell.lookupSearch`, input 셀 — CONTEXT.md 「목록에서 찾기」가 정본): 칸을 누르면 설문 참조표(LUT) 목록이 선택 상자처럼 펼쳐지고 글자를 치면 좁혀지며, 고르면 이 칸과 **같은 표의** 지정 입력 칸(법인·사업자번호 등)을 한 번에 채운다. 목록 밖 값도 직접 적을 수 있고 저장되는 것은 글자뿐이라 저장·검증·내보내기 무변경, 마이그레이션 없음. 판정 `features/question-renderer/utils/lookup-search`(검색 정규화·채울 값 — 대상 칸 형식으로 정돈, 가려진 칸·잠긴 prefill 칸 제외), 여러 칸 쓰기는 `useCellResponse` 의 `patchValues` → `InputCell` 의 `onPatchValues`, 표 셀 정의는 `useGatingTableCells`, 참조표는 `useSurveyLookups`(빌더 편집 목록도 공급한다). 빌더 설정은 `table-editor/cell-editor/lookup-search-fields`(채울 칸 이름은 `utils/lookup-fill-targets` — 같은 행 앞 글자 칸 첫 줄). 셀 필드 정책은 폼 소유·보관함 제외, 복제·행 반복의 칸 id 이동은 `remapCellRefs`. 평문 한 줄 칸·테이블 유형 문항 전용.

> **상세 기재 입력칸을 표 아래에** (`cell.optionTextBelowTable`, 테이블 유형 전용): 격자 표(`OptionTextBelowTableHost` 가 감싼 곳)에서만 옮기고 호스트 없는 모바일 카드는 종전대로 칸 안이다 — 칸 옵션만 보고 접으면 입력칸이 어디에도 없게 된다. 판정 `features/question-renderer/utils/option-text-below-table.ts`.

> **보기 칸 안 상세 기재**(`cell.optionTextInCell`): 입력칸을 보기 칸 안 라벨 옆에 그린다 — CONTEXT.md 같은 이름 항목.

> **제목 아래 입력칸 · 조각 좌우 반전 · 조각 한 화면 칸 수 · 이미지 크게 보기 · 보기 모양과 척도 슬라이더**: `question-renderer/AGENTS.md`.

> **셀 본문 부분 강조** (`cell.contentHtml`): 셀 편집 모달의 "셀 텍스트 내용"은 굵게·글자색·변수 삽입만 있는 축소 편집기(`components/ui/rich-text-editor/inline-rich-text-editor.tsx`, 스키마는 `inline-cell-extensions.ts`)다. **정본은 여전히 평문 `content`** 이고, 글자 일부에 색·굵게가 있을 때만 `contentHtml` 을 곁에 둔다(`serialize-cell.ts` 가 마크 유무로 판정, 마이그레이션 없음). 내보내기·SPSS 라벨·보기 라벨 파생·행 높이 측정·행 라벨 비교는 전부 평문을 보므로 무변경이고, 화면 표시만 `CellText`(`features/question-renderer/cell-text.tsx`) 가 서식본을 우선한다 — 토큰 치환은 `resolveCellTextHtml`, sanitize 는 `sanitizeCellHtml`(문단·줄바꿈·strong·span color 만). 셀 본문을 새로 그리는 자리를 만들면 평문을 직접 흘리지 말고 `CellText` 에 `html` 까지 넘길 것. 문단 = 평문의 한 줄이라 "첫 줄만 굵게"는 첫 문단에 걸린다.

> **응답 칸 없는 표는 모바일에서 원본 표**: 글자·이미지·영상 셀뿐인 표(전시회 정보 같은 안내 표)는 고른 표시 방식이 아무것도 그리지 못할 때만 원본 표로 그린다(`interactive-table-response` 의 `displayOnlyTableNeedsOriginal`). 축 카드·행별 원본/척도·선택 행 원본 보기는 늘 원본 표로 가고, 「자동」·「행 단위 카드」·「행 단위 그룹 카드」는 「바로 표시」·「접기」를 지정한 글자 셀이 있으면, 「항목 단위 카드」는 표시 전용 카드가 하나라도 서면 저작자가 고른 카드 그대로다. 「항목 단위 카드」의 **표시 전용 카드** — 라벨 뒤에 「바로 표시」·「접기」 글자만 오고 입력 칸 없이 다음 라벨·행 끝이 오면 그 라벨을 제목으로 한 카드를 세운다(값 칸을 「바로 표시」로 둔 「라벨 | 값 | 라벨 | 값」 안내 표, 응답자 정보의 업체명). 세로 병합된 구분 라벨 뒤는 하위 항목이라 닫지 않는다.

> **드릴다운이 읽는 「모바일 카드 표시」**: 입력 드릴다운은 셀의 `mobileDisplay` 로 들여쓰기 표시 셀·묶음 머리·설명 셀·요약 블록을 가른다(`classifyTable` 의 `readMobileDisplay`). 쪼갠 섹션은 목차 열 출처 셀을 공유하므로 `section.identity` 로 찾을 것(`labelSourceCellId` 로 찾으면 충돌). 상세는 `classify-table.ts` 머리 주석.

> 테이블-소스 choice 응답값은 `cell.id` 임. value-match displayCondition에 코드("3" 등)를 넣으면 영구 미스매치. `resolveChoiceOptions` 사용.

### 테이블 검증 규칙

- 분기형(`tableValidationRules`): `exclusive-check` 배타적 선택 / `required-combination` 필수 조합 / `any-of` 최소 하나 / `all-of` 모두 선택 / `none-of` 선택 불가
- 합계형(`sumConstraints`): 좌변(선택 셀 합계 또는 `leftExpr` 수식) `eq|ne|gte|lte|gt|lt` 우변(리터럴 또는 `targetExpr` 수식), `tolerance`는 eq/ne 전용 절대 오차. `aggregate: 'count'` 면 좌변이 **입력된 칸 수**다 — 인터랙티브 셀 전부가 대상이고, 합계와 달리 전부 비었거나 표를 건드리지 않아도 검사한다("10행 중 하나 이상 입력" — CONTEXT.md "입력된 칸 수"). `severity: 'warn'` 이면 막지 않고 표 아래 노란 안내만 띄우고(`collectTableSoftWarnings`, 값을 고치면 사라진다), `when`(칸 활성 조건과 같은 모양)을 달면 충족할 때만 검사한다(경고·차단 공용 — 편집 화면은 없고 스크립트로 넣되, 빌더 제약 편집기가 칸 이름으로 풀어 보인다 `survey-builder/utils/describe-cell-condition`). 행 반복 `perRepeatBundle` 은 수식 셀 참조·조건 컨트롤러도 묶음마다 옮긴다 — 경고 문구의 `{묶음}` 은 그 벌 번호. `whenQuestion`(다른 문항 조건) · `countValues`(그 값을 고른 칸만 세기) · `acrossRepeatBundles`(반복 줄 전체를 한 제약으로)도 있다(CONTEXT.md "경고만 하는 제약")
- 검증 문구 자리표시자: 저작자 문구(합계 제약 `errorMessage` · 셀 수식 검증 `formulaErrorMessage` · 계산 칸 `calcValidation.errorMessage`)에 `{현재값}`·`{기준값}` 을 쓰면 검증에 쓴 실제 숫자로 바뀐다(`fillMessageValues`, numeric-validation). 쓰지 않으면 값은 드러나지 않는다 — 기준값 미노출은 기본 문구와 자리표시자 없는 문구에서 그대로다
- 차단 검증과 분기 규칙은 분리된 개념 — `docs/adr/0013-blocking-validation-separate-from-branch-rules.md` 참조
- 화면에 없는 칸은 어떤 차단 검증도 일으키지 않는다. 값으로 정해지는 숨김(행·열 차례로 열기 · 열지 않은 반복 벌 — 접힌 첫 벌 포함)은 `survey-response/lib/numeric-validation` 의 `VALUE_DERIVED_CELL_HIDERS` 등록부가, 행·열째 숨김은 `collectVisibleTableCells` 본문이 뺀다. 새 숨김 장치는 필수에서만 빼지 말고 등록부에 넣을 것 — `hidden-cell-validation-matrix.test.ts` 가 장치 × 검증 표 전부를 tsc 로 요구한다
- 빌더의 보기 value · 임시 문항 id 리매핑은 문항 안 조건 묶음 자리를 `survey-builder/utils/question-condition-groups` 한 곳에서 돈다. `Question` 타입에 조건 묶음 필드를 더하면 거기에 한 줄 — 옆 테스트가 컴파일러로 타입을 훑어 빠진 자리를 잡는다

### 행 반복과 차례로 열기

> 표 문항의 JSONB 필드 목록과 「choice 응답값은 `cell.id`」 규칙은 루트 AGENTS.md 주의사항 4에 있다.

**행 차례로 열기**(`stagedRowsConfig`, 0132, ADR 0028)는 행 반복과 다른 기능이다 — 구조를 펼치지 않고 가시성만 정하며 내보내기 열은 늘 나간다. 열린 행 수와 필수 범위는 저장하지 않고 값에서 파생한다(`features/question-renderer/utils/staged-rows.ts` 의 `deriveOpenStagedCount`). 응답 화면과 검증은 `resolveStagedRows` 로 구조가 성립할 때만 동작시킨다. 묶음에 넣을 수 없는 행·버튼 줄 배치는 그 머리 주석.

**행 반복**(`rowRepeatConfig`)은 동적 행 그룹과 다른 기능이다 — 저쪽은 빌더가 만들어 둔 행 풀에서 응답자가 고르는 것이고, 이쪽은 같은 모양의 칸을 원하는 벌 수만큼(최대 30, 기본 20) 반복하는 것이다. 설정은 분리하고 렌더 파이프라인(`use-dynamic-rows`)만 공유한다. 구조에는 저장 시점에 최대 벌까지 **실제로 펼쳐 둔다**(`lib/question/row-repeat.ts` 의 `expandRepeatRows`) — 응답값 키가 발행 스냅샷 안의 `cell.id` 로 유지되어 저장 경계·초안·이월 임포트·관리자 편집이 전부 무변경이다. **펼치기는 멱등**이어야 한다(이미 있는 벌은 행·셀 id 를 그대로 두고 템플릿 구조 변경만 전파). 표에 반복 블록을 켜면 그 표의 `rowCode` 를 **명시 발번**한다 — `buildTableCellVarName` 의 제로패딩 자릿수가 `rows.length` 기준이라 20벌로 펼치는 순간 같은 표의 비반복 행 변수명이 `r1` → `r01` 로 통째 바뀌기 때문이다. 내보내기는 모수 전체를 1회 스캔해(`lib/analytics/row-repeat-usage.ts`) 아무도 채우지 않은 뒤쪽 벌의 열을 뺀다(설문 전체 기준 — 분할 파일 간 열 구성이 갈리지 않도록). 필수 검증은 1벌만 본다 — 「적기 시작한 벌도 필수」(`requireStartedBundles`)를 켜면 값이 하나라도 든 벌도 본다(빈 채로 열어 둔 벌은 막지 않는다). 1벌 칸으로 만든 합계·칸 수 제약에 `perRepeatBundle` 을 달면 1벌과 적기 시작한 벌마다 복제해 검사한다(`resolveBundleSumConstraints` — 「원료 투입량 한 칸 이상」). 블록에는 입력·선택(드롭다운)·라디오·체크박스·글자 칸만 넣는다(`validateRowRepeatTemplate`). 복제 벌의 보기 id 는 템플릿 보기 id 에 벌 번호를 붙여 파생한다(`bundleOptionId`) — 상세 기재가 `__optTexts__[문항][보기 id]` 라 그대로 복사하면 한 벌의 「기타」 입력이 다른 벌을 덮는다. 라디오 묶음 이름도 같은 식으로 가른다(`bundleRadioGroupName`) — 내보내기가 표 전체에서 같은 이름을 변수 하나로 합친다. 단 한 행 안의(가로) 묶음만 넣을 수 있다 — 세로 묶음은 변수명이 `문항_열코드` 라 벌마다 겹친다. 1벌에 직접 지정한 엑셀 라벨은 복제 벌에 벌 번호를 붙여 잇는다(「연도」→「연도 ②」). 「변수명을 줄 번호로」(`rowRepeatConfig.flatRowCodes`, 기본 꺼짐)를 켜면 틀이 1줄인 반복의 벌을 `r01_01`·`r01_02` 대신 `r01`·`r02` …로 짓는다 — 미리 만든 행 표(행 차례로 열기)에서 바꿔도 변수명이 그대로다. 틀이 2줄 이상이거나, 다른 행 코드와 겹치거나, 밑동이 `_두 자리`로 끝나면(r_01 — 벌 접미와 구별되지 않아 다시 펼칠 때 잘린다) 무시한다(`canUseFlatRowCodes`). 같은 결로 열에는 「안 쓰면 내보내기에서 빼기」(`TableColumn.exportOmitIfUnused`)가 있다 — 응답 전체에서 아무도 안 채운 열의 변수를 내지 않는다(`lib/analytics/unused-column-usage`, CONTEXT.md 「안 쓴 열 빼기」). 화면에서 열을 `+` 로 하나씩 여는 것은 「열 차례로 열기」(`TableColumn.revealStep`, `features/question-renderer/utils/staged-columns`)다.

---

## 다국어 설문

같은 링크 하나로 한국어·中文·English·Tiếng Việt 조사표를 받고, 언어판끼리 같은 변수명으로 한 데이터 파일에 합친다(ADR 0034 · PRD `.scratch/multilingual-survey/PRD.md` · CONTEXT.md 「다국어 설문」). **다국어 아닌 설문은 화면 글자·변수명·내보내기 열이 한 글자도 바뀌지 않는다** — 그것이 반목표 1번이고, 모든 `locale` 인자의 기본값이 `'ko'` 인 이유다. 관리자 화면(빌더·콘솔·관리자 응답 수정)은 다국어화하지 않는다.

- **언어 문항 · 언어 묶음**: 언어 문항은 보기에 `locale` 이 붙은 radio(위 "질문 유형"), 설문당 하나 — 둘 이상이면 응답 화면 순서(`buildRenderSteps`, 그룹 순서 먼저)로 맨 앞 것만 쓴다. 언어 묶음은 켜진 표시 조건이 「언어 문항 value-match」 하나뿐인 그룹(NOT 으로 뒤집힌 것·두 언어를 함께 받는 것·조건이 섞인 것은 아님)이고 하위 그룹은 가장 가까운 묶음 조상의 언어를 물려받는다. 판정은 전부 `src/utils/survey-language.ts` 한 곳이다.
- **현재 언어**: 언어 문항의 지금 답이 가리키는 보기의 `locale` — 저장하지 않고 답에서 파생한다(`resolveCurrentLocale`). 다국어 아닌 설문은 늘 `'ko'`, 다국어 설문인데 아직 안 골랐으면 **미정**(`null`). 응답 화면이 `SurveyLocaleProvider`(`features/question-renderer/survey-locale-context`)로 내려 주고 감싸는 요소에 `lang` 을 단다. 렌더러는 `useSurveyLocale()`(미정 `null`) 또는 `useInlineSurveyLocale()`(미정이면 한국어)로 읽는다.
- **언어 페이지 자동 넘김**: 보이는 문항이 언어 문항 하나뿐인 페이지(`isLanguageOnlyPage` — 조건으로 숨은 문항은 세지 않는다)는 「다음」·진행 밴드를 그리지 않고 보기를 누르면 넘어간다. 모바일 하단 내비도 없고, 「언어 변경」으로 와서 돌아갈 곳이 있을 때만 「이전」 하나(`MobileBottomNav` 의 `previousOnly`)를 둔다(데스크톱 「이전」과 같은 규칙). 누른 이벤트 안에서 넘기면 답이 아직 없어 필수에 막히므로, 요청만 state 로 남기고 커밋 뒤 effect 가 「다음」과 같은 경로(`runNext`)로 넘긴다(한 렌더 안 연타는 한 번). 쿼터 첫 판정을 기다리는 사이 다른 보기를 누르면 기다리던 넘김은 낡은 답으로 계산된 것이라 버리고 쿼터 판정부터 지금 답으로 다시 한다(`LanguageAdvance.isSuperseded`). 이미 고른 보기를 다시 누를 때 radio 가 보내는 `null` 은 언어 페이지에서만 무시하고 넘긴다. 이 판정·요청·「언어 변경」은 `features/survey-response/hooks/use-language-page.ts` 한 곳이다. **관리자 응답 수정은 끈다** — 언어 페이지도 보통 페이지(한국어 「다음」)이고 「언어 변경」이 없으며 시스템 글자는 한국어다(내용 `lang`·언어별 제목은 응답자가 고른 언어).
- **언어 변경**: 진행률 줄 왼쪽 「언어 변경 · 语言 · Language」(그 설문이 제공하는 언어의 낱말만 — `languageSwitchLabel`) — 지금 페이지를 `stepHistory` 에 쌓고 언어 페이지로 간다(「이전」·뒤로 가기로 돌아온다). 다른 언어를 고르면 이전 언어 묶음이 숨으며 **기존 숨은 문항 규칙대로 답이 지워진다**(루트 AGENTS.md 주의사항 15 — 별도 장치 없음, 답을 옮기지 않는다). 같은 언어(같은 보기)를 다시 고르면 떠났던 페이지로 돌아간다(그 페이지의 방문 기록 칸을 걷는다). 다른 언어를 고르면 방문 기록을 처음 언어 페이지에 닿기 전까지로 잘라 「이전」이 숨은 이전 언어판 페이지로 가지 않는다.
- **언어별 설문 글자**: 제목·설명·완료 문구·자격미달 문구 넷만 `surveys.localized_messages`(0145)에 언어별로 둔다. 한국어는 기존 칸이고 빈 칸은 한국어로 폴백한다. 일시중지·쿼터 마감 문구는 라이브 설정이라 한국어 한 벌이고 비웠을 때의 기본 문구만 번역된다. 운영 콘솔의 중단 다이얼로그는 한국어 기본 중단 문구를 미리 채워 저장하므로, 응답 화면은 저장된 중단 문구가 그 기본 문구와 같으면 비운 것으로 보고 현재 언어의 기본 문구를 그린다(`already-responded-view`). 빌더 입력칸(`survey-builder/localized-text-fields`)은 **언어 문항이 있을 때만** 나온다(한국어 설명 칸이 원래 없어 언어별 설명 칸도 없다 — 조립 스크립트가 넣는다). 고르기는 `survey-response/lib/localized-survey-texts`(`pickLocalizedText`·`resolveHeaderTitle`·`resolveHeaderDescriptions`) — 미정이면 등록된 언어의 제목·설명을 한 줄(문단)씩 쌓는다(한국어 `title` 칸에 세 언어를 적지 말 것 — 관리자 목록·메일 변수가 그 칸을 쓴다). 읽기 방향은 0110 `screenedOutMessage` 와 같은 경로(스키마 · `SurveySettings` · 설정 저장 · `snapshot-builder` · `read-models/survey-structure` 의 `getSurveyWithDetails` · `use-survey-loader`)이고 tsc 가 못 잡는다.
- **시스템 글자 사전**: 응답 화면 시스템 글자는 `src/utils/system-strings.ts`(`systemText(key, locale = 'ko', values?)`)에서 나오고 저작자 문구는 번역하지 않는다. 한 줄 글자는 미정이면 한국어(`toInlineLocale`)이고, 여러 언어 쌓기(`SystemText`)는 언어가 정해지기 전 전체 화면 안내에만 쓰고, 쌓는 언어는 **그 설문이 제공하는 언어**다(`resolveOfferedLocales` → `OfferedLocalesProvider`). 화면 분기에 한국어 글자를 쓰지 않는다.
- **가드 테스트** `tests/repo/respondent-korean-literals.test.ts`: typescript 문법 트리로 응답 화면 두 묶음(question-renderer·survey-response)의 한글 리터럴(문자열·템플릿·JSX 글자, 주석·`console.*`·`logger.*`·`new Error` 인자 제외)을 모아, 사유 넷(저작 미완성 표시 · 표식/비교 값 · 관리자 전용 · 설문을 읽기 전)의 목록과 **양방향** 대조한다. 템플릿 비교 방식은 그 테스트 머리 주석. 응답 화면에 한국어를 새로 넣으면 사전으로 옮기거나 사유와 함께 목록에 적어야 통과한다.
- **공유 변수명 열 합치기**: 서로 다른 언어 묶음의 직접 지정(`isCustomSpssVarName`) 같은 변수명을 `generateSPSSColumns` 의 `languageSetLocales` 로 한 열로 접는다 — Raw·분할·.sav·.sps·배포 게이트 모든 소비자가 같은 옵션을 넘겨야 열이 갈리지 않는다. 대표는 한국어 구성원이고 값 라벨·.sav 변수 유형도 대표 것이라 언어판끼리 칸 유형을 맞출 것. 남은 언어판 열의 자리 규칙 포함 상세는 `mergeLanguageSetColumns` 주석.
- **중국어 줄바꿈**: 전역 `body { word-break: keep-all }`(한국어 어절 보존)은 띄어쓰기 없는 중국어 문장 전체를 한 덩어리로 만들어 화면 폭을 넘긴다 — 모바일 「下一步」 버튼이 밀려 사라졌다(2026-10-29). `globals.css` 가 `[lang|="zh"]` 과 그 안의 `.break-keep` 을 `word-break: normal` 로 되돌린다. 언어 문항을 고르기 전(세 언어가 함께 보이는 화면)은 한국어 규칙 그대로다. 새 화면에 `break-keep`·`keep-all` 을 쓸 때 중국어판에서 풀리는지 볼 것.
- **베트남어 글꼴**: Wanted Sans 에는 베트남어 글자(ơ·ư·ế …)가 대부분 없어 한 낱말이 두 글꼴로 갈린다 — `globals.css` 의 `[lang|="vi"]` 가 기기 글꼴을 앞에 둔다. 언어 보기 라벨은 제 언어의 `lang` 을 달아 언어 페이지(미정)에서도 「Tiếng Việt」·「中文」이 그 글꼴로 나온다. 언어 문항 제목처럼 미정 화면에 섞어 쓴 베트남어는 그대로 갈린다. 안내문 그림에 베트남어를 그릴 때는 Pretendard(베트남어 전부 지원)를 쓴다.
- **금액 읽기**: 숫자 칸 아래 읽기는 현재 언어를 따른다(`formatUnitReading`). `question-renderer/AGENTS.md`.
- **Raw 양식 이월 임포트**: 서로 다른 문항이 같은 변수명(대소문자 무시)을 쓰면 되읽지 않고 `unsupportedVarNames`(규칙 종류면 `skippedByRuleVarNames`)로 보고한다(`lib/contacts/raw-format-import`) — 모호한 값은 붙이지 않는다는 기존 원칙.
- **열린 위험(조립 담당)**: 휴대전화·전화 형식은 `+` 로 시작하는 해외 번호를 길이(8~15자리)만 보고 받는다. `+` 없이 적은 자국 번호는 여전히 막힌다 · 응답 머리 문구 블록(「통계법 제33조」 제목·상자 본문·한 줄 문구)도 번역되지만 해외 응답자에게 맞는지는 담당자 판단 — 빌더가 기본 문구를 칸에 채워 저장하므로 칸 글자가 한국어 기본 문구와 같으면 현재 언어의 기본 문구로 바꾼다(`lib/survey/response-header-config` 의 `localizeDefaultNoticeTexts`, 고친 문구는 그대로). 로고·문구 블록은 첫 페이지에만 나오는데, 첫 페이지가 언어 페이지면 언어를 고른 다음 페이지에 나온다(2026-10-28). 이 설문 조립은 별도 스펙 `.scratch/akei-expo-2026/PRD.md`.

---

## 쓰기·검사 경계 규칙

CONTEXT.md 에서 옮겨 온 호출부 규칙이다 — 용어의 뜻은 CONTEXT.md 에, 지키는 방법은 여기에 둔다.

- **응답 저장 실패는 갈래부터 가른다** (CONTEXT.md 「저장 실패 안내」). 저장 RPC 의 catch 는 서버가 일부러 막은 경우의 헬퍼(중단·테스트 링크·재발행)를 먼저 지나고 남은 오류만 `classifySaveFailure` 로 가른다 — 거꾸로면 테스트 링크 무효(CONFLICT)가 저장 불가로 잡힌다. 새 저장 경로도 `useSaveRetry` 채널에 결과를 알리고 `rescueContext`(실패 보관함 복구 재료)를 싣는다.
- **응답 쓰기는 질문 응답 쓰기 채널을 거친다** (CONTEXT.md 「질문 응답 쓰기 채널」). 새 응답 쓰기 지점은 모드 분기(isTestMode 스위치 등)를 만들지 말고 `features/question-renderer/hooks/use-question-response-writer.ts` 를 경유한다. 응답 원본이 주입돼 있는지·props 인지는 채널이 고르고, 호출자는 `mergePatch(patch)` 하나만 안다.
- **셀 편집 폼에서 필드 여럿을 함께 바꾸는 입력은 폼 동작으로** (CONTEXT.md 「셀 편집 폼 동작」). 그 규칙은 `cell-editor/utils/cell-form-transitions.ts`(순수 함수)가 소유하고 폼 훅 `use-cell-form` 이 `actions` 로 내놓는다 — 하위 탭은 setter 여럿을 이어 부르지 말고 이것을 부른다. 굵게 3지선다(굵게 없음 · 셀 전체 · 첫 줄만)는 공용 `CellStyleFields`(`table-editor/cell-style-fields.tsx`)의 조작이라 이 모듈로 옮기지 않는다.
- **잠금 면제는 `cellLockTemplate(cell)` 로 묻는다** (CONTEXT.md 「이월 값과 본문 프리필 토큰의 우선순위」). 표 input 셀의 「응답자가 고칠 수 있게」(`TableCell.prefillEditable`)를 켠 칸은 명단 값이 있어도 잠그지 않는다. 그래서 잠금 면제(형식 검사 · 응답 품질 검사 · 저장 경계의 형식 정돈)를 묻는 자리는 셀의 `defaultValueTemplate` 을 직접 읽지 말고 `features/question-renderer/utils/token-prefill.ts` 의 `cellLockTemplate(cell)` 을 거친다 — 직접 읽으면 고칠 수 있는 칸이 잠긴 칸처럼 검사를 면제받는다. 지금 이 판정을 지는 자리는 `numeric-validation`·`format-normalize`·`cell-text-quality` 다.
