import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 회귀 가드: 회전 표시는 **공식 부품 하나**다 (화면 사이 이동 로딩 티켓 06).
 *
 * 크기·색·모양이 제각각인 손으로 짠 회전 표시(`animate-spin`)가 39파일 54곳에 흩어져 있었다. 영역을 채우던 것은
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

  it('animate-spin 을 쓰는 파일은 공식 부품과 허용 목록뿐이다', () => {
    const spinning = files
      .filter((rel) => rel !== OFFICIAL)
      .filter((rel) => readFileSync(path.join(SRC, rel), 'utf8').includes('animate-spin'))
      .sort();
    expect(spinning).toEqual(Object.keys(ALLOWED).sort());
  });
});
