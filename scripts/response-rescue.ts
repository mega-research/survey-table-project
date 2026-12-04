/**
 * 실패 보관함 복구 — 응답 유실 방지 2단계(`.scratch/response-loss-guard/PRD-stage2.md` 「복구 스크립트」).
 *
 *   pnpm rescue:check                        # 미리보기 — 응답마다 판정 한 줄, 변경 없음
 *   pnpm rescue:check --survey <설문 id>     # 한 설문만
 *   pnpm rescue:check:live --skip <응답 id,…>  # 판정대로 적용, 적은 응답은 건드리지 않는다
 *   pnpm rescue:check --env-file .env.production   # 운영 — 그 파일의 DATABASE_URL·보관함 키를 쓴다
 *
 * 기본 env 는 `.env.local` → `.env`(다른 스크립트와 같은 우선순위). 운영 복구는 운영 보관함 토큰 세 값
 * (`CLOUDFLARE_R2_RESCUE_*`)이 그 env 파일에 있어야 한다. 미리보기는 답 원문을 찍지 않는다(문항 수만).
 *
 * 「행 없음」은 원래 행이 안 생긴 것(살려야 함)과 관리자가 지운 것(버려야 함)을 서버가 가르지 못한다 — 미리보기를 보고
 * 살리지 않을 응답은 `--skip` 으로 뺀다. 조사 대상 응답이면 그 대상에 「응답 초기화」 기록이 있는지 함께 찍는다.
 */
import dotenv from 'dotenv';

