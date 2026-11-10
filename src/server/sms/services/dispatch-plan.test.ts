import { describe, expect, it } from 'vitest';

import { planBatchMessages } from './dispatch-plan';

describe('planBatchMessages — 그룹에 아직 없는 수신자만 넣는다', () => {
  it('그룹이 비어 있으면 수신자 전부를 넣는다', () => {
    expect(
      planBatchMessages(
        [
          { id: 'r1', solapiMessageId: null },
          { id: 'r2', solapiMessageId: null },
        ],
        [],
      ),
    ).toEqual({ toAdd: ['r1', 'r2'], toAdopt: [] });
  });

  it('그룹에 이미 든 수신자는 다시 넣지 않고 그 메시지 id 를 받아 적는다', () => {
    expect(
      planBatchMessages(
        [
          { id: 'r1', solapiMessageId: null },
          { id: 'r2', solapiMessageId: null },
        ],
        [{ messageId: 'm1', recipientId: 'r1' }],
      ),
    ).toEqual({ toAdd: ['r2'], toAdopt: [{ recipientId: 'r1', messageId: 'm1' }] });
  });

  it('메시지 id 까지 저장된 수신자는 할 일이 없다', () => {
    expect(
      planBatchMessages(
        [{ id: 'r1', solapiMessageId: 'm1' }],
        [{ messageId: 'm1', recipientId: 'r1' }],
      ),
    ).toEqual({ toAdd: [], toAdopt: [] });
  });

  it('우리 표의 메시지 id 가 그룹의 것과 다르면 그룹의 것으로 맞춘다', () => {
    expect(
      planBatchMessages(
        [{ id: 'r1', solapiMessageId: 'stale' }],
        [{ messageId: 'm1', recipientId: 'r1' }],
      ),
    ).toEqual({ toAdd: [], toAdopt: [{ recipientId: 'r1', messageId: 'm1' }] });
  });

  it('짝 없는 메시지(수신자 id 없음)와 우리 수신자가 아닌 메시지는 무시한다', () => {
    expect(
      planBatchMessages(
        [{ id: 'r1', solapiMessageId: null }],
        [
          { messageId: 'm0', recipientId: null },
          { messageId: 'm9', recipientId: 'someone-else' },
        ],
      ),
    ).toEqual({ toAdd: ['r1'], toAdopt: [] });
  });

  it('같은 수신자가 그룹에 두 번 들어 있어도 다시 넣지 않고 먼저 든 메시지를 쓴다', () => {
    expect(
      planBatchMessages(
        [{ id: 'r1', solapiMessageId: null }],
        [
          { messageId: 'm1', recipientId: 'r1' },
          { messageId: 'm2', recipientId: 'r1' },
        ],
      ),
    ).toEqual({ toAdd: [], toAdopt: [{ recipientId: 'r1', messageId: 'm1' }] });
  });
});
