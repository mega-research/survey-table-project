import { describe, expect, it } from 'vitest';

import { smsFailureCategoryValues } from '@/shared/contracts/sms';

import {
  SMS_DEAD_NUMBER_CODES,
  SMS_FAILURE_CATEGORY_LABEL,
  classifySmsStatusCode,
  isListedSmsStatusCode,
  listedSmsStatusCodes,
} from './result-classification';

/**
 * 조사 문서(`.scratch/sms-channel/research/solapi-api.md` Q4)의 상태코드 표를 그대로 옮긴 것.
 * 문서가 레포 밖(.scratch)이라 표를 여기에 적어 두고 분류 함수와 전수 대조한다 — 문서의 표를 고치면
 * 이 목록과 분류표를 같이 고친다. 묶음 이름은 문서의 「분류」 칸 글자다.
 */
const DOC_TABLE = {
  '진행 중': ['2000', '3000'],
  성공: ['4000'],
  '확정 실패: 다음 순위로': ['3010', '3050'],
  '애매(확정 쪽)': ['3031', '3032'],
  // 2026-12-07 실측 — 통신사에 배정되지 않은 대역(010-0000-0001)이 3058 로 왔다. 받을 통신사가 없는 번호라 없는 번호로 본다(사용자 결정)
  '전송경로 없음': ['3058'],
  '일시 실패': [
    '1024',
    '2024',
    '3012',
    '3024',
    '3041',
    '3042',
    '3043',
    '3044',
    '3046',
    '3053',
    '3056',
    '3057',
  ],
  시간초과: ['3040', '3062'],
  '애매(일시 쪽)': ['3045'],
  수신거부: ['1061', '1064', '1065', '2061', '2064', '2065', '3061'],
  '플랫폼 거부': [
    '1010',
    '1011',
    '1013',
    '1014',
    '1020',
    '1021',
    '1022',
    '1023',
    '1025',
    '1026',
    '1027',
    '1028',
    '1029',
    '1030',
    '1031',
    '1032',
    '1035',
    '1037',
    '1039',
    '1058',
    '1060',
    '1062',
    '1070',
    '1159',
    '2011',
    '2012',
    '2025',
    '2062',
    '2230',
    '2254',
    '3013',
    '3054',
    '3059',
    '3063',
    '3109',
    '3112',
    '3113',
    '3117',
  ],
  '애매(플랫폼 쪽)': ['3052', '3055'],
  '애매(수신거부 쪽)': ['3047'],
  애매: ['3011', '3014', '3048', '3051', '5000'],
  'RCS 단계': ['3110', '3111', '3118'],
} as const;

/** 문서가 「해당 없음」으로 묶은 코드 — 카카오 · 네이버 · 팩스 · 음성 · 사진 전용이라 문자(LMS)에는 오지 않는다 */
const DOC_NOT_APPLICABLE = [
  '1033',
  '1036',
  ...Array.from({ length: 18 }, (_, i) => String(1040 + i)), // 1040~1057
  '1059',
  '1157',
  '1158',
  '3060',
  ...Array.from({ length: 7 }, (_, i) => String(3101 + i)), // 3101~3107
  '3108',
  '3114',
  '3115',
  '3116',
];

const failed = (category: string) => ({ kind: 'failed', category });

describe('classifySmsStatusCode — 조사 문서의 상태코드 표와 전수 일치', () => {
  it.each(DOC_TABLE['진행 중'])('%s 는 아직 결과가 없다', (code) => {
    expect(classifySmsStatusCode(code)).toEqual({ kind: 'pending' });
  });

  it('4000 은 받음이다', () => {
    expect(classifySmsStatusCode('4000')).toEqual({ kind: 'delivered' });
  });

  it.each([...DOC_TABLE['확정 실패: 다음 순위로'], ...DOC_TABLE['애매(확정 쪽)'], ...DOC_TABLE['전송경로 없음']])(
    '%s 는 없는 번호다',
    (code) => {
      expect(classifySmsStatusCode(code)).toEqual(failed('dead_number'));
    },
  );

  it('없는 번호 코드는 다섯뿐이다 — 다음 순위로 넘기는 코드가 넓어지지 않는다', () => {
    expect([...SMS_DEAD_NUMBER_CODES].sort()).toEqual(['3010', '3031', '3032', '3050', '3058']);
    const dead = listedSmsStatusCodes().filter(
      (code) => {
        const c = classifySmsStatusCode(code);
        return c.kind === 'failed' && c.category === 'dead_number';
      },
    );
    expect(dead.sort()).toEqual(['3010', '3031', '3032', '3050', '3058']);
  });

  it.each([...DOC_TABLE['일시 실패'], ...DOC_TABLE['시간초과'], ...DOC_TABLE['애매(일시 쪽)']])(
    '%s 는 시간초과 · 일시 실패다 — 없는 번호가 아니다',
    (code) => {
      expect(classifySmsStatusCode(code)).toEqual(failed('timeout'));
    },
  );

  it.each(DOC_TABLE['수신거부'])('%s 는 수신거부다(080 · 신고 · 발신 차단)', (code) => {
    expect(classifySmsStatusCode(code)).toEqual(failed('optout'));
  });

  it.each([...DOC_TABLE['플랫폼 거부'], ...DOC_TABLE['애매(플랫폼 쪽)']])(
    '%s 는 우리 쪽 문제다',
    (code) => {
      expect(classifySmsStatusCode(code)).toEqual(failed('platform'));
    },
  );

  it.each(['3059', '3113'])('%s 는 우리 발신번호의 문제다 — 없는 번호가 아니다', (code) => {
    expect(classifySmsStatusCode(code)).toEqual(failed('platform'));
    expect(SMS_DEAD_NUMBER_CODES).not.toContain(code);
  });

  it.each([...DOC_TABLE['애매'], ...DOC_TABLE['애매(수신거부 쪽)'], ...DOC_TABLE['RCS 단계']])(
    '문서로 판정할 수 없는 %s 는 우리 쪽 문제로 접는다 — 다음 순위로도 수신거부 목록으로도 넓히지 않는다',
    (code) => {
      expect(classifySmsStatusCode(code)).toEqual(failed('platform'));
    },
  );

  it('표에 든 코드는 문서의 표와 같은 집합이다(「해당 없음」 제외)', () => {
    const doc = Object.values(DOC_TABLE).flat();
    expect(new Set(doc).size).toBe(doc.length);
    expect(listedSmsStatusCodes().sort()).toEqual([...doc].sort());
    for (const code of doc) expect(isListedSmsStatusCode(code)).toBe(true);
  });

  it.each([...DOC_NOT_APPLICABLE, '9999', '', '4001', 'abcd'])(
    '표에 없는 코드 %s 는 우리 쪽 문제이고, 표에 없다고 알린다(경고 로그의 재료)',
    (code) => {
      expect(classifySmsStatusCode(code)).toEqual(failed('platform'));
      expect(isListedSmsStatusCode(code)).toBe(false);
    },
  );

  it('실패 분류마다 화면 글자가 있다', () => {
    expect(Object.keys(SMS_FAILURE_CATEGORY_LABEL).sort()).toEqual([...smsFailureCategoryValues].sort());
  });

  it('상태코드만으로는 「결과 미확인」이 되지 않는다 — 73시간 재조정이 닫을 때만 붙는다', () => {
    const categories = new Set(
      listedSmsStatusCodes().map((code) => {
        const c = classifySmsStatusCode(code);
        return c.kind === 'failed' ? c.category : c.kind;
      }),
    );
    expect(categories.has('unknown')).toBe(false);
  });
});
