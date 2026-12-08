#!/usr/bin/env bash
# 푸시한 커밋의 GitHub Actions CI 가 끝날 때까지 기다렸다가 작업별 결과를 낸다. 실패면 실패한 테스트 파일만 뽑는다.
#
# 사용:
#   pnpm ci:wait            # HEAD
#   pnpm ci:wait <sha>
#   pnpm ci:wait <sha> --rerun-failed   # 실패한 작업만 한 번 다시 돌리고 그 결과를 기다린다(흔들림 확인)
#
# deploy:wait(Vercel)의 짝이다. 에이전트 세션에서는 sleep 을 이어 붙인 폴링이 막혀 있어 백그라운드로 돌린다.
# 성공이면 0, 실패면 1, 30분 안에 안 끝나면·실행을 못 찾으면 2.
set -euo pipefail
cd "$(dirname "$0")/.."

SHA="$(git rev-parse "${1:-HEAD}")"
RERUN="${2:-}"
DEADLINE=$(( $(date +%s) + 1800 ))

run_id() {
  gh run list --commit "$SHA" --workflow ci.yml --limit 1 --json databaseId --jq '.[0].databaseId // empty' 2>/dev/null
}

# 푸시 직후에는 실행이 아직 안 생겼을 수 있다 — 2분까지 기다린다.
ID=""
for _ in $(seq 1 12); do
  ID="$(run_id)"
  [ -n "$ID" ] && break
  sleep 10
done
if [ -z "$ID" ]; then
  echo "${SHA:0:8} 의 CI 실행을 찾지 못했습니다 — 푸시했는지, 변경 범위 판별로 건너뛴 것은 아닌지 확인하세요."
  exit 2
fi

wait_run() {
  while [ "$(gh run view "$ID" --json status --jq .status)" != completed ]; do
    if [ "$(date +%s)" -ge "$DEADLINE" ]; then
      echo "30분이 지나도 CI 가 끝나지 않았습니다 — ${SHA:0:8} (run $ID)"
      exit 2
    fi
    sleep 20
  done
}

report() {
  local conclusion
  conclusion="$(gh run view "$ID" --json conclusion --jq .conclusion)"
  echo "CI ${conclusion} — ${SHA:0:8} (run $ID)"
  gh run view "$ID" --json jobs --jq '.jobs[] | "  \(.name): \(.conclusion)"'
  if [ "$conclusion" != success ]; then
    # 실패한 테스트 파일만 — vitest 의 FAIL·「(N tests | M failed)」 줄과 Playwright 의 ✘ 줄에서 파일 경로를 뽑는다.
    # GitHub 로그의 색 코드는 ESC 바이트가 아니라 「^[[…m」 글자로 온다.
    gh run view "$ID" --log-failed 2>/dev/null \
      | sed -E 's/\^\[\[[0-9;]*m//g; s/\x1b\[[0-9;]*m//g' \
      | grep -E 'FAIL |✘ |failed\)' \
      | grep -oE '[A-Za-z0-9_./()@\[-]+\]?[A-Za-z0-9_./()@-]*\.(test|spec)\.tsx?' \
      | sort -u | head -20 | sed 's/^/  실패: /' || true
    return 1
  fi
}

wait_run
if report; then exit 0; fi
if [ "$RERUN" = --rerun-failed ]; then
  echo "실패한 작업만 다시 돌립니다(흔들림 확인)…"
  gh run rerun "$ID" --failed >/dev/null
  sleep 15
  wait_run
  report && exit 0
fi
exit 1
