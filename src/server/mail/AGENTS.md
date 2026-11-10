# 메일 발송

> 루트 `AGENTS.md` 에서 떼어 낸 상세 참조다. 이 디렉터리 아래를 만질 때 읽는다.
> 공통 규칙(주의사항·코드 컨벤션·마이그레이션 번호·CI 게이트)은 루트 `AGENTS.md` 에 있다.
> `CLAUDE.md` 는 이 파일을 가리키는 심볼릭 링크다 — 수정은 이 파일에 한다.

## 발송 주소 · 대체 발송

**메일 발송 주소 · 대체 발송** (0135·0137): 이메일 열이 여럿일 때의 발송 주소 순서(`mailOrder`)와 반송·거부 시 다음 순위 주소로 한 통 더 보내는 대체 회차(`kind='fallback'`, cron `mailFallbackSweeper` — 새 Inngest 함수라 배포 뒤 수동 Resync)는 CONTEXT.md 「발송 주소」가 정본이다. 새로 "이 대상의 이메일"을 읽는 자리를 만들면 `field_type='email'` 을 직접 거르지 말고 `lib/mail/send-address`(규칙)·`server/read-models/send-address`(DB)를 쓸 것.

**「다음 순위로 보내기」 스위치** (`mail_campaigns.fallback_enabled`, 0157, 기본 켜짐): 단체 마법사 · 단건 창의 체크박스로 회차마다 끈다. 꺼진 회차는 반송 · 거부돼도 처리 대기 표식(`fallback_pending_at`)을 찍지 않고 대체 회차를 만들지 않는다 — 판정은 `queueRecipientFallback` 한 곳이고, 스위치는 **회차 행을 `FOR UPDATE` 로 잠근 뒤** 읽는다(전이 `applyRecipientTransition` 의 필수 인자 `campaignFallbackEnabled` · dispatch 의 영구 실패 settle · 대체 계획). 대체 회차는 부모의 값을 물려받는다. 회차 상세는 꺼진 회차에 「다음 순위로 보내기 꺼짐」을 보인다. 문자 회차의 같은 스위치(`sms_campaigns.fallback_enabled`)와 이름 · 뜻이 같지만 코드는 채널마다 따로다 — 문자는 `src/server/sms/AGENTS.md`.
