import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 회귀 가드: 회전 표시는 **공식 부품 하나**다 (화면 사이 이동 로딩 티켓 06).
 *
 * 크기·색·모양이 제각각인 손으로 짠 회전 표시(`animate-spin`, 또는 lucide 로딩 아이콘을 직접 — 돌지 않는 Loader2 에
 * 버튼째 깜빡임을 건 분석 내보내기 버튼이 그 예다)가 39파일 54곳에 흩어져 있었다. 영역을 채우던 것은
 * 그 자리 뼈대(`components/loading/skeleton-frame`)로, 버튼·글줄 안의 것은 `components/ui/spinner` 로 모았다 —
 * 공식 부품은 낭독 라벨과 동작 줄이기(느리게 돈다)를 함께 진다.
 *
 * 남겨 둔 자리는 사유와 함께 아래에 적는다 — **양방향**: 정리된 파일이 목록에 남아 있어도 실패한다.
 */
const SRC = path.resolve(__dirname, '../../src');

const ALLOWED: Record<string, string> = {
  'features/survey-response/survey-response-screens.tsx':
    '응답자 화면 — 이번 정리는 관리자 화면만이다(그릴링 Q10). 응답자 경로는 따로 다룬다',
};

/** 공식 부품 자신. */
const OFFICIAL = 'components/ui/spinner.tsx';

/** lucide 의 로딩 아이콘 — 돌리든 안 돌리든 진행 표시로 쓰이므로 공식 Spinner 를 거친다. */
const LOADER_ICON = /\b(Loader2|Loader2Icon|LoaderCircle|LoaderCircleIcon|LoaderIcon|LoaderPinwheel)\b/;

function handRollsSpinner(source: string): boolean {
  return source.includes('animate-spin') || (source.includes("'lucide-react'") && LOADER_ICON.test(source));
}

function sourceFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(abs).isDirectory()) out.push(...sourceFiles(abs, r));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(r);
  }
  return out;
}

describe('손으로 짠 회전 표시', () => {
  const files = sourceFiles(SRC);

  it('열거가 죽지 않았다', () => {
    expect(files).toContain(OFFICIAL);
  });

  it('회전 표시를 손으로 그리는 파일은 공식 부품과 허용 목록뿐이다', () => {
    const spinning = files
      .filter((rel) => rel !== OFFICIAL)
      .filter((rel) => handRollsSpinner(readFileSync(path.join(SRC, rel), 'utf8')))
      .sort();
    expect(spinning).toEqual(Object.keys(ALLOWED).sort());
  });

  it.each([
    ['animate-spin', '<div className="h-4 w-4 animate-spin rounded-full" />'],
    ['아이콘으로 넘긴 Loader2', "import { Loader2 } from 'lucide-react';\n<Button icon={busy ? Loader2 : Save} />"],
    ['LoaderCircle', "import { LoaderCircle } from 'lucide-react';"],
  ])('판정이 %s 를 잡는다', (_name, source) => {
    expect(handRollsSpinner(source)).toBe(true);
  });

  it('로딩 아이콘이 아닌 lucide 아이콘과 Loader 라는 이름의 함수는 잡지 않는다', () => {
    expect(handRollsSpinner("import { Download } from 'lucide-react';\nconst useSurveyLoader = 1;")).toBe(false);
  });
});
