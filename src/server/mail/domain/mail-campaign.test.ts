import { describe, expect, it } from 'vitest';

import { HEADER_FILTER_VALUE_MAX_LENGTH } from '@/lib/operations/filter-shared';
import { SINGLE_COLUMN_ID_LIST_MAX } from '@/lib/operations/range-list';

import {
  CreateCampaignInput,
  FilterSnapshotSchema,
  SendSingleCampaignInput,
} from './mail-campaign';

describe('FilterSnapshotSchema — 붙여넣기 ID 목록이 스냅샷을 통과해야 한다', () => {
  it('인라인 상한(2,000개) 목록 값이 절 value 로 저장된다', () => {
    const value = Array.from({ length: SINGLE_COLUMN_ID_LIST_MAX }, (_, i) =>
      String(1000 + i),
    ).join(' ');
    const result = FilterSnapshotSchema.safeParse({
      clauses: [{ source: 'attrs.ID', value, op: null }],
      unrespondedOnly: true,
    });
    expect(result.success).toBe(true);
  });

  it('저장 토큰 값도 통과한다', () => {
    const result = FilterSnapshotSchema.safeParse({
      clauses: [
        {
          source: 'system.resid',
          value: 'list:0f3a4b5c-1111-4222-8333-444455556666:5000',
          op: null,
        },
      ],
    });
    expect(result.success).toBe(true);
  });
});

describe('다음 순위로 보내기 (fallbackEnabled) — 발송 요청 입력', () => {
  const SURVEY = '00000000-0000-4000-8000-000000000001';
  const TEMPLATE = '00000000-0000-4000-8000-000000000002';
  const CONTACT = '00000000-0000-4000-8000-000000000003';
  const bulk = {
    surveyId: SURVEY,
    mailTemplateId: TEMPLATE,
    title: '안내',
    contactTargetIds: [CONTACT],
  };
  const single = { surveyId: SURVEY, mailTemplateId: TEMPLATE, contactTargetId: CONTACT };

  it('빠져도 통과한다 — 배포 전에 열어 둔 화면의 요청을 깨지 않는다(서비스가 켜짐으로 본다)', () => {
    expect(CreateCampaignInput.parse(bulk).fallbackEnabled).toBeUndefined();
    expect(SendSingleCampaignInput.parse(single).fallbackEnabled).toBeUndefined();
  });

  it('켜짐·꺼짐을 그대로 받는다', () => {
    for (const fallbackEnabled of [true, false]) {
      expect(CreateCampaignInput.parse({ ...bulk, fallbackEnabled }).fallbackEnabled).toBe(
        fallbackEnabled,
      );
      expect(SendSingleCampaignInput.parse({ ...single, fallbackEnabled }).fallbackEnabled).toBe(
        fallbackEnabled,
      );
    }
  });

  it('불리언이 아니면 거부한다', () => {
    expect(CreateCampaignInput.safeParse({ ...bulk, fallbackEnabled: 'false' }).success).toBe(
      false,
    );
    expect(SendSingleCampaignInput.safeParse({ ...single, fallbackEnabled: 0 }).success).toBe(
      false,
    );
  });
});

describe('FilterSnapshotSchema — 열 머리 필터 값 길이', () => {
  // 위저드 깔때기가 같은 상수로 적용 전에 막는다. 두 한도가 갈리면 화면이 건 조건을
  // 필터 결과 전체 선택·발송이 입력 검증에서 거부한다.
  it('깔때기가 적용을 허용하는 길이까지 받고, 한 글자 넘으면 거부한다', () => {
    const parse = (hv: string) =>
      FilterSnapshotSchema.safeParse({
        headerClauses: [{ source: 'system.group', mode: 'in', hv }],
      }).success;
    expect(parse('가'.repeat(HEADER_FILTER_VALUE_MAX_LENGTH))).toBe(true);
    expect(parse('가'.repeat(HEADER_FILTER_VALUE_MAX_LENGTH + 1))).toBe(false);
  });
});
