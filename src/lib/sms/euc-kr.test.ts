import { describe, expect, it } from 'vitest';

import { eucKrByteLength, findUnsupportedSmsChars } from './euc-kr';

describe('eucKrByteLength — 문자 바이트 수(EUC-KR 완성형)', () => {
  it('영문·숫자·기호는 1byte', () => {
    expect(eucKrByteLength('abc 123 !?')).toBe(10);
  });

  it('한글은 2byte', () => {
    expect(eucKrByteLength('안녕하세요')).toBe(10);
  });

  it('한글과 영문이 섞이면 각자 센다', () => {
    expect(eucKrByteLength('설문 A')).toBe(4 + 1 + 1);
  });

  it('줄바꿈은 1byte', () => {
    expect(eucKrByteLength('가\n나')).toBe(5);
  });

  it('완성형 기호(가운뎃점 · 낫표 · 원문자)는 2byte', () => {
    expect(eucKrByteLength('·「」①')).toBe(8);
  });

  it('빈 글자는 0', () => {
    expect(eucKrByteLength('')).toBe(0);
  });

  it('못 옮기는 글자는 2byte 로 센다 — 저장은 따로 막힌다', () => {
    expect(eucKrByteLength('😀')).toBe(2);
  });
});

describe('findUnsupportedSmsChars — 문자로 못 보내는 글자', () => {
  it('한글·영문·숫자·완성형 기호만 있으면 비어 있다', () => {
    expect(findUnsupportedSmsChars('안녕하세요 Hello 123 ·「」①\n다음 줄')).toEqual([]);
  });

  it('이모지를 한 글자로 찾는다', () => {
    expect(findUnsupportedSmsChars('감사합니다 😀')).toEqual(['😀']);
  });

  it('완성형 2,350자 밖 한글 음절을 찾는다', () => {
    expect(findUnsupportedSmsChars('똠방각하')).toEqual(['똠']);
  });

  it('긴 줄표와 유로 기호를 찾는다', () => {
    expect(findUnsupportedSmsChars('가 — 나 € 다')).toEqual(['—', '€']);
  });

  it('같은 글자는 한 번만, 나온 순서대로', () => {
    expect(findUnsupportedSmsChars('😀a🎉b😀')).toEqual(['😀', '🎉']);
  });

  it('탭 같은 제어 문자를 찾는다', () => {
    expect(findUnsupportedSmsChars('가\t나')).toEqual(['\t']);
  });
});
