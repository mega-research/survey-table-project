#!/usr/bin/env bash
# CI 의 「공급망 보안 감사 게이트」를 로컬에서 똑같이 돌린다.
#
# 사용:
#   pnpm audit:gate
#
# 이 감사는 코드가 아니라 **그 순간의 npm 취약점 공지**와 대조한다 — 의존성을 안 바꿔도
# 어제 통과한 커밋이 오늘 깨진다. 로컬 점검(lint·tsc·test)에 없어서 푸시한 뒤 CI 에서야
# 알게 되던 것을 푸시 전에 보려고 둔다.
#
# 허용 목록은 여기에 사본을 두지 않고 `.github/workflows/ci.yml` 의 `AUDIT_ALLOWLIST` 한 줄을
# 읽는다 — 두 벌이면 한쪽만 고쳐져 로컬과 CI 의 판정이 갈린다. 그 줄을 못 찾으면 멈춘다
# (빈 허용 목록으로 돌면 로컬만 더 엄격해져 원인을 헷갈리게 한다).
#
# 판정은 CI 와 같은 `.github/audit-gate.ts` 가 한다. 통과면 0, 걸리면 1.
set -euo pipefail
cd "$(dirname "$0")/.."

ALLOWLIST="$(sed -n "s/^[[:space:]]*AUDIT_ALLOWLIST:[[:space:]]*'\\([^']*\\)'.*/\\1/p" .github/workflows/ci.yml)"
if [ -z "$ALLOWLIST" ] && ! grep -qE "^[[:space:]]*AUDIT_ALLOWLIST:[[:space:]]*''" .github/workflows/ci.yml; then
  echo "ci.yml 에서 AUDIT_ALLOWLIST 줄을 찾지 못했습니다 — 형식이 바뀌었으면 이 스크립트도 맞출 것." >&2
  exit 1
fi

REPORT="$(mktemp -t audit-report)"
trap 'rm -f "$REPORT"' EXIT

pnpm audit --audit-level=high --json > "$REPORT" || true
AUDIT_ALLOWLIST="$ALLOWLIST" pnpm exec tsx .github/audit-gate.ts "$REPORT"
