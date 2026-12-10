# R2 파일 수명주기 표 — 유예 삭제 큐·발송 장부·참조 인덱스

> `src/db/schema/AGENTS.md`(이 폴더를 만지면 자동으로 실린다)에서 떼어 낸 표 상세다. **`r2-lifecycle.ts` 의 표·열을 더하거나 바꾸기 전에 읽는다** —
> 열마다 붙은 결정·함정(2단계 배포·CHECK 사본·배타 칸 등)이 여기 있다. 각 스키마 파일 맨 위 주석이 이 문서를 가리킨다.

## R2 파일 수명주기 (r2-lifecycle.ts)

```
r2_deletion_candidates     # 유예 삭제 큐 — R2 영구 객체 삭제의 유일한 경로
├── id, key, source, reason
├── status                 # pending|cancelled|kept|deleted|failed
└── registeredAt, executeAfter(등록 후 7일), resolvedAt, resultNote

r2_sent_keys               # 발송 장부 (append-only) — 오른 키는 영구 보존, 어떤 경로도 삭제 안 함
├── key (PK), firstSentAt

r2_key_refs                # 파생 참조 인덱스 (사전 필터일 뿐 삭제 권한 없음)
├── key, sourceTable, sourceId, extractedAt
```
