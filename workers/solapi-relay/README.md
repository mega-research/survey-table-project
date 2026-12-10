# 솔라피 고정 IP 중계 (Cloud Run + Cloud NAT)

솔라피는 **발송 권한이 있는 API 키**에 고정 공인 IP 등록을 강제한다(문자 전송자격인증제 — 리전 대역 · `0.0.0.0/0` 불가).
Vercel 함수는 나가는 IP 가 고정이 아니어서, 앱이 서명까지 끝낸 솔라피 요청을 이 중계로 보내고 중계는
`api.solapi.com` 으로 넘긴다. 나가는 길은 Cloud NAT 의 예약 고정 IP 하나다.

```
Vercel ─(HTTPS + x-solapi-relay-token)→ Cloud Run 중계(asia-northeast3)
        ─(Direct VPC egress)→ Cloud NAT(예약 고정 IP) → api.solapi.com
솔라피 웹훅 → Vercel /api/webhooks/solapi (들어오는 방향 — 중계 무관)
```

- 중계는 키를 모른다. Authorization · Content-Type 만 넘기고 목적지는 `api.solapi.com` 하나다.
- 토큰이 맞지 않으면 401. 본문(번호 · 글자)은 로그에 남기지 않는다.
- 앱 쪽 규칙(어느 호출이 중계를 타는가)은 `src/server/sms/AGENTS.md` 와 `src/server/sms/services/gateway-solapi.ts`.
- 결정 배경은 `.scratch/sms-channel/issues/26-fixed-ip-relay.md`.

월 비용(추정): 고정 IP 약 $3.65 + NAT · Cloud Run 몇 센트~$1. 결제 화면에 예산 알림(예: 월 $10)을 걸어 둔다.

## 감수한 한계 (2026-12-08 Codex 리뷰)

- **유휴 뒤 첫 호출이 느릴 수 있다.** 최소 인스턴스 0 + Direct VPC egress 는 새 인스턴스의 연결 준비가 길어질 수 있어
  앱의 15초 안에 답하지 못할 수 있다. 발송은 「모름」을 이미 다룬다(그룹 만들기는 다시 만들고, 메시지 넣기는 그룹의
  메시지 대조, 발송은 그룹 상태 확인 + 5분 재조정). 자주 걸리면 `--min-instances=1`(유휴 요금이 붙는다)로 올린다.
- **조회 전용 키 없이 쓰면** 080 수신거부 조회가 중계를 지나며 전사 발신번호가 Cloud Run 자동 요청 로그의 주소에
  남는다(공개된 회사 번호라 개인정보는 아니다). 조회 전용 키를 넣으면 그 조회는 중계를 지나지 않는다.

## 처음 세팅 (한 번)

준비: GCP 프로젝트 + 결제 연결, `gcloud` 설치(`brew install --cask google-cloud-sdk`) 후 `gcloud auth login`.
아래 명령은 레포 루트에서 돈다.

