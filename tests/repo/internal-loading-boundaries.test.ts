import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 회귀 가드: 내부 화면은 **로딩 경계 아래에 있다** (화면 사이 이동 로딩 티켓 06).
 *
 * 내부 화면은 전부 동적 렌더라 가까운 `loading.tsx` 가 없으면 Next 가 그 주소를 미리 받지 않고, 링크를 눌러도
 * 서버가 다 그릴 때까지 화면이 그대로 멈춘다(누른 자리 표시만 돈다). 새 화면 폴더를 만들고 경계를 빠뜨려도
 * 아무 오류가 나지 않으므로, 페이지마다 자기 폴더나 위 폴더(`(internal)` 안)에 경계가 있는지 파일 시스템으로 본다.
 *
 * 경계가 없어도 되는 화면은 사유와 함께 아래에 적는다 — **양방향**: 경계를 새로 둔 화면이 목록에 남아 있어도 실패한다.
 */
const INTERNAL_ROOT = path.resolve(__dirname, '../../src/app/(internal)');

const WITHOUT_BOUNDARY: Record<string, string> = {
  login: '로그인 — 세션 밖 화면이고 화면 사이 이동이 아니다(그릴링 Q1 범위 밖)',
  'file-cleanup': '파일 정리 — 운영 도구 단독 화면, 사이드바 메뉴가 아니다(그릴링 Q1 범위 밖)',
  'billing/mail-cost': '발송 비용 정산(메일 · 문자 탭) — 콘솔 밖 단독 화면, 콘솔 메뉴 링크의 누른 자리 표시만 둔다(그릴링 Q1 범위 밖)',
  'sms-optout': '문자 수신거부 번호 — 발송 비용 정산과 같은 콘솔 밖 단독 화면(문자 메뉴의 링크)',
};

function pageDirs(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...pageDirs(abs, rel ? `${rel}/${name}` : name));
    else if (name === 'page.tsx') out.push(rel);
  }
  return out;
}

function hasBoundary(rel: string): boolean {
  const parts = rel === '' ? [] : rel.split('/');
  for (let n = parts.length; n >= 0; n -= 1) {
    if (existsSync(path.join(INTERNAL_ROOT, ...parts.slice(0, n), 'loading.tsx'))) return true;
  }
  return false;
}

describe('내부 화면 로딩 경계', () => {
  const pages = pageDirs(INTERNAL_ROOT);

  it('열거가 죽지 않았다 — 페이지를 실제로 읽어낸다', () => {
    expect(pages.length).toBeGreaterThan(20);
    expect(pages).toContain('surveys/(list)');
  });

  it('경계 없는 화면은 제외 목록과 정확히 같다', () => {
    const missing = pages.filter((rel) => !hasBoundary(rel)).sort();
    expect(missing).toEqual(Object.keys(WITHOUT_BOUNDARY).sort());
  });

  it('설문 하나의 화면은 `[id]` 위 라우트 그룹 경계 아래에 있다 — 미리 받기가 관문 레이아웃 전에 멈추게', () => {
    // 목록의 카드 링크를 미리 받을 때 Next 는 새 하위 트리를 첫 경계까지 렌더한다. 경계가 `[id]` 아래에서야 나오면
    // `[id]` 관문과 운영 레이아웃의 DB 조회가 화면에 보이는 카드마다 돈다(Codex 리뷰).
    expect(existsSync(path.join(INTERNAL_ROOT, 'surveys/(survey)/loading.tsx'))).toBe(true);
    const surveyPages = pages.filter((rel) => rel.includes('[id]'));
    expect(surveyPages.length).toBeGreaterThan(10);
    for (const rel of surveyPages) expect(rel.startsWith('surveys/(survey)/[id]')).toBe(true);
  });
});
