# 조사 대상 표 — 명단·개인정보·회차·컨택원·수정 기록·이월 응답

> `src/db/schema/AGENTS.md`(이 폴더를 만지면 자동으로 실린다)에서 떼어 낸 표 상세다. **`contacts.ts` 의 표·열을 더하거나 바꾸기 전에 읽는다** —
> 열마다 붙은 결정·함정(2단계 배포·CHECK 사본·배타 칸 등)이 여기 있다. 각 스키마 파일 맨 위 주석이 이 문서를 가리킨다.

## 컨택 도메인 (contacts.ts)

```
contact_uploads            # 컨택 명단 엑셀 업로드 이력
├── id, surveyId, filename
├── uploadedRows, mergedRows, errorRows, skippedRows
├── mode                   # 업로드 병합 방식 (기본 replace)
├── mapping (JSONB), uploadedBy
└── createdAt

contact_targets            # 컨택 = 응답 대상
├── id, surveyId
├── resid                  # 설문별 자동 발번 — UI 라벨은 "시스템ID"
├── isTest                 # 테스트 파티션 여부
├── groupValue, attrs (JSONB)     # 엑셀 한 행 통째 Record<string,string>
├── inviteToken (UUID, UNIQUE)    # /survey/[id]?invite=<token>
├── inviteCode (UNIQUE)           # /i/<code> 짧은 초대 링크
├── unsubscribeToken (UUID, UNIQUE), unsubscribedAt
├── uploadId, responseId, respondedAt  # 응답 매칭
├── memo, contactMethod
├── assignmentId                  # 지금 맡은 컨택원 (0136, ON DELETE SET NULL — 컨택원을 지우면 배정 없음). 교체 업로드는 대상을 새로 만들어 풀린다
└── createdAt, updatedAt  (UNIQUE surveyId+isTest+resid)

contact_assignments        # 컨택원 — 이름 붙은 배정 묶음 (0136). 계정·로그인과 무관
├── id, surveyId (cascade), isTest           # 실/테스트 파티션마다 따로
├── name, order                              # UNIQUE surveyId+isTest+name · order = 필터 선택지·진척 보고 줄 순서
├── lastClauses (JSONB)                      # 마지막 교체 적용 조건 { source, value, op }[] (contacts 계약 ContactAssignmentClause)
└── lastAppliedAt, createdAt, updatedAt

contact_pii                # 컨택 PII 분리 저장 (암호화)
├── id, contactTargetId
├── fieldType, columnKey
├── cipher                 # 암호문
├── blindIndex             # 검색용 blind index
├── maskHint
└── createdAt  (UNIQUE contactTargetId+columnKey)

contact_prior_answers      # 이월 응답 — 지난 회차 응답 한 벌 (추적조사)
├── id, contactTargetId (UNIQUE, ON DELETE CASCADE)
├── answers (JSONB)        # survey_responses.questionResponses 와 동형
└── createdAt, updatedAt

contact_attempts           # 컨택 결과 회차
├── id, contactTargetId, attemptNo
├── resultCode, note, createdBy   # createdBy FK → public.users (0121, 티켓 26 이 채우기 시작)
├── fieldworkLinkId               # 이 회차를 넣은 외주 실사 링크 (0127, FK restrict)
│                                 #   **계정 칸과 배타** — contact_attempts_author_exclusive_check
├── createdByEmail                # 기록자 글자 스냅샷 (0152) — 계정이면 이메일, 외주 링크면 「외주」. 회차 목록 「기록자」 열. 그 전 회차는 NULL
└── createdAt  (UNIQUE contactTargetId+attemptNo)

contact_target_edit_logs   # 대상 정보 수정 현황 (0152) — 조사 대상 상세에서 손으로 바꾼 기록, 바꾼 쓰기와 같은 트랜잭션
├── id, surveyId (cascade), contactTargetId (cascade)   # 파티션 열 없음 — 대상이 이미 실/테스트에 속한다
├── action                        # info_edit | attempt_edit | attempt_delete | assignment_change (CHECK)
├── changes (JSONB)               # ContactTargetEditChange[] (shared/contracts/contacts) — 열·컨택원 이름은 그때 스냅샷, pii 는 값 없이 op 만, 값은 1,000자에서 자름
├── editedBy (text), editorEmail  # 편집자 — 계정은 id·이메일, 외주 링크는 `link:<링크 id>`·「외주」
└── createdAt                     # clock_timestamp — 잠금 뒤 줄 선 저장끼리 최신순이 뒤집히지 않게. INDEX (contactTargetId, createdAt desc)

contact_id_lists           # 필터 붙여넣기 ID 목록 저장 (0084) — 인라인 상한 2,000개 초과분
├── id, surveyId (cascade), ids (JSONB 정수 배열, 중복 제거·오름차순), idCount
├── createdBy, createdAt
└── URL 에는 `list:<id>:<count>` 토큰만 실림. 캠페인 filterSnapshot 이 토큰을 보존하므로 만료·정리 없음
```
