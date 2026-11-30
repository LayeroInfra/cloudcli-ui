import assert from 'node:assert/strict';
import test from 'node:test';

import type { SessionTurnRecord } from '@/modules/database/index.js';
import { attributeUserMessages } from '@/modules/providers/services/session-turn-attribution.service.js';
import type { NormalizedMessage } from '@/shared/types.js';

const turn = (id: number, userId: number | null, username: string | null, content: string, createdAt: string): SessionTurnRecord => ({
  turn_id: id, session_id: 's', user_id: userId, username, source: 'chat', content, attachment_count: 0, created_at: createdAt,
});
const user = (id: string, content: string, timestamp: string): NormalizedMessage => ({
  id, sessionId: 's', provider: 'claude', kind: 'text', role: 'user', content, timestamp,
});

test('each user message takes the author of the turn that sent it', () => {
  const turns = [
    turn(1, 1, 'alice', 'fix the build', '2026-11-30T10:00:00.000Z'),
    turn(2, 2, 'bob', 'now add a test', '2026-11-30T10:05:00.000Z'),
  ];
  const messages = attributeUserMessages('s', [
    user('m1', 'fix the build', '2026-11-30T10:00:01.000Z'),
    { id: 'a1', sessionId: 's', provider: 'claude', kind: 'text', role: 'assistant', content: 'done', timestamp: '2026-11-30T10:01:00.000Z' },
    user('m2', 'now add a test\n\n[attached: log.txt]', '2026-11-30T10:05:02.000Z'),
  ], turns);

  assert.deepEqual(messages.map((message) => message.author?.username ?? null), ['alice', null, 'bob']);
});

test('the same text sent twice is attributed turn by turn, never to a later turn', () => {
  const turns = [
    turn(1, 1, 'alice', 'continue', '2026-11-30T10:00:00.000Z'),
    turn(2, 2, 'bob', 'continue', '2026-11-30T10:03:00.000Z'),
  ];
  const messages = attributeUserMessages('s', [
    user('m1', 'continue', '2026-11-30T10:00:01.000Z'),
    user('m2', 'continue', '2026-11-30T10:03:01.000Z'),
  ], turns);
  assert.deepEqual(messages.map((message) => message.author?.username), ['alice', 'bob']);
});

test('messages without a journaled turn stay unattributed', () => {
  const turns = [turn(1, 1, 'alice', 'from workspace', '2026-11-30T10:00:00.000Z')];
  const messages = attributeUserMessages('s', [
    user('cli', 'typed in the CLI', '2026-11-30T10:00:01.000Z'),
    user('old', 'from workspace', '2026-11-29T10:00:01.000Z'),
    user('late', 'from workspace', '2026-11-30T11:00:00.000Z'),
  ], turns);
  assert.deepEqual(messages.map((message) => message.author), [undefined, undefined, undefined]);
});
