# 데이터베이스 스키마 — src/db/schema

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 자동으로 실린다 — 표·열 상세는 아래 표의 파일별 문서에 있다.
> 공통 규칙(주의사항·코드 컨벤션·CI 게이트)은 루트 `AGENTS.md` 에, 마이그레이션 번호는 `supabase/AGENTS.md` 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

## 데이터베이스 스키마

스키마 파일은 도메인별로 분리: `auth.ts`, `workspace.ts`, `surveys.ts`, `survey-documents.ts`, `contacts.ts`, `mail.ts`, `mail-billing.ts`, `r2-lifecycle.ts`. JSONB 컬럼의 문서 형태(어휘)는 `src/shared/contracts/<domain>.ts`에 두고 스키마가 `$type<>`로 참조한다(DB→shared 단방향). 영속 질문 필드 SSOT는 `question-persisted-fields.ts`. `users.status`·`users.user_type` 컬럼 어휘와 **허용 상태 전이표**(`USER_STATUS_TRANSITIONS`) SSOT는 `shared/contracts/auth.ts`, 사용자 관리 RPC 입출력은 `shared/contracts/auth-io.ts`. 팀 어휘(`teams.status`·`team_members.role`·감사 action)와 팀 관리 권한 술어, 그리고 `surveys.visibility` 어휘 + **화면 표기 SSOT**(`SURVEY_VISIBILITY_LABEL` — 「팀 공개」/「초대된 멤버만」, "팀 전체" 금지), `survey_participants.kind` 어휘와 제외 권한 술어(`canRemoveSurveyParticipant`), 내 태그 색 어휘·이름 규칙(`personalTagColorValues`·`normalizePersonalTagName`)은 `shared/contracts/workspace.ts`, 팀 RPC 입출력은 `shared/contracts/workspace-io.ts`.

### 표 상세 — 스키마 파일마다 한 문서

**스키마 파일의 표·열을 더하거나 바꾸기 전에, 그 파일의 문서를 먼저 읽는다.** 열마다 붙은 결정과 함정(앱 생성값 NOT NULL 2단계 배포 ·
CHECK 어휘 사본 · 배타 칸 · 스냅샷 밖 라이브 칸 등)은 거기에만 있다. 스키마 파일 맨 위 주석도 같은 문서를 가리킨다.

| 스키마 파일 | 읽을 문서 | 담긴 표 |
| --- | --- | --- |
| `auth.ts` | `src/db/schema/auth.md` | 계정·세션·크리덴셜·상태 전이 감사 |
| `workspace.ts` | `src/db/schema/workspace.md` | 팀·멤버십·그룹·참여자·링크·담당 범위·소유 이동·개인 표시 |
| `surveys.ts · survey-documents.ts` | `src/db/schema/surveys.md` | 설문·문항·응답·버전·이력·보관함·조사표 |
| `contacts.ts` | `src/db/schema/contacts.md` | 명단·개인정보·회차·컨택원·수정 기록·이월 응답 |
| `mail.ts · mail-billing.ts` | `src/db/schema/mail.md` | 템플릿·회차·수신자·링크 클릭·웹훅·비용 정산 |
| `sms.ts` | `src/server/sms/AGENTS.md` 「표와 열」 | 문자 표 일곱(0180·0182·0183·0187) — 회차·수신자·수신거부 번호·발신번호 등 |
| `sms-billing.ts` | `src/server/sms/AGENTS.md` 「최근 문자 상태 · 문자 달 정산」 | 문자 달 정산 확정 · 팀별 · 설문별(0186) |
| `r2-lifecycle.ts` | `src/db/schema/r2-lifecycle.md` | 유예 삭제 큐·발송 장부·참조 인덱스 |

### 주요 관계

```
surveys (1) ─┬─ (N) survey_documents ── (N) survey_document_anchors
             ├─ (N) question_groups ── parentGroupId (self-ref)
             ├─ (N) questions
             ├─ (N) survey_responses ─┬─ (N) response_edit_logs
             │                        ├─ (N) response_migration_history
             │                        ├─ (N) test_response_attempts
             │                        └─ (1) contact_targets [optional 매칭]
             ├─ (N) survey_versions ── (N) survey_responses [versionId]
             ├─ (N) contact_uploads ── (N) contact_targets
             ├─ (N) mail_templates ── (N) mail_campaigns
             ├─ (N) mail_campaigns ── (N) mail_recipients ─┬─ (1) contact_targets
             │                                              └─ (N) mail_link_clicks
             └─ (N) sms_campaigns ── (N) sms_recipients ── (1) contact_targets (문자 — sms/AGENTS.md)

contact_targets ─┬─ (N) contact_pii (암호화 PII)
                 ├─ (N) contact_attempts (결과 회차)
                 ├─ (N) contact_target_edit_logs (대상 정보 수정 현황)
                 ├─ (1) contact_prior_answers (이월 응답)
                 └─ (1) contact_assignments [optional — 지금 맡은 컨택원, 같은 isTest]

saved_questions / saved_lookups / saved_cells / question_categories (standalone)
mail_billing_periods ── (N) billing_team_shares ── teams
mail_billing_settlements ── (N) mail_billing_settlement_teams · mail_billing_settlement_surveys
webhook_events / sms_optout_numbers (standalone)
r2_deletion_candidates / r2_sent_keys / r2_key_refs (standalone — 키 문자열로만 연결)
```
