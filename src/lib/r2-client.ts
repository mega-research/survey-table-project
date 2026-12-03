/**
 * R2 인프라 어댑터 — S3 호환 클라이언트의 단일 소유자.
 *
 * 8개 모듈이 각각 `new S3Client({...})` 를 바이트 단위로 같은 설정으로 만들고 있었다.
 * 자격증명·엔드포인트 규칙이 여러 벌이면 한 곳만 고쳤을 때 조용히 갈리고,
 * 커넥션 풀도 모듈 수만큼 나뉜다. 여기 하나만 둔다.
 *
 * env 검증은 `r2-env.ts` 소관이다 — 그쪽은 SDK 를 모르는 순수 env 헬퍼로 남긴다.
 */
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';

// Cloudflare R2 는 S3 호환 API 를 쓴다.
export const r2Client = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env['CLOUDFLARE_ACCOUNT_ID']}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env['CLOUDFLARE_R2_ACCESS_KEY'] || '',
    secretAccessKey: process.env['CLOUDFLARE_R2_SECRET_KEY'] || '',
  },
});

/**
 * 영구 위치(dstKey)에 객체가 이미 존재하는지 확인.
 * 클라이언트의 stale state 가 같은 publish 를 N 회 시도해도 idempotent 하도록
 * 첫 publish 가 이미 옮겨놓은 객체를 재인식하는 데 사용한다.
 *
 * bucket env 가 없으면 false — promote 세 경로(설문 이미지·공지 첨부·메일 이미지)가
 * 각자 갖고 있던 사본의 처리와 같다. 여기서 던지면 없던 실패 경로가 생긴다.
 */
export async function permanentObjectExists(dstKey: string): Promise<boolean> {
  const bucketName = process.env['CLOUDFLARE_R2_BUCKET'];
  if (!bucketName) return false;
  try {
    await r2Client.send(new HeadObjectCommand({ Bucket: bucketName, Key: dstKey }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 실패 보관함 버킷(응답 유실 방지 2단계) — 이미지 버킷과 **다른 토큰**으로 만든 두 번째 클라이언트.
 *
 * 보관함에는 응답 원문(암호문)이 들어가 공개 주소가 없는 별도 버킷·별도 토큰을 쓴다 — 이미지 버킷 키가
 * 새도 보관함은 열리지 않게. 세 변수 중 하나라도 없으면(로컬·테스트) null — 호출측은 보관을 건너뛴다.
 * 처음 부를 때 만든다(변수가 없는 환경에서 import 만으로 클라이언트가 생기지 않게).
 */
export interface RescueBucket {
  client: S3Client;
  bucket: string;
}

let rescueBucket: RescueBucket | null | undefined;

export function getRescueBucket(): RescueBucket | null {
  if (rescueBucket !== undefined) return rescueBucket;
  const bucket = process.env['CLOUDFLARE_R2_RESCUE_BUCKET'];
  const accessKeyId = process.env['CLOUDFLARE_R2_RESCUE_ACCESS_KEY'];
  const secretAccessKey = process.env['CLOUDFLARE_R2_RESCUE_SECRET_KEY'];
  const accountId = process.env['CLOUDFLARE_ACCOUNT_ID'];
  if (!bucket || !accessKeyId || !secretAccessKey || !accountId) {
    rescueBucket = null;
    return null;
  }
  rescueBucket = {
    client: new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
    }),
    bucket,
  };
  return rescueBucket;
}

/** 테스트 전용 — 변수를 바꾼 뒤 다시 읽게 한다. */
export function resetRescueBucketForTest(): void {
  rescueBucket = undefined;
}

/** 공개 URL 의 pathname 을 R2 object key 로 바꾼다. 파싱 불가면 null. */
export function urlToR2Key(url: string): string | null {
  try {
    const u = new URL(url);
    return u.pathname.startsWith('/') ? u.pathname.slice(1) : u.pathname;
  } catch {
    return null;
  }
}
