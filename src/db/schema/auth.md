# 인증 표 — 계정·세션·크리덴셜·상태 전이 감사

> `src/db/schema/AGENTS.md`(이 폴더를 만지면 자동으로 실린다)에서 떼어 낸 표 상세다. **`auth.ts` 의 표·열을 더하거나 바꾸기 전에 읽는다** —
> 열마다 붙은 결정·함정(2단계 배포·CHECK 사본·배타 칸 등)이 여기 있다. 각 스키마 파일 맨 위 주석이 이 문서를 가리킨다.

## 인증 도메인 (auth.ts — Better Auth 관할)

```
users                      # 계정 (Better Auth user 모델 + 확장 컬럼)
├── id (uuid PK — 앱이 crypto.randomUUID 생성, DB default 없음)
├── name, email (UNIQUE), emailVerified, image
├── status                 # pending|active|rejected|suspended|departed — pending/rejected 는
│                          # 도달 불가 어휘(공개 가입 폐기, ADR-0018). DB default 'pending' 은 안전장치
├── isSuperadmin, jobTitle
├── organization           # 게스트 소속 기관 메모 (0113, nullable) — internal 은 팀·fieldwork 는 업체에서 소속을 얻는다
├── userType               # internal|guest|fieldwork (0112, NOT NULL default 'internal' + CHECK)
├── fieldworkOrgId         # 소속 실사 업체 (0120, nullable) — FK 는 마이그레이션 ALTER 가 만든다(순환 회피)
├── fieldworkRole          # leader|worker (0120, nullable) — 팀 역할과 별개 축
│                          # 위 둘과 userType 의 정합은 users_fieldwork_fields_check 가 지킨다:
│                          # fieldwork 면 둘 다 있어야 하고, 아니면 둘 다 NULL 이어야 한다
└── createdAt, updatedAt

sessions                   # 세션 (30일 만기 + 하루 1회 사용 시 연장)
├── id, token (UNIQUE), userId (FK cascade)
├── expiresAt, ipAddress, userAgent
└── createdAt, updatedAt

accounts                   # 크리덴셜 (비밀번호 해시 보유)
├── id, userId (FK cascade), accountId, providerId
├── issuer                 # better-auth 1.7 필수 — 이메일+비밀번호는 'local:credential'
│                          # UNIQUE(issuer, accountId)
├── password (해시), OAuth 토큰류(미사용 nullable)
└── createdAt, updatedAt

verifications              # 토큰 검증 (identifier 인덱스) — 현재 미사용(이메일 재설정 없음)

user_status_events         # 계정 상태 전이 감사 (append-only)
├── id, userId (FK restrict), fromStatus, toStatus
├── changedBy (FK restrict), reason
└── createdAt
```

> **선반영 주의**: 프로덕션·스테이징에는 5테이블이 2026-07-14 선반영돼 있다. `0111_better_auth_tables.sql` 은
> **빈 DB 재생 전용 — 프로덕션·스테이징에 적용 금지**, 적용 대상은 `0112_better_auth_v2_reconcile.sql`
> (user_type + issuer 백필 + 어댑터 기대 인덱스)뿐이다. RLS 5테이블 전부 ON(정책 0 = deny-all).