```bash
PROJECT_ID=<프로젝트 id>
REGION=asia-northeast3   # 서울
gcloud config set project "$PROJECT_ID"
gcloud services enable run.googleapis.com compute.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com

# 1) 중계 전용 VPC · 서브넷 (Direct VPC egress 는 /26 이상 권장)
gcloud compute networks create solapi-relay-net --subnet-mode=custom
gcloud compute networks subnets create solapi-relay-subnet \
  --network=solapi-relay-net --region="$REGION" --range=10.10.0.0/26

# 2) 예약 고정 IP — 이 주소를 솔라피에 등록한다
gcloud compute addresses create solapi-relay-ip --region="$REGION"
gcloud compute addresses describe solapi-relay-ip --region="$REGION" --format='value(address)'

# 3) Cloud Router + Cloud NAT — 서브넷에서 나가는 요청을 위 고정 IP 로만 내보낸다
gcloud compute routers create solapi-relay-router --network=solapi-relay-net --region="$REGION"
gcloud compute routers nats create solapi-relay-nat \
  --router=solapi-relay-router --region="$REGION" \
  --nat-custom-subnet-ip-ranges=solapi-relay-subnet \
  --nat-external-ip-pool=solapi-relay-ip

# 4) 소스 빌드 권한 — 2024 년 뒤 만든 조직은 기본 서비스 계정에 권한을 자동으로 주지 않아
#    --source 배포가 storage.objects.get 403 으로 멈춘다. Cloud Run 빌더 역할 하나만 붙인다.
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
gcloud projects add-iam-policy-binding "$PROJECT_ID" --condition=None \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" --role=roles/run.builder

# 5) 중계 배포 — 나가는 요청을 전부 VPC 로(all-traffic) 보내야 NAT 를 탄다
RELAY_TOKEN=$(openssl rand -hex 32)   # Vercel 에도 같은 값을 넣는다 — 안전한 곳에 적어 둘 것
gcloud run deploy solapi-relay \
  --source=workers/solapi-relay --region="$REGION" \
  --network=solapi-relay-net --subnet=solapi-relay-subnet --vpc-egress=all-traffic \
  --no-invoker-iam-check \
  --set-env-vars="RELAY_TOKEN=$RELAY_TOKEN" \
  --min-instances=0 --max-instances=3 --memory=256Mi --cpu=1 --concurrency=20 --timeout=30

# 6) 확인 — 나가는 IP 가 2) 의 고정 IP 와 같아야 한다
RELAY_URL=$(gcloud run services describe solapi-relay --region="$REGION" --format='value(status.url)')
curl -s -H "x-solapi-relay-token: $RELAY_TOKEN" "$RELAY_URL/__relay/egress-ip"
```

`--no-invoker-iam-check` 는 Cloud Run 의 구글 계정 인증을 끄는 것이다 — 대신 중계 토큰이 막는다
(Vercel 에 구글 서비스 계정 키를 두지 않기 위해서). `--allow-unauthenticated`(allUsers 권한)는 새 조직의
도메인 제한 정책에 막혀 쓰지 않는다(2026-12-10 실제 세팅에서 확인).

Cloud Run 은 `z` 로 끝나는 경로(`/healthz` 등)를 자기 몫으로 잡아 404 를 돌려준다 — 중계의 `GET /healthz` 는
배포된 주소에서는 닿지 않는다. 앱은 이 경로를 부르지 않으니 동작에는 영향이 없고, 살아 있는지는 6) 으로 본다.

## 솔라피 · Vercel

1. 솔라피 → API Key → **발송 키**의 허용 IP 「IP 직접 입력」에 2) 의 고정 IP(`/32`)를 등록하고
   「AWS ap-northeast-2」 리전 대역은 지운다(발송 키에는 통하지 않는다).
2. (권장) 솔라피에서 **조회 전용 키**(발송 권한 없음)를 새로 만들고 허용 IP 를 비운다 — 잔액 · 한도 · 결과 조회를
   Vercel 이 바로 하므로 중계가 멈춰도 발송 확인 창 · 결과 재조정이 돈다.
3. Vercel env (Preview 먼저 → staging 재배포 → 시험 → Production):

| 이름 | 값 |
|---|---|
| `SOLAPI_RELAY_URL` | 6) 의 `RELAY_URL` (https) |
| `SOLAPI_RELAY_TOKEN` | 5) 의 `RELAY_TOKEN` |
| `SOLAPI_READ_API_KEY` · `SOLAPI_READ_API_SECRET` | 조회 전용 키(선택 — 둘 다 넣거나 둘 다 비운다) |

짝(중계 주소 · 토큰, 조회 키 · 시크릿) 중 하나만 있으면 앱은 「연결 전」으로 본다.

## 코드 고친 뒤 다시 배포

```bash
gcloud run deploy solapi-relay --source=workers/solapi-relay --region=asia-northeast3
```

네트워크 · 환경변수 설정은 이전 배포에서 이어진다. 토큰을 바꾸면 Vercel 의 `SOLAPI_RELAY_TOKEN` 도 함께 바꾸고 재배포한다.

## 로컬

```bash
RELAY_LISTEN=1 PORT=18089 RELAY_TOKEN=$(openssl rand -hex 24) node workers/solapi-relay/src/index.ts
pnpm exec vitest run workers/solapi-relay
```
