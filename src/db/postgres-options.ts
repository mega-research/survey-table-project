export const DATABASE_STATEMENT_TIMEOUT_MS = 30_000;
export const DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000;
export const DATABASE_LOCK_TIMEOUT_MS = 10_000;

type RuntimeEnvironment = 'production' | 'development' | 'test' | string | undefined;

export function createPostgresOptions(nodeEnv: RuntimeEnvironment = process.env.NODE_ENV) {
  return {
    // Supabase Transaction pooler(6543, pgBouncer) 사용 → prepare: false 필수.
    prepare: false,
    // Vercel 서버리스 인스턴스 하나는 여러 요청을 동시에 처리한다.
    // max:1 은 동시 요청을 직렬화해 pool 대기만으로 300초 timeout 을 만들 수 있다.
    max: nodeEnv === 'production' ? 5 : 10,
    // 파이프라이닝 끔 — postgres-js 기본값(100)은 연결이 모자라면 한 연결에 쿼리를 이어 보낸다. 트랜잭션 풀러는
    // 앞 쿼리의 끝(ReadyForQuery)에서 서버 연결을 다른 클라이언트에 넘길 수 있어, 이어 보낸 쿼리의 Parse/Describe 만
    // 받은 서버 연결이 나머지를 기다리며 멈추고(active·ClientRead) 그 요청은 끝나지 않는다. 2026-12-01 운영에서
    // 한 화면의 동시 쿼리가 max 를 넘자 설문 목록이 멈췄다 — staging 풀러에서 켜면 멈추고 끄면 0.2초로 재현했다.
    max_pipeline: 0,
    idle_timeout: 20,
    connect_timeout: 10,
    max_lifetime: 60 * 30,
    connection: {
      // Vercel 300초 timeout 전에 DB가 명시적으로 실패하게 만들어 Sentry/oRPC 경로로 관측한다.
      statement_timeout: DATABASE_STATEMENT_TIMEOUT_MS,
      idle_in_transaction_session_timeout: DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
      lock_timeout: DATABASE_LOCK_TIMEOUT_MS,
    },
  };
}
