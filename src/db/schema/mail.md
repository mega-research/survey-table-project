# 메일 표 — 템플릿·회차·수신자·링크 클릭·웹훅·비용 정산

> `src/db/schema/AGENTS.md`(이 폴더를 만지면 자동으로 실린다)에서 떼어 낸 표 상세다. **`mail.ts`·`mail-billing.ts` 의 표·열을 더하거나 바꾸기 전에 읽는다** —
> 열마다 붙은 결정·함정(2단계 배포·CHECK 사본·배타 칸 등)이 여기 있다. 각 스키마 파일 맨 위 주석이 이 문서를 가리킨다.

## 메일 도메인 (mail.ts, mail-billing.ts)

```
mail_templates             # 메일 템플릿
├── id, surveyId, name, subject, bodyHtml
├── fromLocal, fromName
├── replyTo                # nullable — NULL 이면 발송 시점 소유자로 해석 (티켓 20)
├── attachments (JSONB), variablesUsed (JSONB)
├── deletedAt
└── createdAt, updatedAt

mail_campaigns             # 발송 회차
├── id, surveyId, mailTemplateId, runNumber, title
├── kind                   # bulk(단체) | single(단건, 1000001~) | fallback(대체 발송, 2000001~ — 0135 CHECK)
├── parentCampaignId       # 대체 발송의 원래 회차 (부모마다 대체 회차 하나 — 부분 유일 인덱스)
├── isTest                 # 테스트 파티션 여부
├── *Snapshot (subject/bodyHtml/from/replyTo/attachments/filter)  # 생성 시점 스냅샷 (replyTo 만 NULL — 아래 참조)
├── status                 # draft|queued|sending|completed|partial|cancelled
├── recipientCount, queuedCount, sentCount, deliveredCount,
│   openedCount, bouncedCount, complainedCount, failedCount,
│   skippedUnsubscribedCount  # webhook이 atomic delta로 갱신
├── createdBy, scheduledAt, startedAt, completedAt, archivedAt
├── fieldworkLinkId        # 단건 메일을 보낸 외주 실사 링크 (0133, FK restrict) — createdBy 와 배타 CHECK
├── dispatchHeartbeatAt    # 0177 — mail/AGENTS.md 「발송 줄과 속도」
├── fallbackEnabled        # 다음 순위로 보내기(0181, 기본 켜짐)
└── createdAt, updatedAt  (UNIQUE surveyId+isTest+runNumber)

mail_recipients            # 수신자별 status + Resend message id
├── id, campaignId, contactTargetId
├── emailSnapshot, inviteTokenSnapshot
├── emailColumnKey, sourceRecipientId  # 주소를 꺼낸 명단 이메일 열 · 대체 발송의 출처 수신자 (0135, 이전 행은 NULL)
├── fallbackPendingAt      # 대체 발송 처리 대기 (0137) — 반송·거부 전이와 같은 트랜잭션이 찍고 대체 발송 처리가 지운다
├── status                 # queued|sending|sent|delivered|opened|bounced|complained|failed|skipped_unsubscribed
├── resendMessageId, errorReason
├── sendAttemptedAt, sendLeaseToken, sendLeaseExpiresAt, sendPayloadSnapshot  # 중복 발송 방지 lease
├── sentAt, deliveredAt, openedAt, bouncedAt, complainedAt, archivedAt
└── createdAt, updatedAt  (UNIQUE campaignId+contactTargetId)

mail_link_clicks           # 링크 클릭 — 메일 본문 링크를 누른 기록 (0170, CONTEXT.md 「링크 클릭」, ADR 0042)
├── id, recipientId (cascade), clickedAt, ipHash, userAgent, createdAt   # 클릭 한 번이 한 줄, INDEX (recipientId, linkKind)
└── linkKind, linkUrl      # survey|unsubscribe|other (CHECK, 어휘 shared/contracts/mail). linkUrl 은 other 만 — 전용 토큰이 든 주소는 남기지 않는다

webhook_events             # Resend webhook idempotency dedupe (id = svix-id)
├── id, source, eventType, receivedAt
│                          # eventType = 알림 종류 그대로. 회신 전달(email.received)의 줄 종류는 `src/server/mail/AGENTS.md` 「회신 전달」

mail_billing_periods       # 메일 비용 정산 (요금제+결제일 시계열)
├── id, startDate (UNIQUE), billingDayOfMonth, planLabel
├── monthlyFeeKrw, includedEmails, overagePer1kKrw
├── note, createdBy
└── createdAt, updatedAt

# 팀별 정산 (0175 — ADR 0045). 팀은 teams, 설문의 팀은 surveys.team_id 다(정산 전용 팀 표 없음). 규칙은 `src/server/mail/AGENTS.md`
billing_team_shares        # 요금제 기간마다 팀 몫 (PK periodId+teamId, 기간 cascade · 팀 restrict). 합 = includedEmails 는 몫 저장이 기간 행을 잠그고 검사
mail_billing_settlements   # 정산 확정 한 번 = 한 줄(취소는 지우지 않고 cancelled*), 살아 있는 확정은 주기당 하나(부분 UNIQUE cycleStart)
└── _teams · _surveys      # 확정 때 팀별·설문별 숫자 — 이름 사본(teamName·surveyTitle), teamId·surveyId NULL = 미배정·받은 메일·지운 설문
```

> **회신 주소만 스냅샷 밖이다**(티켓 20) — 해석 규칙은 `src/server/mail/AGENTS.md` 「회신 주소」.