type Args = { survey: string | null; skip: Set<string>; envFile: string | null };

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { survey: null, skip: new Set(), envFile: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--survey' && value) {
      args.survey = value;
      i += 1;
    } else if (flag === '--skip' && value) {
      for (const id of value.split(',')) if (id.trim()) args.skip.add(id.trim());
      i += 1;
    } else if (flag === '--env-file' && value) {
      args.envFile = value;
      i += 1;
    } else {
      console.error(`알 수 없는 인자: ${flag}`);
      process.exit(2);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  dotenv.config({ path: args.envFile ? [args.envFile] : ['.env.local', '.env'], quiet: true });
  const dryRun = process.env['DRY_RUN'] !== 'false';
  console.log(dryRun ? '모드: 미리보기 (변경 없음)' : '모드: LIVE (실제 적용)');

  // src/db·r2 클라이언트가 import 시점에 env 를 읽으므로 env 로드 뒤 동적 import 한다.
  const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
  const { getRescueBucket } = await import('../src/lib/r2-client');
  const { readRescueObject } = await import('../src/server/survey-response/services/response-rescue');
  const restore = await import('../src/server/survey-response/services/response-rescue-restore');
  const { judgeRescue, mergeRescuedAnswers, latestCompleteInput, RESCUE_VERDICT_LABEL } =
    await import('../src/server/survey-response/domain/response-rescue');
  const { saveDraftResponse } = await import('../src/server/survey-response/services/response-draft');
  const { completeResponse } = await import(
    '../src/server/survey-response/services/response-completion'
  );

  const target = getRescueBucket();
  if (!target) {
    console.error('보관함 버킷 변수(CLOUDFLARE_R2_RESCUE_BUCKET·_ACCESS_KEY·_SECRET_KEY)가 없습니다.');
    process.exit(1);
  }
  console.log(`버킷: ${target.bucket}`);

  // 1) 목록 — 응답(또는 응답 시작 세션)마다 묶는다. 키: <설문>/<응답 id | session-세션>/<파일>
  const groups = new Map<string, string[]>();
  let token: string | undefined;
  do {
    const page = await target.client.send(
      new ListObjectsV2Command({
        Bucket: target.bucket,
        ...(args.survey ? { Prefix: `${args.survey}/` } : {}),
        ...(token ? { ContinuationToken: token } : {}),
        MaxKeys: 1000,
      }),
    );
    for (const obj of page.Contents ?? []) {
      if (!obj.Key) continue;
      const parts = obj.Key.split('/');
      if (parts.length !== 3) continue;
      const owner = `${parts[0]}/${parts[1]}`;
      groups.set(owner, [...(groups.get(owner) ?? []), obj.Key]);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);

  console.log(`보관된 응답 묶음 ${groups.size}개\n`);

  // --skip 은 미리보기에 찍힌 묶음 이름(응답 id 또는 session-…)을 그대로 받는다. 하나라도 맞는 묶음이 없으면
  // 적어 둔 제외가 실제로는 빠지지 않은 것이라, 적용하지 않고 멈춘다.
  const ownerIds = new Set([...groups.keys()].map((owner) => owner.split('/')[1]));
  const unmatched = [...args.skip].filter((id) => !ownerIds.has(id));
  if (unmatched.length > 0) {
    console.error(`--skip 에 맞는 묶음이 없습니다: ${unmatched.join(', ')}`);
    if (!dryRun) process.exit(2);
  }
  if (args.skip.size > 0) console.log(`제외: ${[...args.skip].join(', ')}\n`);

  const totals = new Map<string, number>();
  const now = new Date();

  for (const [owner, keys] of [...groups].sort()) {
    const [surveyId, ownerId] = owner.split('/') as [string, string];
    const responseId = ownerId.startsWith('session-') ? null : ownerId;
    const skipped = args.skip.has(ownerId);
    let line: string;
    try {
      const records = await Promise.all(keys.map((key) => readRescueObject(target, key)));
      const entry = restore.entryOfRecords(records);
      const sessionId = entry?.sessionId ?? records.find((r) => r.sessionId)?.sessionId ?? null;
      const lastSavedAt = new Date(Math.max(...records.map((r) => Date.parse(r.savedAt))));
      // 판정은 적용 바로 앞에서 한다 — 미리보기와 적용 사이에 응답자가 다시 저장했으면 적용 때 다르게 나온다.
      const state = await restore.loadRescueTargetState({
        surveyId,
        responseId,
        sessionId,
        inviteToken: entry?.inviteToken ?? null,
        now,
      });
      const verdict = judgeRescue({ ...state, records });
      const answers = mergeRescuedAnswers(records);
      const complete = latestCompleteInput(records) as
        | { data?: { questionResponses?: Record<string, unknown> } }
        | null;
      const answerCount = complete?.data?.questionResponses
        ? Object.keys(complete.data.questionResponses).length
        : Object.keys(answers).length;
      const note = [
        `파일 ${records.length}`,
        `문항 ${answerCount}`,
        ...('reason' in verdict ? [`사유 ${verdict.reason}`] : []),
        ...(state.contactResetMarker ? ['대상에 응답 초기화 기록 있음'] : []),
        ...(skipped ? ['--skip'] : []),
      ].join(' · ');
      line = `${RESCUE_VERDICT_LABEL[verdict.action]} — ${ownerId} [설문 ${surveyId}] (${note})`;
      totals.set(verdict.action, (totals.get(verdict.action) ?? 0) + 1);

      const apply = async (): Promise<string> => {
        let id = state.rowId ?? responseId;
        if (verdict.action === 'create_and_complete' || verdict.action === 'create_in_progress') {
          if (!entry) return '실패(진입 정보 없음)';
          id ??= crypto.randomUUID();
          const createInput = records.find((r) => r.kind === 'create')?.input as
            | { currentStepId?: string }
            | undefined;
          const made = await restore.createRestoredRow({
            responseId: id,
            context: entry,
            currentStepId: createInput?.currentStepId ?? null,
            now,
            lastSavedAt,
          });
          if (!made.ok) return `실패(${made.reason})`;
        }
        if (id == null) return '건너뜀';
        const writes: string[] = [];
        // 중간 저장 답을 먼저 순서대로 넣는다 — 완료 제출이 답 없이 왔으면(저장분으로 확정) 이 답으로 확정되고,
        // 답 전체를 실은 완료 제출이면 그 스냅샷이 마지막에 덮는다.
        if (Object.keys(answers).length > 0) {
          const saved = await saveDraftResponse({ responseId: id, answers });
          writes.push(saved.applied ? '답 씀' : '답 못 씀(종결·stale)');
        }
        if (verdict.action === 'create_and_complete' || verdict.action === 'complete_existing') {
          const result = await completeResponse({
            responseId: id,
            ...(complete?.data ? { data: complete.data } : {}),
          });
          // 결과의 응답 행에는 답이 들어 있다 — 상태만 찍는다.
          writes.push(
            'kind' in result
              ? `완료 안 됨(${result.kind}${'reason' in result ? ` ${result.reason}` : ''})`
              : `완료 처리(${result.status}${result.alreadyCompleted ? ', 이미 완료' : ''})`,
          );
        }
        return writes.length > 0 ? writes.join(', ') : '답 없음';
      };

      if (!dryRun && !skipped && verdict.action !== 'discard' && verdict.action !== 'review') {
        line += ` → ${await apply()}`;
      }
    } catch (err) {
      line = `실패 — ${ownerId} [설문 ${surveyId}] (${safeErrorLabel(err)})`;
      totals.set('error', (totals.get('error') ?? 0) + 1);
    }
    console.log(line);
  }

  console.log('\n합계');
  for (const [action, count] of totals) {
    const label =
      action === 'error'
        ? '읽기·판정 실패'
        : RESCUE_VERDICT_LABEL[action as keyof typeof RESCUE_VERDICT_LABEL];
    console.log(`  ${label}: ${count}`);
  }
  process.exit(0);
}

/**
 * 오류는 이름과 SQLSTATE 만 찍는다 — DB 오류 메시지에는 바인딩 값(초대 토큰·답 JSON)이 들어갈 수 있고, 터미널 출력은
 * 로그 정제기를 거치지 않는다.
 */
function safeErrorLabel(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown';
  const cause = (err as { cause?: unknown }).cause as { code?: unknown } | undefined;
  const pgCode = typeof cause?.code === 'string' ? ` ${cause.code}` : '';
  return `${err.name}${pgCode}`;
}

void main();
