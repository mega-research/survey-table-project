'use client';

import { createContext, useContext } from 'react';

import { client } from '@/shared/lib/rpc';

/** 헤더 깔때기의 명단 열 값 목록 — RPC `contacts.attrValues.list` 의 출력과 같은 모양. */
export interface AttrValuesResult {
  values: string[];
  /** 체크박스 상한 초과 — 깔때기는 부분 검색 입력으로 바뀐다. */
  truncated: boolean;
  /** 이 열이 비어 있는 대상이 있는가 — 「(값 없음)」 선택지. */
  hasEmpty: boolean;
}

export interface AttrValuesSource {
  /** 쿼리 키에 섞는 출처 이름 — 출처가 다른 화면끼리 캐시가 섞이지 않게. */
  id: string;
  load: (input: { surveyId: string; attrsKey: string }) => Promise<AttrValuesResult>;
}

/** 기본 출처 — 내부 콘솔·외주 링크가 지나는 scoped RPC. */
const RPC_SOURCE: AttrValuesSource = {
  id: 'rpc',
  load: (input) => client.contacts.attrValues.list(input),
};

const AttrValuesSourceContext = createContext<AttrValuesSource>(RPC_SOURCE);

/** 깔때기가 값 목록을 어디서 받는가. 공급자가 없으면 RPC 다. */
export function useAttrValuesSource(): AttrValuesSource {
  return useContext(AttrValuesSourceContext);
}

/**
 * 값 목록을 Route Handler 에서 받게 한다 (ADR-0047 — 클라이언트 링크 응답 내역).
 *
 * 클라이언트 링크의 쿠키는 `/client/<token>` 경로에만 실려 `/api/rpc` 로 가지 않는다(ADR-0029 의 칸막이).
 * 그래서 그 화면은 자기 경로 아래의 GET 하나(`<endpoint>?key=<attrs 키>`)로 값 목록을 받는다. 서버 컴포넌트가
 * 넘길 수 있게 주소 글자만 받는다.
 */
export function AttrValuesEndpointProvider({
  endpoint,
  children,
}: {
  endpoint: string;
  children: React.ReactNode;
}) {
  const source: AttrValuesSource = {
    id: `endpoint:${endpoint}`,
    load: async ({ attrsKey }) => {
      const res = await fetch(`${endpoint}?key=${encodeURIComponent(attrsKey)}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(`attr values ${res.status}`);
      return (await res.json()) as AttrValuesResult;
    },
  };
  return (
    <AttrValuesSourceContext.Provider value={source}>{children}</AttrValuesSourceContext.Provider>
  );
}
