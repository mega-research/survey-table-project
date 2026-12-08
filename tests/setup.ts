// Node 26은 --localstorage-file 없이 experimental localStorage getter를 읽기만 해도 경고하고
// undefined를 반환한다. jsdom 테스트에는 공용 메모리 Storage를 직접 설치한다.
const localStorageValues = new Map<string, string>();
const testLocalStorage: Storage = {
  get length() {
    return localStorageValues.size;
  },
  clear() {
    localStorageValues.clear();
  },
  getItem(key) {
    return localStorageValues.get(String(key)) ?? null;
  },
  key(index) {
    return [...localStorageValues.keys()][index] ?? null;
  },
  removeItem(key) {
    localStorageValues.delete(String(key));
  },
  setItem(key, value) {
    localStorageValues.set(String(key), String(value));
  },
};

if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: testLocalStorage,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: testLocalStorage,
  });
}

process.env['CONTACT_PII_AES_KEY'] ??= Buffer.alloc(32, 0xab).toString('base64');
process.env['CONTACT_PII_HMAC_KEY'] ??= Buffer.alloc(32, 0xcd).toString('base64');

// @/db 가 import 시 DATABASE_URL 부재 시 throw 하므로 dummy 부여.
// postgres-js 의 postgres() 는 lazy — 실제 query 가 실행되지 않는 한 connection 미생성.
process.env['DATABASE_URL'] ??= 'postgres://test:test@localhost:5432/test';

// 테스트 출력에 서버 로그(pino JSON 줄)를 싣지 않는다 — 수천 줄이 실패 요약을 밀어낸다.
// 로그를 봐야 할 때는 `LOG_LEVEL=debug pnpm exec vitest run <파일>`. 로그 호출을 확인하는 테스트는
// 출력이 아니라 logger 메서드를 spy 하므로 수준과 무관하다.
process.env['LOG_LEVEL'] ??= 'silent';

// 실패 보관함 버킷(응답 유실 방지 2단계) — 셸이나 env 파일에서 실제 키가 들어와도 테스트는 진짜 버킷에 쓰지 않는다.
// 보관을 확인하는 테스트는 S3 클라이언트를 모킹하고 이 변수를 직접 채운다.
delete process.env['CLOUDFLARE_R2_RESCUE_BUCKET'];
delete process.env['CLOUDFLARE_R2_RESCUE_ACCESS_KEY'];
delete process.env['CLOUDFLARE_R2_RESCUE_SECRET_KEY'];

// 솔라피 — 셸이나 env 파일에서 진짜 키가 들어와도 테스트(단위 · 실DB)는 실제 문자를 보내지 않는다.
// 키 넷이 다 있어야 실제 게이트웨이가 골라지므로(server/sms/services/gateway) 지우면 늘 「연결 전」이다.
// 연결된 경우를 보는 테스트는 vi.stubEnv 로 가짜 값을 직접 채운다(가짜 키라 솔라피가 받지 않는다).
delete process.env['SOLAPI_API_KEY'];
delete process.env['SOLAPI_API_SECRET'];
delete process.env['SOLAPI_SENDER_NUMBER'];
delete process.env['SOLAPI_WEBHOOK_SECRET'];
delete process.env['SOLAPI_RCS_BRAND_ID'];
delete process.env['SOLAPI_RELAY_URL'];
delete process.env['SOLAPI_RELAY_TOKEN'];
delete process.env['SOLAPI_READ_API_KEY'];
delete process.env['SOLAPI_READ_API_SECRET'];

// signals.ts 가 module-level 에서 salt 부재 시 throw 하므로 dummy 부여.
process.env['DUPLICATE_DETECTION_SALT'] ??= 'test-salt-do-not-use-in-prod';

// Better Auth 인스턴스(lib/auth/server)가 module-level 에서 읽는다. secret 부재 시
// 프로덕션 밖에서는 경고 후 기본값을 쓰지만, 테스트를 결정적으로 만들기 위해 고정한다.
process.env['BETTER_AUTH_SECRET'] ??= 'test-better-auth-secret-do-not-use-in-prod';
process.env['BETTER_AUTH_URL'] ??= 'http://localhost:3000';
